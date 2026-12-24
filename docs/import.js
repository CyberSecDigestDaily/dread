"use strict";
/* Bring your ratings and watchlist from Letterboxd or IMDb. The export is read in the browser and nothing is uploaded:
   films already in the Dread List are matched by IMDb id, or by title and year, and you see what was found before
   anything is saved. Your existing scores are never overwritten. Uses globals from app.js, account.js and extras.js. */

const imp = {plan: null, busy: false};
const IMP_MAX = 30 * 1024 * 1024;

/* ---------- Reading files ---------- */
/* CSV with quoted fields, doubled quotes and line breaks inside quotes. Returns rows as objects keyed by header. */
function parseCSV(text) {
  const rows = [];
  let row = [], cell = "", quoted = false;
  const src = text.replace(/^\uFEFF/, "");
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quoted) {
      if (c === '"') { if (src[i + 1] === '"') { cell += '"'; i++; } else quoted = false; } else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") { row.push(cell); cell = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && src[i + 1] === "\n") i++;
      row.push(cell); cell = "";
      if (row.length > 1 || row[0] !== "") rows.push(row);
      row = [];
    } else cell += c;
  }
  if (cell !== "" || row.length) { row.push(cell); rows.push(row); }
  const head = (rows.shift() || []).map(h => h.trim());
  return {head, rows: rows.map(r => Object.fromEntries(head.map((h, i) => [h, (r[i] || "").trim()])))};
}
/* The CSV files inside a ZIP (Letterboxd's export is one), using the browser's own inflate. */
async function unzipCSVs(buf) {
  const v = new DataView(buf), u8 = new Uint8Array(buf), out = [];
  let end = -1;
  for (let i = buf.byteLength - 22; i >= Math.max(0, buf.byteLength - 65557); i--) if (v.getUint32(i, true) === 0x06054b50) { end = i; break; }
  if (end < 0) throw new Error("That ZIP file couldn’t be read.");
  let p = v.getUint32(end + 16, true);
  for (let n = v.getUint16(end + 10, true); n > 0 && p + 46 <= buf.byteLength && v.getUint32(p, true) === 0x02014b50; n--) {
    const method = v.getUint16(p + 10, true), size = v.getUint32(p + 20, true), full = v.getUint32(p + 24, true);
    const nameLen = v.getUint16(p + 28, true), at = v.getUint32(p + 42, true);
    const name = new TextDecoder().decode(u8.subarray(p + 46, p + 46 + nameLen));
    p += 46 + nameLen + v.getUint16(p + 30, true) + v.getUint16(p + 32, true);
    // Only the top-level lists: not the deleted, orphaned or likes folders Letterboxd also includes.
    if (!/^(ratings|watched|watchlist|diary)\.csv$/i.test(name) || full > IMP_MAX) continue;
    const from = at + 30 + v.getUint16(at + 26, true) + v.getUint16(at + 28, true), data = u8.subarray(from, from + size);
    if (method === 0) out.push({name, text: new TextDecoder().decode(data)});
    else if (method === 8) {
      if (typeof DecompressionStream !== "function") throw new Error("This browser can’t open ZIP files. Unzip it first, then choose ratings.csv and watchlist.csv.");
      out.push({name, text: await new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream("deflate-raw"))).text()});
    }
  }
  return out;
}
/* One film from an export: {t, y, imdb, s (1–10), want, at, on (the day it was watched, from Letterboxd's diary)}. */
function readExport(name, text) {
  const {head, rows} = parseCSV(text), has = h => head.includes(h);
  const film = r => ({t: r.Name || r.Title || r["Original Title"] || "", y: parseInt(r.Year, 10) || 0});
  if (has("Const")) { // IMDb: ratings, or a watchlist (which has the same columns, with no scores)
    const mine = has("Your Rating");
    return rows.filter(r => /^tt\d{5,10}$/.test(r.Const)).map(r => {
      const s = mine ? Math.round(Number(r["Your Rating"])) || 0 : 0;
      return Object.assign(film(r), {imdb: r.Const, s: s >= 1 && s <= 10 ? s : 0, want: !s, at: r["Date Rated"] || r.Created || ""});
    });
  }
  if (has("Letterboxd URI") && has("Name")) {
    const want = /watchlist/i.test(name);
    return rows.filter(r => r.Name).map(r => {
      const on = /^\d{4}-\d{2}-\d{2}$/.test(r["Watched Date"] || "") ? r["Watched Date"] : "";  // diary.csv
      const s = has("Rating") ? Math.round(Number(r.Rating) * 2) || 0 : 0; // half stars, 0.5 to 5
      return Object.assign(film(r), {s: s >= 1 && s <= 10 ? s : 0, want: want && !s, at: r.Date || "", on});
    });
  }
  return null;
}

