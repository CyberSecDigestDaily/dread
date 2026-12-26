/* Alerts: a notification a day at most, at teatime where you are, when a film on your watchlist is about to leave a service
   you pay for or has just arrived on one, or to say what's on your plan tonight. Off until you switch them on for a device.

   This is standard Web Push, with no company in the middle but the browser's own push service (Apple, Google, Mozilla or
   Microsoft). Messages are encrypted here for that one browser (RFC 8291), so the push service can't read them. The key that
   signs them is made on first use and kept in the database. */

import {HttpError, now, b64url, unb64url, te, concat, randomBytes, randomToken, deviceLabel} from "./util.js";
import {json, readJSON, requireSession} from "./http.js";
import {ensureSchema, rateLimit} from "./db.js";
import {dayOk, bad} from "./validate.js";
import {isCC} from "./places.js";

const KINDS = ["leaving", "arriving", "tonight"], TEATIME = 17, MAX_DEVICES = 10;
/* Only real push services: the address comes from the browser, and the Worker will be sending requests to it. */
const HOSTS = /^(fcm\.googleapis\.com|([a-z0-9-]+\.)*push\.services\.mozilla\.com|([a-z0-9-]+\.)*push\.apple\.com|([a-z0-9-]+\.)*notify\.windows\.com)$/;

/* ---------- Keys and encryption ---------- */
let vapid = null;
async function keys(env) {
  if (vapid) return vapid;
  const read = async () => { const r = await env.DB.prepare("SELECT v FROM meta WHERE k = 'vapid'").first(); return r && JSON.parse(r.v); };
  let k = await read();
  if (!k) {
    const pair = await crypto.subtle.generateKey({name: "ECDSA", namedCurve: "P-256"}, true, ["sign", "verify"]);
    const made = {pub: b64url(await crypto.subtle.exportKey("raw", pair.publicKey)), jwk: await crypto.subtle.exportKey("jwk", pair.privateKey)};
    await env.DB.prepare("INSERT OR IGNORE INTO meta (k, v) VALUES ('vapid', ?)").bind(JSON.stringify(made)).run();
    k = await read();  // whichever copy of the Worker got there first
  }
  const {kty, crv, x, y, d} = k.jwk;
  vapid = {pub: k.pub, priv: await crypto.subtle.importKey("jwk", {kty, crv, x, y, d, ext: true}, {name: "ECDSA", namedCurve: "P-256"}, false, ["sign"])};
  return vapid;
}
async function hkdf(salt, ikm, info, length) {
  const key = await crypto.subtle.importKey("raw", ikm, "HKDF", false, ["deriveBits"]);
  return new Uint8Array(await crypto.subtle.deriveBits({name: "HKDF", hash: "SHA-256", salt, info}, key, length * 8));
}
export async function encrypt(text, p256dh, auth) {
  const theirs = unb64url(p256dh), secret = unb64url(auth);
  const pair = await crypto.subtle.generateKey({name: "ECDH", namedCurve: "P-256"}, true, ["deriveBits"]);
  const ours = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
  const pub = await crypto.subtle.importKey("raw", theirs, {name: "ECDH", namedCurve: "P-256"}, false, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits({name: "ECDH", public: pub}, pair.privateKey, 256));
  const ikm = await hkdf(secret, shared, concat(te.encode("WebPush: info\0"), theirs, ours), 32), salt = randomBytes(16);
  const cek = await hkdf(salt, ikm, te.encode("Content-Encoding: aes128gcm\0"), 16), nonce = await hkdf(salt, ikm, te.encode("Content-Encoding: nonce\0"), 12);
  const aes = await crypto.subtle.importKey("raw", cek, "AES-GCM", false, ["encrypt"]);
  const body = new Uint8Array(await crypto.subtle.encrypt({name: "AES-GCM", iv: nonce}, aes, concat(te.encode(text), new Uint8Array([2]))));
  return concat(salt, new Uint8Array([0, 0, 16, 0, ours.length]), ours, body);  // one record of up to 4096 bytes
}
async function passFor(env, endpoint) {
  const {pub, priv} = await keys(env), part = o => b64url(te.encode(JSON.stringify(o)));
  const head = part({typ: "JWT", alg: "ES256"}) + "." + part({aud: new URL(endpoint).origin, exp: now() + 12 * 3600, sub: "https://dreadlist.co.uk"});
  const sig = await crypto.subtle.sign({name: "ECDSA", hash: "SHA-256"}, priv, te.encode(head));
  return `vapid t=${head}.${b64url(sig)}, k=${pub}`;
}
/* Send one message. A browser that has gone for good is forgotten; one that keeps failing is, after a while. */
async function send(env, sub, message) {
  let status = 0;
  try {
    const res = await fetch(sub.endpoint, {method: "POST", headers: {TTL: "43200", Urgency: "normal", "Content-Encoding": "aes128gcm", "Content-Type": "application/octet-stream",
      Authorization: await passFor(env, sub.endpoint)}, body: await encrypt(JSON.stringify(message), sub.p256dh, sub.auth)});
    status = res.status;
    if (res.body) await res.body.cancel();
  } catch (e) { status = 0; }
  if (status >= 200 && status < 300) { if (sub.fails) await env.DB.prepare("UPDATE push SET fails = 0 WHERE id = ?").bind(sub.id).run(); return true; }
  if (status === 404 || status === 410 || sub.fails >= 14) await env.DB.prepare("DELETE FROM push WHERE id = ?").bind(sub.id).run();
  else await env.DB.prepare("UPDATE push SET fails = fails + 1 WHERE id = ?").bind(sub.id).run();
  return false;
}

