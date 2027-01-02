"use strict";
/* Which country's streaming info to show. The server writes the country your connection comes from on the page
   (<html data-cc>), so there is nothing to ask and nothing to keep; the country picker in Settings is for anyone who
   wants somewhere else. The UK's film data carries its own offers, with prices and leaving dates (data.json).
   Everywhere else gets the same pool without them (pool.json) and a file saying what streams there (where/<CC>.json).
   Once the page is up, a few thousand lesser-known films join from more.json, then who's in everything (people.json) and
   the vault, thousands more that only a few people have seen (vault.json, where/<CC>-v.json). world.py builds all of these nightly. */

const HOME = "GB";
const UK = {svc: Object.assign({}, SVC), own: OWNABLE.slice(), free: FREE_ORDER.slice()};
/* data: the country's file. none: we have nothing for that country. ukMore: the UK's file, for the deep cuts only. */
const where = {cc: HOME, data: null, none: false, more: null, ukMore: null, links: null, lines: null, people: null, vault: null, list: null, busy: false, partial: false, total: 0, full: null};

/* Small places that watch what a neighbour watches. */
const NEAR = {JE: "GB", IM: "GB", PR: "US", VI: "US", GU: "US", AS: "US", MP: "US", UM: "US", SJ: "NO", AX: "FI", FO: "DK", GL: "DK", BL: "FR", MF: "FR", RE: "FR", YT: "FR"};
const isCC = c => typeof c === "string" && /^[A-Z]{2}$/.test(c) && !/^(XX|T1|A1|A2|AP|EU)$/.test(c);
/* Your choice in Settings, else where the server says you are, else the region your browser is set up for. */
function hereCC() {
  const langs = (navigator.languages || []).map(l => (String(l).split("-")[1] || "").toUpperCase());
  const cc = [cfg.cc, document.documentElement.dataset.cc, ...langs].find(isCC) || HOME;
  return NEAR[cc] || cc;
}
const isHome = () => where.cc === HOME;
/* Streaming info is off: your choice, or we have none for this country. */
const noInfo = () => !!cfg.any || where.none;

const THE = {US: "the US", GB: "the UK", NL: "the Netherlands", PH: "the Philippines", AE: "the UAE", DO: "the Dominican Republic", BS: "the Bahamas",
  TC: "the Turks and Caicos Islands", CD: "the DR Congo", GM: "the Gambia", MV: "the Maldives", SC: "the Seychelles", CF: "the Central African Republic"};
const ccName = cc => { try { return nameOf("region", cc) || cc; } catch (e) { return cc; } };
const inPlace = () => "in " + (THE[where.cc] || ccName(where.cc));
/* Dates the way the country writes them: 31 Oct in the UK, Oct 31 in the US. */
const LOCALES = {US: "en-US", CA: "en-CA", AU: "en-AU", NZ: "en-NZ", IE: "en-IE", IN: "en-IN", ZA: "en-ZA", PH: "en-PH", SG: "en-SG"};
const LOC = () => LOCALES[where.cc] || "en-GB";

/* ---------- Loading ---------- */
async function getJSON(path, cache) {
  const r = await fetch(path, {cache: cache || "no-cache"});   // "default" can use what the page has already asked for
  if (!r.ok) throw Object.assign(new Error(String(r.status)), {status: r.status});
  return r.json();
}
const orNull = p => p.catch(e => { if (e.status === 404) return null; throw e; });
async function loadPlace(cc) {
  if (cc === HOME) return {cc, films: await getJSON("/data.json"), data: null};
  const [films, data] = await Promise.all([orNull(getJSON("/pool.json")), orNull(getJSON(`/where/${cc}.json`))]);
  return {cc, films: films || await getJSON("/data.json"), data};
}
/* Someone new gets a few hundred films first (pages.py picks the ones they'd see), and the rest once those are up. */
async function startPlace(cc) {
  const [films, data] = await Promise.all([getJSON(cc === HOME ? "/start.json" : "/start-pool.json", "default"), cc === HOME ? null : orNull(getJSON(`/where/${cc}.json`))]);
  return {cc, films, data, partial: true};
}
/* All of them: straight away, except while someone's still reading the welcome. */
function fullPlace() {
  if (!where.partial || where.full) return where.full;
  where.full = freshen(loadPlace(where.cc)).then(() => { if (where.partial) where.full = null; else keepCopies(); });
  return where.full;
}
/* The last copy this browser kept of a country's films (sw.js), to open on at once while today's comes down. Not if it's
   more than three days old: too much will have moved. */
