"use strict";
/* What you've done with the films you've seen: the diary (which days you watched them, and a note only you can see), your
   own lists (ordered if you like, private until you make a link), and Rewind, a look back over a year.
   Diary dates and notes travel with a film's entry (e.d, newest first, and e.n), so they sync like a rating. Lists are kept
   in this browser and, signed in, in your account (/api/mylists), newest change wins.
   Uses globals from app.js, account.js, together.js and extras.js. */

const longDay = d => new Date(d + "T12:00:00Z").toLocaleDateString(LOC(), {day: "numeric", month: "short", year: "numeric"});
const localDay = () => { const n = new Date(); return new Date(n - n.getTimezoneOffset() * 6e4).toISOString().slice(0, 10); };
/* Rated, Diary, Lists and Rewind share one tab. */
const subnav = cur => `<nav class="seg subnav" aria-label="Your films">${[["rated", "Ratings"], ["diary", "Diary"], ["mylists", "Lists"], ["rewind", "Rewind"]]
  .map(([k, l]) => `<a href="/#${k}"${k === cur ? ' aria-current="page"' : ""}>${l}</a>`).join("")}</nav>`;

/* ---------- The diary ---------- */
/* Films someone has just said they watched tonight (Watched it on a shared list, or tonight's plan): their score goes in
   the diary without being asked. */
const watchedTonight = new Set();
/* Change a film's diary without disturbing the page. */
function patchDiary(id, patch, quiet) {
  const e = eff(id);
  if (!isDone(e)) return;
  const n = Object.assign({}, e, patch, {t: nowISO()});
  if (!n.d || !n.d.length) { if (e.d && e.d.length) n.d = []; else delete n.d; }  // an empty list tells the server to clear it
  if (!n.n && !e.n) delete n.n;
  state.films[id] = n;
  saveLocal();
  queuePush([id]);
  if (!quiet) refresh({keepBar: true});
}
function logDay(id, day) {
  const e = eff(id), d = [...new Set([day].concat(e.d || []))].sort().reverse().slice(0, 60);
  patchDiary(id, {d});
}
function diaryHTML(f) {
  const e = eff(f.id);
  if (!isDone(e)) return "";
  const d = e.d || [], today = localDay();
  return `<h4>Your diary</h4><div class="dy">
      ${d.length ? `<ul class="dy-dates">${d.map((x, i) => `<li>${esc(longDay(x))}${i < d.length - 1 ? " <small>rewatch</small>" : ""}<button type="button" data-dy="drop" data-d="${x}" aria-label="Take ${esc(longDay(x))} out of your diary">×</button></li>`).join("")}</ul>` : ""}
      <div class="btns left">${d.includes(today) ? "" : `<button type="button" class="act" data-dy="today">Watched it today</button>`}
        <label class="dy-on">${d.length ? "Another day" : "Or another day"} <input type="date" id="dyOn" max="${today}"></label></div>
      <label class="dy-l" for="dyNote">Notes, only for you</label><textarea id="dyNote" rows="3" maxlength="1000" placeholder="Who you watched it with, what got you">${esc(e.n || "")}</textarea></div>`;
}
/* Every diary entry, newest first: [day, film id, whether it was a rewatch]. */
function diaryRows() {
  const out = [];
  for (const [id, e] of Object.entries(state.films)) if (isDone(e) && e.d) e.d.forEach((d, i) => out.push([d, id, i < e.d.length - 1]));
  return out.filter(r => BY.has(r[1])).sort((a, b) => b[0].localeCompare(a[0]) || String(eff(b[1]).t).localeCompare(String(eff(a[1]).t)));
}
/* Films you scored that have no date: the day you scored them is a fair guess, except for ones brought in together. */
function undated() {
  const byDay = new Map(), list = [];
  for (const [id, e] of Object.entries(state.films)) {
    if (!isDone(e) || (e.d && e.d.length) || e.src || !e.t || !BY.has(id)) continue;
    const day = String(e.t).slice(0, 10);
    byDay.set(day, (byDay.get(day) || 0) + 1);
    list.push([id, day]);
  }
  return list.filter(([, day]) => byDay.get(day) <= 4);
}
function renderDiary() {
  const box = $("diary"), rows = diaryRows(), y = localDay().slice(0, 4), year = rows.filter(r => r[0].startsWith(y));
  const mins = year.reduce((n, r) => n + (BY.get(r[1]).rn || 0), 0), guess = undated();
  let month = "";
  box.innerHTML = subnav("diary") + `<div class="tg-intro"><h2>Diary</h2>
      <p class="sub">${rows.length ? `${plural(year.length, "film")} this year${mins ? `, ${Math.round(mins / 60)} hours of it` : ""}.` : "The days you watched things, and what you thought. Only you can see it."}</p>
      ${guess.length ? `<p class="note">${plural(guess.length, "film")} you’ve scored ${guess.length === 1 ? "has" : "have"} no date. <button type="button" class="linkish" data-dy="guess">Use the day you scored ${guess.length === 1 ? "it" : "them"}</button></p>` : ""}</div>` +
    (rows.length ? `<div class="list">${rows.slice(0, ui.shown * 3).map(([d, id, again]) => {
      const f = BY.get(id), e = eff(id), m = d.slice(0, 7);
      const head = m === month ? "" : `<div class="sect"><h2>${esc(new Date(d + "T12:00:00Z").toLocaleDateString(LOC(), {month: "long", year: "numeric"}))}</h2><span>${plural(rows.filter(r => r[0].startsWith(m)).length, "film")}</span></div>`;
      month = m;
      return head + rowHTML(f, {left: `<div class="m day"><b>${Number(d.slice(8))}</b><small>${esc(new Date(d + "T12:00:00Z").toLocaleDateString(LOC(), {weekday: "short"}))}</small></div>`,
        line: `${e.s ? `<span><b class="${scoreClass(e.s)}">${e.s}/10</b> ${esc(SCORE_WORD[e.s])}</span>` : ""}${again ? "<span>Rewatch</span>" : ""}${e.n ? `<span class="dy-n">${esc(e.n)}</span>` : ""}`,
        acts: `<button type="button" class="act quiet" data-act="open">Edit</button>`});
    }).join("")}</div>${rows.length > ui.shown * 3 ? `<button type="button" class="more" data-dy="more">Show more</button>` : ""}`
      : `<p class="empty">Nothing yet. Score a film and choose <b>Watched today</b>, or open one you’ve seen and give it a date. Coming from Letterboxd? <button type="button" class="linkish" data-act="import">Import your diary</button> with your ratings.</p>`);
}

