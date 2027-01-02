/* Dread List Worker: serves the app and the public film pages and lists (static assets), and the /api used for accounts,
   sync, shared lists, public profiles and adding films from TMDB. Data lives in D1 (EU jurisdiction). One optional secret, TMDB_KEY, switches on
   film search; nothing else needs a key. */

import {HttpError} from "./util.js";
import {withHeaders, json, errorResponse, checkOrigin, allowedOrigins} from "./http.js";
import {ensureSchema, cleanup} from "./db.js";
import * as auth from "./auth.js";
import {getState, postState} from "./sync.js";
import * as lists from "./lists.js";
import {patchMe, deleteMe, exportMe, publicProfile, standings, hints} from "./account.js";
import {allMine, putMine, deleteMine, openList, listPage} from "./mylists.js";
import * as safety from "./safety.js";
import * as push from "./push.js";
import {appPage, filmPage, notFound, appLinks} from "./pages.js";
import {build} from "./build.js";
import {findStatus, browse, findSearch, findFilm, findAdded, addedFeed, tmdbImage} from "./find.js";

/* [method, path pattern, handler(env, request, ctx, params, url)]. :name matches one path segment. */
const ROUTES = [
  ["GET", "/api/health", () => json({ok: true})],
  ["GET", "/api/me", (env, req, ctx) => auth.me(env, req, ctx)],
  ["PATCH", "/api/me", (env, req, ctx) => patchMe(env, req, ctx)],
  ["DELETE", "/api/me", (env, req, ctx) => deleteMe(env, req, ctx)],
  ["GET", "/api/me/export", (env, req, ctx) => exportMe(env, req, ctx)],
  ["GET", "/api/me/passkeys", (env, req, ctx) => auth.listPasskeys(env, req, ctx)],
  ["POST", "/api/me/passkeys/options", (env, req, ctx) => auth.addPasskeyOptions(env, req, ctx)],
  ["POST", "/api/me/passkeys/verify", (env, req, ctx) => auth.addPasskeyVerify(env, req, ctx)],
  ["PATCH", "/api/me/passkeys/:id", (env, req, ctx, p) => auth.renamePasskey(env, req, ctx, p.id)],
  ["DELETE", "/api/me/passkeys/:id", (env, req, ctx, p) => auth.deletePasskey(env, req, ctx, p.id)],
  ["POST", "/api/me/recovery", (env, req, ctx) => auth.regenerateRecovery(env, req, ctx)],
  ["POST", "/api/me/link", (env, req, ctx) => auth.createLink(env, req, ctx)],
  ["GET", "/api/me/sessions", (env, req, ctx) => auth.listSessions(env, req, ctx)],
  ["DELETE", "/api/me/sessions/:id", (env, req, ctx, p) => auth.revokeSession(env, req, ctx, p.id)],
  ["POST", "/api/me/sessions/revoke-others", (env, req, ctx) => auth.revokeOthers(env, req, ctx)],
  ["POST", "/api/auth/register/options", (env, req) => auth.registerOptions(env, req)],
  ["POST", "/api/auth/register/verify", (env, req) => auth.registerVerify(env, req)],
  ["POST", "/api/auth/login/options", (env, req) => auth.loginOptions(env, req)],
  ["POST", "/api/auth/login/verify", (env, req) => auth.loginVerify(env, req)],
  ["POST", "/api/auth/reauth/options", (env, req, ctx) => auth.reauthOptions(env, req, ctx)],
  ["POST", "/api/auth/reauth/verify", (env, req, ctx) => auth.reauthVerify(env, req, ctx)],
  ["POST", "/api/auth/recover", (env, req) => auth.recover(env, req)],
  ["POST", "/api/auth/link", (env, req) => auth.redeemLink(env, req)],
  ["POST", "/api/auth/logout", (env, req, ctx) => auth.logout(env, req, ctx)],
  ["GET", "/api/state", (env, req, ctx, p, url) => getState(env, req, ctx, url)],
  ["POST", "/api/state", (env, req, ctx) => postState(env, req, ctx)],
  ["GET", "/api/lists", (env, req, ctx) => lists.myLists(env, req, ctx)],
  ["POST", "/api/lists", (env, req, ctx) => lists.createList(env, req, ctx)],
  ["POST", "/api/lists/join", (env, req, ctx) => lists.joinList(env, req, ctx)],
  ["GET", "/api/lists/:id", (env, req, ctx, p) => lists.getList(env, req, ctx, p.id)],
  ["PATCH", "/api/lists/:id", (env, req, ctx, p) => lists.renameList(env, req, ctx, p.id)],
  ["DELETE", "/api/lists/:id", (env, req, ctx, p) => lists.deleteList(env, req, ctx, p.id)],
  ["POST", "/api/lists/:id/invite", (env, req, ctx, p) => lists.rotateInvite(env, req, ctx, p.id)],
  ["DELETE", "/api/lists/:id/members/:who", (env, req, ctx, p) => lists.removeMember(env, req, ctx, p.id, p.who)],
  ["PUT", "/api/lists/:id/items/:film", (env, req, ctx, p) => lists.putItem(env, req, ctx, p.id, p.film)],
  ["PATCH", "/api/lists/:id/items/:film", (env, req, ctx, p) => lists.patchItem(env, req, ctx, p.id, p.film)],
  ["DELETE", "/api/lists/:id/items/:film", (env, req, ctx, p) => lists.deleteItem(env, req, ctx, p.id, p.film)],
  ["PUT", "/api/lists/:id/items/:film/vote", (env, req, ctx, p) => lists.vote(env, req, ctx, p.id, p.film)],
  ["GET", "/api/mylists", (env, req, ctx) => allMine(env, req, ctx)],
  ["PUT", "/api/mylists/:id", (env, req, ctx, p) => putMine(env, req, ctx, p.id)],
  ["DELETE", "/api/mylists/:id", (env, req, ctx, p) => deleteMine(env, req, ctx, p.id)],
  ["GET", "/api/l/:id", (env, req, ctx, p) => openList(env, req, ctx, p.id)],
  ["GET", "/api/alerts", (env, req, ctx) => push.status(env, req, ctx)],
  ["PUT", "/api/alerts", (env, req, ctx) => push.choose(env, req, ctx)],
  ["POST", "/api/alerts/device", (env, req, ctx) => push.subscribe(env, req, ctx)],
  ["DELETE", "/api/alerts/device", (env, req, ctx) => push.unsubscribe(env, req, ctx)],
  ["POST", "/api/alerts/try", (env, req, ctx) => push.tryOne(env, req, ctx)],
  ["POST", "/api/report", (env, req, ctx) => safety.report(env, req, ctx)],
  ["GET", "/api/blocks", (env, req, ctx) => safety.blocked(env, req, ctx)],
  ["PUT", "/api/blocks/:handle", (env, req, ctx, p) => safety.block(env, req, ctx, p.handle)],
  ["DELETE", "/api/blocks/:handle", (env, req, ctx, p) => safety.unblock(env, req, ctx, p.handle)],
  ["GET", "/api/mod/reports", (env, req, ctx) => safety.openReports(env, req, ctx)],
  ["POST", "/api/mod/reports", (env, req, ctx) => safety.settle(env, req, ctx)],
  ["GET", "/api/standings", (env, req) => standings(env, req)],
  ["GET", "/api/u/:handle", (env, req, ctx, p) => publicProfile(env, req, p.handle, ctx)],
  ["GET", "/api/hints", (env, req) => hints(env, req)],
  ["GET", "/api/find/status", env => findStatus(env)],
  ["GET", "/api/browse", (env, req, ctx, p, url) => browse(env, req, url)],
  ["GET", "/api/find", (env, req, ctx, p, url) => findSearch(env, req, url)],
  ["GET", "/api/find/:id", (env, req, ctx, p, url) => findFilm(env, req, p.id, url)],
  ["POST", "/api/find/:id", (env, req, ctx, p) => findAdded(env, req, p.id)],
  ["GET", "/api/added", (env, req) => addedFeed(env, req)],
  ["GET", "/api/img/:size/:file", (env, req, ctx, p) => tmdbImage(env, req, ctx, p.size, p.file)]   // where posters were until December 2026
].map(([method, path, fn]) => {
  const names = [];
  const re = new RegExp("^" + path.replace(/:([a-z]+)/g, (m, n) => { names.push(n); return "([^/]{1,200})"; }) + "$");
  return {method, re, names, fn};
});