async function keptPlace(cc) {
  try {
    const get = async path => { const r = await caches.match(path); return r ? r.json() : null; };
    const [films, data] = await Promise.all(cc === HOME ? [get("/data.json")] : [get("/pool.json"), get(`/where/${cc}.json`)]);
    return films && (cc === HOME || data) && Date.now() - new Date(films.checked) < 3 * 864e5 ? {cc, films, data: data || null} : null;
  } catch (e) { return null; }   // no cache in this browser, or not allowed one
}
/* Today's films have arrived while the page was showing the last copy. */
async function freshen(today) {
  let p;
  try { p = await today; } catch (e) { return; }   // offline: the last copy will do
  if (p.cc !== where.cc || where.busy || (!where.partial && +new Date(p.films.checked) === +DATA_CHECKED)) return;
  setPlace(p);
  if (where.vault) await vaultRows(p.cc);
  prepare(p.films);
  if (ALIAS.size && migrateAliases()) adoptGone();
  addMore();
  showSource();
  joinIn(true);
}
/* Switch the page to a country: its services, then each film's offers there (placeFilm, as prepare() goes round). */
function setPlace(p) {
  Object.assign(where, {cc: p.cc, data: p.data, none: p.cc !== HOME && !p.data, partial: !!p.partial, total: p.films.total || where.total});
  const rows = p.data ? p.data.svc : [];
  for (const k of Object.keys(SVC)) delete SVC[k];
  if (isHome()) Object.assign(SVC, UK.svc);
  else for (const [k, n, kind, films] of rows) SVC[k] = {n, films, free: kind === 1 ? 1 : 0, lib: kind === 2 ? 1 : 0};
  OWNABLE.splice(0, OWNABLE.length, ...(isHome() ? UK.own : rows.filter(r => r[2] !== 1).map(r => r[0])));
  FREE_ORDER.splice(0, FREE_ORDER.length, ...(isHome() ? UK.free : rows.filter(r => r[2] === 1).map(r => r[0])));
}
/* One film's offers, from a country's file: "services|to rent|to buy", each a list of places in that file's own lists. */
function placeFilm(f) {
  const id = f.tid || f.tm, w = isHome() ? where.ukMore : where.data;
  if (isHome() && !f.tm) return;                       // the UK's own data already says, with prices and dates
  const row = w && id ? w.f[id] : undefined;
  if (!w || (row === undefined && f.added)) {          // just added from TMDB: keep what the search said
    const known = n => FREE_ORDER.find(k => SVC[k] && SVC[k].n === n);
    f.o = (f.o || []).map(o => o[0].startsWith("free:") && known(o[0].slice(5)) ? [known(o[0].slice(5)), "", null] : o);
    return;
  }
  const cells = (row || "").split("|").map(c => c ? c.split(".").map(i => parseInt(i, 36)) : []);
  const key = ([k, n, kind]) => !isHome() || UK.svc[k] || k.startsWith("free:") ? k : (kind === 1 ? "free:" : "ch:") + n;
  f.o = (cells[0] || []).map(i => w.svc[i]).filter(Boolean).map(s => [key(s), "", null]);
  const shop = i => (cells[i] || []).map(n => w.shop[n]).filter(Boolean)[0];
  f.rent = shop(1) ? [null, shop(1), ""] : null;
  f.buy = shop(2) ? [null, shop(2)] : null;
  f.ce = (w.c || {})[id];
  const fresh = (w.n || {})[id], from = fresh && w.svc.find(s => s[0] === fresh[1]);
  f.nw = from ? [fresh[0], key(from)] : undefined;
  delete f.cin;
}
/* What can wait until the page is up and idle: direct addresses, the deep cuts (the UK also needs its file for them),
   then their synopses. Any of them may not be built yet, or fail offline: the page does fine without. */
function loadMore() { return where.loading = where.loading || Promise.resolve(fullPlace()).then(fetchMore); }
/* Someone new has plenty to look at already: the rest waits for their first click, key or scroll, or a few seconds. */
function onceSettled(then) {
  if (where.settling) return;
  where.settling = true;
  const on = ["click", "keydown", "scroll"];
  const now = () => { clearTimeout(timer); on.forEach(e => removeEventListener(e, now, true)); where.settling = false; then(); };
  const timer = setTimeout(now, 6000);
  setTimeout(() => on.forEach(e => addEventListener(e, now, {capture: true, passive: true})), 400);   // not the scroll to the top as a page opens
}
/* When: once the page has settled, and not while someone new is reading the welcome. Straight away if your plan needs
   them; never by itself on a connection set to save data. */
