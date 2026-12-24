/* Pages the Worker finishes as it serves them.

   The app (/ and /u/<name>) gets the country the visitor's connection comes from, so it can show the right services
   straight away (docs/where.js). It's written on the page and nowhere else.

   The public film pages (/film/<id>) are built by pages.py as static files from our own notes. This fills in the parts
   that come from TMDB: the synopsis, and where the film streams today, in the visitor's country first and then in the
   bigger English-speaking ones. TMDB passes that on from JustWatch, and asks for both to be credited. If TMDB doesn't
   answer, the static page goes out as it is.

   Also the "not found" page, and the two files that tie the phone apps to this site. */

import {withHeaders, json} from "./http.js";
import {movieByImdb, serviceKey} from "./find.js";
import {FILM_ID} from "./validate.js";
import {countryOf, countryName, offersIn} from "./places.js";

const NAMES = {nf: "Netflix", pv: "Prime Video", dp: "Disney+", cr: "Crunchyroll", hbo: "HBO Max", hbos: "HBO Max", nowe: "NOW Entertainment",
  nowc: "NOW Cinema", sh: "Shudder", pp: "Paramount+", mubi: "MUBI", atv: "Apple TV+", bfi: "BFI Player", tubi: "Tubi", c4: "Channel 4",
  bbc: "BBC iPlayer", itvx: "ITVX", pluto: "Pluto TV", plex: "Plex", ytf: "YouTube", rakuten: "Rakuten TV", mx: "Amazon MX Player", my5: "My5"};