async function api(request, env, ctx, url) {
  let pathMatched = false;
  for (const r of ROUTES) {
    const m = r.re.exec(url.pathname);
    if (!m) continue;
    pathMatched = true;
    if (r.method !== request.method && !(r.method === "GET" && request.method === "HEAD")) continue;
    const params = {};
    try { r.names.forEach((n, i) => { params[n] = decodeURIComponent(m[i + 1]); }); }
    catch (e) { throw new HttpError(400, "bad_path", "Malformed address."); }
    checkOrigin(request, env);
    await ensureSchema(env);
    return r.fn(env, request, ctx, params, url);
  }
  if (pathMatched) throw new HttpError(405, "method_not_allowed", "Method not allowed.");
  throw new HttpError(404, "not_found", "No such endpoint.");
}

/* Plain-text files at well-known paths. security.txt (RFC 9116) says where to report a vulnerability. */
const SECURITY_TXT = `Contact: https://github.com/CyberSecDigestDaily/dread/security/advisories/new
Expires: 2027-10-27T00:00:00.000Z
Preferred-Languages: en
Canonical: https://dreadlist.co.uk/.well-known/security.txt
Policy: https://github.com/CyberSecDigestDaily/dread/security/policy
`;
const ROBOTS_TXT = `User-agent: *
Allow: /api/img/
Disallow: /api/
Disallow: /u/
Disallow: /l/

Sitemap: https://dreadlist.co.uk/sitemap.xml
`;
/* Proves to Google that this site is ours, for Search Console. Public by design. Served here because the static files
   answer .html addresses with a redirect, which Google won't take. Removing it drops the site from Search Console. */