function moreLater() {
  if (where.loading || !FILMS.length || ui.view === "welcome") return;
  if (where.partial && !where.full) { onceSettled(() => { fullPlace(); moreLater(); }); return; }
  if ((cfg.plan || []).some(([, id]) => !BY.has(id) && !ALIAS.has(id))) loadMore();
  else if (!(navigator.connection && navigator.connection.saveData)) whenIdle(() => loadMore(), 4000);
}
async function fetchMore() {
  const quietly = p => p.catch(() => null);
  const [links, more, uk] = await Promise.all([quietly(getJSON("/links.json")), quietly(getJSON("/more.json")), isHome() ? quietly(getJSON("/where/GB.json")) : null]);
  where.links = links || where.links;
  if (!more) { if (links) joinIn(); return; }
  where.more = more; where.ukMore = uk || where.ukMore;
  const n = addMore();
  await breathe();
  if (n) joinIn(true);
  fetchRest(quietly);
}
/* Nobody waits for these. */
async function fetchRest(quietly) {
  where.people = await quietly(getJSON("/people.json"));
  if (where.people) { addPeople(); if (ui.film && $("filmDlg").open) renderFilmSheet(); }
  await fetchLines(quietly);
  await fetchVault(quietly);
}
async function fetchLines(quietly) {
  where.lines = await quietly(getJSON("/lines.json"));
  if (!where.lines) return;
  let shown = false;   // only worth a redraw if one of them is on the page
  const page = new Set([...document.querySelectorAll("main .view:not([hidden]) [data-id]")].map(e => e.dataset.id).concat(ui.film || []));
  for (const f of FILMS) if (!f.d && where.lines[f.id]) { f.d = where.lines[f.id]; shown = shown || page.has(f.id); }
  if (shown) joinIn();
}
/* The vault comes last, and not over a slow connection: search still finds those films through TMDB. */
async function fetchVault(quietly) {
  if (where.vault || /2g|3g/.test((navigator.connection || {}).effectiveType || "")) return;
  await new Promise(ok => whenIdle(ok, 3000));
  const vault = await quietly(getJSON("/vault.json"));
  if (!vault) return;
  await vaultRows(where.cc);
  where.vault = vault;
  await breathe();
  if (addMore()) joinIn(true);
}
/* Where the vault's films stream in a country, added to that country's own rows. */
async function vaultRows(cc) {
  const w = cc === HOME ? where.ukMore : where.data;
  if (!w || w.vault) return;
  const more = await getJSON(`/where/${cc}-v.json`).catch(() => null);
  if (more) { Object.assign(w.f, more.f); w.c = Object.assign(w.c || {}, more.c); w.vault = 1; }
}
/* Who's in each film, and its trailer. */
const castOf = f => {
  const row = where.people && tidOf(f) && where.people.f[tidOf(f)];
  return row ? row.split("|")[0].split(".").filter(Boolean).map(i => where.people.p[parseInt(i, 36)]).filter(Boolean) : NONE;
};
const trailerOf = f => {
  const key = where.people && tidOf(f) && (where.people.f[tidOf(f)] || "").split("|")[1];
  return /^[A-Za-z0-9_-]{11}$/.test(key || "") ? key : "";
};
function addPeople() {
  if (where.people) for (const f of FILMS) if (!f.cast) { const c = castOf(f); if (c.length) { f.cast = c; f._hay = undefined; } }
  DIRS = null;
}
function addMore() {
  const n = (where.more ? addFilms(where.more.films, 0) : 0) + (where.vault ? addFilms(where.vault.films, 1) : 0);
  if (n) { NEIGH = null; DIRS = null; }
  addPeople();
  return n;
}
function addFilms(films, vault) {
  let n = 0;
  for (const m of films) {
    const cur = BY.get(m.id);
    if (ALIAS.has(m.id) || (cur && !cur.added)) continue;
    const f = cur ? Object.assign(cur, m) : Object.assign({}, m), listed = cur && !cur.browse;
    delete f.added; delete f.browse;
    f.deep = 1;
    if (vault) f.vault = 1;
    if (!f.d && where.lines) f.d = where.lines[f.id];
    placeFilm(f);
    if (!f.o) f.o = [];
    if (!listed && !(cur && FILMS.includes(cur))) { FILMS.push(f); BY.set(f.id, f); }
    FEAT.delete(f.id);
    n++;
  }
  return n;
}
/* Move the page to another country, after a change in Settings or when an account's choice arrives from elsewhere. */
async function goPlace() {
  const cc = hereCC();
  if (cc === where.cc || where.busy) return;
  where.busy = true;
  try {
    const p = await loadPlace(cc);
    if (cc === HOME && where.more && !where.ukMore) where.ukMore = await orNull(getJSON("/where/GB.json"));
    setPlace(p);
    if (where.vault) await vaultRows(cc);
    prepare(p.films);
    addMore();
    ui.svc = new Set(); ui.roll = 0;
    if (ui.sort === "leaving" && !isHome()) ui.sort = "match";
    showSource();
    where.busy = false;
    $("svcChecks").textContent = "";
    fillSettings();
    refresh();
    toast(where.none ? `We don’t have streaming info for ${ccName(cc)} yet` : `Now showing what’s streaming ${inPlace()}`);
  } catch (e) { toast("That country didn’t load. Check your connection and try again."); }
  where.busy = false;
}

