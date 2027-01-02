/* D1 schema, created on first use so deploys need no migration step. Bump SCHEMA_VERSION and append statements
   (never edit old ones) when the schema changes. Foreign keys are enforced by D1, so deleting a user cascades. */

import {randomToken, hmacHex, now, HttpError} from "./util.js";

const SCHEMA_VERSION = "3";

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS users (
     id TEXT PRIMARY KEY,
     handle TEXT NOT NULL UNIQUE,
     created_at INTEGER NOT NULL,
     rev INTEGER NOT NULL DEFAULT 0,
     cfg TEXT,
     cfg_t TEXT,
     cfg_rev INTEGER NOT NULL DEFAULT 0,
     public INTEGER NOT NULL DEFAULT 0
   )`,
  `CREATE TABLE IF NOT EXISTS credentials (
     id TEXT PRIMARY KEY,
     user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     public_key TEXT NOT NULL,
     alg INTEGER NOT NULL,
     counter INTEGER NOT NULL DEFAULT 0,
     transports TEXT,
     aaguid TEXT,
     backup_eligible INTEGER NOT NULL DEFAULT 0,
     backed_up INTEGER NOT NULL DEFAULT 0,
     name TEXT,
     created_at INTEGER NOT NULL,
     last_used_at INTEGER
   )`,
  `CREATE INDEX IF NOT EXISTS credentials_user ON credentials(user_id)`,
  `CREATE TABLE IF NOT EXISTS sessions (
     id TEXT PRIMARY KEY,
     user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     created_at INTEGER NOT NULL,
     last_seen_at INTEGER NOT NULL,
     expires_at INTEGER NOT NULL,
     authed_at INTEGER NOT NULL,
     method TEXT NOT NULL,
     device TEXT
   )`,
  `CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id)`,
  `CREATE TABLE IF NOT EXISTS recovery_codes (
     user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     hash TEXT NOT NULL,
     used_at INTEGER,
     PRIMARY KEY (user_id, hash)
   ) WITHOUT ROWID`,
  `CREATE TABLE IF NOT EXISTS challenges (
     id TEXT PRIMARY KEY,
     kind TEXT NOT NULL,
     challenge TEXT NOT NULL,
     user_id TEXT,
     data TEXT,
     expires_at INTEGER NOT NULL
   )`,
  `CREATE TABLE IF NOT EXISTS link_codes (
     hash TEXT PRIMARY KEY,
     user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     expires_at INTEGER NOT NULL
   )`,
  `CREATE INDEX IF NOT EXISTS link_codes_user ON link_codes(user_id)`,
  `CREATE TABLE IF NOT EXISTS entries (
     user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     film_id TEXT NOT NULL,
     t TEXT NOT NULL,
     s INTEGER,
     seen INTEGER NOT NULL DEFAULT 0,
     w INTEGER NOT NULL DEFAULT 0,
     x INTEGER NOT NULL DEFAULT 0,
     src TEXT,
     f TEXT,
     rev INTEGER NOT NULL,
     PRIMARY KEY (user_id, film_id)
   ) WITHOUT ROWID`,
  `CREATE INDEX IF NOT EXISTS entries_rev ON entries(user_id, rev)`,
  `CREATE TABLE IF NOT EXISTS lists (
     id TEXT PRIMARY KEY,
     name TEXT NOT NULL,
     owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     invite TEXT,
     created_at INTEGER NOT NULL,
     updated_at INTEGER NOT NULL
   )`,
  `CREATE TABLE IF NOT EXISTS list_members (
     list_id TEXT NOT NULL REFERENCES lists(id) ON DELETE CASCADE,
     user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     joined_at INTEGER NOT NULL,
     PRIMARY KEY (list_id, user_id)
   ) WITHOUT ROWID`,
  `CREATE INDEX IF NOT EXISTS list_members_user ON list_members(user_id)`,
  `CREATE TABLE IF NOT EXISTS list_items (
     list_id TEXT NOT NULL REFERENCES lists(id) ON DELETE CASCADE,
     film_id TEXT NOT NULL,
     added_by TEXT REFERENCES users(id) ON DELETE SET NULL,
     added_at INTEGER NOT NULL,
     watched_at INTEGER,
     f TEXT,
     PRIMARY KEY (list_id, film_id)
   ) WITHOUT ROWID`,
  `CREATE TABLE IF NOT EXISTS rl (k TEXT PRIMARY KEY, n INTEGER NOT NULL, reset INTEGER NOT NULL) WITHOUT ROWID`,
  // v2: films people added from TMDB, counted (never attributed), for the nightly rebuild to bring into the pool.
  `CREATE TABLE IF NOT EXISTS added (
     tm INTEGER PRIMARY KEY,
     imdb TEXT,
     t TEXT NOT NULL,
     y INTEGER,
     h INTEGER NOT NULL DEFAULT 0,
     f TEXT,
     n INTEGER NOT NULL DEFAULT 1,
     first_at INTEGER NOT NULL,
     last_at INTEGER NOT NULL
   )`,
  `CREATE INDEX IF NOT EXISTS added_last ON added(last_at)`,
  // v3: personal lists, votes on shared lists, reports and blocks, and alerts sent to a browser or phone.
  `CREATE TABLE IF NOT EXISTS mylists (
     id TEXT PRIMARY KEY,
     user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     name TEXT NOT NULL,
     note TEXT,
     ranked INTEGER NOT NULL DEFAULT 1,
     public INTEGER NOT NULL DEFAULT 0,
     hidden INTEGER NOT NULL DEFAULT 0,
     films TEXT NOT NULL,
     n INTEGER NOT NULL DEFAULT 0,
     t TEXT NOT NULL,
     created_at INTEGER NOT NULL
   )`,
  `CREATE INDEX IF NOT EXISTS mylists_user ON mylists(user_id)`,
  `CREATE TABLE IF NOT EXISTS list_votes (
     list_id TEXT NOT NULL,
     film_id TEXT NOT NULL,
     user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     at INTEGER NOT NULL,
     PRIMARY KEY (list_id, film_id, user_id),
     FOREIGN KEY (list_id, film_id) REFERENCES list_items(list_id, film_id) ON DELETE CASCADE
   ) WITHOUT ROWID`,
  `CREATE TABLE IF NOT EXISTS reports (
     id INTEGER PRIMARY KEY,
     kind TEXT NOT NULL,
     target TEXT NOT NULL,
     reporter TEXT NOT NULL,
     signed_in INTEGER NOT NULL DEFAULT 0,
     reason TEXT NOT NULL,
     at INTEGER NOT NULL,
     done_at INTEGER,
     UNIQUE (kind, target, reporter)
   )`,
  `CREATE TABLE IF NOT EXISTS blocks (
     user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     blocked_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     at INTEGER NOT NULL,
     PRIMARY KEY (user_id, blocked_id)
   ) WITHOUT ROWID`,
  `CREATE TABLE IF NOT EXISTS push (
     id TEXT PRIMARY KEY,
     user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     endpoint TEXT NOT NULL UNIQUE,
     p256dh TEXT NOT NULL,
     auth TEXT NOT NULL,
     tz TEXT NOT NULL,
     device TEXT,
     created_at INTEGER NOT NULL,
     fails INTEGER NOT NULL DEFAULT 0
   )`,
  `CREATE INDEX IF NOT EXISTS push_user ON push(user_id)`
];
/* Columns added to tables that already exist: [table, column, definition, anything to do once it's there]. SQLite can't add one "if not exists". */
const COLUMNS = [
  ["entries", "xt", "TEXT"],                          // v3: diary dates and a private note
  ["users", "hidden", "INTEGER NOT NULL DEFAULT 0"],  // v3: public page taken down until someone has looked at it
  ["users", "alerts", "TEXT"],                        // v3: which alerts you want, and what you've been told already
  ["users", "mod", "INTEGER NOT NULL DEFAULT 0", "UPDATE users SET mod = 1 WHERE id = (SELECT id FROM users ORDER BY created_at LIMIT 1)"]
                                                      // v3: may settle reports. The site's first account is its owner's.
];
async function addColumns(env) {
  for (const [table, column, def, then] of COLUMNS) {
    const has = await env.DB.prepare("SELECT 1 AS yes FROM pragma_table_info(?) WHERE name = ?").bind(table, column).first();
    if (has) continue;
    // Two copies of the Worker may get here at once: the second one's "duplicate column" is fine.
    try { await env.DB.batch([env.DB.prepare(`ALTER TABLE ${table} ADD COLUMN ${column} ${def}`)].concat(then ? [env.DB.prepare(then)] : [])); }
    catch (e) { if (!/duplicate column/i.test(String(e && e.message))) throw e; }
  }
}

let ready = null, pepperValue = null;

/* Once per isolate: one read in the steady state, the full schema on a fresh database. */
export function ensureSchema(env) {
  if (!ready) {
    ready = (async () => {
      let rows = [];
      try { rows = (await env.DB.prepare("SELECT k, v FROM meta WHERE k IN ('schema', 'pepper')").all()).results || []; } catch (e) { rows = []; }
      const get = k => (rows.find(r => r.k === k) || {}).v;
      if (get("schema") !== SCHEMA_VERSION || !get("pepper")) {
        await env.DB.batch([
          ...SCHEMA.map(s => env.DB.prepare(s)),
          env.DB.prepare("INSERT OR IGNORE INTO meta (k, v) VALUES ('pepper', ?)").bind(randomToken(32))
        ]);
        await addColumns(env);
        await env.DB.prepare("INSERT INTO meta (k, v) VALUES ('schema', ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v").bind(SCHEMA_VERSION).run();
        rows = (await env.DB.prepare("SELECT k, v FROM meta WHERE k IN ('schema', 'pepper')").all()).results || [];
      }
      pepperValue = get("pepper") || (rows.find(r => r.k === "pepper") || {}).v;
    })().catch(e => { ready = null; throw e; });
  }
  return ready;
}

/* Rate-limit keys use a keyed hash of the client IP, so raw addresses are never written down. */
export async function ipKey(request) {
  const ip = request.headers.get("CF-Connecting-IP") || "local";
  return (await hmacHex(pepperValue || "dev", "ip:" + ip)).slice(0, 24);
}

/* Fixed-window counter. Throws 429 when the window's budget is spent. */
export async function rateLimit(env, key, max, windowSec) {
  const t = now();
  const row = await env.DB.prepare(
    `INSERT INTO rl (k, n, reset) VALUES (?1, 1, ?2)
     ON CONFLICT(k) DO UPDATE SET n = CASE WHEN rl.reset <= ?3 THEN 1 ELSE rl.n + 1 END,
                                  reset = CASE WHEN rl.reset <= ?3 THEN ?2 ELSE rl.reset END
     RETURNING n, reset`).bind(key, t + windowSec, t).first();
  if (row && row.n > max) throw new HttpError(429, "rate_limited", "Too many attempts. Wait a little and try again.", {retryAfter: Math.max(1, row.reset - t)});
}

export async function limitIP(env, request, bucket, max, windowSec) {
  await rateLimit(env, `ip:${bucket}:${await ipKey(request)}`, max, windowSec);
}

/* Nightly tidy-up (cron trigger), plus nothing else ever deletes expired rows. */
export async function cleanup(env) {
  await ensureSchema(env);
  const t = now();
  await env.DB.batch([
    env.DB.prepare("DELETE FROM sessions WHERE expires_at <= ?").bind(t),
    env.DB.prepare("DELETE FROM challenges WHERE expires_at <= ?").bind(t),
    env.DB.prepare("DELETE FROM link_codes WHERE expires_at <= ?").bind(t),
    env.DB.prepare("DELETE FROM rl WHERE reset <= ?").bind(t),
    env.DB.prepare("DELETE FROM reports WHERE done_at <= ?").bind(t - 90 * 86400)
  ]);
}
