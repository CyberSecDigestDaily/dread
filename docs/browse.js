"use strict";
/* Browse: every horror film, or every film, whatever it streams on. Pages come from TMDB through our own server
   (/api/browse). Opening one loads its details; it only joins your list once you want, pass or rate it. */

const br = {scope: "horror", sort: "popular", when: "", genre: "", lang: "", mine: false, q: "", list: [], page: 0, pages: 0, total: 0, key: null, busy: false, err: "", seq: 0, timer: null};
const BR_SORT = [["popular", "Most popular"], ["top", "Top rated"], ["new", "Newest"], ["old", "Oldest"]];
const BR_GENRE = [["28", "Action"], ["12", "Adventure"], ["16", "Animation"], ["35", "Comedy"], ["80", "Crime"], ["99", "Documentary"], ["18", "Drama"],
  ["10751", "Family"], ["14", "Fantasy"], ["36", "History"], ["27", "Horror"], ["10402", "Music"], ["9648", "Mystery"], ["10749", "Romance"],
  ["878", "Sci-fi"], ["53", "Thriller"], ["10752", "War"], ["37", "Western"]];
const BR_LANG = ["en", "ja", "ko", "es", "fr", "it", "de", "zh", "th", "id", "sv", "no", "da", "hi"];
function brWhen() {
  const now = new Date().getFullYear(), out = [["", "Any year"]];
  for (let d = Math.floor(now / 10) * 10; d >= 1890; d -= 10) out.push([d + "s", d + "s"]);
  for (let y = now; y >= 1890; y--) out.push([String(y), String(y)]);
  return out;
}
const brServices = () => noInfo() ? [] : OWNABLE.filter(owns).concat(!cfg.free ? [] : isHome() ? ["free"] : FREE_ORDER.filter(k => !k.startsWith("free:")));
function brQuery() {
  const p = new URLSearchParams({scope: br.scope, cc: where.cc});
  if (br.q.trim().length >= 2) p.set("q", br.q.trim());
  else {
    p.set("sort", br.sort);
    for (const k of ["when", "genre", "lang"]) if (br[k]) p.set(k, br[k]);
    if (br.mine && brServices().length) p.set("mine", brServices().join(","));
  }
  return p.toString();
}
async function brLoad(more) {
  const key = brQuery(), seq = ++br.seq, page = more ? br.page + 1 : 1;
  if (!more) { br.key = key; br.list = []; br.page = br.pages = br.total = 0; }
  br.busy = true; br.err = "";
  brResults();
  try {
    const r = await api("GET", "/api/browse?" + key + "&page=" + page);
    if (seq !== br.seq) return;
    const have = new Set(br.list.map(x => x.tm));
    br.list = br.list.concat((r.results || []).filter(x => !have.has(x.tm)));
    br.page = r.page; br.pages = r.pages; br.total = r.total;
  } catch (e) {
    if (seq !== br.seq) return;
    br.err = e.message || "That didn’t load.";
  }
  br.busy = false;
  brResults();
}
/* The same film in the Dread List's own pool, by TMDB id, or by title and year. */
function brIndex() {
  const tm = new Map(), name = new Map();
  for (const f of FILMS) {
    if (tidOf(f)) tm.set(tidOf(f), f);
    if (f.y) [f.t, f.ot, f.aka].filter(Boolean).forEach(n => name.set(foldKey(n) + "|" + f.y, f));
  }
  return r => {
    const own = BY.get("tmdb-" + r.tm) || BY.get(ALIAS.get("tmdb-" + r.tm)) || tm.get(r.tm);
    if (own) return own;
    for (const n of [r.t, r.ot].filter(Boolean).map(foldKey)) for (const d of [0, -1, 1]) { const f = name.get(n + "|" + (r.y + d)); if (f) return f; }
    return null;
  };
}
function brBar() {
  const genres = br.scope === "horror" ? [["", "Any mix"]].concat(BR_GENRE.filter(g => g[0] !== "27").map(([v, l]) => [v, "+ " + l])) : [["", "Any genre"]].concat(BR_GENRE);
  const langs = [["", "Any language"]].concat(BR_LANG.map(l => [l, l === "en" ? "English" : langName(l)]));
  return `<div class="seg br-scope" role="group" aria-label="Which films">
      <button type="button" data-scope="horror" aria-pressed="${br.scope === "horror"}">All horror</button><button type="button" data-scope="all" aria-pressed="${br.scope === "all"}">All films</button></div>
    <div class="sq">${SEARCH_ICON}<input type="search" id="bq" placeholder="${br.scope === "horror" ? "Search every horror film, or a person" : "Search every film, or a person"}" value="${esc(br.q)}" aria-label="Search" autocomplete="off" spellcheck="false" enterkeyhint="search"></div>
    <div class="pills" role="group" aria-label="Filters and sort"${br.q.trim().length >= 2 ? " hidden" : ""}>
      ${brServices().length ? pillSelect("brMine", "Where", [["0", "Anywhere"], ["1", "On my services"]], br.mine ? "1" : "0", "0") : ""}
      ${pillSelect("brSort", "Sort", BR_SORT, br.sort, "popular")}
      ${pillSelect("brWhen", "Year", brWhen(), br.when, "")}
      ${pillSelect("brGenre", "Genre", genres, br.genre, "")}
      ${pillSelect("brLang", "Language", langs, br.lang, "")}
    </div>`;
}
function brResults() {
  const box = $("browse");
  if (!box || ui.view !== "browse") return;
  const find = brIndex();
  const cards = br.list.map(r => {
    const f = find(r), e = f ? eff(f.id) : EMPTY;
    const mark = e.s ? e.s + "/10" : e.w ? "Wanted" : e.seen ? "Seen" : e.x ? "Passed" : "";
    const src = f && posterSrc(f) || (r.tp ? "/i/w185" + r.tp : null);
    return `<li><button type="button" data-tm="${r.tm}"${f ? ` data-fid="${esc(f.id)}"` : ""} aria-haspopup="dialog">${src ? `<img src="${esc(src)}" alt="" loading="lazy" decoding="async" width="185" height="278">` : `<span class="blank" aria-hidden="true">?</span>`}${mark ? `<span class="mk">${mark}</span>` : ""}<b>${esc(r.t)}</b><small>${esc(r.y || "")}${r.v ? ` · ★ ${r.v.toFixed(1)}` : ""}</small></button></li>`;
  }).join("");
  // TMDB's film search only knows titles, so people come from the Dread List's own films.
  const k = foldKey(br.q), who = k.length < 3 ? [] : peopleLike(k).flat();
  const people = who.length ? `<p class="br-who">${who.map(([d, n]) => `<button type="button" class="act" data-act="dir" data-key="${esc(d)}">${esc(d)} · ${plural(n, "film")}</button>`).join("")}</p>` : "";
  const state = br.err ? `<p class="err">${esc(br.err)}</p>` : br.busy ? `<p class="hint">Loading…</p>`
    : br.list.length ? "" : people ? `<p class="hint">No film has that title.</p>` : `<p class="empty">Nothing found. Loosen a filter${br.scope === "horror" ? ", or switch to All films" : ""}.</p>`;
  box.innerHTML = people + (cards ? `<ul class="grid">${cards}</ul>` : "") + state +
    (br.page < br.pages && !br.busy ? `<button type="button" class="more" data-more>Load more</button>` : "") +
    (br.page >= 500 && br.pages >= 500 ? `<p class="hint">That’s as deep as one list goes. Pick a year to reach the rest.</p>` : "") +
    `<p class="hint small">Film data from TMDB. This product uses the TMDB API but is not endorsed or certified by TMDB.</p>`;
}
function renderBrowse(keepBar) {
  if (br.mine && !brServices().length) br.mine = false;
  if (!keepBar) $("barBrowse").innerHTML = brBar();
  if (fnd.on === false) { $("browse").innerHTML = `<p class="empty">Browsing isn’t available right now.</p>`; return; }
  if (br.key !== brQuery()) brLoad(); else brResults();
}
/* Any film TMDB knows, ready to open: returns its id here. */
async function fetchFilm(tm) {
  const {film} = await api("GET", "/api/find/" + tm + "?cc=" + where.cc);
  let f = (film.imdb && FILMS.find(x => x.imdb === film.imdb && !x.foreign)) || BY.get(film.id);
  if (!f) {
    f = Object.assign({}, film, {added: 1, browse: 1});
    delete f.h;
    placeFilm(f);
    BY.set(f.id, f); scoreFilm(f);
  }
  return f.id;
}
async function brOpen(btn) {
  if (btn.dataset.fid) { openFilm(btn.dataset.fid); return; }
  if (btn.getAttribute("aria-busy") === "true") return;
  btn.setAttribute("aria-busy", "true");
  try {
    openFilm(await fetchFilm(Number(btn.dataset.tm)));
  } catch (e) { toast(e.message || "That didn’t work."); }
  btn.removeAttribute("aria-busy");
}
/* Wanted, passed or rated: the film is now one of yours. Horror is also counted for the nightly rebuild. */
function keepBrowsed(id) {
  const f = BY.get(id);
  if (!f || !f.browse || FILMS.includes(f)) return;
  FILMS.push(f);
  if (!f.nh && f.tm) api("POST", "/api/find/" + f.tm, {}).catch(() => { /* counting is best effort */ });
}
function wireBrowse() {
  const v = $("view-browse");
  v.addEventListener("click", e => {
    const s = e.target.closest("[data-scope]");
    if (s) {
      if (br.scope === s.dataset.scope) return;
      br.scope = s.dataset.scope; br.genre = "";
      renderBrowse();
      return;
    }
    if (e.target.closest("[data-more]")) { brLoad(true); return; }
    const c = e.target.closest("[data-tm]");
    if (c) brOpen(c);
  });
  v.addEventListener("change", e => {
    const t = e.target, k = {brSort: "sort", brWhen: "when", brGenre: "genre", brLang: "lang", brMine: "mine"}[t.id];
    if (!k) return;
    br[k] = k === "mine" ? t.value === "1" : t.value;
    renderBrowse();
    const again = $(t.id);
    if (again) again.focus();
  });
  v.addEventListener("input", e => {
    if (e.target.id !== "bq") return;
    br.q = e.target.value;
    v.querySelector(".pills").hidden = br.q.trim().length >= 2;
    clearTimeout(br.timer);
    br.timer = setTimeout(() => { if (br.key !== brQuery()) brLoad(); }, 450);
  });
  v.addEventListener("keydown", e => { if (e.target.id === "bq" && e.key === "Enter") e.target.blur(); });
}
document.addEventListener("DOMContentLoaded", wireBrowse, {once: true});