/* ---------- Where a watch button goes ----------
   Straight to the film on the service when Wikidata knows its address there, otherwise to TMDB's page of links for that
   film in that country. */
const tidOf = f => f.tid || f.tm;
const LINK = {
  nf: id => "https://www.netflix.com/title/" + id, dp: id => "https://www.disneyplus.com/movies/wd/" + id, dpb: id => "https://www.disneyplus.com/browse/" + id,
  hulu: id => "https://www.hulu.com/movie/" + id, hbo: id => "https://play.hbomax.com/" + id, pv: id => "https://www.primevideo.com/detail/" + id,
  atv: id => "https://tv.apple.com/movie/" + id, tubi: id => "https://tubitv.com/movies/" + id, kanopy: id => "https://www.kanopy.com/product/" + id,
  mubi: id => "https://mubi.com/films/" + id, peacock: id => "https://www.peacocktv.com/stream-" + id
};
const SHOP = {"Apple TV": "atv"};
function direct(f, key) {
  const l = where.links && where.links[tidOf(f)];
  if (!l) return "";
  if (key === "dp" && !l.dp && l.dpb) return LINK.dpb(l.dpb);
  return l[key] && LINK[key] ? LINK[key](l[key]) : "";
}
const watchPage = f => isHome() && !f.tm ? jwLink(f) : tidOf(f) ? `https://www.themoviedb.org/movie/${tidOf(f)}/watch?locale=${where.cc}`
  : `https://www.justwatch.com/${isHome() ? "uk" : where.cc.toLowerCase()}/search?q=${encodeURIComponent(f.t)}`;
const offerURL = (f, o) => o[1] || direct(f, o[0]) || watchPage(f);
const rentURL = f => f.rent[2] || direct(f, SHOP[f.rent[1]]) || watchPage(f);
const buyURL = f => direct(f, SHOP[f.buy[1]]) || watchPage(f);
const pounds = p => "£" + p.toFixed(2);
/* "Rent £3.49 on Apple TV" where we know the price, "Rent on Apple TV" where we don't. */
const priced = (verb, r) => verb + (r[0] ? " " + pounds(r[0]) : "") + (r[1] ? " on " + r[1] : "");

/* ---------- Words that depend on the country ---------- */
const freeNames = n => { const xs = FREE_ORDER.filter(k => SVC[k] && !k.startsWith("free:")).slice(0, n).map(k => SVC[k].n); return xs.length ? xs.join(", ") + (FREE_ORDER.length > n ? " and more" : "") : ""; };
function showSource() {
  const when = DATA_CHECKED && !isNaN(DATA_CHECKED) ? `${dayMonth(DATA_CHECKED.getDate(), DATA_CHECKED.getMonth())}, ${clock(DATA_CHECKED)}` : "unknown";
  $("source").innerHTML = (isHome() ? `UK availability, prices and scores from JustWatch, refreshed every morning (last check ${esc(when)}).`
    : where.none ? `We don’t have streaming info for ${esc(ccName(where.cc))} yet.`
    : `What’s streaming ${esc(inPlace())}, from JustWatch by way of TMDB, refreshed every morning (last check ${esc(when)}).`) +
    ` <button type="button" class="linkish" data-set-open="services">Change country</button> Subgenres from Wikidata. Gore marked ~ is estimated from the certificate and synopsis.${isHome() ? " BBC iPlayer needs a TV licence." : ""}`;
}
/* The country picker: everywhere we have, most films first in the note, by name in the list. */
async function fillCountries() {
  const sel = $("cfgCc");
  if (!sel) return;
  if (!where.list) { try { where.list = (await getJSON("/where/index.json")).countries; } catch (e) { where.list = [[HOME, 0]]; } }
  const server = document.documentElement.dataset.cc, auto = isCC(server) ? NEAR[server] || server : null;
  const codes = [...new Set(where.list.map(r => r[0]).concat(isCC(cfg.cc) ? [cfg.cc] : []))].sort((a, b) => ccName(a).localeCompare(ccName(b)));
  sel.innerHTML = `<option value="">Where I am${auto ? ` (${esc(ccName(auto))})` : ""}</option>` + codes.map(c => `<option value="${esc(c)}">${esc(ccName(c))}</option>`).join("");
  sel.value = isCC(cfg.cc) ? cfg.cc : "";
}
