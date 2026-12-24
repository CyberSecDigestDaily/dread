// End-to-end API tests against `wrangler dev` (local D1). Run: node tests/api.test.mjs [baseUrl]
// Each "device" keeps its own cookie jar; passkeys are software authenticators making real signatures.
import {SoftAuthenticator, b64url} from "./softauthn.mjs";
import {execFileSync} from "node:child_process";
import {mkdirSync, readFileSync, writeFileSync} from "node:fs";
import {createHash, generateKeyPairSync, sign} from "node:crypto";

const BASE = process.argv[2] || "http://localhost:8787";
const ORIGIN = BASE;
let passed = 0, failed = 0;
const ok = (cond, name, extra) => { if (cond) { passed++; console.log("  ✓ " + name); } else { failed++; console.log("  ✗ " + name + (extra ? " — " + JSON.stringify(extra).slice(0, 300) : "")); } };
const section = s => console.log("\n" + s);
const sql = cmd => {
  if (!process.env.WR) return null;
  return execFileSync(process.env.WR, ["d1", "execute", "dread", "--local", "--persist-to", process.env.D1STATE, "--command", cmd, "--json"], {cwd: process.env.REPO, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"]});
};

class Device {
  constructor(name) { this.name = name; this.cookie = null; }
  async req(method, path, body, opts = {}) {
    const headers = Object.assign({}, opts.headers);
    if (body !== undefined && !headers["Content-Type"]) headers["Content-Type"] = "application/json";
    if (method !== "GET" && !("Origin" in headers)) headers.Origin = ORIGIN;
    if (headers.Origin === null) delete headers.Origin;
    if (this.cookie) headers.Cookie = this.cookie;
    headers["User-Agent"] = opts.ua || "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:140.0) Gecko/20100101 Firefox/140.0";
    const res = await fetch(BASE + path, {method, headers, body: body === undefined ? undefined : (typeof body === "string" ? body : JSON.stringify(body)), redirect: "manual"});
    const sc = res.headers.get("set-cookie");
    if (sc) { const m = /__Host-dread=([^;]*)/.exec(sc); if (m) this.cookie = m[1] ? "__Host-dread=" + m[1] : null; this.lastSetCookie = sc; }
    let data = null;
    const text = await res.text();
    try { data = JSON.parse(text); } catch (e) { data = text; }
    return {status: res.status, data, headers: res.headers};
  }
  get = (p, o) => this.req("GET", p, undefined, o);
  post = (p, b, o) => this.req("POST", p, b === undefined ? {} : b, o);
  patch = (p, b, o) => this.req("PATCH", p, b, o);
  put = (p, b, o) => this.req("PUT", p, b, o);
  del = (p, o) => this.req("DELETE", p, {}, o);
}

async function signUp(dev, auth, handle, tweak) {
  const o = await dev.post("/api/auth/register/options", {handle});
  if (o.status !== 200) return o;
  const cred = await auth.create(o.data.options, ORIGIN, tweak);
  return dev.post("/api/auth/register/verify", {flow: o.data.flow, credential: cred});
}
async function signIn(dev, auth, tweak) {
  const o = await dev.post("/api/auth/login/options", {});
  const cred = await auth.get(o.data.options, ORIGIN, tweak);
  return dev.post("/api/auth/login/verify", {flow: o.data.flow, credential: cred});
}
async function reauth(dev, auth) {
  const o = await dev.post("/api/auth/reauth/options", {});
  const cred = await auth.get(o.data.options, ORIGIN);
  return dev.post("/api/auth/reauth/verify", {flow: o.data.flow, credential: cred});
}
const iso = (offsetSec = 0) => new Date(Date.now() + offsetSec * 1000).toISOString();
const uniq = Math.random().toString(36).slice(2, 7);

(async () => {
  const don = new Device("don laptop"), donPhone = new Device("don phone"), pho = new Device("phoebe"), anon = new Device("anon");
  const donKey = new SoftAuthenticator(-7), phoKey = new SoftAuthenticator(-8), rsaKey = new SoftAuthenticator(-257);
  const H = {don: "don" + uniq, pho: "phoebe" + uniq, rsa: "rsa" + uniq};

  section("Handles");
  ok((await anon.post("/api/auth/register/options", {handle: "ab"})).status === 400, "too short is rejected");
  ok((await anon.post("/api/auth/register/options", {handle: "admin"})).data.error === "handle_reserved", "reserved names are rejected");
  ok((await anon.post("/api/auth/register/options", {handle: "bad name!"})).status === 400, "spaces and symbols are rejected");
  ok((await anon.post("/api/auth/register/options", {handle: "a--b"})).status === 400, "double dashes are rejected");

  section("Sign up (ES256)");
  const reg = await signUp(don, donKey, H.don.toUpperCase());
  ok(reg.status === 200 && reg.data.user.handle === H.don, "registers and lowercases the name", reg.data);
  ok(Array.isArray(reg.data.recoveryCodes) && reg.data.recoveryCodes.length === 10 && /^[0-9A-Z]{4}(-[0-9A-Z]{4}){3}$/.test(reg.data.recoveryCodes[0]), "returns ten recovery codes");
  ok(/__Host-dread=[A-Za-z0-9_-]{43}; Path=\/; Secure; HttpOnly; SameSite=Strict; Max-Age=2592000/.test(don.lastSetCookie), "session cookie is __Host-, Secure, HttpOnly, SameSite=Strict");
  const me = await don.get("/api/me");
  ok(me.data.user && me.data.user.handle === H.don && me.data.user.passkeys === 1 && me.data.user.recoveryLeft === 10, "/api/me shows the account", me.data);
  ok((await anon.post("/api/auth/register/options", {handle: H.don})).data.error === "handle_taken", "taken names are rejected");

  section("Registration checks");
  for (const [name, tweak] of [["wrong origin", {origin: "https://evil.example"}], ["wrong RP ID", {rpId: "evil.example"}], ["wrong challenge", {challenge: b64url(new Uint8Array(32))}],
    ["no user verification", {flags: 0x01 | 0x40}], ["wrong ceremony type", {type: "webauthn.get"}]]) {
    const r = await signUp(anon, new SoftAuthenticator(-7), "x" + uniq + name.length, tweak);
    ok(r.status === 400 && r.data.error === "passkey_rejected", "rejects " + name, r.data);
  }
  const o1 = await anon.post("/api/auth/register/options", {handle: "replay" + uniq});
  const c1 = await new SoftAuthenticator(-7).create(o1.data.options, ORIGIN);
  ok((await anon.post("/api/auth/register/verify", {flow: o1.data.flow, credential: c1})).status === 200, "a fresh challenge works once");
  ok((await anon.post("/api/auth/register/verify", {flow: o1.data.flow, credential: c1})).data.error === "expired", "the same challenge can't be replayed");
  await anon.post("/api/auth/logout");

  section("Sync");
  const t0 = iso(-60);
  let r = await don.post("/api/state", {since: 0, films: {
    "lake-mungo-2008": {t: t0, s: 9, r: "loved", seen: 1, f: {t: "Lake Mungo", y: 2008, tg: ["found-footage"], jw: "@evil.example/x", imdb: "javascript:alert(1)", jid: "tm42679"}},
    "tm1001": {t: t0, w: 1, f: {t: "Some Film", y: 2020}},
    "tm1002": {t: t0, x: 1},
    "BAD ID": {t: t0, s: 5},
    "tm1003": {t: "not a date", s: 5},
    "tm1004": {t: iso(86400 * 30), s: 4}
  }, cfg: {svc: {nf: 1, pv: 1, hbo: 1, hbos: 1, hulu: 1, "ev<il>": 1, off: 0}, cc: "US", free: 1, hide: {spiders: 1}, theme: "dark", share: 1, en: 0,
    plan: [["2026-10-31", "tm2001"], ["31/10/2026", "tm2001"], ["2026-11-01", "../etc"], "junk", ["2026-11-02", "lake-mungo-2008", "Lake Mungo", "extra"]], t: t0}});
  ok(r.status === 200 && r.data.rev >= 1, "push returns a revision", r.data);
  const films = r.data.films;
  ok(films["lake-mungo-2008"] && films["lake-mungo-2008"].s === 9 && films["lake-mungo-2008"].r === "loved", "rating stored with its tier");
  ok(films["lake-mungo-2008"].f && !films["lake-mungo-2008"].f.jw && !films["lake-mungo-2008"].f.imdb && films["lake-mungo-2008"].f.jid === "tm42679", "unsafe link fields in the film copy are dropped", films["lake-mungo-2008"].f);
  ok(films.tm1001 && films.tm1001.w === 1 && films.tm1002 && films.tm1002.x === 1, "want and pass stored");
  ok(!films["BAD ID"] && !films.tm1003, "bad ids and timestamps are dropped");
  ok(films.tm1004 && Date.parse(films.tm1004.t) <= Date.now() + 5000, "future timestamps are pulled back to now");
  ok(r.data.cfg && r.data.cfg.svc.nf === 1 && r.data.cfg.svc.hbo === 1 && r.data.cfg.svc.hbos === 1 && r.data.cfg.svc.hulu === 1 && Object.keys(r.data.cfg.svc).length === 5 && r.data.cfg.cc === "US" && r.data.cfg.hide.spiders === 1 && r.data.cfg.theme === "dark", "settings stored and cleaned, with services and a country from anywhere", r.data.cfg);
  ok(JSON.stringify(r.data.cfg.plan) === JSON.stringify([["2026-10-31", "tm2001"], ["2026-11-02", "lake-mungo-2008", "Lake Mungo"]]), "planned nights sync, with anything malformed dropped", r.data.cfg.plan);
  const rev1 = r.data.rev;
  r = await don.post("/api/state", {since: rev1, films: {"lake-mungo-2008": {t: iso(-3600), s: 2}}});
  ok(!r.data.films["lake-mungo-2008"], "an older change loses (last writer wins)");
  r = await don.get("/api/state?since=0");
  ok(r.data.films["lake-mungo-2008"].s === 9, "the newer rating stands");
  r = await donPhone.get("/api/state?since=0");
  ok(r.status === 401, "another device without a session can't read it");
  r = await don.post("/api/state", {since: rev1, films: {"tm1001": {t: iso(), s: 7, seen: 1}}});
  ok(r.data.films.tm1001 && r.data.films.tm1001.s === 7 && !r.data.films.tm1001.w, "rating a wanted film clears want", r.data.films.tm1001);
  ok(Object.keys(r.data.films).length === 1, "only changes since the given revision come back", Object.keys(r.data.films));

  section("Same-origin and input checks");
  ok((await don.post("/api/state", {since: 0}, {headers: {Origin: null}})).status === 403, "no Origin header is refused");
  ok((await don.post("/api/state", {since: 0}, {headers: {Origin: "https://evil.example"}})).status === 403, "a foreign Origin is refused");
  ok((await don.post("/api/state", "since=0", {headers: {"Content-Type": "application/x-www-form-urlencoded"}})).status === 415, "form posts are refused");
  ok((await don.post("/api/state", "{not json", {headers: {"Content-Type": "application/json"}})).status === 400, "broken JSON is refused");
  ok((await don.req("PUT", "/api/state", {})).status === 405, "wrong method is 405");
  ok((await don.get("/api/nope")).status === 404, "unknown endpoint is 404");
  const hdr = await don.get("/api/me");
  ok(hdr.headers.get("cache-control") === "no-store" && hdr.headers.get("x-content-type-options") === "nosniff" && /frame-ancestors 'none'/.test(hdr.headers.get("content-security-policy") || ""), "API responses carry no-store and security headers");

  section("Sign out, sign in");
  await don.post("/api/auth/logout");
  ok((await don.get("/api/me")).data.user === null, "signed out");
  r = await signIn(donPhone, donKey);
  ok(r.status === 200 && r.data.user.handle === H.don, "passkey sign-in on a second device (discoverable)", r.data);
  ok((await donPhone.get("/api/state?since=0")).data.films["lake-mungo-2008"].s === 9, "second device sees the list");
  for (const [name, tweak] of [["a corrupted signature", {corruptSig: true}], ["tampered authenticator data", {corruptAuthData: true}], ["another site's origin", {origin: "https://evil.example"}], ["no user verification", {flags: 0x01}]]) {
    r = await signIn(anon, donKey, tweak);
    ok(r.status === 400, "rejects " + name, r.data);
  }
  const lo = await anon.post("/api/auth/login/options", {});
  const la = await donKey.get(lo.data.options, ORIGIN);
  ok((await anon.post("/api/auth/login/verify", {flow: lo.data.flow, credential: la})).status === 200, "assertion works once");
  ok((await anon.post("/api/auth/login/verify", {flow: lo.data.flow, credential: la})).data.error === "expired", "and can't be replayed");
  await anon.post("/api/auth/logout");

  section("Signature counters");
  const ctrKey = new SoftAuthenticator(-7), ctrDev = new Device("ctr");
  const lo2 = await ctrDev.post("/api/auth/register/options", {handle: "ctr" + uniq});
  const cc = await ctrKey.create(lo2.data.options, ORIGIN, {useCounter: true});
  await ctrDev.post("/api/auth/register/verify", {flow: lo2.data.flow, credential: cc});
  ok((await signIn(ctrDev, ctrKey)).status === 200, "counter 1 accepted");
  ok((await signIn(ctrDev, ctrKey)).status === 200, "counter 2 accepted");
  ok((await signIn(ctrDev, ctrKey, {keepCounter: true})).status === 400, "a repeated counter is refused (possible clone)");

  section("Other key types");
  r = await signUp(pho, phoKey, H.pho);
  ok(r.status === 200, "Ed25519 passkey registers", r.data);
  await pho.post("/api/auth/logout");
  ok((await signIn(pho, phoKey)).status === 200, "Ed25519 passkey signs in");
  const rsaDev = new Device("rsa");
  ok((await signUp(rsaDev, rsaKey, H.rsa)).status === 200, "RSA passkey registers");
  await rsaDev.post("/api/auth/logout");
  ok((await signIn(rsaDev, rsaKey)).status === 200, "RSA passkey signs in");

  section("Recovery codes");
  const codes = reg.data.recoveryCodes;
  const rec = new Device("recovery");
  ok((await rec.post("/api/auth/recover", {handle: H.don, code: "AAAA-BBBB-CCCC-DDDD"})).data.error === "bad_code", "a wrong code fails");
  r = await rec.post("/api/auth/recover", {handle: H.don, code: codes[0].toLowerCase().replace(/-/g, " ")});
  ok(r.status === 200 && r.data.recoveryLeft === 9, "a code works, whatever the case or spacing", r.data);
  ok((await rec.get("/api/me")).data.session.method === "recovery", "session is marked as a recovery sign-in");
  ok((await new Device("x").post("/api/auth/recover", {handle: H.don, code: codes[0]})).data.error === "bad_code", "a used code doesn't work again");
  ok((await new Device("x").post("/api/auth/recover", {handle: H.pho, code: codes[1]})).data.error === "bad_code", "codes only work for their own account");
  r = await rec.post("/api/me/passkeys/options", {});
  ok(r.status === 200, "a fresh recovery session can add a passkey");
  const newKey = new SoftAuthenticator(-7);
  const nk = await newKey.create(r.data.options, ORIGIN);
  r = await rec.post("/api/me/passkeys/verify", {flow: r.data.flow, credential: nk, name: "New phone"});
  ok(r.status === 200, "new passkey added", r.data);
  r = await rec.get("/api/me/passkeys");
  ok(r.data.passkeys.length === 2 && r.data.passkeys.some(p => p.name === "New phone"), "both passkeys listed", r.data);

  section("Fresh sign-in needed for sensitive changes");
  if (process.env.WR) {
    sql(`UPDATE sessions SET authed_at = 0`);
    ok((await donPhone.post("/api/me/recovery", {})).data.error === "reauth", "new recovery codes need a recent sign-in");
    ok((await donPhone.post("/api/me/link", {})).data.error === "reauth", "linking a device needs a recent sign-in");
    ok((await donPhone.del("/api/me")).data.error === "reauth", "deleting the account needs a recent sign-in");
    r = await reauth(donPhone, donKey);
    ok(r.status === 200, "confirming with a passkey", r.data);
    r = await donPhone.post("/api/me/recovery", {});
    ok(r.status === 200 && r.data.recoveryCodes.length === 10, "then new recovery codes are issued");
    ok((await new Device("x").post("/api/auth/recover", {handle: H.don, code: codes[2]})).data.error === "bad_code", "and the old ones stop working");
  } else console.log("  (skipped: set WR, D1STATE and REPO to run database-backed checks)");

  section("Link a device");
  if (!(await donPhone.get("/api/me")).data.session.fresh) await reauth(donPhone, donKey);
  r = await donPhone.post("/api/me/link", {});
  ok(r.status === 200 && /^[0-9A-Z]{4}-[0-9A-Z]{4}$/.test(r.data.code), "a link code is issued", r.data);
  const tv = new Device("tv");
  ok((await tv.post("/api/auth/link", {code: "0000-0000"})).status === 400, "a wrong link code fails");
  r = await tv.post("/api/auth/link", {code: r.data.code.toLowerCase()});
  ok(r.status === 200 && r.data.user.handle === H.don, "the right code signs the new device in", r.data);
  ok((await tv.get("/api/me")).data.session.method === "link", "marked as a linked sign-in");

  section("Sessions");
  r = await donPhone.get("/api/me/sessions");
  ok(r.status === 200 && r.data.sessions.some(s => s.current) && r.data.sessions.every(s => s.device), "sessions listed with device labels", r.data.sessions);
  const other = r.data.sessions.find(s => !s.current && s.method === "link");
  ok(other && (await donPhone.del("/api/me/sessions/" + other.id)).status === 200, "sign out one session");
  ok((await tv.get("/api/me")).data.user === null, "that device is signed out");

  section("Public profile");
  ok((await anon.get("/api/u/" + H.don)).status === 404, "private by default");
  r = await donPhone.patch("/api/me", {public: true});
  ok(r.data.public === true, "switched on");
  r = await anon.get("/api/u/" + H.don);
  ok(r.status === 200 && r.data.films["lake-mungo-2008"][0] === 9, "shows ratings", r.data);
  ok(!r.data.films.tm1002, "never shows passes");
  ok(!JSON.stringify(r.data).includes(t0.slice(0, 16)), "never shows dates");
  r = await donPhone.patch("/api/me", {handle: H.pho});
  ok(r.status === 409, "can't take someone else's name");

  section("Hints (opt-in, anonymous)");
  r = await anon.get("/api/hints");
  ok(r.status === 200 && r.data.loved.includes("lake-mungo-2008") && !JSON.stringify(r.data).includes(H.don), "shared taste appears without names", r.data);
  ok(r.data.pass.includes("tm1002"), "passes help too");

  section("Shared lists");
  r = await donPhone.post("/api/lists", {name: "Horror night"});
  ok(r.status === 200 && r.data.invite, "list created with an invite", r.data);
  const L = r.data;
  ok((await pho.get("/api/lists/" + L.id)).status === 404, "outsiders can't see it");
  ok((await pho.post("/api/lists/join", {list: L.id, invite: "x".repeat(22)})).data.error === "bad_invite", "a wrong invite fails");
  r = await pho.post("/api/lists/join", {list: L.id, invite: L.invite});
  ok(r.status === 200 && r.data.name === "Horror night", "joins with the invite", r.data);
  await pho.post("/api/state", {since: 0, films: {"tm2001": {t: iso(), s: 8, seen: 1, f: {t: "Film B", y: 2019}}}, cfg: {svc: {}, hide: {snakes: 1}, t: iso()}});
  ok((await pho.put(`/api/lists/${L.id}/items/tm3001`, {f: {t: "Film C", y: 2021, jw: "/uk/movie/film-c"}})).status === 200, "member adds a film");
  r = await donPhone.get("/api/lists/" + L.id);
  ok(r.data.members.length === 2 && r.data.items.length === 1 && r.data.items[0].addedBy === H.pho, "both members and the film are visible", r.data);
  const phoM = r.data.members.find(m => m.handle === H.pho);
  ok(phoM.films.tm2001 && phoM.films.tm2001[0] === 8 && phoM.hide.snakes === 1, "members' ratings and hidden flags come back for ranking", phoM);
  ok((await donPhone.patch(`/api/lists/${L.id}/items/tm3001`, {watched: true})).status === 200, "mark watched together");
  ok((await pho.patch("/api/lists/" + L.id, {name: "Mine now"})).data.error === "owner_only", "only the owner renames");
  r = await donPhone.post(`/api/lists/${L.id}/invite`, {});
  ok(r.data.invite && r.data.invite !== L.invite, "owner rotates the invite");
  ok((await new Device("late").post("/api/lists/join", {list: L.id, invite: L.invite})).status === 401, "joining needs an account");
  r = await pho.get("/api/lists");
  ok(r.data.lists.length === 1 && r.data.lists[0].members.length === 2, "lists overview");
  ok((await donPhone.del(`/api/lists/${L.id}/members/me`)).status === 200, "owner leaves");
  r = await pho.get("/api/lists/" + L.id);
  ok(r.data.list.owner === true, "ownership passes to the other member");
  ok((await pho.del(`/api/lists/${L.id}`)).status === 200, "new owner deletes the list");

  section("The diary");
  {
    const don = donPhone;
    const T = iso(-30), day = iso().slice(0, 10);
    let r = await don.post("/api/state", {since: 0, films: {
      "tm3001": {t: T, s: 9, seen: 1, f: {t: "Diary Film", y: 2020, rn: 95}, d: [day, "2026-01-02", "2026-01-02", "not a day", "2026-02-31", "3026-01-01"], n: "  With Phoebe. <b>Loved</b> it.  "},
      "tm3002": {t: T, w: 1, f: {t: "Only Wanted", y: 2020}, d: [day], n: "no"}}});
    let e = r.data.films.tm3001;
    ok(e && JSON.stringify(e.d) === JSON.stringify([day, "2026-01-02"]) && e.n === "With Phoebe. <b>Loved</b> it.", "dates are checked and sorted, newest first, and a note is kept", e);
    ok(!r.data.films.tm3002.d && !r.data.films.tm3002.n, "a film you haven't seen has no diary");
    r = await don.post("/api/state", {since: 0, films: {"tm3001": {t: iso(-20), s: 8, seen: 1}}});
    ok(r.data.films.tm3001.s === 8 && r.data.films.tm3001.d.length === 2 && r.data.films.tm3001.n, "an older app changing the score leaves the diary alone", r.data.films.tm3001);
    r = await don.post("/api/state", {since: 0, films: {"tm3001": {t: iso(-10), s: 8, seen: 1, d: [day], n: ""}}});
    ok(r.data.films.tm3001.d.length === 1 && !r.data.films.tm3001.n, "clearing a note and a date clears them", r.data.films.tm3001);
    await don.patch("/api/me", {public: false});
    const pub = await anon.get("/api/u/" + H.don);
    await don.patch("/api/me", {public: true});
    const seen = await anon.get("/api/u/" + H.don);
    ok(pub.status === 404 && seen.status === 200 && seen.data.films.tm3001 && !JSON.stringify(seen.data).includes(day), "a public page never shows dates or notes");
    ok((await don.get("/api/me/export")).data.films.tm3001.d.length === 1, "the diary is in your download");
    r = await don.post("/api/state", {since: 0, films: {"tm3001": {t: iso(-5)}}});
    ok(!r.data.films.tm3001.d, "clearing the film clears its diary");
    r = await don.post("/api/state", {since: 0, films: {"tm3001": {t: iso(-4), s: 8, seen: 1, d: [day]}, "tm3003": {t: iso(-4), s: 7, seen: 1, d: ["2025-03-03"], f: {t: "Last Year", y: 2020}}}});
    const st = await anon.get("/api/standings");
    ok(st.data.year === new Date().getUTCFullYear() && (st.data.people.find(p => p.handle === H.don) || {}).n === 1 && !st.data.people.some(p => p.handle === H.pho), "standings count this year's diary, for public pages only", st.data);
  }

  section("Your own lists");
  {
    const don = donPhone;
    const id = "Ab_-12345678", film = {t: "Lake Mungo", y: 2008, dir: ["Joel Anderson"], g: "L", rn: 87, jid: "tm42679", px: 1, d: "synopsis", jw: "/uk/movie/x"};
    const body = {name: "Best <endings>", note: "In order.", ranked: true, public: false, t: iso(), films: [{id: "lake-mungo-2008", f: film}, {id: "lake-mungo-2008", f: film}, {id: "../x", f: film}, {id: "tm1", f: {}}]};
    ok((await anon.put("/api/mylists/" + id, body)).status === 401, "lists need an account");
    ok((await don.put("/api/mylists/short", body)).status === 404, "with a proper id");
    let r = await don.put("/api/mylists/" + id, body);
    ok(r.status === 200, "a list can be saved", r.data);
    r = await don.get("/api/mylists");
    ok(r.data.lists.length === 1 && r.data.lists[0].films.length === 1 && !r.data.lists[0].films[0].f.d && !r.data.lists[0].films[0].f.jw, "with each film once, and only what a list needs", r.data);
    ok((await anon.get("/api/l/" + id)).status === 404 && (await fetch(BASE + "/l/" + id)).status === 404, "private until you say so");
    ok((await pho.put("/api/mylists/" + id, body)).status === 404, "nobody else can write to it");
    await don.put("/api/mylists/" + id, Object.assign({}, body, {public: true}));
    r = await anon.get("/api/l/" + id);
    ok(r.status === 200 && r.data.by === H.don && r.data.films.length === 1, "then anyone with the link can read it", r.data);
    const page = await fetch(BASE + "/l/" + id), html = await page.text();
    ok(page.status === 200 && html.includes("Best &lt;endings&gt;, by @" + H.don) && !html.includes("<endings>") && /noindex/.test(html) && html.includes('href="/film/lake-mungo-2008"') && /default-src 'none'/.test(page.headers.get("content-security-policy")), "on a page of its own, safely");
    ok((await anon.get("/api/u/" + H.don)).data.lists.length === 1, "and it shows on their public page");
    ok((await don.put("/api/mylists/" + id, Object.assign({}, body, {public: true, name: "k" + "ikes"}))).status === 400, "a public list can't have a slur for a name");
    ok((await don.put("/api/mylists/" + id, Object.assign({}, body, {public: true, name: "Nazi zombies and Scunthorpe"}))).status === 200, "but horror is allowed to be horror");
    ok((await don.get("/api/me/export")).data.lists.length === 1, "lists are in your download");
    ok((await don.del("/api/mylists/" + id)).status === 200 && (await anon.get("/api/l/" + id)).status === 404, "deleting it takes the page down");
  }

  section("Voting, blocking and reporting");
  {
    const don = donPhone;
    const l = (await don.post("/api/lists", {name: "Votes"})).data;
    await pho.post("/api/lists/join", {list: l.id, invite: l.invite});
    const at = `/api/lists/${l.id}/items/lake-mungo-2008`;
    ok((await don.put(at + "/vote", {on: true})).status === 404, "you can only vote for what's on the list");
    await don.put(at, {f: {t: "Lake Mungo", y: 2008}});
    await don.put(at + "/vote", {on: true}); await don.put(at + "/vote", {on: true});
    let r = await pho.put(at + "/vote", {on: true});
    ok(r.data.votes.length === 2 && r.data.votes.includes(H.don) && r.data.votes.includes(H.pho), "one vote each", r.data);
    ok((await anon.put(at + "/vote", {on: true})).status === 401, "members only");
    r = await pho.put(at + "/vote", {on: false});
    ok(r.data.votes.length === 1, "and you can take it back");
    r = await pho.get("/api/lists/" + l.id);
    ok(r.data.items[0].votes[0] === H.don && r.data.members.find(m => m.handle === H.don).year === 1, "everyone on the list sees the votes and the year's tally", r.data.items);
    await don.patch(at, {watched: true});
    ok((await don.get("/api/lists/" + l.id)).data.items[0].votes.length === 0, "watching it clears its votes");

    ok((await pho.put("/api/blocks/" + H.pho)).status === 400 && (await pho.put("/api/blocks/nobody-here")).status === 404, "you can't block yourself, or nobody");
    await don.put("/api/blocks/" + H.pho);
    ok((await pho.get("/api/lists/" + l.id)).status === 404, "blocking someone takes them off your shared lists");
    ok((await pho.get("/api/u/" + H.don)).status === 404 && (await anon.get("/api/u/" + H.don)).status === 200, "and hides your page from them, not from everyone");
    ok((await pho.post("/api/lists/join", {list: l.id, invite: l.invite})).status === 400, "they can't come back with the old link");
    ok((await don.get("/api/blocks")).data.blocked[0] === H.pho, "you can see who you've blocked");
    await don.del("/api/blocks/" + H.pho);
    ok((await pho.get("/api/u/" + H.don)).status === 200, "and unblock them");

    ok((await anon.post("/api/report", {kind: "profile", target: H.don, reason: "nonsense"})).status === 400, "a report needs a reason");
    ok((await anon.post("/api/report", {kind: "profile", target: H.pho, reason: "spam"})).status === 404, "a private page can't be reported");
    ok((await anon.post("/api/report", {kind: "profile", target: H.don, reason: "spam"})).status === 200, "anyone can report a public page");
    ok((await don.post("/api/report", {kind: "profile", target: H.don, reason: "spam"})).status === 400, "but not their own");
    await pho.post("/api/report", {kind: "profile", target: H.don, reason: "hate"});
    ok((await anon.get("/api/u/" + H.don)).status === 200, "one or two reports don't take it down");
    ok((await don.get("/api/mod/reports")).status === 404 && (await don.post("/api/mod/reports", {kind: "profile", target: "x", action: "keep"})).status === 404, "ordinary people can't see reports");
    if (sql(`UPDATE users SET mod = 1 WHERE handle = '${H.pho}'`)) {
      const me = (await pho.get("/api/me")).data.user, mod = await pho.get("/api/mod/reports"), rep = mod.data.reports.find(x => x.handle === H.don);
      ok(me.mod === true && rep && rep.n === 2 && rep.reasons.includes("hate"), "a moderator can", mod.data);
      await pho.post("/api/mod/reports", {kind: "profile", target: rep.target, action: "remove"});
      ok((await anon.get("/api/u/" + H.don)).status === 404 && (await don.get("/api/me")).data.user.hidden === true && !(await anon.get("/api/standings")).data.people.some(p => p.handle === H.don), "taking a page down hides it everywhere, and tells its owner");
      ok(!(await pho.get("/api/mod/reports")).data.reports.length, "and settles the report");
      for (const n of [1, 2, 3]) sql(`INSERT INTO reports (kind, target, reporter, signed_in, reason, at) VALUES ('profile', '${rep.target}', 'r${n}', 1, 'spam', 1)`);
      await pho.post("/api/mod/reports", {kind: "profile", target: rep.target, action: "keep"});
      ok((await anon.get("/api/u/" + H.don)).status === 200, "or a moderator can put it back");
      for (const n of [4, 5]) sql(`INSERT INTO reports (kind, target, reporter, signed_in, reason, at) VALUES ('profile', '${rep.target}', 'r${n}', 1, 'spam', 1)`);
      await pho.post("/api/report", {kind: "profile", target: H.don, reason: "spam"});
      ok((await anon.get("/api/u/" + H.don)).status === 404, "three different people hides it until someone looks");
      await pho.post("/api/mod/reports", {kind: "profile", target: rep.target, action: "keep"});
      sql(`UPDATE users SET mod = 0 WHERE handle = '${H.pho}'`);
    } else console.log("  (set WR, D1STATE and REPO to test moderating)");
    await don.patch("/api/me", {public: false});
    await don.del("/api/lists/" + l.id);
  }

  section("Alerts");
  {
    const don = donPhone, PUSH = "http://localhost:8790/push/";
    const ua = await crypto.subtle.generateKey({name: "ECDH", namedCurve: "P-256"}, true, ["deriveBits"]), secret = crypto.getRandomValues(new Uint8Array(16));
    const raw = new Uint8Array(await crypto.subtle.exportKey("raw", ua.publicKey)), p256dh = b64url(raw), auth = b64url(secret);
    const hk = async (salt, ikm, info, n) => new Uint8Array(await crypto.subtle.deriveBits({name: "HKDF", hash: "SHA-256", salt, info}, await crypto.subtle.importKey("raw", ikm, "HKDF", false, ["deriveBits"]), n * 8));
    // What a browser does with a push message: RFC 8291, from the other end.
    const open = async b64 => {
      const m = new Uint8Array(Buffer.from(b64, "base64")), salt = m.slice(0, 16), n = m[20], from = m.slice(21, 21 + n), body = m.slice(21 + n), T = s => new TextEncoder().encode(s);
      const shared = new Uint8Array(await crypto.subtle.deriveBits({name: "ECDH", public: await crypto.subtle.importKey("raw", from, {name: "ECDH", namedCurve: "P-256"}, false, [])}, ua.privateKey, 256));
      const ikm = await hk(secret, shared, Buffer.concat([T("WebPush: info\0"), raw, from]), 32);
      const key = await crypto.subtle.importKey("raw", await hk(salt, ikm, T("Content-Encoding: aes128gcm\0"), 16), "AES-GCM", false, ["decrypt"]);
      const text = new Uint8Array(await crypto.subtle.decrypt({name: "AES-GCM", iv: await hk(salt, ikm, T("Content-Encoding: nonce\0"), 12)}, key, body));
      return JSON.parse(new TextDecoder().decode(text.slice(0, text.lastIndexOf(2))));
    };
    const got = async id => (await fetch(PUSH + id)).json();
    const hourNow = new Date().getUTCHours(), off = (17 - hourNow + 36) % 24 - 12, tz = off === 0 ? "Etc/GMT" : `Etc/GMT${off > 0 ? "-" : "+"}${Math.abs(off)}`;
    ok((await anon.get("/api/alerts")).status === 401, "alerts need an account");
    let r = await don.get("/api/alerts");
    ok(r.data.key.length === 87 && !r.data.devices.length && r.data.on.leaving === 1, "there's a key to sign them with, and nothing on yet", r.data);
    for (const endpoint of ["https://evil.example/x", "http://169.254.169.254/latest", "https://fcm.googleapis.com.evil.example/x", "https://fcm.googleapis.com:8443/x", "javascript:1"])
      ok((await don.post("/api/alerts/device", {endpoint, p256dh, auth, tz, cc: "GB"})).status === 400, "only real push services: not " + endpoint);
    ok((await don.post("/api/alerts/device", {endpoint: PUSH + "a1", p256dh: "abcd", auth, tz, cc: "GB"})).status === 400, "with proper keys");
    ok((await don.post("/api/alerts/device", {endpoint: PUSH + "a1", p256dh, auth, tz, cc: "GB"})).status === 200, "a device can switch them on");
    await don.post("/api/alerts/device", {endpoint: PUSH + "gone", p256dh, auth, tz, cc: "GB"});
    ok((await don.get("/api/alerts")).data.devices.length === 2, "and another");
    ok((await don.post("/api/alerts/try", {})).status === 200, "one can be sent straight away");
    let m = await got("a1");
    const msg = m.length === 1 && await open(m[0].body);
    ok(msg && msg.title === "Alerts are on" && msg.url === "/#want" && m[0].headers["content-encoding"] === "aes128gcm", "which the browser can decrypt", msg);
    const [, jwt, k] = /^vapid t=([^,]+), k=(.+)$/.exec(m[0].headers.authorization) || [], [h, c, sig] = (jwt || "").split(".");
    const vk = await crypto.subtle.importKey("raw", Buffer.from(k, "base64url"), {name: "ECDSA", namedCurve: "P-256"}, false, ["verify"]), claims = JSON.parse(Buffer.from(c, "base64url"));
    ok(k === r.data.key && claims.aud === "http://localhost:8790" && claims.exp > Date.now() / 1000 && await crypto.subtle.verify({name: "ECDSA", hash: "SHA-256"}, vk, Buffer.from(sig, "base64url"), new TextEncoder().encode(h + "." + c)), "signed by us, for that push service");
    ok((await don.get("/api/alerts")).data.devices.length === 1, "a browser that has gone is forgotten");
    if (process.env.REPO) {
      const day = n => { const d = new Date(Date.now() + off * 36e5 + n * 864e5); return d.toISOString().slice(0, 10); };
      mkdirSync(process.env.REPO + "/docs/alerts", {recursive: true});
      writeFileSync(process.env.REPO + "/docs/alerts/GB.json", JSON.stringify({names: {}, leave: {tm9001: [["nf", day(2)]], tm9002: [["nf", day(2)], ["*", ["pv"]]], tm9003: [["sh", day(2)]]}, new: {tm9004: ["pv", day(-1)]}}));
      const want = (t, id) => ({[id]: {t: iso(-5), w: 1, f: {t, y: 2020}}});
      await don.post("/api/state", {since: 0, films: Object.assign({}, want("Going Soon", "tm9001"), want("Staying Put", "tm9002"), want("Not My Service", "tm9003"), want("Just Landed", "tm9004")),
        cfg: {svc: {nf: 1, pv: 1}, cc: "GB", plan: [[day(0), "tm9005", "Planned Film"]], t: iso()}});
      await new Promise(ok => setTimeout(ok, 1500));
      const tick = () => fetch(BASE + "/__scheduled?cron=7+*+*+*+*").then(x => x.text());
      await tick(); await new Promise(ok => setTimeout(ok, 800));
      m = await got("a1");
      const tea = m.length === 2 && await open(m[1].body);
      ok(tea && tea.title === "Tonight: Planned Film" && /Going Soon leaves Netflix on \w+day/.test(tea.body) && /Just Landed is on Prime Video/.test(tea.body) && !/Staying Put|Not My Service/.test(tea.body), "at teatime: tonight's film, what's leaving and what's arrived, on your own services only", tea);
      await tick(); await new Promise(ok => setTimeout(ok, 600));
      ok((await got("a1")).length === 2, "and never twice in a day");
      sql(`UPDATE users SET alerts = json_remove(alerts, '$.told.day') WHERE handle = '${H.don}'`);
      await tick(); await new Promise(ok => setTimeout(ok, 600));
      ok((await got("a1")).length === 2, "nor the same news the next day");
      await don.post("/api/alerts/device", {endpoint: PUSH + "a2", p256dh, auth, tz: off === 5 ? "Etc/GMT+3" : "Etc/GMT-5", cc: "GB"});
      sql(`UPDATE users SET alerts = NULL WHERE handle = '${H.don}'`);
      await don.put("/api/alerts", {leaving: 0, arriving: 1, tonight: 0});
      await tick(); await new Promise(ok => setTimeout(ok, 600));
      m = await got("a1");
      const last = await open(m[m.length - 1].body);
      ok(m.length === 3 && last.title === "Just Landed is on Prime Video" && last.url === "/#film=tm9004", "only the kinds you asked for", last);
      ok(!(await got("a2")).length, "and only where it's teatime");
    }
    ok((await don.del("/api/alerts/device")).status === 200, "switching off nothing is fine");
    await don.req("DELETE", "/api/alerts/device", {endpoint: PUSH + "a1"});
    ok(!(await don.get("/api/alerts")).data.devices.some(d => d.endpoint.endsWith("a1")), "a device can switch them off");
  }

  section("Rate limits");
  let limited = false;
  for (let i = 0; i < 12 && !limited; i++) limited = (await new Device("brute").post("/api/auth/recover", {handle: H.pho, code: "AAAABBBBCCCCDDDD"})).status === 429;
  ok(limited, "recovery attempts are rate limited");
  const rl = await new Device("brute").post("/api/auth/recover", {handle: H.pho, code: "AAAABBBBCCCCDDDD"});
  ok(rl.status === 429 && Number(rl.headers.get("retry-after")) > 0, "429 carries Retry-After");

  section("Export and delete");
  r = await donPhone.get("/api/me/export");
  ok(r.status === 200 && r.data.account.handle === H.don && r.data.films["lake-mungo-2008"] && r.data.passkeys.length === 2, "export has the account, films and passkeys");
  if (!(await donPhone.get("/api/me")).data.session.fresh) await reauth(donPhone, donKey);
  r = await donPhone.del("/api/me");
  ok(r.status === 200 && /Max-Age=0/.test(donPhone.lastSetCookie || ""), "account deleted and cookie cleared", r.data);
  ok((await signIn(new Device("ghost"), donKey)).data.error === "unknown_passkey", "its passkeys no longer work");
  ok((await anon.get("/api/u/" + H.don)).status === 404, "its profile is gone");
  if (process.env.WR) {
    const out = JSON.parse(sql(`SELECT (SELECT COUNT(*) FROM entries e WHERE NOT EXISTS (SELECT 1 FROM users u WHERE u.id = e.user_id)) AS orphans, (SELECT COUNT(*) FROM sessions s WHERE NOT EXISTS (SELECT 1 FROM users u WHERE u.id = s.user_id)) AS s2`));
    ok(out[0].results[0].orphans === 0 && out[0].results[0].s2 === 0, "no orphaned rows left behind", out[0].results);
  }

  section("The page's scripts");
  {
    // They share one scope, so a name used twice stops the second script from running at all.
    const page = await (await fetch(BASE + "/")).text(), files = [...page.matchAll(/<script src="(\/[a-z]+\.js)"/g)].map(m => m[1]), seen = new Map(), twice = [];
    for (const f of files) for (const m of (await (await fetch(BASE + f)).text()).matchAll(/^(?:async )?(?:function\*? |const |let |var |class )([A-Za-z_$][\w$]*)/gm)) {
      if (seen.has(m[1])) twice.push(m[1] + " in " + seen.get(m[1]) + " and " + f); else seen.set(m[1], f);
    }
    ok(files.length >= 12 && !twice.length, "no two use the same name", twice);
    const sw = await (await fetch(BASE + "/sw.js")).text();
    ok(files.every(f => sw.includes(`"${f}"`)), "and the offline copy has them all", files.filter(f => !sw.includes(`"${f}"`)));
  }

  section("Well-known files and headers");
  {
    const g = await fetch(BASE + "/googlefa7b9c8ca7dbe7bc.html", {redirect: "manual"});
    ok(g.status === 200 && await g.text() === "google-site-verification: googlefa7b9c8ca7dbe7bc.html", "Google can check the site is ours");
  }
  const sec = await fetch(BASE + "/.well-known/security.txt");
  ok(sec.status === 200 && /^Contact: /m.test(await sec.text()), "security.txt is served");
  const rob = await fetch(BASE + "/robots.txt");
  ok(rob.status === 200 && /Disallow: \/api\//.test(await rob.text()), "robots.txt keeps crawlers off the API and profiles");
  const h2 = (await anon.get("/api/health")).headers;
  ok(h2.get("cross-origin-embedder-policy") === "require-corp" && h2.get("strict-transport-security") && h2.get("x-permitted-cross-domain-policies") === "none", "isolation headers present");

  section("Session cap");
  if (process.env.WR) {
    const capKey = new SoftAuthenticator(-7), capDev = new Device("cap");
    await signUp(capDev, capKey, "cap" + uniq);
    // Sign-ins share the test's one IP with the rate limiter, so start from a clean slate for it.
    sql(`DELETE FROM rl`);
    let made = 1;
    for (let i = 0; i < 32; i++) if ((await signIn(new Device("cap" + i), capKey)).status === 200) made++;
    const n = JSON.parse(sql(`SELECT COUNT(*) AS n FROM sessions s JOIN users u ON u.id = s.user_id WHERE u.handle = 'cap${uniq}'`))[0].results[0].n;
    ok(made > 30 && n === 30, "at most 30 signed-in browsers per account", {made, n});
  }

  section("Film search (TMDB, against tests/tmdb-mock.mjs)");
  const fs = await anon.get("/api/find/status");
  if (!fs.data.on) console.log("  - skipped: start wrangler dev with the TMDB_* vars from tests/tmdb-mock.mjs to run these");
  else {
    let r2 = await anon.get("/api/find?q=star");
    ok(r2.status === 200 && r2.data.results.length === 1 && r2.data.results[0].tm === 501 && r2.data.results[0].h === 1 && r2.data.results[0].y === 2018, "search finds a film and says it's horror", r2.data);
    ok((await anon.get("/api/find?q=s")).status === 400, "one-letter searches are refused");
    r2 = await anon.get("/api/find/501");
    const film = r2.data.film;
    ok(r2.status === 200 && film.id === "tmdb-501" && film.dir[0] === "A.T. White" && film.imdb === "tt5700182" && film.ce === "15" && film.rn === 99, "details come back in the pool's shape", film);
    ok(JSON.stringify(film.o) === JSON.stringify([["ch:Arrow Video", "", null], ["sh", "", null], ["tubi", "", null]]), "UK services map to our keys, with no links", film.o);
    ok(film.ta.includes("grief") && film.ta.includes("creature"), "tags come from the synopsis and keywords", film.ta);
    r2 = await anon.get("/api/find/777");
    ok(r2.data.film.lg === "es" && r2.data.film.g === "H" && r2.data.film.ot === "Cinta de Medianoche", "language, original title and a gore estimate", r2.data.film);
    r2 = await anon.get("/api/find/910");
    ok(JSON.stringify(r2.data.film.o) === JSON.stringify([["hbos", "", null], ["nowc", "", null]]), "a film fresh from cinemas is HBO Max Standard, and NOW Cinema only", r2.data.film.o);
    r2 = await anon.get("/api/find/911");
    ok(JSON.stringify(r2.data.film.o) === JSON.stringify([["hbo", "", null], ["nowe", "", null]]), "an older film is in every HBO Max plan, and on NOW Entertainment", r2.data.film.o);
    ok((await anon.get("/api/find/abc")).status === 404 && (await anon.get("/api/find/999999")).status === 404, "unknown films are 404s");
    ok((await anon.post("/api/find/501", {}, {headers: {Origin: null}})).status === 403, "counting an add needs our Origin");
    ok((await anon.post("/api/find/501", {})).status === 200 && (await donPhone.post("/api/find/501", {})).status === 200 && (await anon.post("/api/find/888", {})).status === 200, "adds are counted, signed in or not");
    r2 = await anon.get("/api/added");
    const a501 = r2.data.films.find(f => f.tm === 501), a888 = r2.data.films.find(f => f.tm === 888);
    ok(a501 && a501.n === 2 && a501.h === 1 && a501.f.o.length === 3 && a888 && a888.h === 0, "the rebuild's feed lists added films with counts", r2.data);
    ok(!JSON.stringify(r2.data).includes(H.don) && !JSON.stringify(r2.data).includes(H.pho), "and never who added them");
    const img = await fetch(BASE + "/i/w154/abcdefStarfish.jpg");
    ok(img.status === 200 && img.headers.get("content-type") === "image/jpeg" && img.headers.get("cross-origin-resource-policy") === "same-origin" && /max-age=2592000/.test(img.headers.get("cache-control") || ""), "posters come through our own origin, cached", Object.fromEntries(img.headers));
    for (const at of ["/i/", "/api/img/"])
      ok((await fetch(BASE + at + "w9999/abcdefStarfish.jpg")).status === 404 && (await fetch(BASE + at + "w154/..%2F..%2Fsecret.jpg")).status === 404 && (await fetch(BASE + at + "w154/abcdef.gif")).status === 404, `only TMDB poster paths of a fixed shape, at ${at}`);
    ok((await fetch(BASE + "/api/img/w154/abcdefStarfish.jpg")).status === 200, "and the old address still works");
    // A film added from TMDB syncs with its TMDB id, poster and services; anything else in it is dropped.
    const T = new Date().toISOString();
    r2 = await pho.post("/api/state", {since: 0, films: {"tmdb-501": {t: T, w: 1, f: Object.assign({}, film, {o: [["sh", "https://evil.example/", "2030-01-01"], ["<script>", "", null], ["ch:Arrow Video", "", null]], tp: "/../x.jpg", h: 1, x: "junk"})}}});
    const synced = r2.data.films["tmdb-501"];
    ok(synced && synced.w === 1 && synced.f.tm === 501 && JSON.stringify(synced.f.o) === JSON.stringify([["sh", "", null], ["ch:Arrow Video", "", null]]) && !synced.f.tp && !("h" in synced.f) && !("x" in synced.f), "a TMDB snapshot syncs, cleaned", synced);
    r2 = await pho.post("/api/state", {since: 0, films: {"tmdb-910": {t: T, w: 1, f: {t: "The Vanishing Class", y: 2026, tm: 910, o: [["hbos", "", null], ["nowc", "", null]]}}}});
    ok(JSON.stringify(r2.data.films["tmdb-910"].f.o) === JSON.stringify([["hbos", "", null], ["nowc", "", null]]), "HBO Max Standard survives sync", r2.data.films["tmdb-910"]);
    r2 = await pho.post("/api/state", {since: 0, films: {"tm4040": {t: T, w: 1, f: {t: "Pool film", y: 2020, o: [["nf", "", null]], tp: "/abcdefgh.jpg"}}}});
    ok(r2.data.films.tm4040 && !r2.data.films.tm4040.f.o && !r2.data.films.tm4040.f.tp, "pool films' copies don't carry services or TMDB posters", r2.data.films.tm4040);
  }

  section("Public pages (built by pages.py)");
  const film = await fetch(BASE + "/film/lake-mungo-2008");
  if (film.status === 404) console.log("  - skipped: run python pages.py first");
  else {
    const t = await film.text();
    ok(film.status === 200 && t.includes("<h1>Lake Mungo") && t.includes('rel="canonical" href="https://dreadlist.co.uk/film/lake-mungo-2008"'), "a film has its own page");
    ok(/default-src 'none'/.test(film.headers.get("content-security-policy") || "") && !film.headers.get("etag"), "with the site's security headers", Object.fromEntries(film.headers));
    ok(!t.includes('name="robots"'), "a film we've written up can be found in search");
    if (fs.data.on) {
      ok(/<dt>Stream<\/dt><dd>Shudder, NOW Cinema<\/dd><dt>Free<\/dt><dd>Tubi<\/dd><dt>Rent or buy<\/dt><dd>Apple TV, Amazon<\/dd>/.test(t), "UK services come from TMDB", t.slice(t.indexOf('id="live"'), t.indexOf('id="live"') + 400));
      ok(t.includes("&lt;unravels&gt;") && !t.includes("<unravels>"), "TMDB text is escaped");
      ok(t.includes("JustWatch</a>") && t.includes("TMDB</a>") && t.includes("not endorsed or certified by TMDB"), "and both are credited");
    }
    const other = await (await fetch(BASE + "/film/tm123933")).text(), plain = (await (await fetch(BASE + "/data.json")).json()).films.find(f => !f.cur && !f.seed && f.jid && f.pop < 3);
    ok(other.includes("Jaws"), "discovered films have pages too");
    ok((await (await fetch(BASE + "/film/" + plain.id)).text()).includes('content="noindex, follow"'), "ones we haven't written up stay out of search", plain.id);
    const any = await fetch(BASE + "/film/tmdb-777"), anyT = await any.text();
    ok(any.status === 200 && anyT.includes("<title>Obscure Midnight Tape (2024): where to watch") && anyT.includes('content="noindex"') && anyT.includes('href="/#film=tmdb-777"') && anyT.includes("Netflix") && /og:image" content="[^"]+\/i\/w342\/zzzzzzMidnight\.jpg/.test(anyT) && /default-src 'none'/.test(any.headers.get("content-security-policy")), "any film TMDB knows can be shared as a page, out of search");
    ok((await fetch(BASE + "/film/tmdb-123456789")).status === 404 && (await fetch(BASE + "/film/tmdb-0x1")).status === 404, "but not one it doesn't");
    const gone = await fetch(BASE + "/film/not-a-film-1900");
    ok(gone.status === 404 && (await gone.text()).includes("Nothing down here"), "a film that has left gets a proper 404 page");
    ok((await fetch(BASE + "/film/%3Cscript%3E")).status === 404 && (await fetch(BASE + "/film/")).status === 404, "odd addresses are 404s");
    const list = await fetch(BASE + "/lists/folk-horror"), lt = await list.text();
    ok(list.status === 200 && (lt.match(/<li><span class="lp-n"/g) || []).length >= 10 && lt.includes('"@type": "ItemList"'), "lists are served");
    ok((await fetch(BASE + "/lists")).status === 200 && (await fetch(BASE + "/lists/nope", {headers: {Accept: "text/html"}})).status === 404, "with an index, and 404s for the rest");
    const map = await (await fetch(BASE + "/sitemap.xml")).text();
    ok(map.includes("/film/lake-mungo-2008<") && map.includes("/lists/folk-horror<") && !map.includes("/film/" + plain.id + "<"), "the sitemap has the written-up pages only");
  }
  const robots = await (await fetch(BASE + "/robots.txt")).text();
  ok(/Sitemap: https:\/\/dreadlist\.co\.uk\/sitemap\.xml/.test(robots) && /Disallow: \/api\//.test(robots) && /Disallow: \/u\//.test(robots), "robots.txt points at the sitemap and keeps crawlers off the API and profiles", robots);
  ok(!(await (await fetch(BASE + "/")).text()).includes("noindex"), "the home page can be found in search");
  const og = await fetch(BASE + "/og.png");
  ok(og.status === 200 && og.headers.get("cross-origin-resource-policy") === "cross-origin", "share pictures can be loaded by other sites", og.headers.get("cross-origin-resource-policy"));
  ok((await fetch(BASE + "/.well-known/assetlinks.json")).status === 404 && (await fetch(BASE + "/.well-known/apple-app-site-association")).status === 404, "no phone app is vouched for until one is set");

  section("Page");
  const page = await fetch(BASE + "/u/" + H.pho);
  ok(page.status === 200 && /Content-Security-Policy/i.test([...page.headers.keys()].join(" ")) && (await page.text()).includes("<title>"), "profile URLs serve the app with a CSP");
  {
    const at = (cc, enc) => fetch(BASE + "/", {headers: {"X-Test-Country": cc, "Accept-Encoding": enc}}), us = await at("US", "gzip, br"), html = await us.text();
    const inline = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]), print = "'sha256-" + createHash("sha256").update(inline[0] || "").digest("base64") + "'";
    const meta = (/http-equiv="Content-Security-Policy" content="([^"]*)"/.exec(html) || [])[1] || "";
    ok(inline.length === 1 && [us.headers.get("content-security-policy"), meta, readFileSync(new URL("../docs/_headers", import.meta.url), "utf8")].every(p => p.includes(print)), "the one inline script is allowed by its fingerprint, everywhere", print);
    ok(/no-transform/.test(us.headers.get("cache-control")) && us.headers.get("content-encoding") === "gzip", "pages can't have anything added on the way, and arrive compressed", [us.headers.get("cache-control"), us.headers.get("content-encoding")]);
    const plain = await at("GB", "identity");
    ok(!plain.headers.get("content-encoding") && (await plain.text()).includes("every film streams <span data-in>in the UK</span> tonight") && html.includes("every film streams <span data-in>in the US</span> tonight"), "the welcome names the country it's opened in");
  }

  section("Pages search engines can find");
  {
    const map = await (await fetch(BASE + "/sitemap.xml")).text(), urls = [...map.matchAll(/<loc>https:\/\/dreadlist\.co\.uk([^<]*)<\/loc>/g)].map(m => m[1]);
    ok(urls.length > 600 && new Set(urls).size === urls.length, "hundreds of addresses in the sitemap, none twice", urls.length);
    for (const start of ["/lists/top-100", "/lists/best-horror-films-197", "/lists/korean", "/director/", "/streaming/uk/netflix", "/streaming/us/", "/streaming/uk", "/guides/", "/film/"]) {
      const at = urls.find(u => u.startsWith(start)), res = at && await fetch(BASE + at), t = res ? await res.text() : "";
      const desc = (/<meta name="description" content="([^"]*)"/.exec(t) || [])[1] || "";
      ok(res && res.status === 200 && (t.match(/<h1[ >]/g) || []).length === 1 && t.includes(`<link rel="canonical" href="https://dreadlist.co.uk${at}">`) && !/noindex/.test(t) && desc.length > 40 && desc.length <= 162,
        "one heading, its own address and a description: " + (at || start), [res && res.status, desc]);
      const data = [...t.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map(m => { try { return JSON.parse(m[1]); } catch (e) { return null; } });
      ok(at === "/streaming/uk" || (data.length === 1 && data[0]), "and structured data that parses", data.length);
      const links = [...new Set([...t.matchAll(/href="(\/[a-z][^"#?]*)"/g)].map(m => m[1]).filter(u => !/\.(css|svg|png|webmanifest)$/.test(u)))].slice(0, 25);
      const bad = [];
      for (const l of links) { const r = await fetch(BASE + l, {method: "HEAD"}); if (r.status !== 200) bad.push(l); }
      ok(!bad.length, `its first ${links.length} links work`, bad);
    }
  }

  section("Every country");
  {
    const from = (path, cc) => fetch(BASE + path, {headers: {"X-Test-Country": cc, Accept: "text/html"}});
    const home = await from("/", "US"), page = await home.text();
    ok(/<html[^>]* data-cc="US"/.test(page) && home.headers.get("etag") === null && /private/.test(home.headers.get("cache-control")), "the page says which country you're in, and isn't kept for the next one");
    ok(/data-cc="DE"/.test(await (await from("/u/someone", "DE")).text()), "so do profile pages");
    ok(!/data-cc/.test(await (await from("/", "T1")).text()), "nothing is claimed for Tor or an unknown country");
    const live = async cc => (await (await from("/film/lake-mungo-2008", cc)).text()).replace(/^[\s\S]*<div id="live"/, "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
    const gb = await live("GB"), us = await live("US"), jp = await live("JP");
    ok(/Where to watch in the UK Stream Shudder, NOW Cinema Free Tubi/.test(gb), "a film page leads with the visitor's country", gb.slice(0, 300));
    ok(/Where to watch in the US Stream Shudder, AMC\+ Free The Roku Channel, Tubi Rent or buy Fandango at Home, Apple TV/.test(us), "with that country's services by the names people know", us.slice(0, 400));
    ok(/Elsewhere UK Shudder, NOW Cinema; free on Tubi/.test(us) && !/Elsewhere US/.test(us), "and says where else it is", us.slice(0, 500));
    ok(/isn’t streaming or for rent in Japan/.test(jp) && /Elsewhere US Shudder/.test(jp), "or that it isn't on there, but is elsewhere", jp.slice(0, 300));
    const us501 = (await (await fetch(BASE + "/api/find/42679?cc=US")).json()).film, gb501 = (await (await fetch(BASE + "/api/find/42679?cc=GB")).json()).film;
    ok(JSON.stringify(us501.o) === JSON.stringify([["sh", "", null], ["amc", "", null], ["free:The Roku Channel", "", null], ["free:Tubi", "", null]]), "a film added from TMDB comes with the services of your country", us501.o);
    ok(gb501.o.some(o => o[0] === "nowc") && !gb501.o.some(o => o[0] === "amc"), "and the UK's keep their own names", gb501.o);
    const bs = await (await fetch(BASE + "/api/browse?cc=US&mine=hulu,sh,evil<x")).json();
    ok(Array.isArray(bs.results), "browsing by service works for any country", bs);
  }

  section("The nightly rebuild's way to TMDB");
  {
    const MOCK = process.env.MOCK || "http://localhost:8790";
    const {publicKey, privateKey} = generateKeyPairSync("rsa", {modulusLength: 2048}), other = generateKeyPairSync("rsa", {modulusLength: 2048});
    await fetch(MOCK + "/jwks", {method: "PUT", body: JSON.stringify([Object.assign(publicKey.export({format: "jwk"}), {kid: "t1", use: "sig", alg: "RS256"})])});
    const enc = o => Buffer.from(JSON.stringify(o)).toString("base64url"), t = Math.floor(Date.now() / 1000);
    const token = (claims, key = privateKey, head = {alg: "RS256", typ: "JWT", kid: "t1"}) => {
      const body = enc(head) + "." + enc(Object.assign({iss: "https://token.actions.githubusercontent.com", aud: ORIGIN, repository_id: "1427314241",
        repository_owner_id: "270107157", nbf: t - 60, exp: t + 300}, claims));
      return body + "." + sign("RSA-SHA256", Buffer.from(body), key).toString("base64url");
    };
    const ask = (path, tok, method = "GET") => fetch(BASE + "/api/build/tmdb" + path, {method, headers: Object.assign({Origin: ORIGIN}, tok ? {Authorization: "Bearer " + tok} : {})});
    const good = token({});
    let r = await ask("/movie/501?language=en-US&api_key=sneaky", good), j = await r.json();
    ok(r.status === 200 && j.title === "Starfish" && r.headers.get("cache-control") === "no-store", "a run of our own workflow can look films up", j);
    ok((await ask("/movie/501", good)).status === 200, "and again with the same token");
    ok((await ask("/movie/501")).status === 401, "nobody else can: no token");
    ok((await ask("/movie/501", token({repository_id: "1"}))).status === 401, "another repository's run");
    ok((await ask("/movie/501", token({repository_owner_id: "1"}))).status === 401, "another owner");
    ok((await ask("/movie/501", token({aud: "https://example.com"}))).status === 401, "a token meant for another site");
    ok((await ask("/movie/501", token({iss: "https://example.com"}))).status === 401, "a token from another issuer");
    ok((await ask("/movie/501", token({exp: t - 5}))).status === 401, "an expired token");
    ok((await ask("/movie/501", token({}, other.privateKey))).status === 401, "a token GitHub didn't sign");
    ok((await ask("/movie/501", enc({alg: "none", kid: "t1"}) + "." + good.split(".")[1] + "." + good.split(".")[2])).status === 401, "an unsigned token");
    const parts = good.split(".");
    ok((await ask("/movie/501", parts[0] + "." + enc({repository_id: "1427314241", repository_owner_id: "270107157", iss: "https://token.actions.githubusercontent.com", aud: ORIGIN, exp: t + 9e6}) + "." + parts[2])).status === 401, "a checked signature moved to another token");
    ok((await ask("/account", good)).status === 404 && (await ask("/movie/501/lists", good)).status === 404, "only film lookups are passed on");
    ok((await ask("/movie/501", good, "POST")).status === 405, "and only to read");
    r = await fetch(BASE + "/api/build/films?append=watch/providers,evil&ids=501,tt0816556,999999,501;drop,777", {headers: {Authorization: "Bearer " + good}});
    const lines = (await r.text()).trim().split("\n").map(l => JSON.parse(l));
    ok(r.status === 200 && lines.length === 4 && lines[0].m.title === "Starfish" && lines[1].id === "tt0816556" && lines[1].m.title === "Lake Mungo" && lines[3].m.id === 777,
      "many films come back in one answer, in the order asked", lines.map(l => [l.id, l.s, l.m && l.m.title]));
    ok(lines[2].s === 404 && lines[2].m === null, "with a gap where TMDB has nothing");
    ok((await fetch(BASE + "/api/build/films?ids=501")).status === 401, "and only for the rebuild");
    ok((await fetch(BASE + "/api/build/films?ids=", {headers: {Authorization: "Bearer " + good}})).status === 400, "which has to say which films");
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