const GOOGLE = "/googlefa7b9c8ca7dbe7bc.html";
/* TMDB posters, by our own server so nobody's visit is shown to TMDB. Not under /api/, where a limit on requests per
   second would leave gaps when someone scrolls quickly. */
const PICTURE = /^\/i\/([a-z0-9]{2,8})\/([A-Za-z0-9_-]{6,64}\.(?:jpg|png))$/;
const text = (body, maxAge) => new Response(body, {headers: {"Content-Type": "text/plain; charset=utf-8", "Cache-Control": `public, max-age=${maxAge}`}});

/* Cloudflare adds its analytics script to any page it's allowed to change. These pages promise none, so they say it may
   not ("no-transform"). That also stops it compressing them, so the Worker does that itself. */
function untouched(request, res) {
  if (!/^text\/html\b/.test(res.headers.get("Content-Type") || "")) return res;
  const h = new Headers(res.headers), cc = h.get("Cache-Control"), etag = h.get("ETag");
  h.set("Cache-Control", (cc ? cc + ", " : "") + "no-transform");
  const takes = (request.cf && request.cf.clientAcceptEncoding) || request.headers.get("Accept-Encoding") || "";
  if (res.body && !h.has("Content-Encoding") && /\bgzip\b(?!\s*;\s*q=0(\.0+)?\s*(,|$))/i.test(takes)) {
    h.set("Content-Encoding", "gzip");
    h.delete("Content-Length");
    if (etag && !etag.startsWith("W/")) h.set("ETag", "W/" + etag);
  }
  h.append("Vary", "Accept-Encoding");
  return new Response(res.body, {status: res.status, statusText: res.statusText, headers: h});
}

export default {
  async fetch(request, env, ctx) { return untouched(request, await answer(request, env, ctx)); },

  async scheduled(event, env, ctx) {
    // Every hour: alerts for wherever it's teatime. Once a night: the tidy-up.
    ctx.waitUntil(push.teatime(env, event.scheduledTime).catch(e => console.error("Alerts failed:", String(e))));
    if (new Date(event.scheduledTime).getUTCHours() === 3) ctx.waitUntil(cleanup(env));
  }
};

async function answer(request, env, ctx) {
  const url = new URL(request.url);
  const canonical = new URL(allowedOrigins(env)[0] || url.origin);
  // HTTPS only on the real domain (HSTS takes over after the first visit).
  if (url.protocol === "http:" && url.hostname.endsWith(canonical.hostname) && canonical.protocol === "https:") {
    return withHeaders(Response.redirect(canonical.origin + url.pathname + url.search, 301), "api");
  }
  // One canonical address: www (and any other alias of the domain) redirects to it, so passkeys, the session cookie
  // and browser storage all live on a single origin.
  if (url.hostname !== canonical.hostname && url.hostname.endsWith("." + canonical.hostname)) {
    return withHeaders(Response.redirect(canonical.origin + url.pathname + url.search, 301), "api");
  }
  if (url.pathname === "/.well-known/security.txt") return withHeaders(text(SECURITY_TXT, 86400), "api");
  if (url.pathname === "/robots.txt") return withHeaders(text(ROBOTS_TXT, 86400), "api");
  if (url.pathname === GOOGLE) return withHeaders(new Response("google-site-verification: " + GOOGLE.slice(1), {headers: {"Content-Type": "text/html; charset=utf-8", "X-Robots-Tag": "noindex"}}), "api");
  const links = url.pathname.startsWith("/.well-known/") ? appLinks(env, url.pathname) : null;
  if (links) return withHeaders(links, "api");
  const pic = (request.method === "GET" || request.method === "HEAD") && PICTURE.exec(url.pathname);
  if (pic) {
    let res;
    try { res = await tmdbImage(env, request, ctx, pic[1], pic[2]); } catch (e) { res = errorResponse(e); }
    return withHeaders(res, "api");
  }
  if (url.pathname.startsWith("/film/")) return filmPage(env, request, url);
  if (url.pathname.startsWith("/l/")) {
    try { await ensureSchema(env); return await listPage(env, request, url) || await notFound(env, url); } catch (e) { return withHeaders(errorResponse(e), "page"); }
  }
  if (url.pathname.startsWith("/api/")) {
    let res;
    try { res = url.pathname.startsWith("/api/build/") ? await build(env, request, ctx, url) : await api(request, env, ctx, url); } catch (e) { res = errorResponse(e); }
    return withHeaders(res, "api");
  }
  // Profile pages are the app itself; the page reads the name from the path.
  if (url.pathname === "/" || /^\/u\/[A-Za-z0-9_-]{1,40}\/?$/.test(url.pathname)) return appPage(env, request, url);
  const res = await env.ASSETS.fetch(request);
  if (res.status === 404 && /\btext\/html\b/.test(request.headers.get("Accept") || "")) return notFound(env, url);
  return (res.headers.get("Content-Type") || "").startsWith("text/html") ? withHeaders(res, "page") : res;
}