/* ---------- Switching them on and off ---------- */
const parse = (v, or) => { try { return JSON.parse(v) || or; } catch (e) { return or; } };
const wants = a => Object.fromEntries(KINDS.map(k => [k, a && a.on && a.on[k] === 0 ? 0 : 1]));
const hostOk = (env, url) => url.protocol === "https:" && !url.port && HOSTS.test(url.hostname) || (!!env.TEST_CC && url.hostname === "localhost");
const zoneOk = tz => { try { new Intl.DateTimeFormat("en-GB", {timeZone: tz}); return typeof tz === "string" && tz.length <= 60; } catch (e) { return false; } };

export async function status(env, request, ctx) {
  const s = await requireSession(env, request, ctx);
  const [u, subs] = await env.DB.batch([env.DB.prepare("SELECT alerts FROM users WHERE id = ?").bind(s.user_id),
    env.DB.prepare("SELECT endpoint, device FROM push WHERE user_id = ? ORDER BY created_at DESC").bind(s.user_id)]);
  return json({key: (await keys(env)).pub, on: wants(parse(u.results[0].alerts, null)), devices: subs.results.map(r => ({endpoint: r.endpoint, device: r.device}))});
}
export async function subscribe(env, request, ctx) {
  const s = await requireSession(env, request, ctx);
  await rateLimit(env, "push:" + s.user_id, 30, 3600);
  const b = await readJSON(request);
  let url = null;
  try { url = new URL(b.endpoint); } catch (e) { bad("That isn’t a push address."); }
  if (!hostOk(env, url) || String(b.endpoint).length > 1000) bad("That push service isn’t one we know.");
  let p = null, a = null;
  try { p = unb64url(b.p256dh); a = unb64url(b.auth); } catch (e) { bad("Those keys aren’t right."); }
  if (p.length !== 65 || p[0] !== 4 || a.length !== 16) bad("Those keys aren’t right.");
  const tz = zoneOk(b.tz) ? b.tz : "Europe/London", cc = isCC(b.cc) ? b.cc : "GB";
  const n = await env.DB.prepare("SELECT COUNT(*) AS n FROM push WHERE user_id = ? AND endpoint != ?").bind(s.user_id, b.endpoint).first();
  if (n.n >= MAX_DEVICES) await env.DB.prepare("DELETE FROM push WHERE id IN (SELECT id FROM push WHERE user_id = ? ORDER BY created_at LIMIT 1)").bind(s.user_id).run();
  await env.DB.prepare(`INSERT INTO push (id, user_id, endpoint, p256dh, auth, tz, device, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(endpoint) DO UPDATE SET user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth, tz = excluded.tz, device = excluded.device, fails = 0`)
    .bind(randomToken(12), s.user_id, b.endpoint, b.p256dh, b.auth, tz + "|" + cc, deviceLabel(request.headers.get("User-Agent")), now()).run();
  return json({ok: true});
}
export async function unsubscribe(env, request, ctx) {
  const s = await requireSession(env, request, ctx), b = await readJSON(request);
  await env.DB.prepare("DELETE FROM push WHERE user_id = ? AND endpoint = ?").bind(s.user_id, String(b.endpoint || "")).run();
  return json({ok: true});
}
export async function choose(env, request, ctx) {
  const s = await requireSession(env, request, ctx), b = await readJSON(request);
  const u = await env.DB.prepare("SELECT alerts FROM users WHERE id = ?").bind(s.user_id).first(), a = parse(u.alerts, {});
  a.on = Object.fromEntries(KINDS.map(k => [k, b[k] === 0 || b[k] === false ? 0 : 1]));
  await env.DB.prepare("UPDATE users SET alerts = ? WHERE id = ?").bind(JSON.stringify(a), s.user_id).run();
  return json({on: a.on});
}
/* "Send me one now", so nobody has to wait until teatime to know it works. */
export async function tryOne(env, request, ctx) {
  const s = await requireSession(env, request, ctx);
  await rateLimit(env, "pushtest:" + s.user_id, 6, 3600);
  const subs = (await env.DB.prepare("SELECT id, endpoint, p256dh, auth, fails FROM push WHERE user_id = ?").bind(s.user_id).all()).results;
  if (!subs.length) bad("Alerts aren’t on for any device yet.");
  const sent = await Promise.all(subs.map(x => send(env, x, {title: "Alerts are on", body: "This is what one looks like. You’ll get one a day at most.", url: "/#want", tag: "test"})));
  if (!sent.some(Boolean)) throw new HttpError(502, "push_failed", "The push service didn’t take it. Switch alerts off and on again.");
  return json({ok: true});
}

