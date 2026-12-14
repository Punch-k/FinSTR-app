/* FinSTR Paper service worker. Network first (prices and the app are fresh when online), the last copy when
   offline. Its scope is /app/ only, so it never sees the FinSTR desktop site's pages, and it only ever creates or
   clears its own caches (names starting fsp-). */
const CACHE = 'fsp-v3';
const SHELL = ['./', 'index.html', 'app.css', 'app.js', 'broker.js', 'icons.js', 'manifest.webmanifest', 'icon-180.png', 'icon-192.png'];
self.addEventListener('install', (e) => { e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting())); });
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k.startsWith('fsp-') && k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin) return;
  const scope = new URL('./', self.registration.scope).pathname, data = new URL('../data/', self.registration.scope).pathname;
  if (!u.pathname.startsWith(scope) && !u.pathname.startsWith(data)) return;
  e.respondWith(fetch(e.request).then((r) => {
    if (r.ok) { const c = r.clone(); caches.open(CACHE).then((k) => k.put(e.request, c)); }
    return r;
  }).catch(() => caches.match(e.request).then((m) => m || caches.match('index.html'))));
});
