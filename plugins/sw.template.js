/*
 * Service worker for offline reading.
 *
 * - Pages (navigations): network first. Offline, the empty app shell opens any address and the app
 *   draws it from the cached files.
 * - Everything else from this site (JS chunks, CSS, fonts, topic chunks): served from cache when
 *   present and refreshed in the background, so any topic opened once stays readable offline.
 * - A new version takes over what the reader has kept. Files that changed are fetched again first.
 * - Postgres and Python, which run the exercises: kept until their version changes.
 * - A file that is missing for a moment, while the site is being updated, is never kept: neither an
 *   error nor a page in place of a script or a style sheet.
 *
 * Generated at build time from plugins/sw.template.js.
 */
const VERSION = '__VERSION__';
const BASE = '__BASE__';
const CACHE = `interview-guide-${VERSION}`;
const CORE = "__CORE__";
/** Postgres and Python for the exercises: large, and the same until their version changes. So they have a cache that outlives the others. */
const RUN_CACHE = 'interview-guide-run';
const ENGINES = "__ENGINES__";
/** Every file of this version, with the files it can't start without. */
const FILES = "__FILES__";

/** The file itself, not an error and not a page sent in its place. */
const isFile = (response) => response.ok && !(response.headers.get('content-type') || '').includes('text/html');

/** Asks again past the browser's own cache when the first answer isn't the file. */
const fetchFile = async (request) => {
  const response = await fetch(request);
  return isFile(response) ? response : fetch(request, { cache: 'reload' });
};

/** The name of a file without the part that changes with its content. */
const plainName = (url) => url.replace(/-[\w-]{8}(?=\.\w+$)/, '');

/**
 * Moves what older versions kept into the new cache, so topics opened before a release stay readable offline.
 * Without a connection it fails: then the older version stays, and the browser tries again later.
 */
const takeOver = async (cache) => {
  const older = (await caches.keys()).filter((key) => key !== CACHE && key !== RUN_CACHE);
  const kept = await Promise.all(older.map(async (key) => (await caches.open(key)).keys()));
  const paths = new Set(kept.flat().map(({ url }) => new URL(url).pathname));
  // Several tracks have a page of the same name. Only a file that is gone needs its name to find the new edition.
  const changed = new Set([...paths].filter((url) => !(url in FILES)).map(plainName));
  const wanted = new Set();
  const want = (url) => {
    if (wanted.has(url)) return;
    wanted.add(url);
    FILES[url]?.forEach(want);
  };
  for (const url of Object.keys(FILES)) if (paths.has(url) || changed.has(plainName(url))) want(url);
  await Promise.all(
    [...wanted].map(async (url) => {
      const stored = await caches.match(url);
      const response = stored && isFile(stored) ? stored : await fetchFile(url);
      if (!isFile(response)) throw new Error(`Not ready: ${url}`);
      await cache.put(url, response);
    }),
  );
};

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then(async (cache) => {
        await takeOver(cache);
        await Promise.all(
          CORE.map(async (url) => {
            const response = await fetch(url, { cache: 'reload' });
            if (!response.ok || (!url.endsWith('.html') && !isFile(response))) throw new Error(`Not ready: ${url}`);
            await cache.put(url, response);
          }),
        );
      })
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((key) => key !== CACHE && key !== RUN_CACHE).map((key) => caches.delete(key))))
      .then(() => caches.open(RUN_CACHE))
      .then(async (cache) => {
        const old = (await cache.keys()).filter(({ url }) => !ENGINES.some((folder) => new URL(url).pathname.startsWith(folder)));
        await Promise.all(old.map((request) => cache.delete(request)));
      })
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

  if (ENGINES.some((folder) => url.pathname.startsWith(folder))) {
    event.respondWith(
      caches.open(RUN_CACHE).then(async (cache) => {
        const stored = await cache.match(request);
        if (stored) return stored;
        const response = await fetchFile(request);
        if (isFile(response)) event.waitUntil(cache.put(request, response.clone()));
        return response;
      }),
    );
    return;
  }

  event.respondWith(
    caches.open(CACHE).then(async (cache) => {
      const stored = await cache.match(request);
      const cached = stored && isFile(stored) ? stored : undefined;
      const network = fetchFile(request)
        .then((response) => {
          if (isFile(response)) cache.put(request, response.clone());
          return response;
        })
        .catch(() => cached);
      return cached || network;
    }),
  );
});