/* ---------- Teatime ---------- */
/* The hour and date somewhere, at a moment. */
function clock(ms, tz) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-GB", {timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit"}).formatToParts(ms).map(x => [x.type, x.value]));
  return {hour: Number(p.hour), day: `${p.year}-${p.month}-${p.day}`};
}
const daysTo = (from, to) => Math.round((Date.parse(to + "T12:00:00Z") - Date.parse(from + "T12:00:00Z")) / 864e5);
const when = (today, d) => { const n = daysTo(today, d); return n <= 0 ? "tonight" : n === 1 ? "tomorrow" : "on " + new Intl.DateTimeFormat("en-GB", {weekday: "long", timeZone: "UTC"}).format(Date.parse(d + "T12:00:00Z")); };
const UK_NAMES = {nf: "Netflix", pv: "Prime Video", dp: "Disney+", cr: "Crunchyroll", hbo: "HBO Max", hbos: "HBO Max", nowe: "NOW", nowc: "NOW Cinema", sh: "Shudder", pp: "Paramount+", mubi: "MUBI", atv: "Apple TV+", bfi: "BFI Player"};

/* What to tell one person today, or null. news is the country's file from the nightly rebuild (world.py):
   {names: {key: name}, leave: {film: [[key, date]…, ["*", [keys it's staying on]]]}, new: {film: [key, date]}}. */
