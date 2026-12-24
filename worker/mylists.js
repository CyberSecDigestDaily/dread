/* Personal lists: your top ten slashers, films to watch with your dad. They belong to one person, films in order, private
   until you make a link. A public one gets its own page at /l/<id>, built here so it has a title wherever it's shared. */

import {HttpError, now, randomToken, isoOk} from "./util.js";
import {json, readJSON, requireSession, getSession, withHeaders} from "./http.js";
import {rateLimit, limitIP} from "./db.js";
import {cleanMyList, bad} from "./validate.js";

const MAX_LISTS = 60, LIST_ID = /^[A-Za-z0-9_-]{12}$/;
const okId = id => { if (typeof id !== "string" || !LIST_ID.test(id)) throw new HttpError(404, "not_found", "No such list."); return id; };
const parse = text => { try { return JSON.parse(text); } catch (e) { return []; } };
const view = r => ({id: r.id, name: r.name, note: r.note || "", ranked: !!r.ranked, public: !!r.public, hidden: !!r.hidden, films: parse(r.films), t: r.t});

export async function allMine(env, request, ctx) {
  const s = await requireSession(env, request, ctx);
  const rows = (await env.DB.prepare("SELECT id, name, note, ranked, public, hidden, films, t FROM mylists WHERE user_id = ? ORDER BY t DESC").bind(s.user_id).all()).results;
  return json({lists: rows.map(view)});
}

/* Create or replace a list. The page makes the id, so a list made offline or signed out keeps it. */
export async function putMine(env, request, ctx, id) {
  const s = await requireSession(env, request, ctx);
  okId(id);
  await rateLimit(env, "mylists:" + s.user_id, 400, 600);
  const body = await readJSON(request, 200 * 1024), l = cleanMyList(body), t = isoOk(body.t) ? body.t : new Date().toISOString();
  const [mine, count] = await env.DB.batch([
    env.DB.prepare("SELECT user_id, hidden FROM mylists WHERE id = ?").bind(id),
    env.DB.prepare("SELECT COUNT(*) AS n FROM mylists WHERE user_id = ?").bind(s.user_id)
  ]);
  const cur = mine.results[0];
  if (cur && cur.user_id !== s.user_id) throw new HttpError(404, "not_found", "No such list.");
  if (!cur && count.results[0].n >= MAX_LISTS) bad(`You can have up to ${MAX_LISTS} lists.`);
  await env.DB.prepare(`INSERT INTO mylists (id, user_id, name, note, ranked, public, films, n, t, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
      ON CONFLICT(id) DO UPDATE SET name = excluded.name, note = excluded.note, ranked = excluded.ranked, public = excluded.public, films = excluded.films,
        n = excluded.n, t = excluded.t WHERE mylists.user_id = ?2`)
    .bind(id, s.user_id, l.name, l.note || null, l.ranked, l.public, JSON.stringify(l.films), l.films.length, t, now()).run();
  return json({ok: true, hidden: !!(cur && cur.hidden)});
}

export async function deleteMine(env, request, ctx, id) {
  const s = await requireSession(env, request, ctx);
  await env.DB.prepare("DELETE FROM mylists WHERE id = ? AND user_id = ?").bind(okId(id), s.user_id).run();
  return json({ok: true});
}

/* A public list, for anyone; the owner sees their own either way. People the owner has blocked don't. */
async function publicRow(env, id, viewer) {
  if (!LIST_ID.test(id)) return null;
  const r = await env.DB.prepare(`SELECT l.id, l.name, l.note, l.ranked, l.public, l.hidden, l.films, l.t, l.user_id, u.handle, u.public AS profile, u.hidden AS out
      FROM mylists l JOIN users u ON u.id = l.user_id WHERE l.id = ?`).bind(id).first();
  if (!r || !r.public || r.hidden || r.out) return null;
  if (viewer && await env.DB.prepare("SELECT 1 AS y FROM blocks WHERE (user_id = ?1 AND blocked_id = ?2) OR (user_id = ?2 AND blocked_id = ?1)").bind(r.user_id, viewer).first()) return null;
  return r;
}
export async function openList(env, request, ctx, id) {
  await limitIP(env, request, "profile", 120, 600);
  const s = await getSession(env, request, ctx), r = await publicRow(env, id, s && s.user_id);
  if (!r) throw new HttpError(404, "not_found", "No public list here. It may be private, or deleted.");
  return json(Object.assign(view(r), {by: r.handle, profile: !!r.profile}), 200, {"Cache-Control": "private, max-age=60"});
}