/* ---------- Your lists ---------- */
const KEY_LISTS = "dread.lists.v1", ML_MAX = 60, ML_FILMS = 100;
const ml = {lists: [], uid: null, loaded: false, timer: null, theirs: null, err: null, q: ""};
const mlKey = () => acct.user ? KEY_LISTS + "." + acct.user.id : KEY_LISTS;
const mlLive = () => ml.lists.filter(l => !l.gone);
const mlOf = id => ml.lists.find(l => l.id === id && !l.gone);
const mlStore = () => store.set(mlKey(), ml.lists);
const newId = () => { const b = crypto.getRandomValues(new Uint8Array(9)); return btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_"); };
function cleanLists(v) {
  return (Array.isArray(v) ? v : []).filter(l => l && /^[A-Za-z0-9_-]{12}$/.test(l.id) && (l.gone || (typeof l.name === "string" && Array.isArray(l.films))))
    .map(l => l.gone ? {id: l.id, gone: 1, dirty: 1} : {id: l.id, name: l.name.slice(0, 60), note: String(l.note || "").slice(0, 400), ranked: l.ranked === false ? false : true, public: !!l.public, hidden: !!l.hidden,
      films: l.films.filter(f => f && FILM_ID_RE.test(f.id)).slice(0, ML_FILMS).map(f => ({id: f.id, f: f.f})), t: String(l.t || ""), dirty: l.dirty ? 1 : 0});
}
/* This browser's copy, then the account's: whichever changed last wins, list by list. */
function loadMyLists() {
  const uid = acct.user ? acct.user.id : "";
  if (ml.uid !== uid) { ml.uid = uid; ml.loaded = false; ml.lists = cleanLists(store.get(mlKey())); }
  if (!acct.user || ml.loaded || ml.loading) return;
  ml.loading = true;
  api("GET", "/api/mylists").then(r => {
    if (!acct.user || acct.user.id !== uid) return;
    const mine = new Map(ml.lists.map(l => [l.id, l])), out = [];
    for (const s of cleanLists(r.lists)) {
      const cur = mine.get(s.id);
      mine.delete(s.id);
      out.push(cur && cur.dirty && (cur.gone || cur.t > s.t) ? cur : s);
    }
    ml.lists = out.concat([...mine.values()].filter(l => l.dirty && !l.gone));  // made here and not sent yet
    ml.loaded = true;
    mlStore();
    pushLists();
    if (ui.view === "mylists" || ui.film) refresh({keepBar: true});
  }).catch(() => {}).finally(() => { ml.loading = false; });
}
async function pushLists() {
  if (!acct.user || ml.pushing) return;
  ml.pushing = true;
  try {
    for (const l of ml.lists.filter(l => l.dirty)) {
      const t = l.t;
      if (l.gone) { await api("DELETE", "/api/mylists/" + l.id); ml.lists = ml.lists.filter(x => x !== l); }
      else {
        const r = await api("PUT", "/api/mylists/" + l.id, {name: l.name, note: l.note, ranked: l.ranked, public: l.public, films: l.films, t});
        if (l.t === t) l.dirty = 0;
        l.hidden = !!r.hidden;
      }
    }
    ml.err = null;
  } catch (e) {
    ml.err = e.status === 0 ? "Offline: your lists will save when you’re back online." : e.message;
    if (e.status === 400) toast(e.message);
  }
  ml.pushing = false;
  mlStore();
}
/* Change a list: keep it here at once, send it soon. */
function saveList(l, patch, quiet) {
  Object.assign(l, patch, {t: nowISO(), dirty: 1});
  if (!ml.lists.includes(l)) ml.lists.unshift(l);
  mlStore();
  clearTimeout(ml.timer);
  ml.timer = setTimeout(pushLists, 700);
  if (!quiet) refresh({keepBar: true});
}
/* Lists made before signing in come along with the rest. */
function adoptGuestLists() {
  const guest = cleanLists(store.get(KEY_LISTS)).filter(l => !l.gone);
  if (!acct.user || !guest.length) return;
  loadMyLists();
  const have = new Set(ml.lists.map(l => l.id));
  guest.filter(l => !have.has(l.id)).forEach(l => ml.lists.push(Object.assign(l, {dirty: 1})));
  store.del(KEY_LISTS);
  mlStore();
  pushLists();
}
function addToList(l, id) {
  if (l.films.some(x => x.id === id)) return false;
  if (l.films.length >= ML_FILMS) { toast(`A list holds ${ML_FILMS} films. Take one off first.`); return false; }
  const f = Object.assign({}, snap(BY.get(id)));
  delete f.d; delete f.jw; delete f.o;
  saveList(l, {films: l.films.concat([{id, f}])}, true);
  return true;
}
function makeList(name, ids) {
  if (mlLive().length >= ML_MAX) { toast(`You can have up to ${ML_MAX} lists.`); return null; }
  const l = {id: newId(), name: name.trim().slice(0, 60), note: "", ranked: true, public: false, films: []};
  saveList(l, {}, true);
  (ids || []).forEach(id => addToList(l, id));
  return l;
}
const listURL = l => `${location.origin}/l/${l.id}`;
const topRated = n => FILMS.filter(f => (eff(f.id).s || 0) >= 7).sort((a, b) => eff(b.id).s - eff(a.id).s || quality(b) - quality(a)).slice(0, n).map(f => f.id);

function renderMyLists() {
  loadMyLists();
  const box = $("mylists");
  if (ui.theirs) { renderTheirs(box); return; }
  if (ui.myList) { renderOneList(box); return; }
  const lists = mlLive().sort((a, b) => String(b.t).localeCompare(String(a.t))), top = topRated(10);
  box.innerHTML = subnav("mylists") + `<div class="tg-intro"><h2>Your lists</h2>
      <p class="sub">Your top ten, films for a rainy Sunday, slashers in order. Private until you share the link.</p></div>
    ${lists.length ? `<ul class="tg-lists">${lists.map(l => `<li><a href="/#mylists/${esc(l.id)}"><b>${esc(l.name)}</b><span>${plural(l.films.length, "film")}${l.public ? " · public" : ""}${l.hidden ? " · hidden, being looked at" : ""}</span></a></li>`).join("")}</ul>` : ""}
    <div class="group"><form id="fMyList" class="row newlist" novalidate><label for="mlName">New list</label><input id="mlName" type="text" maxlength="60" placeholder="e.g. Best endings"><button type="submit" class="btn">Create</button></form>
      ${top.length >= 5 && !lists.some(l => /^my top/i.test(l.name)) ? `<div class="btns left"><button type="button" class="btn ghost" data-ml="top">Start with my top ${top.length}</button></div>` : ""}</div>
    ${ml.err ? `<p class="err">${esc(ml.err)}</p>` : ""}
    <p class="hint">Watching with other people? <a href="/#together">Together</a> makes a list you share, ranked for everyone on it.</p>`;
}
function renderOneList(box) {
  const l = mlOf(ui.myList);
  if (!l) { box.innerHTML = subnav("mylists") + `<p class="back"><a href="/#mylists">← Your lists</a></p><p class="empty">${ml.loading ? "Loading…" : "That list isn’t here any more."}</p>`; return; }
  const n = l.films.length;
  box.innerHTML = subnav("mylists") + `<p class="back"><a href="/#mylists">← Your lists</a></p>
    <div class="tg-title"><h2>${esc(l.name)}</h2><button type="button" class="act quiet" data-ml="edit">Edit</button></div>
    ${l.note ? `<p class="sub">${esc(l.note)}</p>` : ""}
    ${l.hidden ? `<p class="note">Someone has reported this list, so its public page is hidden while it’s looked at.</p>` : ""}
    <div class="btns left"><button type="button" class="btn" data-ml="share"${n ? "" : " disabled"}>${l.public ? "Share" : "Make a link to share"}</button>
      ${l.public ? `<button type="button" class="btn ghost" data-ml="private">Make it private</button>` : ""}<button type="button" class="btn ghost danger" data-ml="delete">Delete</button></div>
    <label class="sw ml-rank"><span>Number the films<small>For lists where the order matters</small></span><input type="checkbox" class="tog" id="mlRanked"${l.ranked ? " checked" : ""}></label>
    <div class="ml-add"><label for="mlAdd">Add a film</label><input type="search" id="mlAdd" placeholder="Type a title" autocomplete="off" spellcheck="false" enterkeyhint="search" value="${esc(ml.q)}"><div id="mlHits">${hitsHTML(l)}</div></div>
    ${n ? `<div class="list">${l.films.map((x, i) => {
      const f = filmFor(x.id, x.f);
      return f ? rowHTML(f, {left: l.ranked ? `<div class="m rank"><b>${String(i + 1).padStart(2, "0")}</b></div>` : null,
        acts: `<button type="button" class="act" data-ml="up" aria-label="Move ${esc(f.t)} up"${i ? "" : " disabled"}>↑</button><button type="button" class="act" data-ml="down" aria-label="Move ${esc(f.t)} down"${i < n - 1 ? "" : " disabled"}>↓</button><button type="button" class="act quiet" data-ml="off">Remove</button>`}) : "";
    }).join("")}</div>` : `<p class="empty">Nothing on it yet. Search above, or use <b>Add to a list</b> in any film’s details.${topRated(10).length >= 5 ? ` <button type="button" class="linkish" data-ml="fill">Fill it with my highest scores</button>` : ""}</p>`}`;
}
function hitsHTML(l) {
  const q = ml.q;
  if (foldKey(q).length < 2) return "";
  const on = new Set(l.films.map(x => x.id));
  const hits = FILMS.filter(f => !on.has(f.id) && matchesQuery(f, q)).sort((a, b) => relevance(b, q) - relevance(a, q) || (b.iv || b.vc * 30 || 0) - (a.iv || a.vc * 30 || 0)).slice(0, 6);
  return hits.length ? `<ul class="ml-hits">${hits.map(f => `<li data-id="${esc(f.id)}">${posterHTML(f, "pst", 34, 51)}<span>${esc(f.t)} <small>${esc(f.y || "")}</small></span><button type="button" class="act" data-ml="add">Add</button></li>`).join("")}</ul>` : `<p class="hint">Nothing here matches. Films from outside the Dread List can be added from Browse first.</p>`;
}
/* Somebody else's public list, opened in the app from its page: with your matches, and where you can watch each one. */
function renderTheirs(box) {
  const id = ui.theirs;
  if (!ml.theirs || ml.theirs.id !== id) {
    box.innerHTML = `<p class="boot">Loading the list…</p>`;
    if (ml.fetching === id) return;
    ml.fetching = id;
    api("GET", "/api/l/" + id).then(r => { ml.theirs = r; }).catch(e => { ml.theirs = {id, err: e.message}; }).finally(() => { ml.fetching = null; if (ui.theirs === id) refresh({keepBar: true}); });
    return;
  }
  const l = ml.theirs;
  if (l.err) { box.innerHTML = `<p class="empty">${esc(l.err)}</p><p><a class="btn" href="/#mylists">Your lists</a></p>`; return; }
  const films = l.films.map(x => filmFor(x.id, x.f)).filter(Boolean), tonight = films.filter(f => avail(f).tonight && !isDone(eff(f.id))).length;
  box.innerHTML = `<div class="tg-intro"><h2>${esc(l.name)}</h2><p class="sub">By ${l.profile ? `<a href="/u/${esc(l.by)}">@${esc(l.by)}</a>` : "@" + esc(l.by)}. ${plural(films.length, "film")}${noInfo() ? "" : `, ${tonight} you haven’t seen and can watch tonight`}.</p>${l.note ? `<p>${esc(l.note)}</p>` : ""}
      <div class="btns left"><button type="button" class="btn" data-ml="copy">Save a copy to my lists</button><button type="button" class="btn ghost" data-ml="want">Want the ones I haven’t seen</button></div></div>
    <div class="list">${films.map((f, i) => rowHTML(f, l.ranked ? {left: `<div class="m rank"><b>${String(i + 1).padStart(2, "0")}</b></div>`} : null)).join("")}</div>
    <p class="hint"><button type="button" class="linkish" data-report="list" data-target="${esc(l.id)}">Report this list</button></p>`;
}
/* In a film's details: tick it on or off any of your lists. */
function myListsHTML(f) {
  loadMyLists();
  const lists = mlLive().sort((a, b) => String(b.t).localeCompare(String(a.t))).slice(0, 12);
  return `<h4>Your lists</h4><div class="tagrow">${lists.map(l => `<button type="button" class="tag" data-ml="toggle" data-list="${esc(l.id)}" aria-pressed="${l.films.some(x => x.id === f.id)}">${esc(l.name)}</button>`).join("")}<button type="button" class="tag" data-ml="new">New list…</button></div>`;
}

/* ---------- Rewind ---------- */
const rw = {year: null};
/* What was watched in a year: from the diary, or from the days things were scored when there's little in the diary. */
function rewindOf(year) {
  const days = diaryRows().filter(r => r[0].startsWith(year));
  if (days.length >= 3) return {by: "watched", rows: days};
  const scored = Object.entries(state.films).filter(([id, e]) => e.s && !e.src && String(e.t || "").startsWith(year) && BY.has(id)).map(([id, e]) => [e.t.slice(0, 10), id, false]);
  return {by: "scored", rows: scored.length > days.length ? scored : days};
}
function rewindYears() {
  const ys = new Set(diaryRows().map(r => r[0].slice(0, 4)));
  for (const e of Object.values(state.films)) if (e.s && !e.src && e.t) ys.add(String(e.t).slice(0, 4));
  return [...ys].filter(y => rewindOf(y).rows.length >= 3).sort().reverse();
}
const tally = xs => { const m = new Map(); xs.forEach(x => x && m.set(x, (m.get(x) || 0) + 1)); return [...m].sort((a, b) => b[1] - a[1]); };
function rewindStats(year) {
  const {by, rows} = rewindOf(year), films = [...new Set(rows.map(r => r[1]))].map(id => BY.get(id));
  const scored = films.filter(f => eff(f.id).s), mins = rows.reduce((n, r) => n + (BY.get(r[1]).rn || 0), 0);
  const days = [...new Set(rows.map(r => r[0]))].sort();
  let run = 0, best = 0, last = "";
  for (const d of days) { run = last && addDays(last, 1) === d ? run + 1 : 1; best = Math.max(best, run); last = d; }
  const pick = (cmp, ok = () => true) => scored.filter(ok).sort(cmp)[0];
  const tags = tally(films.flatMap(f => ((f.tg || []).length ? f.tg : f.ta || []).slice(0, 4))).filter(t => TAGS[t[0]]);
  const months = tally(rows.map(r => r[0].slice(0, 7)));
  const mean = (fs, k) => fs.reduce((n, f) => n + dial(f, k), 0) / fs.length;
  const known = films.filter(hasDials), all = FILMS.filter(hasDials);
  const lean = known.length >= 3 ? DIALS.map(([k, l]) => [l.toLowerCase(), mean(known, k) - mean(all, k)]).sort((a, b) => b[1] - a[1]) : [];
  return {by, year, n: rows.length, films, hours: Math.round(mins / 60), avg: scored.length ? scored.reduce((n, f) => n + eff(f.id).s, 0) / scored.length : 0,
    run: by === "watched" ? best : 0, top: pick((a, b) => eff(b.id).s - eff(a.id).s || quality(b) - quality(a)),
    worst: pick((a, b) => eff(a.id).s - eff(b.id).s, f => eff(f.id).s <= 4), rare: films.filter(f => f.deep || (f.iv && f.iv < 8000)).sort((a, b) => (a.iv || a.vc * 30 || 0) - (b.iv || b.vc * 30 || 0))[0],
    tags: tags.slice(0, 3), dirs: tally(films.flatMap(f => (f.dir || []).slice(0, 2))).filter(d => d[1] > 1).slice(0, 3), langs: new Set(films.map(f => f.lg).filter(Boolean)).size,
    month: months[0] && months.length > 1 ? months[0] : null, oldest: films.filter(f => f.y).sort((a, b) => a.y - b.y)[0], lean: lean.length && lean[0][1] >= 0.4 ? lean[0][0] : "", less: lean.length && lean[6][1] <= -0.4 ? lean[6][0] : "",
    best: scored.slice().sort((a, b) => eff(b.id).s - eff(a.id).s || quality(b) - quality(a)).slice(0, 5)};
}
function renderRewind() {
  const box = $("rewind"), years = rewindYears();
  if (!years.length) {
    box.innerHTML = subnav("rewind") + `<div class="tg-intro"><h2>Rewind</h2><p class="sub">Your year in horror: how many, how long, the best and the worst of it.</p></div>
      <p class="empty">Score or log three films and your year appears here. <a href="/#for">Find one</a></p>`;
    return;
  }
  if (!years.includes(rw.year)) rw.year = years[0];
  const s = rewindStats(rw.year), film = f => `<button type="button" class="linkish" data-act="openid" data-id2="${esc(f.id)}">${esc(f.t)}</button>`;
  const fact = (k, v) => v ? `<li><span>${k}</span><b>${v}</b></li>` : "";
  box.innerHTML = subnav("rewind") + `<div class="tg-intro"><h2>Your ${esc(rw.year)} in horror</h2>
      ${years.length > 1 ? `<div class="seg" role="group" aria-label="Year">${years.slice(0, 6).map(y => `<button type="button" data-rw="year" data-y="${y}" aria-pressed="${y === rw.year}">${y}</button>`).join("")}</div>` : ""}</div>
    <div class="stats"><div><b>${s.n}</b><span>${s.n === 1 ? "film" : "films"} ${s.by}</span></div>${s.hours ? `<div><b>${s.hours}</b><span>hours</span></div>` : ""}${s.avg ? `<div><b>${s.avg.toFixed(1)}</b><span>average score</span></div>` : ""}${s.run > 1 ? `<div><b>${s.run}</b><span>nights in a row</span></div>` : ""}</div>
    ${s.lean || s.less ? `<p class="lede">More ${esc(s.lean || "of everything")} than most${s.less ? `, and less ${esc(s.less)}` : ""}.</p>` : ""}
    <ul class="rw-facts">${fact("Film of the year", s.top && `${film(s.top)} <small>${eff(s.top.id).s}/10</small>`)}${fact("Never again", s.worst && `${film(s.worst)} <small>${eff(s.worst.id).s}/10</small>`)}
      ${fact("Mostly", s.tags.map(t => esc(TAGS[t[0]].toLowerCase())).join(", "))}${fact("Kept going back to", s.dirs.map(d => esc(d[0])).join(", "))}
      ${fact("The one hardly anyone’s seen", s.rare && film(s.rare))}${fact("Oldest", s.oldest && `${film(s.oldest)} <small>${s.oldest.y}</small>`)}
      ${fact("Languages", s.langs ? plural(s.langs + 1, "language") : "")}${fact("Biggest month", s.month && `${esc(new Date(s.month[0] + "-15T12:00:00Z").toLocaleDateString(LOC(), {month: "long"}))} <small>${plural(s.month[1], "film")}</small>`)}</ul>
    <div class="btns left"><button type="button" class="btn" data-rw="share">Make a picture to share</button>${s.best.length >= 5 ? `<button type="button" class="btn ghost" data-rw="list">Save the best as a list</button>` : ""}</div>
    ${s.by === "scored" ? `<p class="hint">Counted from the days you scored things. <a href="/#diary">Your diary</a> makes it exact.</p>` : ""}`;
}
async function drawRewind(s) {
  const W = 1080, H = 1350, c = document.createElement("canvas"), ctx = c.getContext("2d");
  c.width = W; c.height = H;
  try { await Promise.all(["400 120px VT323", "600 64px 'IBM Plex Sans'", "400 34px 'IBM Plex Sans'"].map(x => document.fonts.load(x))); } catch (e) { /* system fonts will do */ }
  const INK = "#EFE6B8", MUTED = "#9E9671", HI = "#E9D66B", REC = "#FF4433", SANS = "'IBM Plex Sans', system-ui, sans-serif";
  ctx.fillStyle = "#12110C"; ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = "rgba(0,0,0,.2)";
  for (let y = 0; y < H; y += 6) ctx.fillRect(0, y, W, 2);
  ctx.strokeStyle = "rgba(239,230,184,.5)"; ctx.lineWidth = 4;
  for (const [x, y, dx, dy] of [[48, 48, 1, 1], [W - 48, 48, -1, 1], [48, H - 48, 1, -1], [W - 48, H - 48, -1, -1]]) { ctx.beginPath(); ctx.moveTo(x, y + dy * 60); ctx.lineTo(x, y); ctx.lineTo(x + dx * 60, y); ctx.stroke(); }
  ctx.textBaseline = "alphabetic";
  ctx.fillStyle = REC; ctx.beginPath(); ctx.arc(112, 128, 15, 0, 7); ctx.fill();
  ctx.fillStyle = INK; ctx.font = "400 64px VT323, monospace"; ctx.fillText(`MY ${s.year} IN HORROR`, 144, 148);
  // The numbers
  const nums = [[String(s.n), s.n === 1 ? "film" : "films"], s.hours ? [String(s.hours), "hours"] : null, s.avg ? [s.avg.toFixed(1), "average"] : null].filter(Boolean);
  nums.forEach(([n, l], i) => {
    const x = 96 + i * 310;
    ctx.fillStyle = HI; ctx.font = "400 210px VT323, monospace"; ctx.fillText(n, x - 6, 345);
    ctx.fillStyle = MUTED; ctx.font = `400 34px ${SANS}`; ctx.fillText(l, x, 395);
  });
  // The best of it
  let x = 96;
  for (const f of s.best.slice(0, 4)) {
    const src = posterSrc(f, false);
    let im = null;
    if (src) { try { im = await loadImg(src); } catch (e) { im = null; } }
    if (im) ctx.drawImage(im, x, 450, 206, 292); else { ctx.fillStyle = "#0D0C08"; ctx.fillRect(x, 450, 206, 292); }
    ctx.fillStyle = HI; ctx.font = "400 56px VT323, monospace"; ctx.fillText(`${eff(f.id).s}/10`, x, 794);
    x += 228;
  }
  let y = 880;
  const line = (k, v) => { if (!v) return; ctx.fillStyle = MUTED; ctx.font = `400 32px ${SANS}`; ctx.fillText(k, 96, y); ctx.fillStyle = INK; ctx.font = `600 44px ${SANS}`; ctx.fillText(wrapText(ctx, v, W - 192, 1)[0] || "", 96, y + 52); y += 112; };
  line("Film of the year", s.top && s.top.t);
  line("Mostly", s.tags.map(t => TAGS[t[0]].toLowerCase()).join(", "));
  line(s.run > 2 ? "Nights in a row" : "More than most", s.run > 2 ? String(s.run) : s.lean);
  ctx.fillStyle = INK; ctx.font = "400 58px VT323, monospace"; ctx.fillText("dreadlist.co.uk", 96, H - 96);
  if (acct.user) { ctx.textAlign = "right"; ctx.fillStyle = MUTED; ctx.font = "400 44px VT323, monospace"; ctx.fillText("@" + acct.user.handle, W - 96, H - 96); ctx.textAlign = "left"; }
  return new Promise(ok => c.toBlob(ok, "image/png"));
}
async function shareRewind() {
  const s = rewindStats(rw.year), d = $("xDlg");
  d.dataset.kind = "rewind";
  $("x-h").textContent = `Your ${s.year} in horror`;
  $("xBox").innerHTML = `<p class="hint">Making the picture…</p>`;
  showDlg(d);
  try {
    const blob = await drawRewind(s), file = new File([blob], `dread-list-${s.year}.png`, {type: "image/png"}), url = URL.createObjectURL(blob);
    const can = !!(navigator.canShare && navigator.canShare({files: [file]}));
    $("xBox").innerHTML = `<img class="card-img" src="${url}" alt="${esc(`My ${s.year} in horror: ${plural(s.n, "film")}`)}" width="540" height="675">
      <div class="btns left card-btns">${can ? `<button type="button" class="btn" id="rwShare">Share picture</button>` : ""}<a class="btn${can ? " ghost" : ""}" href="${url}" download="${file.name}">Save picture</a></div>`;
    if (can) $("rwShare").addEventListener("click", () => navigator.share({files: [file], text: `My ${s.year} in horror, on the Dread List: ${location.origin}/`}).catch(() => {}));
    d.addEventListener("close", () => URL.revokeObjectURL(url), {once: true});
  } catch (e) { $("xBox").innerHTML = `<p class="err">Couldn’t make the picture on this device.</p>`; }
}

/* ---------- Reporting and blocking ---------- */
const REPORT_WHY = [["hate", "Hateful"], ["abuse", "Bullying or threatening"], ["sexual", "Sexual"], ["spam", "Spam or advertising"], ["impersonation", "Pretending to be someone"], ["other", "Something else"]];
function openReport(kind, target) {
  const d = $("xDlg");
  d.dataset.kind = "report";
  $("x-h").textContent = kind === "list" ? "Report this list" : `Report @${target}`;
  $("xBox").innerHTML = `<form id="fReport" data-kind="${esc(kind)}" data-target="${esc(target)}" novalidate><p>What’s wrong with it?</p>
      <div class="group">${REPORT_WHY.map(([v, l], i) => `<label class="sw"><span>${l}</span><input type="radio" name="why" value="${v}"${i ? "" : " checked"}></label>`).join("")}</div>
      <div class="btns left"><button type="submit" class="btn">Send report</button></div>
      <p class="hint">They won’t be told who sent it.${kind === "profile" && acct.user ? " You can block them too, from their page." : ""}</p></form>`;
  showDlg(d);
}
function modHTML() {
  return acct.user && acct.user.mod ? `<details class="acct-sec" data-sec="mod"><summary>Reports to look at</summary><ul class="klist" id="modList"><li class="hint">Loading…</li></ul></details>` : "";
}
async function loadMod() {
  const box = $("modList");
  if (!box) return;
  try {
    const rs = (await api("GET", "/api/mod/reports")).reports;
    box.innerHTML = rs.length ? rs.map(r => `<li><span><b>${r.kind === "list" ? esc(r.name) + ", a list by " : ""}@${esc(r.handle)}</b><small>${plural(r.n, "report")}: ${esc(r.reasons.join(", "))}${r.hidden ? " · hidden" : ""}${r.note ? ` · “${esc(r.note)}”` : ""}</small></span>
        <button type="button" class="act" data-mod="keep" data-kind="${esc(r.kind)}" data-target="${esc(r.target)}">It’s fine</button><button type="button" class="act quiet" data-mod="remove" data-kind="${esc(r.kind)}" data-target="${esc(r.target)}">Take it down</button></li>`).join("") : `<li class="hint">Nothing to look at.</li>`;
  } catch (e) { box.innerHTML = `<li class="err">${esc(e.message)}</li>`; }
}
async function loadBlocks() {
  const box = $("blockList");
  if (!box) return;
  try {
    const hs = (await api("GET", "/api/blocks")).blocked;
    box.innerHTML = hs.length ? hs.map(h => `<li><span><b>@${esc(h)}</b></span><button type="button" class="act quiet" data-block="off" data-who="${esc(h)}">Unblock</button></li>`).join("") : `<li class="hint">Nobody. To block someone, open their public page.</li>`;
  } catch (e) { box.innerHTML = `<li class="err">${esc(e.message)}</li>`; }
}

/* ---------- Events ---------- */
async function mlAction(b) {
  const a = b.dataset.ml, row = b.closest("[data-id]"), id = row && row.dataset.id, l = mlOf(b.dataset.list || ui.myList);
  if (a === "top") { const x = makeList("My top " + topRated(10).length, topRated(10)); if (x) go("#mylists/" + x.id); return; }
  if (a === "new") {
    const name = prompt("Name the list");
    if (!name || !name.trim()) return;
    const x = makeList(name, id ? [id] : []);
    if (x) { toast(id ? `Added to ${x.name}` : `Made ${x.name}`); refresh({keepBar: true}); }
    return;
  }
  if (a === "copy") {
    const t = ml.theirs, x = makeList(t.name, t.films.map(f => f.id).filter(fid => BY.has(fid)));
    if (x) { saveList(x, {ranked: t.ranked}, true); go("#mylists/" + x.id); toast("Saved to your lists"); }
    return;
  }
  if (a === "want") {
    const fs = ml.theirs.films.map(x => BY.get(x.id)).filter(f => f && !isDone(eff(f.id)) && !eff(f.id).w && !eff(f.id).x);
    fs.forEach(f => { state.films[f.id] = {t: nowISO(), w: 1, f: snap(f)}; });
    saveLocal(); queuePush(fs.map(f => f.id)); refresh({keepBar: true});
    toast(fs.length ? `Added ${plural(fs.length, "film")} to your watchlist` : "They’re all on your watchlist already, or you’ve seen them");
    return;
  }
  if (!l) return;
  const i = l.films.findIndex(x => x.id === id);
  if (a === "toggle") {
    if (i >= 0) { saveList(l, {films: l.films.filter(x => x.id !== id)}); toast(`Took it off ${l.name}`); }
    else if (addToList(l, id)) { refresh({keepBar: true}); toast(`Added to ${l.name}`); }
  } else if (a === "add") { if (addToList(l, id)) { ml.q = ""; const q = $("mlAdd"); if (q) q.value = ""; refresh({keepBar: true}); const again = $("mlAdd"); if (again) again.focus(); } }
  else if (a === "off") saveList(l, {films: l.films.filter(x => x.id !== id)});
  else if ((a === "up" && i > 0) || (a === "down" && i >= 0 && i < l.films.length - 1)) {
    const films = l.films.slice(), j = a === "up" ? i - 1 : i + 1;
    [films[i], films[j]] = [films[j], films[i]];
    saveList(l, {films});
    const again = document.querySelector(`#mylists [data-id="${CSS.escape(id)}"] [data-ml="${a}"]:not([disabled])`) || document.querySelector(`#mylists [data-id="${CSS.escape(id)}"] [data-ml]:not([disabled])`);
    if (again) again.focus({preventScroll: true});
  } else if (a === "fill") { topRated(10).forEach(x => addToList(l, x)); refresh({keepBar: true}); }
  else if (a === "edit") {
    const d = $("xDlg");
    d.dataset.kind = "mylist";
    $("x-h").textContent = "Edit the list";
    $("xBox").innerHTML = `<form id="fEditList" data-list="${esc(l.id)}" novalidate><label class="dy-l" for="elName">Name</label><input id="elName" type="text" maxlength="60" value="${esc(l.name)}"><label class="dy-l" for="elNote">Description, if you like</label><textarea id="elNote" rows="3" maxlength="400">${esc(l.note)}</textarea><div class="btns left"><button type="submit" class="btn">Save</button></div></form>`;
    showDlg(d);
  } else if (a === "delete") {
    if (!confirm(`Delete ${l.name}? Your ratings stay.`)) return;
    if (acct.user) Object.assign(l, {gone: 1, dirty: 1}); else ml.lists = ml.lists.filter(x => x !== l);
    mlStore(); pushLists(); go("#mylists"); toast(`Deleted ${l.name}`);
  } else if (a === "private") { saveList(l, {public: false}); toast("Private again. The link no longer works."); }
  else if (a === "share") {
    if (!acct.user) { toast("Make an account first, so the link has somewhere to live."); openAuth("start"); return; }
    if (!l.public) { saveList(l, {public: true}, true); clearTimeout(ml.timer); await pushLists(); refresh({keepBar: true}); if (l.dirty) { saveList(l, {public: false}, true); refresh({keepBar: true}); return; } }
    await shareLink({title: l.name, text: `${l.name}, on the Dread List`, url: listURL(l)});
  }
}
function wireDiary() {
  document.addEventListener("click", async e => {
    const t = e.target.closest("[data-dy], [data-ml], [data-rw], [data-report], [data-block], [data-mod]");
    if (!t || t.disabled) return;
    try {
      if (t.dataset.dy) {
        const a = t.dataset.dy, id = ui.film;
        if (a === "today" && id) { logDay(id, localDay()); toast("In your diary for today"); }
        else if (a === "drop" && id) patchDiary(id, {d: (eff(id).d || []).filter(d => d !== t.dataset.d)});
        else if (a === "guess") {
          const g = undated();
          for (const [fid, day] of g) state.films[fid] = Object.assign({}, state.films[fid], {d: [day], t: nowISO()});
          saveLocal(); queuePush(g.map(x => x[0])); refresh({keepBar: true});
          toast(`Dated ${plural(g.length, "film")}`);
        } else if (a === "more") { ui.shown += PAGE; refresh({keepBar: true}); }
      } else if (t.dataset.ml) await mlAction(t);
      else if (t.dataset.rw === "year") { rw.year = t.dataset.y; refresh({keepBar: true}); }
      else if (t.dataset.rw === "share") await shareRewind();
      else if (t.dataset.rw === "list") { const s = rewindStats(rw.year), x = makeList(`Best of my ${s.year}`, s.best.concat(topOf(s)).map(f => f.id)); if (x) go("#mylists/" + x.id); }
      else if (t.dataset.report) openReport(t.dataset.report, t.dataset.target);
      else if (t.dataset.block) {
        const who = t.dataset.who, on = t.dataset.block === "on";
        if (on && !confirm(`Block @${who}? You won’t see each other’s public pages, and they’ll come off any shared list you own.`)) return;
        await api(on ? "PUT" : "DELETE", "/api/blocks/" + encodeURIComponent(who));
        toast(on ? `Blocked @${who}` : `Unblocked @${who}`);
        if (on) { invalidateLists(); go("#for"); } else loadBlocks();
      } else if (t.dataset.mod) { await api("POST", "/api/mod/reports", {kind: t.dataset.kind, target: t.dataset.target, action: t.dataset.mod}); loadMod(); }
    } catch (err) { toast(err.message || "That didn’t work."); }
  });
  document.addEventListener("change", e => {
    const t = e.target, l = mlOf(ui.myList);
    if (t.id === "dyOn" && ui.film && /^\d{4}-\d{2}-\d{2}$/.test(t.value) && t.value <= localDay() && t.value >= "1900-01-01") { logDay(ui.film, t.value); toast(`In your diary for ${longDay(t.value)}`); }
    else if (t.id === "mlRanked" && l) saveList(l, {ranked: t.checked});
  });
  let noteTimer = null;
  const keepNote = () => { const t = $("dyNote"); if (t && ui.film && (eff(ui.film).n || "") !== t.value.trim()) patchDiary(ui.film, {n: t.value.trim()}, true); };
  document.addEventListener("input", e => {
    if (e.target.id === "dyNote") { clearTimeout(noteTimer); noteTimer = setTimeout(keepNote, 900); }
    else if (e.target.id === "mlAdd") { ml.q = e.target.value; const l = mlOf(ui.myList); if (l) $("mlHits").innerHTML = hitsHTML(l); }
  });
  document.addEventListener("focusout", e => { if (e.target.id === "dyNote") { clearTimeout(noteTimer); keepNote(); } });
  document.addEventListener("submit", async e => {
    const f = e.target;
    if (f.id === "fMyList") {
      e.preventDefault();
      const name = $("mlName").value.trim();
      if (!name) { $("mlName").focus(); return; }
      const l = makeList(name);
      if (l) { $("mlName").value = ""; go("#mylists/" + l.id); }
    } else if (f.id === "fEditList") {
      e.preventDefault();
      const l = mlOf(f.dataset.list), name = $("elName").value.trim();
      if (!l || !name) { $("elName").focus(); return; }
      saveList(l, {name: name.slice(0, 60), note: $("elNote").value.trim().slice(0, 400)});
      hideDlg($("xDlg"));
    } else if (f.id === "fReport") {
      e.preventDefault();
      try {
        await api("POST", "/api/report", {kind: f.dataset.kind, target: f.dataset.target, reason: new FormData(f).get("why")});
        $("xBox").innerHTML = `<p>Thanks. Someone will look at it.</p><div class="btns left"><button type="button" class="btn" data-close>Done</button></div>`;
      } catch (err) { toast(err.message); }
    }
  });
  window.addEventListener("online", () => pushLists());
}
const topOf = s => s.films.filter(f => eff(f.id).s >= 8 && !s.best.includes(f)).sort((a, b) => eff(b.id).s - eff(a.id).s).slice(0, 5);
document.addEventListener("DOMContentLoaded", wireDiary, {once: true});
