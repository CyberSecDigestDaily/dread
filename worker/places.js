/* Countries, and what their streaming services are called. The names come from services.json, which world.py reads too,
   so a service has the same key here, in the nightly files and on the page. */

import NAMES from "./services.json";

const ENDING = new RegExp(NAMES.ending, "i");
const STREAM = NAMES.stream.map(([p, key, name]) => [new RegExp(p), key, name]);
const STORE = NAMES.store.map(([p, name]) => [new RegExp(p), name]);
const SUBSCRIPTION = new Set(NAMES.paid.concat(NAMES.library));

export const isCC = c => typeof c === "string" && /^[A-Z]{2}$/.test(c) && !/^(XX|T1|A1|A2|AP|EU)$/.test(c);

/* The country a request came from, as Cloudflare works it out from the network address. "" when it can't tell.
   TEST_CC exists only so tests can be in several places at once. */
export function countryOf(env, request) {
  const cc = env.TEST_CC ? request.headers.get("X-Test-Country") || "GB" : request.cf && request.cf.country;
  return isCC(cc) ? cc : "";
}

const slug = name => name.toLowerCase().replace(/\+/g, " plus ").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 30).replace(/-+$/, "");
/* [key, name] for a service as TMDB names it, or null to leave it out. */
export function serviceOf(raw) {
  const base = String(raw || "").trim().replace(ENDING, "").trim(), low = base.toLowerCase();
  for (const [re, key, name] of STREAM) if (re.test(low)) return key ? [key, name] : null;
  const key = slug(base);
  return key.length > 1 ? [key, base] : null;
}
function storeOf(raw) {
  const name = String(raw || "").trim(), low = name.toLowerCase();
  for (const [re, label] of STORE) if (re.test(low)) return label;
  return name || null;
}
/* Where a film is in one country, from TMDB's record of it: {sub, free: [[key, name]…], rent, buy: [store…]}. */
export function offersIn(m, cc) {
  const w = (((m && m["watch/providers"]) || {}).results || {})[cc] || {}, of = k => Array.isArray(w[k]) ? w[k] : [];
  const sub = new Map(), free = new Map();
  for (const kind of ["flatrate", "free", "ads"]) {
    for (const p of of(kind)) {
      const hit = serviceOf(p.provider_name);
      if (hit) (kind === "flatrate" || SUBSCRIPTION.has(hit[0]) ? sub : free).set(hit[0], hit);
    }
  }
  for (const k of free.keys()) sub.delete(k);
  const stores = kind => [...new Set(of(kind).map(p => storeOf(p.provider_name)).filter(Boolean))];
  return {sub: [...sub.values()], free: [...free.values()], rent: stores("rent"), buy: stores("buy")};
}

const THE = {US: "the US", GB: "the UK", NL: "the Netherlands", PH: "the Philippines", AE: "the UAE", DO: "the Dominican Republic", BS: "the Bahamas"};
const REGIONS = new Intl.DisplayNames(["en-GB"], {type: "region"});
export const countryName = cc => { try { return THE[cc] || REGIONS.of(cc) || cc; } catch (e) { return cc; } };
