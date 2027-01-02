"use strict";
/* The fear profile: seven dials from 0 to 9 for every film, worked out each night by dials.py from its tags, TMDB's
   keywords, certificate and length. They arrive as one string of digits (f.pr). The moods on For you pick by them, the
   details sheet shows them, and Taste shows yours. Uses globals from app.js. */

const DIALS = [["dread", "Dread"], ["jumps", "Jump scares"], ["gore", "Gore"], ["weird", "Weird"], ["bleak", "Bleak"], ["fun", "Fun"], ["pace", "Pace"]];
const DIAL_AT = Object.fromEntries(DIALS.map(([k], i) => [k, i]));
const hasDials = f => typeof f.pr === "string" && /^\d{7}$/.test(f.pr);
const dial = (f, k) => f.pr.charCodeAt(DIAL_AT[k]) - 48;

/* Each mood: what to ask for, in words, and how well a film answers (0 or less is a no). */
const MOODS = [
  ["scary", "Properly scary", "the ones that really get you", d => Math.min(d("dread") - 5, d("jumps") - 4)],
  ["dread", "Slow dread", "quiet, patient and awful", d => Math.min(d("dread") - 6, 5 - d("pace"))],
  ["jumps", "Jump scares", "hold on to something", d => d("jumps") - 6],
  ["fun", "Fun with friends", "best watched loudly", d => d("fun") - 6],
  ["weird", "Something weird", "a long way from normal", d => d("weird") - 5],
  ["bleak", "Ruin my evening", "no happy endings promised", d => Math.min(d("bleak") - 5, 5 - d("fun"))],
  ["fast", "Never lets up", "no time to breathe", d => d("pace") - 6],
  ["easy", "Go easy on me", "low gore, few jumps, nothing too grim", (d, f) => (f.fl || []).length || (f.tg || []).concat(f.ta || []).some(t => t === "body-horror" || t === "bleak" || t === "grief") ? 0 : Math.min(d("fun") - 4, 4 - d("gore"), 5 - d("jumps"), 5 - d("bleak"), 6 - d("dread"))],
  ["gory", "Blood and guts", "not while eating", d => d("gore") - 6]
];
const moodOf = k => MOODS.find(m => m[0] === k);
/* How well a film suits the chosen mood: 0 or less rules it out. With no mood, everything suits. */
function moodFit(f, k) {
  const m = moodOf(k);
  return !m ? 1 : hasDials(f) ? m[3](x => dial(f, x), f) : 0;
}
const inMood = f => !ui.mood || moodFit(f, ui.mood) > 0;
/* Match first, nudged towards the films that suit the mood best. */
const byMood = (a, b) => (b._T + 0.25 * moodFit(b, ui.mood)) - (a._T + 0.25 * moodFit(a, ui.mood));

function renderMoods() {
  const box = $("moods");
  if (box.firstChild) { box.querySelectorAll(".mood").forEach(b => b.setAttribute("aria-pressed", b.dataset.key === ui.mood)); return; }
  box.innerHTML = `<h2 id="mood-h">In the mood for</h2><div class="moods" role="group" aria-labelledby="mood-h">
      <button type="button" class="mood" data-act="mood" data-key="" aria-pressed="${!ui.mood}">Anything</button>${MOODS.map(([k, l]) =>
      `<button type="button" class="mood" data-act="mood" data-key="${k}" aria-pressed="${ui.mood === k}">${esc(l)}</button>`).join("")}</div>`;
}
function setMood(k) {
  ui.mood = ui.mood === k ? "" : k;
  ui.shown = PAGE; ui.roll = 0;
  refresh({keepBar: true});
  const b = document.querySelector(`.mood[data-key="${CSS.escape(ui.mood)}"]`);
  if (b) b.focus({preventScroll: true});
}

/* ---------- Showing the dials ---------- */
const dialRow = (label, v, extra) => `<li><span class="lbl">${esc(label)}</span><span class="trk" aria-hidden="true"><i class="w${Math.round(v)}"></i></span><span class="v">${extra || Math.round(v)}</span></li>`;
function fearHTML(f) {
  if (!hasDials(f)) return "";
  return `<h3>Fear profile</h3><ul class="dials">${DIALS.map(([k, l]) => dialRow(l, dial(f, k))).join("")}</ul>
    <p class="hint">Out of 9. Worked out from its tags, keywords, certificate and length, so treat it as a guide.</p>`;
}
/* What some people would want to know first. */
function notesHTML(f) {
  const xs = (f.fl || []).map(x => (FLAGS[x] || x).toLowerCase());
  const dog = `<a href="https://www.doesthedogdie.com/search?q=${encodeURIComponent(f.t)}" target="_blank" rel="noopener noreferrer">Does the Dog Die</a>`;
  return `<h3>Worth knowing first</h3><p>${xs.length ? `Contains ${esc(andList(xs))}. ${dog} goes into detail.` : `We don’t have content notes for this one. If something would spoil your night, check ${dog} first.`}</p>
    ${xs.length ? `<p class="hint">From our own notes and TMDB’s keywords, so there may be more. Hide films with any of these in <button type="button" class="linkish" data-set-open="content">Settings</button>.</p>` : ""}`;
}
/* Your own profile, for Taste: the dials of the films you scored 7 or more, against the average film here. */
function tasteDialsHTML() {
  const mean = (fs, k) => fs.reduce((n, f) => n + dial(f, k), 0) / fs.length;
  const all = FILMS.filter(hasDials), liked = all.filter(f => (eff(f.id).s || 0) >= 7);
  if (liked.length < 5) return "";
  const rows = DIALS.map(([k, l]) => { const v = mean(liked, k); return {l, v, d: v - mean(all, k)}; });
  const most = rows.slice().sort((a, b) => b.d - a.d), up = most.filter(r => r.d >= 0.5).slice(0, 2).map(r => r.l.toLowerCase()), down = most.filter(r => r.d <= -0.5).slice(-1).map(r => r.l.toLowerCase());
  const line = up.length || down.length ? `Next to the average horror film, the ones you like have ${[up.length ? "more " + andList(up) : "", down.length ? "less " + down[0] : ""].filter(Boolean).join(" and ")}.` : "You like a bit of everything.";
  return `<section class="fear"><h2>Your fear profile</h2><p>${esc(line)}</p><ul class="dials">${rows.map(r => dialRow(r.l, r.v, (r.d >= 0 ? "+" : "−") + Math.abs(r.d).toFixed(1))).join("")}</ul>
    <p class="hint">From the ${plural(liked.length, "film")} you scored 7 or more. The number is the gap to the average film here.</p></section>`;
}
