/* Input validation. Everything a client sends is reduced to known keys, types and sizes before it reaches D1, and
   anything other people will see (public profiles, shared lists) is safe to hand back to their browsers. */

import {HttpError, isoOk} from "./util.js";
import {isCC} from "./places.js";

export const bad = (msg, code = "invalid") => { throw new HttpError(400, code, msg); };

/* Handles: 3–20 characters, lowercase letters, digits, dash and underscore, starting and ending with a letter or digit. */
/* Words that can't be in anything public. Kept in ROT13 so nobody has to read them here. Whole words for the ones that turn
   up inside innocent ones (Scunthorpe, therapist, spice). Names people go by also can't have the third set, which are fair
   enough in the title of a horror list. */
const ROT = s => s.replace(/[a-z]/g, c => String.fromCharCode((c.charCodeAt(0) - 84) % 26 + 97));
const ANYWHERE = "avttre avttn snttbg pbpxfhpx jrgonpx cnrqbcuvyr cnrqbcuvyvn enturnq zbatbybvq xvxrf".split(" ").map(ROT);
const WHOLE = "snt cnxv puvax fcvp fcvpf xvxr tbbx genaal genaavrf ergneq ergneqf cnrqb crqb phag phagf".split(" ").map(ROT);
const IN_NAMES = "shpx encvfg encr anmv uvgyre fuvg cbea juber fyhg jnaxre gjng".split(" ").map(ROT);
export function rude(text, aName) {
  const t = String(text || "").toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[013457@$]/g, c => ({0: "o", 1: "i", 3: "e", 4: "a", 5: "s", 7: "t", "@": "a", $: "s"}[c]));
  const joined = t.replace(/[^a-z]/g, ""), words = new Set(t.split(/[^a-z]+/));
  return ANYWHERE.some(w => joined.includes(w)) || WHOLE.some(w => words.has(w)) || (!!aName && IN_NAMES.some(w => words.has(w) || (w[0] === "f" && joined.includes(w))));
}
const RESERVED = new Set(["admin", "administrator", "api", "root", "support", "help", "about", "privacy", "terms", "security",
  "dread", "dreadlist", "dread-list", "www", "mail", "u", "user", "users", "me", "you", "account", "settings", "login",
  "logout", "signin", "signup", "register", "together", "lists", "list", "system", "null", "undefined", "anonymous",
  "guest", "staff", "mod", "moderator", "official", "claude", "anthropic", "cloudflare", "github", "owner", "test"]);
export function normHandle(h) { return String(h == null ? "" : h).trim().toLowerCase().replace(/^@/, ""); }
export function checkHandle(raw) {
  const h = normHandle(raw);
  if (!/^[a-z0-9](?:[a-z0-9_-]{1,18})[a-z0-9]$/.test(h)) bad("Pick a name of 3–20 letters, numbers, dashes or underscores, starting and ending with a letter or number.", "bad_handle");
  if (/[-_]{2}/.test(h)) bad("No double dashes or underscores in names.", "bad_handle");
  if (rude(h, true)) bad("Pick a different name.", "bad_handle");
  if (RESERVED.has(h)) bad("That name is reserved. Pick another.", "handle_reserved");
  return h;
}

export const dayOk = d => typeof d === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d) && !isNaN(Date.parse(d + "T12:00:00Z")) && new Date(d + "T12:00:00Z").toISOString().slice(0, 10) === d;
export const FILM_ID = /^[a-z0-9][a-z0-9-]{0,79}$/;
export const checkFilmId = id => { if (typeof id !== "string" || !FILM_ID.test(id)) bad("Unknown film id."); return id; };

const str = (v, max) => typeof v === "string" ? v.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "").slice(0, max) : undefined;
const int = (v, lo, hi) => Number.isInteger(v) && v >= lo && v <= hi ? v : undefined;
const num = (v, lo, hi) => typeof v === "number" && isFinite(v) && v >= lo && v <= hi ? Math.round(v * 10) / 10 : undefined;
const flag = v => v === 1 || v === true ? 1 : undefined;
const list = (v, max, test) => Array.isArray(v) ? v.filter(x => typeof x === "string" && test(x)).slice(0, max) : undefined;
const TAG = s => /^[a-z][a-z-]{0,23}$/.test(s);

