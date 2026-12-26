/* Dread List service worker: keeps the app working without a connection. The network always comes first, so nobody
   gets a stale version; the last good copy is only used when the network fails. Posters keep a small cache of their
   own. Accounts, sync and anything else under /api/ are never stored. */
const CACHE = "dread-v5", POSTERS = "dread-posters-v1", MAX_POSTERS = 500;
const SHELL = ["/", "/style.css", "/app.js", "/where.js", "/fear.js", "/account.js", "/together.js", "/find.js", "/browse.js", "/extras.js", "/import.js", "/plan.js", "/diary.js", "/alerts.js",
  "/favicon.svg", "/manifest.webmanifest", "/fonts/vt323-latin-400-normal.woff2", "/fonts/ibm-plex-sans-latin-400-normal.woff2",
  "/fonts/ibm-plex-sans-latin-500-normal.woff2", "/fonts/ibm-plex-sans-latin-600-normal.woff2"];

/* Film data: the country's files, kept as they're used, and the main ones when the page says which it needs. */
const DATA = /^\/((data|pool|start|start-pool|more|lines|links|people|vault)\.json|where\/([A-Z]{2}(-v)?|index)\.json)$/;

self.addEventListener("message", e => {
  const paths = ((e.data && e.data.keep) || []).filter(p => typeof p === "string" && DATA.test(p));
  e.waitUntil(caches.open(CACHE).then(c => Promise.all(paths.map(async p => { if (!await c.match(p)) await c.add(p); }))).catch(() => {}));
});
self.addEventListener("install", e => {
  // Best effort, file by file: one missing font mustn't stop the rest being saved.
  e.waitUntil(caches.open(CACHE).then(c => Promise.all(SHELL.map(u => c.add(new Request(u, {cache: "no-cache"})).catch(() => {})))).then(() => self.skipWaiting()));
});
self.addEventListener("activate", e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE && k !== POSTERS).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});

/* Alerts (worker/push.js): show it, and open the right page when it's tapped. */
self.addEventListener("push", e => {
  let m = {};
  try { m = e.data ? e.data.json() : {}; } catch (err) { /* show something all the same */ }
  e.waitUntil(self.registration.showNotification(m.title || "Dread List", {body: m.body || "", icon: "/icon-192.png", badge: "/badge.png", tag: m.tag || "daily", data: {url: typeof m.url === "string" && m.url.startsWith("/") ? m.url : "/"}}));
});
self.addEventListener("notificationclick", e => {
  e.notification.close();
  const url = new URL((e.notification.data && e.notification.data.url) || "/", self.location.origin).href;
  e.waitUntil(self.clients.matchAll({type: "window", includeUncontrolled: true}).then(ws => {
    const w = ws.find(w => new URL(w.url).origin === self.location.origin);
    return w ? w.focus().then(f => (f || w).navigate(url)).catch(() => self.clients.openWindow(url)) : self.clients.openWindow(url);
  }));
});

async function networkFirst(request, key) {
  const cache = await caches.open(CACHE);
  try {
    const res = await fetch(request);
    if (res.ok && res.type === "basic" && !res.redirected) cache.put(key, res.clone()).catch(() => {});
    return res;
  } catch (e) {
    const hit = await cache.match(key);
    if (hit) return hit;
    throw e;
  }
}
async function posterFirst(request) {
  const cache = await caches.open(POSTERS), hit = await cache.match(request.url);
  if (hit) return hit;
  const res = await fetch(request);
  if (res.ok && res.type === "basic") {
    await cache.put(request.url, res.clone()).catch(() => {});
    const keys = await cache.keys();
    if (keys.length > MAX_POSTERS) await Promise.all(keys.slice(0, keys.length - MAX_POSTERS).map(k => cache.delete(k)));
  }
  return res;
}

self.addEventListener("fetch", e => {
  const r = e.request, url = new URL(r.url);
  if (r.method !== "GET" || url.origin !== self.location.origin) return;
  if (url.pathname.startsWith("/p/") || url.pathname.startsWith("/i/")) { e.respondWith(posterFirst(r)); return; }
  if (url.pathname.startsWith("/api/") || url.pathname.startsWith("/.well-known/")) return;
  // The app itself, including profile pages, which are the app at another address.
  if (r.mode === "navigate") {
    if (url.pathname === "/" || url.pathname.startsWith("/u/")) e.respondWith(networkFirst(r, "/"));
    return;
  }
  if (SHELL.includes(url.pathname) || DATA.test(url.pathname)) e.respondWith(networkFirst(r, url.pathname));
});