/* ---------- Matching ---------- */
function importPlan(films) {
  const byImdb = new Map(), byName = new Map();
  for (const f of FILMS) {
    if (f.nh || f.foreign) continue;
    if (f.imdb) byImdb.set(f.imdb, f);
    if (f.y) for (const n of [f.t, f.ot, f.aka]) if (n) { const k = foldKey(n) + "|" + f.y; if (!byName.has(k)) byName.set(k, f); }
  }
  const find = x => {
    if (x.imdb) return byImdb.get(x.imdb) || null;
    const k = foldKey(x.t);
    if (!k || !x.y) return null;
    for (const d of [0, -1, 1]) { const f = byName.get(k + "|" + (x.y + d)); if (f) return f; }
    return null;
  };
  // A film can be in several of the files (watched, rated, on the watchlist): the most telling one wins.
  const best = new Map(), total = new Set(), days = new Map();
  const weight = x => x.s ? 3 : x.want ? 1 : 2;
  for (const x of films) {
    total.add(x.imdb || foldKey(x.t) + "|" + x.y);
    const f = find(x);
    if (!f) continue;
    if (x.on) days.set(f.id, (days.get(f.id) || new Set()).add(x.on));
    const cur = best.get(f.id);
    if (!cur || weight(x) > weight(cur)) best.set(f.id, x);
  }
  const plan = {total: total.size, scores: [], seen: [], wants: [], kept: 0, days, nDays: [...days.values()].reduce((n, d) => n + d.size, 0)};
  for (const [id, x] of best) {
    const e = eff(id);
    if (e.s || (e.seen && !x.s) || (x.want && (e.w || e.x || e.seen))) { plan.kept++; continue; }
    (x.s ? plan.scores : x.want ? plan.wants : plan.seen).push({id, s: x.s, at: x.at});
  }
  return plan;
}
function applyImport(plan) {
  const was = cold(), all = plan.scores.concat(plan.seen, plan.wants).sort((a, b) => String(a.at).localeCompare(String(b.at)));
  // Stamped a millisecond apart in the order you rated them, so Recently rated keeps that order.
  const base = Date.now() - all.length;
  all.forEach((x, i) => {
    const e = x.s ? {s: x.s, r: tierOf(x.s), seen: 1} : plan.seen.includes(x) ? {seen: 1} : {w: 1};
    e.f = snap(BY.get(x.id));
    state.films[x.id] = Object.assign({t: new Date(base + i).toISOString()}, e);
  });
  // Diary dates go on everything they belong to, including films that were already here.
  const dated = [];
  for (const [id, set] of plan.days) {
    const e = eff(id);
    if (!isDone(e)) continue;
    state.films[id] = Object.assign({}, e, {d: [...new Set([...set, ...(e.d || [])])].sort().reverse().slice(0, 60)}, all.some(x => x.id === id) ? {} : {t: nowISO()});
    dated.push(id);
  }
  saveLocal();
  queuePush([...new Set(all.map(x => x.id).concat(dated))]);
  refresh();
  return was && !cold();
}

