"use strict";
/* Plan: a run of horror nights, a weekend or a hundred, filled from your best unseen matches (or your watchlist, or a shared list's). Films
   leaving your services come before they go, neighbouring nights differ, long films avoid school nights, and the best
   match is kept for last. The plan is a list of [date, film id] in your settings, so it syncs with your account. Two
   films on one date are a double feature, in the order they're listed.
   Uses globals from app.js, account.js and together.js. */

const PLAN_MAX = 100, PLAN_SIZES = [[3, "3 nights"], [7, "A week"], [13, "13"], [31, "31"], [100, "100"]];
const pl = {nights: 7, from: "", who: "me", mine: true, skip: new Set(), season: ""};
const addDays = (iso, n) => { const d = new Date(iso + "T12:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const planDay = (iso, long) => new Date(iso + "T12:00:00Z").toLocaleDateString(LOC(), long ? {weekday: "short", day: "numeric", month: "short"} : {weekday: "short"});
/* The horror year: runs with a name, soonest first. One that's already under way starts today and keeps its last night. */
function planSeasons() {
  const today = todayISO(), y = Number(today.slice(0, 4));
  return [["xmas", "12 nights of Christmas", "12-25", 12], ["feb", "28 nights of February", "02-01", 28], ["summer", "Summer’s 31 darkest nights", "07-01", 31],
    ["hal", "100 nights to Halloween", "07-24", 100], ["oct", "31 nights of October", "10-01", 31]].map(([key, name, md, n]) => {
    let from = `${y - 1}-${md}`;
    while (addDays(from, n - 1) < today) from = `${Number(from.slice(0, 4)) + 1}-${md}`;
    const last = addDays(from, n - 1), start = from < today ? today : from;
    return {key, name, from: start, last, full: n, nights: Math.round((new Date(last) - new Date(start)) / 864e5) + 1};
  }).sort((a, b) => a.from.localeCompare(b.from) || a.nights - b.nights);
}
/* A plan that runs to the last night of one of them goes by its name: the shortest it fits inside. */
function seasonOf(nights) {
  if (nightCount(nights) < 7) return "";
  const s = planSeasons().filter(s => nights[nights.length - 1][0] === s.last && nights[0][0] >= addDays(s.last, 1 - s.full)).sort((a, b) => a.full - b.full)[0];
  return s ? s.name : "";
}
/* Nights whose film is still known, in date order. */
const planNights = () => (cfg.plan || []).filter(([, id]) => BY.has(id)).sort((a, b) => a[0].localeCompare(b[0]));
const nightCount = nights => new Set(nights.map(n => n[0])).size;
const plannedOn = id => { const n = (cfg.plan || []).find(x => x[1] === id); return n ? n[0] : null; };
const savePlan = nights => setCfg({plan: nights.slice().sort((a, b) => a[0].localeCompare(b[0])).slice(0, PLAN_MAX).map(([d, id]) => BY.has(id) ? [d, id, BY.get(id).t.slice(0, 80)] : [d, id])});

/* ---------- Filling the nights ---------- */
function planSource() {
  if (pl.who === "list" && tg.detail) {
    const mm = memberModels(tg.detail), on = new Set(tg.detail.items.filter(i => !i.watched).map(i => i.id));
    return {score: f => groupScore(f, mm).J + (on.has(f.id) ? 0.8 : 0),
      ok: f => !f.gone && !f.nh && passes(f, {basic: true}) && !hiddenFor(mm, f) && !mm.some(m => doneBy(m, f.id))};
  }
  return {score: f => f._T + (eff(f.id).w ? 0.8 : 0), ok: f => isCandidate(f) && passes(f, {basic: true}) && (pl.who !== "want" || !!eff(f.id).w)};
}
function planCandidates() {
  const src = planSource();
  return FILMS.filter(f => src.ok(f) && (!pl.mine || noInfo() || avail(f).tonight))
    .map(f => ({f, s: src.score(f), leave: noInfo() ? null : avail(f).leave})).sort((a, b) => b.s - a.s).slice(0, 400);
}
const mainTag = f => (f.tg || [])[0] || (f.ta || [])[0] || "";
function pickNight(cands, day, near, used) {
  const dow = new Date(day + "T12:00:00Z").getUTCDay(), early = dow !== 5 && dow !== 6;
  let best = null, top = -Infinity;
  for (const {f, s, leave} of cands) {
    if (used.has(f.id) || (leave && leave < day)) continue;
    let v = s;
    if (leave) { const left = Math.round((new Date(leave) - new Date(day)) / 864e5); if (left <= 10) v += 0.6 * (1 - left / 10); }
    near.forEach((g, i) => {
      if (!g) return;
      if (mainTag(f) && mainTag(f) === mainTag(g)) v -= i ? 0.4 : 0.8;
      if ((f.dir || [])[0] && (f.dir || [])[0] === (g.dir || [])[0]) v -= 1;
    });
    if (early && f.rn > 125) v -= 0.3;
    if (v > top) { top = v; best = f; }
  }
  return best;
}
function fillPlan() {
  const cands = planCandidates(), days = Array.from({length: pl.nights}, (x, i) => addDays(pl.from, i)), used = new Set(), out = [];
  const lastDay = days[days.length - 1];
  const finale = days.length > 2 ? cands.find(c => !c.leave || c.leave >= lastDay) : null;
  if (finale) used.add(finale.f.id);
  days.forEach((d, i) => {
    const near = [1, 2].map(k => out[out.length - k] && BY.get(out[out.length - k][1]));
    const f = finale && i === days.length - 1 ? finale.f : pickNight(cands, d, near, used);
    if (f) { used.add(f.id); out.push([d, f.id]); }
  });
  return out;
}
/* The other half of a double feature: something of the same kind that you'd like, and not too long. */
function pickPair(first, day, used) {
  const tags = new Set([...(first.tg || []), ...(first.ta || [])]);
  let best = null, top = -Infinity;
  for (const {f, s, leave} of planCandidates()) {
    if (used.has(f.id) || (leave && leave < day)) continue;
    let v = s + 0.3 * Math.min(3, [...(f.tg || []), ...(f.ta || [])].filter(t => tags.has(t)).length);
    if (mainTag(f) && mainTag(f) === mainTag(first)) v += 0.5;
    if ((f.dir || [])[0] && (f.dir || [])[0] === (first.dir || [])[0]) v += 0.3;
    if ((f.rn || 100) + (first.rn || 100) > 210) v -= 0.6;
    if (v > top) { top = v; best = f; }
  }
  return best;
}
/* A second film for a night, straight after its first. */
function doubleNight(id) {
  const nights = planNights(), i = nights.findIndex(n => n[1] === id);
  if (i < 0) return;
  if (nights.length >= PLAN_MAX) { toast(`A plan holds ${PLAN_MAX} films. Remove one first.`); return; }
  const f = pickPair(BY.get(id), nights[i][0], new Set([...nights.map(n => n[1]), ...pl.skip]));
  if (!f) { toast("Nothing else fits that night."); return; }
  nights.splice(i + 1, 0, [nights[i][0], f.id]);
  savePlan(nights);
  toast(`${BY.get(id).t}, then ${f.t}`);
}
/* Move a film to a night you choose. If that night has films already, the two nights trade places. */
function moveNight(id, day) {
  const nights = planNights(), from = plannedOn(id);
  if (!from || from === day) return;
  const taken = nights.some(n => n[0] === day);
  savePlan(nights.map(n => taken && n[0] === day ? [from, n[1]] : n[1] === id || (taken && n[0] === from) ? [day, n[1]] : n));
  toast(`${BY.get(id).t} is on for ${day === todayISO() ? "tonight" : planDay(day, true)}`);
}
function swapNight(id) {
  const nights = planNights(), i = nights.findIndex(n => n[1] === id);
  if (i < 0) return;
  pl.skip.add(id);
  const used = new Set([...nights.map(n => n[1]), ...pl.skip]), day = nights[i][0], pair = nights.find((n, k) => k !== i && n[0] === day);
  const f = pair ? pickPair(BY.get(pair[1]), day, used) : pickNight(planCandidates(), day, [nights[i - 1], nights[i + 1]].map(n => n && BY.get(n[1])), used);
  if (!f) { toast("Nothing else fits that night."); return; }
  nights[i] = [nights[i][0], f.id];
  savePlan(nights);
}
/* From a film's details: put it on the next free night, or take it off again. */
function togglePlan(id) {
  const nights = cfg.plan || [], f = BY.get(id), on = plannedOn(id);
  if (on) { savePlan(nights.filter(n => n[1] !== id)); toast(`Took ${f.t} off your plan`); return; }
  if (nights.length >= PLAN_MAX) { toast(`A plan holds ${PLAN_MAX} films. Remove one first.`); return; }
  const taken = new Set(nights.map(n => n[0]));
  let d = todayISO();
  while (taken.has(d)) d = addDays(d, 1);
  savePlan(nights.concat([[d, id]]));
  toast(`${f.t} is on for ${d === todayISO() ? "tonight" : planDay(d, true)}`);
}
function planBtnHTML(f) {
  const d = plannedOn(f.id);
  return `<button type="button" class="act quiet" data-pl="toggle" data-pid="${esc(f.id)}" aria-pressed="${!!d}" title="${d ? "Take it off your plan" : "Put it on your next free night"}">${d ? "On " + esc(planDay(d, true)) : "Plan"}</button>`;
}

/* ---------- Calendar and sharing ---------- */
const whereText = f => { if (noInfo()) return ""; const a = avail(f), o = a.own[0] || a.free[0]; return o ? ownName(o[0]) : f.rent ? priced("rent", f.rent) : ""; };
function planICS(nights) {
  const text = s => String(s).replace(/\\/g, "\\\\").replace(/([;,])/g, "\\$1").replace(/\r?\n/g, "\\n");
  // Lines over 75 octets are folded, as calendar apps expect.
  const fold75 = line => {
    const out = [];
    let cur = "", n = 0;
    for (const ch of line) {
      const b = new TextEncoder().encode(ch).length;
      if (n + b > 74) { out.push(cur); cur = " "; n = 1; }
      cur += ch; n += b;
    }
    out.push(cur);
    return out.join("\r\n");
  };
  const stamp = new Date().toISOString().replace(/[-:]|\.\d+/g, "");
  const lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Dread List//Plan//EN", "CALSCALE:GREGORIAN"];
  // Nine o'clock, and a double feature's second film a quarter of an hour after the first ends.
  const at = (d, m) => `${addDays(d, Math.floor(m / 1440)).replace(/-/g, "")}T${String(Math.floor(m % 1440 / 60)).padStart(2, "0")}${String(m % 60).padStart(2, "0")}00`;
  let last = "", start = 0;
  for (const [d, id] of nights) {
    const f = BY.get(id), end = (start = d === last ? start : 21 * 60) + (f.rn || 100);
    lines.push("BEGIN:VEVENT", `UID:${d}-${id}@dreadlist.co.uk`, `DTSTAMP:${stamp}`, `DTSTART:${at(d, start)}`, `DTEND:${at(d, end)}`,
      `SUMMARY:${text(`${f.t}${f.y ? ` (${f.y})` : ""}`)}`,
      `DESCRIPTION:${text([whereText(f) && `Watch: ${whereText(f)}`, f.rn && runtime(f.rn), filmURL(f)].filter(Boolean).join("\n"))}`, "END:VEVENT");
    last = d; start = end + 15;
  }
  return lines.concat("END:VCALENDAR").map(fold75).join("\r\n") + "\r\n";
}
async function planToCalendar() {
  const file = new File([planICS(planNights())], "dread-list-plan.ics", {type: "text/calendar"});
  // A Home Screen app can't save downloads, so hand the file to the share sheet there.
  if (isStandalone() && navigator.canShare && navigator.canShare({files: [file]})) {
    try { await navigator.share({files: [file]}); return; } catch (e) { if (e && e.name === "AbortError") return; }
  }
  const a = document.createElement("a");
  a.href = URL.createObjectURL(file);
  a.download = file.name;
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}
async function sharePlan() {
  const nights = planNights();
  const body = `${seasonOf(nights) || `${plural(nightCount(nights), "night")} of horror`}\n` + nights.slice(0, 31).map(([d, id], i) => { const f = BY.get(id), w = whereText(f); return `${i && nights[i - 1][0] === d ? "then" : planDay(d, true) + ":"} ${f.t}${f.y ? ` (${f.y})` : ""}${w ? `, ${w}` : ""}`; }).join("\n") + (nights.length > 31 ? `\n…and ${nights.length - 31} more films` : "");
  const url = location.origin + "/";
  if (navigator.share) { try { await navigator.share({text: body, url}); return; } catch (e) { if (e && e.name === "AbortError") return; } }
  try { await navigator.clipboard.writeText(body + "\n" + url); toast("Plan copied"); } catch (e) { window.prompt("Copy your plan", body); }
}

/* ---------- The page ---------- */
function planSetupHTML() {
  if (!pl.from || pl.from < todayISO()) pl.from = todayISO();
  const wants = FILMS.filter(f => { const e = eff(f.id); return e.w && !isDone(e); }).length;
  if (pl.who === "want" && !wants) pl.who = "me";
  if (pl.who === "list" && !tg.detail) pl.who = "me";
  const who = [["me", cold() ? "Our picks" : "My best matches"], wants ? ["want", `My watchlist (${wants})`] : null, tg.detail ? ["list", `${tg.detail.list.name}, for all of us`] : null].filter(Boolean);
  return `<div class="tg-intro"><h2>Plan your nights</h2>
      <p>Say how many, up to a hundred, and the Dread List fills them: ${isHome() ? "films leaving your services before they go, " : ""}no two alike in a row, and the best kept for last.</p></div>
    <div class="pl-seasons" role="group" aria-label="Seasons">${planSeasons().map(s => `<button type="button" data-pl="season" data-key="${s.key}" aria-pressed="${pl.season === s.key}"><b>${esc(s.name)}</b><small>${esc(planDay(s.from, true))} to ${esc(planDay(s.last, true))}</small></button>`).join("")}</div>
    <div class="group pl-form">
      <div class="pl-row"><span id="pl-n">How many</span><div class="seg" role="group" aria-labelledby="pl-n">${PLAN_SIZES.map(([n, l]) => `<button type="button" data-pl="n" data-n="${n}" aria-pressed="${pl.nights === n && !pl.season}">${l}</button>`).join("")}</div></div>
      <div class="pl-row"><span>Starting</span><input type="date" id="plFrom" aria-label="First night" value="${pl.from}" min="${todayISO()}"></div>
      ${who.length > 1 ? `<div class="pl-row"><span>Pick from</span>${pillSelect("plWho", "Pick from", who, pl.who, "me")}</div>` : ""}
      ${noInfo() ? "" : `<label class="sw"><span>Only what I can watch now<small>On ${esc(servicesPhrase() || "your services")}</small></span><input type="checkbox" class="tog" id="plMine"${pl.mine ? " checked" : ""}></label>`}
      <div class="btns left"><button type="button" class="btn" data-pl="fill">Fill ${pl.nights === 1 ? "my night" : `my ${pl.nights} nights`}</button></div>
    </div>`;
}
function renderPlan() {
  const box = $("plan"), nights = planNights();
  if (!nights.length && (cfg.plan || []).length && !where.more && where.loading) { box.innerHTML = `<p class="boot">Getting your plan…</p>`; return; }
  if (!nights.length) { box.innerHTML = planSetupHTML(); return; }
  const seen = nights.filter(([, id]) => isDone(eff(id))).length, today = todayISO();
  const mins = nights.reduce((n, [, id]) => n + (BY.get(id).rn || 0), 0);
  box.innerHTML = `<div class="tg-intro"><h2>${esc(seasonOf(nights) || "Your nights")}</h2>
      <p class="sub">${esc(planDay(nights[0][0], true))}${nights.length > 1 ? ` to ${esc(planDay(nights[nights.length - 1][0], true))}` : ""} · ${plural(nights.length, "film")}, ${Math.round(mins / 60)} hours${seen ? ` · ${seen} watched` : ""}. Tap a date to move its film.</p>
      <div class="btns left"><button type="button" class="btn" data-pl="ics">Add to calendar</button><button type="button" class="btn ghost" data-pl="share">Share</button>
        ${nights.length < PLAN_MAX ? `<button type="button" class="btn ghost" data-pl="more">Add a night</button>` : ""}<button type="button" class="btn ghost" data-pl="clear">Start again</button></div></div>
    ${nights.length >= 7 ? `<p class="pl-bar" role="img" aria-label="${seen} of ${nights.length} watched"><i data-w="${(seen / nights.length).toFixed(3)}"></i></p>` : ""}
    <div class="list">${nights.map(([d, id], i) => {
      const f = BY.get(id), done = isDone(eff(id)), then = i > 0 && nights[i - 1][0] === d, pair = then || (nights[i + 1] || [])[0] === d, month = nights.length > 20 && (!i || nights[i - 1][0].slice(0, 7) !== d.slice(0, 7));
      return (month ? `<div class="sect"><h2>${esc(new Date(d + "T12:00:00Z").toLocaleDateString(LOC(), {month: "long"}))}</h2><span>${plural(nightCount(nights.filter(n => n[0].slice(0, 7) === d.slice(0, 7))), "night")}</span></div>` : "") + rowHTML(f, {left: then ? `<div class="m day then" title="${esc(planDay(d, true))}, second film"><b aria-hidden="true">+</b><small>Then</small></div>`
        : `<div class="m day${d === today ? " now" : ""}" title="${esc(planDay(d, true))}: tap to move it"><b>${Number(d.slice(8))}</b><small>${d === today ? "Tonight" : esc(planDay(d))}</small>${done ? "" : `<input type="date" class="pl-date" data-pl="date" value="${d}" min="${today}" aria-label="Move ${esc(f.t)}, on ${esc(planDay(d, true))}, to another night">`}</div>`,
        acts: done ? null : `<button type="button" class="act" data-act="seen" title="Seen it: rate it">Seen it</button><button type="button" class="act quiet" data-pl="swap" title="Pick something else for this night">Swap</button>${pair || nights.length >= PLAN_MAX ? "" : `<button type="button" class="act quiet" data-pl="double" title="Add a second film that goes with it">Double</button>`}<button type="button" class="act quiet" data-pl="drop">Remove</button>`});
    }).join("")}</div>`;
  box.querySelectorAll(".pl-bar i").forEach(i => i.style.setProperty("--w", i.dataset.w));
}
/* The film planned for tonight, for the top of For you. */
function plannedTonight() {
  const n = planNights().find(([d, id]) => d === todayISO() && !isDone(eff(id)));
  return n ? BY.get(n[1]) : null;
}
function wirePlan() {
  document.addEventListener("click", e => {
    const b = e.target.closest("[data-pl]");
    if (!b) return;
    const a = b.dataset.pl, row = b.closest("[data-id]"), id = row && row.dataset.id;
    if (a === "season") {
      const s = planSeasons().find(s => s.key === b.dataset.key);
      Object.assign(pl, {season: s.key, from: s.from, nights: s.nights});
      renderPlan();
      const again = document.querySelector(`[data-pl="season"][data-key="${s.key}"]`);
      if (again) again.focus();
    }
    else if (a === "n") { pl.nights = Number(b.dataset.n); if (pl.season) pl.from = ""; pl.season = ""; renderPlan(); const again = document.querySelector(`[data-pl="n"][data-n="${pl.nights}"]`); if (again) again.focus(); }
    else if (a === "fill") {
      pl.skip = new Set();
      const nights = fillPlan();
      if (!nights.length) { toast(pl.mine ? "Nothing unseen on your services fits. Switch off “Only what I can watch now”." : "Nothing unseen fits your filters."); return; }
      savePlan(nights);
      window.scrollTo(0, 0);
      if (nights.length < pl.nights) toast(`Only ${plural(nights.length, "film")} fit. Add more services or loosen a filter for the rest.`);
    }
    else if (a === "swap") swapNight(id);
    else if (a === "double") doubleNight(id);
    else if (a === "date") { try { b.showPicker(); } catch (x) { /* typing the date still works */ } }
    else if (a === "drop") savePlan((cfg.plan || []).filter(n => n[1] !== id));
    else if (a === "more") {
      const nights = planNights(), last = nights[nights.length - 1], day = addDays(last[0] < todayISO() ? addDays(todayISO(), -1) : last[0], 1);
      const f = pickNight(planCandidates(), day, [BY.get(last[1])], new Set([...nights.map(n => n[1]), ...pl.skip]));
      if (f) savePlan(nights.concat([[day, f.id]])); else toast("Nothing else fits.");
    }
    else if (a === "clear") { if (confirm("Clear this plan? Your ratings and watchlist stay.")) savePlan([]); }
    else if (a === "ics") planToCalendar();
    else if (a === "share") sharePlan();
    else if (a === "toggle") togglePlan(b.dataset.pid);
    else if (a === "list") {
      if (planNights().length && !confirm("Replace your current plan with nights for this list?")) return;
      pl.who = "list";
      if ((cfg.plan || []).length) savePlan([]);
      go("#plan");
    }
  });
  document.addEventListener("change", e => {
    const t = e.target;
    if (t.dataset.pl === "date") {
      const row = t.closest("[data-id]");
      if (/^\d{4}-\d{2}-\d{2}$/.test(t.value) && t.value >= todayISO()) moveNight(row.dataset.id, t.value); else renderPlan();
    }
    else if (t.id === "plFrom") pl.season = "", pl.from = /^\d{4}-\d{2}-\d{2}$/.test(t.value) && t.value >= todayISO() ? t.value : todayISO();
    else if (t.id === "plMine") pl.mine = t.checked;
    else if (t.id === "plWho") { pl.who = t.value; renderPlan(); }
  });
}
document.addEventListener("DOMContentLoaded", wirePlan, {once: true});