export function compose({on, told, plan, svc, wanted, news, today}) {
  const owns = k => !!svc[k] || (k === "hbo" && !!svc.hbos), name = k => (news.names || {})[k] || UK_NAMES[k] || k, lines = [], keys = [];
  if (on.tonight) {
    const n = plan.find(x => x[0] === today && !x.seen);
    if (n) { keys.push("t:" + today); if (!told[keys[0]]) lines.push({title: `Tonight: ${n[2] || "a film from your plan"}`, body: "It’s on your plan.", url: "/#plan"}); }
  }
  if (on.leaving) {
    const going = [];
    for (const w of wanted) {
      // Only when every service you have it on is losing it, and soon.
      const at = (news.leave || {})[w.id];
      if (!at) continue;
      const stay = (at.find(x => x[0] === "*") || [])[1] || [], mine = at.filter(([k]) => k !== "*" && owns(k)), last = mine.map(x => x[1]).sort().pop();
      if (!mine.length || stay.some(owns) || daysTo(today, last) < 0 || daysTo(today, last) > 4) continue;
      const key = `l:${w.id}:${last}`;
      if (!told[key]) going.push({w, k: mine[0][0], last, key});
    }
    going.sort((a, b) => a.last.localeCompare(b.last));
    if (going.length) {
      const g = going[0], more = going.length - 1;
      lines.push({title: `${g.w.t} leaves ${name(g.k)} ${when(today, g.last)}`, body: more ? `${more === 1 ? "Another film" : more + " more films"} on your watchlist ${more === 1 ? "is" : "are"} going too: ${going.slice(1, 4).map(x => x.w.t).join(", ")}.` : "It’s on your watchlist. Last chance for now.", url: "/#film=" + g.w.id});
      going.forEach(x => keys.push(x.key));
    }
  }
  if (on.arriving) {
    const fresh = [];
    for (const w of wanted) {
      const at = (news.new || {})[w.id];
      if (!at || !owns(at[0]) || daysTo(at[1], today) > 3) continue;
      const key = `n:${w.id}:${at[0]}`;
      if (!told[key]) fresh.push({w, k: at[0], key});
    }
    if (fresh.length) {
      const f = fresh[0], more = fresh.length - 1;
      lines.push({title: `${f.w.t} is on ${name(f.k)}`, body: more ? `So ${more === 1 ? "is" : "are"} ${fresh.slice(1, 4).map(x => `${x.w.t} (${name(x.k)})`).join(", ")}. All from your watchlist.` : "It’s on your watchlist, and now it’s on a service you pay for.", url: "/#film=" + f.w.id});
      fresh.forEach(x => keys.push(x.key));
    }
  }
  if (!lines.length) return null;
  // One notification a day: the first thing leads, and the rest are mentioned.
  const [first, ...rest] = lines;
  return {message: {title: first.title, body: [first.body, ...rest.map(l => l.title + ".")].join(" ").slice(0, 300), url: first.url, tag: "daily"}, keys};
}

/* Every hour: everyone for whom it's now teatime. */
export async function teatime(env, ms) {
  await ensureSchema(env);
  const subs = (await env.DB.prepare("SELECT id, user_id, endpoint, p256dh, auth, tz, fails FROM push").all()).results, due = new Map();
  for (const s of subs) {
    const [tz, cc] = s.tz.split("|"), c = clock(ms, zoneOk(tz) ? tz : "Europe/London");
    if (c.hour !== TEATIME) continue;
    if (!due.has(s.user_id)) due.set(s.user_id, {today: c.day, cc, subs: []});
    due.get(s.user_id).subs.push(s);
  }
  const files = new Map();
  const newsFor = async cc => {
    if (!files.has(cc)) { const r = await env.ASSETS.fetch(new Request(`https://assets.local/alerts/${cc}.json`)); files.set(cc, r.status === 200 ? await r.json() : {}); }
    return files.get(cc);
  };
  let sent = 0;
  for (const [id, d] of due) {
    const [u, w] = await env.DB.batch([env.DB.prepare("SELECT cfg, alerts FROM users WHERE id = ?").bind(id),
      env.DB.prepare("SELECT film_id AS id, json_extract(f, '$.t') AS t FROM entries WHERE user_id = ? AND w = 1 AND seen = 0 ORDER BY entries.t DESC LIMIT 1000").bind(id)]);
    const cfg = parse(u.results[0] && u.results[0].cfg, {}), a = parse(u.results[0] && u.results[0].alerts, {}), told = a.told || {};
    if (told.day === d.today) continue;  // already had today's
    const plan = (cfg.plan || []).filter(n => dayOk(n[0]));
    const tonight = plan.find(n => n[0] === d.today);
    if (tonight) { const e = await env.DB.prepare("SELECT seen FROM entries WHERE user_id = ? AND film_id = ?").bind(id, tonight[1]).first(); tonight.seen = !!(e && e.seen); }
    const got = compose({on: wants(a), told, plan, svc: cfg.svc || {}, wanted: w.results.filter(x => x.t), news: await newsFor(isCC(cfg.cc) ? cfg.cc : d.cc), today: d.today});
    if (!got) continue;
    const ok = (await Promise.all(d.subs.map(s => send(env, s, got.message)))).some(Boolean);
    if (!ok) continue;
    sent++;
    // Remember what was said for a month, so nothing is said twice.
    const keep = Object.fromEntries(Object.entries(told).filter(([k, v]) => k !== "day" && daysTo(v, d.today) < 35));
    got.keys.forEach(k => { keep[k] = d.today; });
    keep.day = d.today;
    await env.DB.prepare("UPDATE users SET alerts = ? WHERE id = ?").bind(JSON.stringify(Object.assign({}, a, {told: keep})), id).run();
  }
  return sent;
}