/* Services a film added from TMDB is on: a key (nf, hulu, sky-go: see services.json), or a named channel or free
   service. No links: the page builds those from known hosts. */
const SVC_KEY = /^[a-z0-9][a-z0-9-]{1,29}$/;
const NAMED_SVC = /^(ch|free):[^\u0000-\u001f<>"&]{1,60}$/;
const offerList = v => Array.isArray(v) ? v.filter(o => Array.isArray(o) && typeof o[0] === "string" && (SVC_KEY.test(o[0]) || NAMED_SVC.test(o[0])))
  .slice(0, 12).map(o => [o[0], "", null]) : undefined;

/* The compact copy of a film that travels with a rating (SNAP_KEYS in app.js). Links are rebuilt from known hosts, so
   only path-shaped values are accepted for them. Films added from TMDB also carry their TMDB id, poster path and
   services. */
export function cleanSnap(f) {
  if (!f || typeof f !== "object" || Array.isArray(f)) return null;
  const tm = int(f.tm, 1, 1e9);
  const out = {
    t: str(f.t, 200), y: int(f.y, 1880, 2100), jid: typeof f.jid === "string" && /^[a-z]{1,4}\d{1,12}$/.test(f.jid) ? f.jid : undefined,
    px: flag(f.px), tg: list(f.tg, 20, TAG), ta: list(f.ta, 20, TAG),
    dir: list(f.dir, 6, s => s.length <= 100), co: list(f.co, 12, s => /^[A-Z]{2}$/.test(s)),
    g: typeof f.g === "string" && /^[LMHXU]$/.test(f.g) ? f.g : undefined, ge: flag(f.ge), fl: list(f.fl, 10, TAG),
    rn: int(f.rn, 1, 1000), pr: typeof f.pr === "string" && /^\d{7}$/.test(f.pr) ? f.pr : undefined, im: num(f.im, 0, 10), rt: int(f.rt, 0, 100),
    nh: flag(f.nh),
    imdb: typeof f.imdb === "string" && /^tt\d{5,10}$/.test(f.imdb) ? f.imdb : undefined,
    jw: typeof f.jw === "string" && f.jw.length <= 200 && /^\/[a-z]{2}\/[a-z0-9-]+(\/[a-z0-9-]+)*$/.test(f.jw) ? f.jw : undefined,
    d: str(f.d, 1200), lg: typeof f.lg === "string" && /^[a-z]{2,3}$/.test(f.lg) ? f.lg : undefined, ot: str(f.ot, 200),
    tm, tp: tm && typeof f.tp === "string" && /^\/[A-Za-z0-9_-]{6,64}\.(jpg|png)$/.test(f.tp) ? f.tp : undefined,
    o: tm ? offerList(f.o) : undefined
  };
  if (out.dir) out.dir = out.dir.map(s => str(s, 100));
  for (const k of Object.keys(out)) if (out[k] === undefined || (Array.isArray(out[k]) && !out[k].length)) delete out[k];
  return out.t ? out : null;
}

/* One rating/watchlist/pass entry. Timestamps more than a day ahead of the server are pulled back, so a device with a
   wrong clock can't win every merge forever. */
export function cleanEntry(e, serverNowMs) {
  if (!e || typeof e !== "object" || Array.isArray(e)) return null;
  let t = isoOk(e.t) ? e.t : null;
  if (!t) return null;
  if (Date.parse(t) > serverNowMs + 864e5) t = new Date(serverNowMs).toISOString();
  const s = int(e.s, 1, 10);
  // The diary: the days you watched it, newest first, and a note only you can see.
  let xt = null;
  if ((s || e.seen === 1) && (e.d !== undefined || e.n !== undefined)) {
    const last = new Date(serverNowMs + 864e5).toISOString().slice(0, 10), x = {};
    const d = Array.isArray(e.d) ? [...new Set(e.d.filter(v => dayOk(v) && v >= "1900-01-01" && v <= last))].sort().reverse().slice(0, 60) : [];
    const n = (str(e.n, 1000) || "").trim();
    if (d.length) x.d = d;
    if (n) x.n = n;
    xt = JSON.stringify(x);
  }
  const out = {xt, t, s: s || null, seen: s || e.seen === 1 ? 1 : 0, w: !s && e.w === 1 ? 1 : 0, x: !s && e.x === 1 ? 1 : 0,
    src: e.src === "profile" ? "profile" : null, f: null};
  if (out.s || out.w || out.x || out.seen) {
    const snap = cleanSnap(e.f);
    if (snap) {
      const text = JSON.stringify(snap);
      if (text.length <= 4000) out.f = text;
    }
  }
  return out;
}

/* The services someone pays for, in any country, by key. In the UK, hbo is HBO Max's Basic with Ads plan (what NOW
   Entertainment & HBO Max and Sky include) and hbos is Standard with Ads or above, which adds the newest films. */
const MAX_SVC = 80;
const FLAG_KEYS = ["spiders", "snakes", "clowns", "animal-harm", "child-harm", "sexual-violence", "self-injury", "torture", "cannibalism"];
/* Planned nights: up to 100 of [date, film id, title]. The title is for tonight's alert. */
const cleanPlan = p => Array.isArray(p) ? p.filter(n => Array.isArray(n) && typeof n[0] === "string" && /^\d{4}-\d{2}-\d{2}$/.test(n[0]) &&
  typeof n[1] === "string" && FILM_ID.test(n[1])).slice(0, 100).map(n => { const t = (str(n[2], 80) || "").trim(); return t ? [n[0], n[1], t] : [n[0], n[1]]; }) : [];
export function cleanCfg(c) {
  if (!c || typeof c !== "object" || Array.isArray(c)) return null;
  const svc = {}, hide = {};
  for (const k of Object.keys(c.svc && typeof c.svc === "object" ? c.svc : {}).filter(k => SVC_KEY.test(k) && (c.svc[k] === 1 || c.svc[k] === true)).slice(0, MAX_SVC)) svc[k] = 1;
  for (const k of FLAG_KEYS) if (c.hide && (c.hide[k] === 1 || c.hide[k] === true)) hide[k] = 1;
  return {svc, free: c.free === 0 ? 0 : 1, hide, theme: ["auto", "dark", "light"].includes(c.theme) ? c.theme : "auto",
    share: c.share === 1 ? 1 : 0, en: c.en === 1 ? 1 : 0, any: c.any === 1 ? 1 : 0, cc: isCC(c.cc) ? c.cc : "", plan: cleanPlan(c.plan), t: isoOk(c.t) ? c.t : new Date().toISOString()};
}

export const listName = n => {
  const s = str(n, 60);
  if (!s || !s.trim()) bad("Give the list a name.", "bad_name");
  return s.trim();
};
/* A personal list: up to 100 films in order, each with the compact copy that lets anyone's browser show it. */
export function cleanMyList(b) {
  const name = listName(b.name), note = (str(b.note, 400) || "").trim(), open = b.public === true || b.public === 1 ? 1 : 0;
  if (open && (rude(name) || rude(note))) bad("Take the slurs out of the name and description before making a list public.", "bad_name");
  const seen = new Set(), films = [];
  for (const f of Array.isArray(b.films) ? b.films : []) {
    if (!f || !FILM_ID.test(f.id) || seen.has(f.id) || films.length >= 100) continue;
    const c = cleanSnap(f.f);
    if (!c) continue;
    seen.add(f.id);
    films.push({id: f.id, f: Object.fromEntries(["t", "y", "jid", "px", "tm", "tp", "dir", "g", "rn", "lg", "imdb", "pr", "ta", "tg", "fl", "nh"].filter(k => c[k] !== undefined).map(k => [k, c[k]]))});
  }
  return {name, note, ranked: b.ranked === false || b.ranked === 0 ? 0 : 1, public: open, films};
}
export const passkeyName = n => {
  const s = str(n, 40);
  return s && s.trim() ? s.trim() : null;
};