/* ---------- The dialog ---------- */
function openImport() {
  const d = $("xDlg");
  d.dataset.kind = "import";
  imp.plan = null;
  $("x-h").textContent = "Import your ratings";
  renderImport();
  showDlg(d);
}
function renderImport(err) {
  const p = imp.plan;
  if (!p) {
    $("xBox").innerHTML = `${err ? `<p class="err">${esc(err)}</p>` : ""}
      <p>Bring your scores and watchlist over in one go. The file is read on this device and isn’t uploaded.</p>
      <ul class="ob-how">
        <li><b>Letterboxd:</b> on the website, open <a href="https://letterboxd.com/settings/data/" target="_blank" rel="noopener noreferrer">Settings, Data</a> and choose <b>Export your data</b>. Pick the ZIP it gives you.</li>
        <li><b>IMDb:</b> open <a href="https://www.imdb.com/list/ratings" target="_blank" rel="noopener noreferrer">Your ratings</a>, choose <b>Export</b>, then download the CSV from your exports page.</li>
      </ul>
      <div class="btns left"><label class="btn file">${imp.busy ? "Reading…" : "Choose a file"}<input type="file" id="impFile" accept=".zip,.csv,text/csv,application/zip" multiple${imp.busy ? " disabled" : ""}></label></div>
      <p class="hint">Only horror films in the Dread List are brought in. Anything you’ve already scored here stays as it is.</p>`;
    return;
  }
  const n = p.scores.length + p.seen.length + p.wants.length, line = (c, one, many, what) => c ? `<li><b>${c.toLocaleString("en-GB")}</b> ${c === 1 ? one : many}${what}</li>` : "";
  $("xBox").innerHTML = n ? `<p>Found in your ${plural(p.total, "film")}:</p>
      <ul class="imp-n">${line(p.scores.length, "horror film", "horror films", " you’ve scored")}${line(p.seen.length, "more", "more", " you’ve seen without a score")}${line(p.wants.length, "film", "films", " for your watchlist")}${line(p.nDays, "diary date", "diary dates", "")}</ul>
      ${p.kept ? `<p class="hint">${plural(p.kept, "film")} already in your list, left as ${p.kept === 1 ? "it is" : "they are"}.</p>` : ""}
      <div class="btns left"><button type="button" class="btn" data-imp="go">Import ${plural(n, "film")}</button><button type="button" class="btn ghost" data-imp="again">Choose another file</button></div>`
    : `<p>${p.kept ? `Everything that matched is already in your list (${plural(p.kept, "film")}).` : `None of the ${plural(p.total, "film")} in that file are horror films in the Dread List.`}</p>
      <div class="btns left"><button type="button" class="btn ghost" data-imp="again">Choose another file</button></div>`;
}
async function readImportFiles(files) {
  imp.busy = true;
  renderImport();
  let err = "";
  try {
    const films = [];
    for (const file of files) {
      if (file.size > IMP_MAX) throw new Error("That file is too big to be a ratings export.");
      const zip = /\.zip$/i.test(file.name) || file.type === "application/zip" || file.type === "application/x-zip-compressed";
      const parts = zip ? await unzipCSVs(await file.arrayBuffer()) : [{name: file.name, text: await file.text()}];
      for (const part of parts) { const got = readExport(part.name, part.text); if (got) films.push(...got); }
    }
    if (!films.length) throw new Error("That doesn’t look like a Letterboxd or IMDb export. Letterboxd’s is a ZIP; IMDb’s is a CSV.");
    // The lesser-known films have to be here before anything can match them.
    await Promise.race([loadMore(), new Promise(ok => setTimeout(ok, 8000))]);
    imp.plan = importPlan(films);
  } catch (e) { err = (e && e.message) || "That file couldn’t be read."; }
  imp.busy = false;
  renderImport(err);
}
function wireImport() {
  $("xDlg").addEventListener("change", e => { if (e.target.id === "impFile" && e.target.files.length) readImportFiles([...e.target.files]); });
  $("xDlg").addEventListener("click", e => {
    const b = e.target.closest("[data-imp]");
    if (!b) return;
    if (b.dataset.imp === "again") { imp.plan = null; renderImport(); return; }
    const p = imp.plan, n = p.scores.length + p.seen.length + p.wants.length;
    const nowRanked = applyImport(p);
    imp.plan = null;
    hideDlg($("xDlg"));
    if (ui.view === "welcome") leaveWelcome();
    toast(`Imported ${plural(n, "film")}.${nowRanked ? " The list is now ranked for you." : ""}`);
  });
}
document.addEventListener("DOMContentLoaded", wireImport, {once: true});
