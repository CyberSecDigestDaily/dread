/* Reporting and blocking. Anything a stranger can see (a public profile, a public list) can be reported by anyone. Three
   different signed-in people reporting the same thing takes it off public view until a moderator has looked. Blocking
   someone hides you from each other and takes them off the shared lists you own.

   Moderators have users.mod set. The first account made on the site has it from the start (worker/db.js); for anyone else:
   UPDATE users SET mod = 1 WHERE handle = '…' in the D1 console. */

import {HttpError, now} from "./util.js";
import {json, readJSON, requireSession, getSession} from "./http.js";
import {limitIP, ipKey} from "./db.js";
import {normHandle, bad} from "./validate.js";

const REASONS = new Set(["abuse", "hate", "sexual", "spam", "impersonation", "other"]), HIDE_AT = 3;
const isMod = async (env, id) => !!((await env.DB.prepare("SELECT mod FROM users WHERE id = ?").bind(id).first()) || {}).mod;

/* What a report points at: the row it would hide. A target that isn't public isn't reportable, and says only "not found". */
async function subject(env, kind, target) {
  if (kind === "profile") {
    const h = normHandle(target);
    const u = /^[a-z0-9_-]{3,20}$/.test(h) ? await env.DB.prepare("SELECT id FROM users WHERE handle = ? AND public = 1").bind(h).first() : null;
    return u && {id: u.id, sql: "UPDATE users SET hidden = ? WHERE id = ?"};
  }
  if (kind === "list") {
    const l = /^[A-Za-z0-9_-]{12}$/.test(String(target)) ? await env.DB.prepare("SELECT id FROM mylists WHERE id = ? AND public = 1").bind(target).first() : null;
    return l && {id: l.id, sql: "UPDATE mylists SET hidden = ? WHERE id = ?"};
  }
  return null;
}

export async function report(env, request, ctx) {
  await limitIP(env, request, "report", 12, 3600);
  const s = await getSession(env, request, ctx), body = await readJSON(request);
  if (!REASONS.has(body.reason)) bad("Say what’s wrong with it.");
  const on = await subject(env, body.kind, body.target);
  if (!on) throw new HttpError(404, "not_found", "That’s already gone.");
  if (s && body.kind === "profile" && on.id === s.user_id) bad("That’s your own page. Switch it off in Settings.");
  await env.DB.prepare(`INSERT INTO reports (kind, target, reporter, signed_in, reason, at) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(kind, target, reporter) DO UPDATE SET reason = excluded.reason, at = excluded.at, done_at = NULL`)
    .bind(body.kind, on.id, s ? s.user_id : "ip:" + await ipKey(request), s ? 1 : 0, body.reason, now()).run();
  const n = await env.DB.prepare("SELECT COUNT(*) AS n FROM reports WHERE kind = ? AND target = ? AND signed_in = 1 AND done_at IS NULL").bind(body.kind, on.id).first();
  if (n.n >= HIDE_AT) await env.DB.prepare(on.sql).bind(1, on.id).run();
  return json({ok: true});
}

/* ---------- Blocking ---------- */
async function person(env, handle, me) {
  const h = normHandle(handle), u = /^[a-z0-9_-]{3,20}$/.test(h) ? await env.DB.prepare("SELECT id, handle FROM users WHERE handle = ?").bind(h).first() : null;
  if (!u) throw new HttpError(404, "not_found", "Nobody has that name.");
  if (u.id === me) bad("You can’t block yourself.");
  return u;
}
export async function blocked(env, request, ctx) {
  const s = await requireSession(env, request, ctx);
  const rows = (await env.DB.prepare("SELECT u.handle FROM blocks b JOIN users u ON u.id = b.blocked_id WHERE b.user_id = ? ORDER BY b.at DESC").bind(s.user_id).all()).results;
  return json({blocked: rows.map(r => r.handle)});
}
export async function block(env, request, ctx, handle) {
  const s = await requireSession(env, request, ctx), u = await person(env, handle, s.user_id);
  const n = await env.DB.prepare("SELECT COUNT(*) AS n FROM blocks WHERE user_id = ?").bind(s.user_id).first();
  if (n.n >= 500) bad("That’s as many people as you can block.");
  await env.DB.batch([
    env.DB.prepare("INSERT OR IGNORE INTO blocks (user_id, blocked_id, at) VALUES (?, ?, ?)").bind(s.user_id, u.id, now()),
    env.DB.prepare("DELETE FROM list_votes WHERE user_id = ? AND list_id IN (SELECT id FROM lists WHERE owner_id = ?)").bind(u.id, s.user_id),
    env.DB.prepare("DELETE FROM list_members WHERE user_id = ? AND list_id IN (SELECT id FROM lists WHERE owner_id = ?)").bind(u.id, s.user_id)
  ]);
  return json({ok: true, handle: u.handle});
}
export async function unblock(env, request, ctx, handle) {
  const s = await requireSession(env, request, ctx), u = await person(env, handle, s.user_id);
  await env.DB.prepare("DELETE FROM blocks WHERE user_id = ? AND blocked_id = ?").bind(s.user_id, u.id).run();
  return json({ok: true});
}
/* Whether either of two people has blocked the other. */
export async function apart(env, a, b) {
  if (!a || !b || a === b) return false;
  return !!await env.DB.prepare("SELECT 1 AS y FROM blocks WHERE (user_id = ?1 AND blocked_id = ?2) OR (user_id = ?2 AND blocked_id = ?1)").bind(a, b).first();
}

/* ---------- For moderators ---------- */
export async function openReports(env, request, ctx) {
  const s = await requireSession(env, request, ctx);
  if (!await isMod(env, s.user_id)) throw new HttpError(404, "not_found", "No such endpoint.");
  const rows = (await env.DB.prepare(
    `SELECT r.kind, r.target, COUNT(*) AS n, SUM(r.signed_in) AS people, group_concat(DISTINCT r.reason) AS reasons, MIN(r.at) AS since,
            COALESCE(u.handle, lu.handle) AS handle, l.name, l.note, COALESCE(u.hidden, l.hidden) AS hidden
       FROM reports r LEFT JOIN users u ON r.kind = 'profile' AND u.id = r.target
            LEFT JOIN mylists l ON r.kind = 'list' AND l.id = r.target LEFT JOIN users lu ON lu.id = l.user_id
      WHERE r.done_at IS NULL GROUP BY r.kind, r.target ORDER BY people DESC, since LIMIT 100`).all()).results;
  return json({reports: rows.filter(r => r.handle).map(r => ({kind: r.kind, target: r.target, n: r.n, reasons: (r.reasons || "").split(","), since: r.since,
    handle: r.handle, name: r.name || null, note: r.note || null, hidden: !!r.hidden}))});
}
/* keep: nothing wrong, put it back. remove: off public view for good, unless a moderator changes their mind. */
export async function settle(env, request, ctx) {
  const s = await requireSession(env, request, ctx);
  if (!await isMod(env, s.user_id)) throw new HttpError(404, "not_found", "No such endpoint.");
  const body = await readJSON(request), table = {profile: "users", list: "mylists"}[body.kind];
  if (!table || typeof body.target !== "string" || !["keep", "remove"].includes(body.action)) bad("Which report, and what should happen?");
  await env.DB.batch([
    env.DB.prepare(`UPDATE ${table} SET hidden = ? WHERE id = ?`).bind(body.action === "remove" ? 1 : 0, body.target),
    env.DB.prepare("UPDATE reports SET done_at = ? WHERE kind = ? AND target = ? AND done_at IS NULL").bind(now(), body.kind, body.target)
  ]);
  return json({ok: true});
}