const esc = s => String(s == null ? "" : s).replace(/[&<>"']/g, c => ({"&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"}[c]));
const runtime = m => m ? (m >= 60 ? `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, "0")}m` : `${m}m`) : "";
const GORE = {L: "Low gore", M: "Medium gore", H: "High gore", X: "Extreme gore"};
function item(e, i, ranked) {
  const f = e.f, href = /^tmdb-/.test(e.id) ? `/#film=${e.id}` : `/film/${e.id}`;
  const src = f.px && f.jid ? `/p/${f.jid}.webp` : f.tm && f.tp ? `/api/img/w154${f.tp}` : "";
  const facts = [(f.dir || []).slice(0, 2).join(" and "), runtime(f.rn), GORE[f.g]].filter(Boolean).map(esc).join(" · ");
  return `<li>${ranked ? `<span class="lp-n" aria-hidden="true">${String(i + 1).padStart(2, "0")}</span>` : ""}<a class="lp-p" href="${esc(href)}" tabindex="-1" aria-hidden="true">` +
    (src ? `<img class="lp-img" src="${esc(src)}" alt="" width="74" height="105" loading="lazy" decoding="async">` : `<span class="lp-img blank" aria-hidden="true">?</span>`) +
    `</a><div><h2><a href="${esc(href)}">${esc(f.t)}</a> <span class="yr">${esc(f.y || "")}</span></h2><p class="lp-f">${facts}</p></div></li>`;
}
/* The shared page. Not for search engines: it's somebody's list, not ours. */
export async function listPage(env, request, url) {
  const id = url.pathname.slice(3).replace(/\/$/, ""), r = await publicRow(env, id, null);
  if (!r) return null;
  const films = parse(r.films), n = films.length, title = `${r.name}, by @${r.handle}`, canonical = `https://dreadlist.co.uk/l/${r.id}`;
  const desc = r.note || `${n} horror film${n === 1 ? "" : "s"}${r.ranked && n > 1 ? ", in order" : ""}${n > 2 ? `: ${films.slice(0, 3).map(e => e.f.t).join(", ")}${n > 3 ? " and more" : ""}` : ""}.`;
  const html = `<!doctype html>
<html lang="en-GB">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>${esc(title)} | Dread List</title>
<meta name="description" content="${esc(desc.slice(0, 200))}">
<meta name="robots" content="noindex, follow">
<link rel="canonical" href="${canonical}">
<meta name="color-scheme" content="dark light">
<meta name="theme-color" content="#12110C" media="(prefers-color-scheme: dark)">
<meta name="theme-color" content="#E9E0AF" media="(prefers-color-scheme: light)">
<meta property="og:site_name" content="Dread List">
<meta property="og:type" content="website">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(desc.slice(0, 200))}">
<meta property="og:url" content="${canonical}">
<meta property="og:image" content="https://dreadlist.co.uk/og.png">
<meta name="twitter:card" content="summary_large_image">
<link rel="icon" type="image/svg+xml" href="/favicon.svg">
<link rel="apple-touch-icon" href="/icon-180.png">
<link rel="manifest" href="/manifest.webmanifest">
<link rel="stylesheet" href="/style.css">
</head>
<body class="page pub">
<header class="top"><div class="top-in"><a class="brand" href="/"><i class="rec" aria-hidden="true"></i><span>Dread List</span></a>
<nav class="pnav" aria-label="Site"><a href="/lists">Lists</a><a href="/streaming">Streaming</a><a href="/directors">Directors</a><a href="/guides">Guides</a></nav>
<a class="btn" href="/#for">Open the app</a></div></header>
<main>
<p class="crumb">A list by ${r.profile ? `<a href="/u/${esc(r.handle)}">@${esc(r.handle)}</a>` : `@${esc(r.handle)}`}</p>
<h1 class="lp-h">${esc(r.name)}</h1>
${r.note ? `<p class="lede">${esc(r.note)}</p>` : ""}
<p class="btns left"><a class="btn" href="/#mylists=${r.id}">See which you can watch tonight</a><a class="btn ghost" href="/#mylists">Make your own</a></p>
${n ? `<ol class="lp">${films.map((e, i) => item(e, i, r.ranked)).join("")}</ol>` : `<p class="hint">Nothing on it yet.</p>`}
<p class="hint">${n} film${n === 1 ? "" : "s"}. Made by someone who uses the Dread List, not by us. <a href="/#report=list.${r.id}">Report this list</a>.</p>
</main>
<footer class="foot">
<p>The Dread List learns your taste in horror and shows you where each film streams tonight, wherever you are. Free, no ads, no tracking.</p>
<p><a href="/lists">All lists</a> · <a href="/guides">Guides</a> · <a href="/about">About</a> · <a href="/privacy">Privacy</a></p>
</footer>
</body>
</html>
`;
  return withHeaders(new Response(html, {headers: {"Content-Type": "text/html; charset=utf-8", "Cache-Control": "private, max-age=60"}}), "page");
}
