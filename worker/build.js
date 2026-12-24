/* The nightly rebuild's way to TMDB. The TMDB key is a secret of this Worker and stays here: the rebuild runs on GitHub
   Actions, proves who it is with the signed token GitHub gives each run (OpenID Connect), and this passes its TMDB
   requests on. Nobody else can use it, and there is no second copy of the key to look after.

     GET /api/build/tmdb/<TMDB path>?<query>    Authorization: Bearer <GitHub Actions OIDC token>

   A token counts only if GitHub signed it, for this site (audience), for a run of this exact repository, and it hasn't
   expired. Pull requests from forks can't get one. Only the read-only film lookups listed in PATHS are passed on. */

import {HttpError, now, td, te, unb64url} from "./util.js";
import {allowedOrigins} from "./http.js";
import {tmdbFetch} from "./find.js";

const ISSUER = "https://token.actions.githubusercontent.com";
const REPO_ID = "1427314241", OWNER_ID = "270107157"; // CyberSecDigestDaily/dread. Ids, because names can be re-registered.
const PATHS = /^\/(movie\/(\d{1,9}|tt\d{5,10})(\/watch\/providers)?|discover\/movie|find\/tt\d{5,10}|watch\/providers\/(movie|regions)|configuration\/(countries|languages)|certification\/movie\/list)$/;

let keys = {at: 0, list: []};
async function signingKey(env, kid) {
  const find = () => keys.list.find(k => k.kid === kid && k.kty === "RSA");
  if (!find() && now() - keys.at > 60) {
    // GH_JWKS exists only so tests can sign their own tokens; production always asks GitHub.
    const res = await fetch(env.GH_JWKS || ISSUER + "/.well-known/jwks", {headers: {accept: "application/json"}});
    if (res.ok) keys = {at: now(), list: ((await res.json()).keys || [])};
  }
  return find();
}
/* Tokens already checked by this copy of the Worker, so a run's thousands of requests don't repeat the signature maths. */
const checked = new Map();
async function fromTheRebuild(env, request) {
  const m = /^Bearer ([A-Za-z0-9_-]{10,2000})\.([A-Za-z0-9_-]{10,6000})\.([A-Za-z0-9_-]{100,1500})$/.exec(request.headers.get("Authorization") || "");
  if (!m) return false;
  const t = now(), seen = checked.get(m[3]);
  if (seen && seen.body === m[1] + "." + m[2]) return seen.exp > t;
  let head, claims;
  try { head = JSON.parse(td.decode(unb64url(m[1]))); claims = JSON.parse(td.decode(unb64url(m[2]))); } catch (e) { return false; }
  if (head.alg !== "RS256" || claims.iss !== ISSUER || claims.aud !== allowedOrigins(env)[0]) return false;
  if (String(claims.repository_id) !== REPO_ID || String(claims.repository_owner_id) !== OWNER_ID) return false;
  if (!Number.isInteger(claims.exp) || claims.exp <= t || (Number.isInteger(claims.nbf) && claims.nbf > t + 60)) return false;
  const jwk = await signingKey(env, head.kid);
  if (!jwk) return false;
  const key = await crypto.subtle.importKey("jwk", {kty: "RSA", n: jwk.n, e: jwk.e, alg: "RS256", ext: true}, {name: "RSASSA-PKCS1-v1_5", hash: "SHA-256"}, false, ["verify"]);
  if (!await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, unb64url(m[3]), te.encode(m[1] + "." + m[2]))) return false;
  if (checked.size > 50) checked.clear();
  checked.set(m[3], {body: m[1] + "." + m[2], exp: claims.exp});
  return true;
}

export async function buildProxy(env, request, url) {
  if (request.method !== "GET") throw new HttpError(405, "method_not_allowed", "Method not allowed.");
  if (!await fromTheRebuild(env, request)) throw new HttpError(401, "not_the_rebuild", "Only the nightly rebuild can use this.");
  const path = url.pathname.slice("/api/build/tmdb".length);
  if (!PATHS.test(path)) throw new HttpError(404, "not_found", "No such endpoint.");
  const res = await tmdbFetch(env, path, [...url.searchParams].filter(([k]) => k !== "api_key"), 3600);
  // Straight through, unread: the answers are large, and there are thousands of them.
  const headers = {"Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store"};
  if (res.headers.get("Retry-After")) headers["Retry-After"] = res.headers.get("Retry-After");
  return new Response(res.body, {status: res.status, headers});
}