const esc = s => String(s == null ? "" : s).replace(/[&<>"']/g, c => ({"&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"}[c]));
const uniq = xs => [...new Set(xs.filter(Boolean))];
const service = (p, kind) => { const k = serviceKey(p.provider_name, kind); return k && (NAMES[k] || k.replace(/^(ch|free):/, "")); };
const store = p => String(p.provider_name || "").replace(/^Amazon Video$/, "Amazon").replace(/^Apple TV( Store)?$/, "Apple TV").replace(/^Google Play Movies$/, "Google Play");

/* The UK's services, by the same names the app uses there. */
function inUK(m) {
  const gb = ((m["watch/providers"] || {}).results || {}).GB || {}, of = k => Array.isArray(gb[k]) ? gb[k] : [];
  let sub = uniq(of("flatrate").map(p => service(p, "flatrate")));
  if (sub.includes(NAMES.nowc)) sub = sub.filter(n => n !== NAMES.nowe); // a Sky Cinema film needs NOW Cinema
  const free = uniq(of("free").concat(of("ads")).map(p => service(p, "ads"))).filter(n => !sub.includes(n));
  return {sub, free, shop: uniq(of("rent").concat(of("buy")).map(store))};
}
function inCountry(m, cc) {
  if (cc === "GB") return inUK(m);
  const at = offersIn(m, cc);
  return {sub: at.sub.map(s => s[1]), free: at.free.map(s => s[1]), shop: uniq(at.rent.concat(at.buy))};
}
const MAIN = ["US", "GB", "CA", "AU", "IE", "NZ"];
function liveHTML(m, cc) {
  const at = inCountry(m, cc), place = esc(countryName(cc));
  const row = (label, names) => names.length ? `<dt>${label}</dt><dd>${names.slice(0, 10).map(esc).join(", ")}</dd>` : "";
  const rows = row("Stream", at.sub) + row("Free", at.free) + row("Rent or buy", at.shop);
  const others = MAIN.filter(c => c !== cc).map(c => [c, inCountry(m, c)]).filter(([, o]) => o.sub.length || o.free.length)
    .map(([c, o]) => `<dt>${esc(countryName(c).replace(/^the /, ""))}</dt><dd>${[o.sub.slice(0, 6).map(esc).join(", "), o.free.length ? "free on " + o.free.slice(0, 4).map(esc).join(", ") : ""].filter(Boolean).join("; ")}</dd>`).join("");
  const story = String(m.overview || "").trim();
  return `<section><h2>Where to watch in ${place}</h2>${rows ? `<dl class="watch-dl">${rows}</dl>` : `<p>It isn’t streaming or for rent in ${place} right now.</p>`}` +
    (others ? `<h3>Elsewhere</h3><dl class="watch-dl">${others}</dl>` : "") +
    `<p class="hint">Streaming data from <a href="https://www.justwatch.com" rel="noopener">JustWatch</a>, by way of TMDB. The app covers more than 130 countries and links straight to each film.</p></section>` +
    (story ? `<section><h2>The story</h2><p>${esc(story.slice(0, 1200))}</p><p class="hint">Synopsis from <a href="https://www.themoviedb.org/movie/${Number(m.id) || ""}" rel="noopener">TMDB</a>.</p></section>` : "");
}

const asset = (env, url, path) => env.ASSETS.fetch(new Request(new URL(path, url), {method: "GET"}));
const isPage = res => res.status === 200 && (res.headers.get("Content-Type") || "").startsWith("text/html");

/* The app's page, with the visitor's country on it. Fresh every time: a copy kept from one country would be wrong in the
   next. */
export async function appPage(env, request, url) {
  const cc = countryOf(env, request);
  const res = await asset(env, url, "/");
  const out = withHeaders(cc && isPage(res) ? new HTMLRewriter().on("html", {element(el) { el.setAttribute("data-cc", cc); }})
    .on("#welcome [data-in]", {element(el) { el.setInnerContent("in " + countryName(cc)); }}).transform(res) : res, "page");
  out.headers.delete("ETag");
  out.headers.set("Cache-Control", "private, no-cache");
  return out;
}

export async function filmPage(env, request, url) {
  const id = url.pathname.slice("/film/".length).replace(/\/$/, "");
  const res = FILM_ID.test(id) ? await asset(env, url, "/film/" + id) : null;
  if (!res || !isPage(res)) return notFound(env, url);
  const out = withHeaders(new HTMLRewriter().on("#live", {
    async element(el) {
      const imdb = el.getAttribute("data-imdb");
      if (!imdb) return;
      try { el.setInnerContent(liveHTML(await movieByImdb(env, imdb), countryOf(env, request) || "GB"), {html: true}); } catch (e) { /* the page stands on its own */ }
    }
  }).transform(res), "page");
  out.headers.delete("ETag"); // that was the static file's
  out.headers.set("Cache-Control", "private, max-age=3600");
  return out;
}

export async function notFound(env, url) {
  const res = await asset(env, url, "/404");
  if (!isPage(res)) return withHeaders(new Response("Not found", {status: 404, headers: {"Content-Type": "text/plain; charset=utf-8"}}), "page");
  return withHeaders(new Response(res.body, {status: 404, headers: {"Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store"}}), "page");
}

/* Which phone apps may open this site's links and use its passkeys. Both files are public by design: an app only counts
   if it was signed with the matching key. Set in wrangler.jsonc once the store accounts exist (see apps/README.md); until
   then there is nothing to vouch for and both answer 404.
     APPLE_APP_ID     <team id>.<bundle id>
     ANDROID_APP_ID   the package name
     ANDROID_CERTS    its signing certificates' SHA-256 fingerprints, comma-separated */
export function appLinks(env, path) {
  const cache = {"Cache-Control": "public, max-age=3600"};
  if (path === "/.well-known/apple-app-site-association" && /^[A-Z0-9]{10}\.[A-Za-z0-9.-]{3,100}$/.test(env.APPLE_APP_ID || "")) {
    const appIDs = [env.APPLE_APP_ID];
    return json({applinks: {details: [{appIDs, components: [{"/": "/film/*"}, {"/": "/u/*"}, {"/": "/", "#": "film=*"}, {"/": "/", "#": "join=*"}, {"/": "/", "#": "link=*"}]}]},
      webcredentials: {apps: appIDs}}, 200, cache);
  }
  const certs = String(env.ANDROID_CERTS || "").split(",").map(s => s.trim().toUpperCase()).filter(s => /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/.test(s));
  if (path === "/.well-known/assetlinks.json" && certs.length && /^[a-z][a-z0-9_.]{3,100}$/.test(env.ANDROID_APP_ID || "")) {
    return json([{relation: ["delegate_permission/common.handle_all_urls", "delegate_permission/common.get_login_creds"],
      target: {namespace: "android_app", package_name: env.ANDROID_APP_ID, sha256_cert_fingerprints: certs}}], 200, cache);
  }
  return null;
}
