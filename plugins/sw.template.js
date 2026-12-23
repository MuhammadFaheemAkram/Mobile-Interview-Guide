/*
 * Service worker for offline reading.
 *
 * - Pages (navigations): network first. Offline, the empty app shell opens any address and the app
 *   draws it from the cached files.
 * - Everything else from this site (JS chunks, CSS, fonts, topic chunks): served from cache when
 *   present and refreshed in the background, so any topic opened once stays readable offline.
 *
 * Generated at build time from plugins/sw.template.js.
 */
const VERSION = '__VERSION__';
const BASE = '__BASE__';
const CACHE = `interview-guide-${VERSION}`;
const CORE = "__CORE__";

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) => cache.addAll(CORE))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((key) => key !== CACHE).map((key) => caches.delete(key))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request).catch(() => caches.match(`${BASE}app.html`).then((cached) => cached || Response.error())),
    );
    return;
  }

  event.respondWith(
    caches.open(CACHE).then(async (cache) => {
      const cached = await cache.match(request);
      const network = fetch(request)
        .then((response) => {
          if (response.ok) cache.put(request, response.clone());
          return response;
        })
        .catch(() => cached);
      return cached || network;
    }),
  );
});
