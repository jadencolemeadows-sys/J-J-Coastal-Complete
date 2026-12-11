/* J&J Coastal Complete app: keeps pages you've opened available offline
   and shows a simple "you're offline" page (with the phone number) otherwise.
   Change VERSION when you want every phone to drop its saved copies. */
const VERSION = 'jj-v1';
const PAGES = VERSION + '-pages';
const FILES = VERSION + '-files';
const PRECACHE = [
  '/',
  '/offline/',
  '/emergency/',
  '/contact/',
  '/styles.css?v=14',
  '/app.js?v=1',
  '/assets/app/icon-192.png',
  '/assets/jj-logo-transparent.png'
];
const MAX_PAGES = 40;

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(PAGES).then((cache) =>
      Promise.all(PRECACHE.map((url) => cache.add(new Request(url, { cache: 'reload' })).catch(() => null)))
    ).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => !k.startsWith(VERSION)).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

async function trim(cacheName, max) {
  const cache = await caches.open(cacheName);
  const keys = await cache.keys();
  for (let i = 0; i < keys.length - max; i++) await cache.delete(keys[i]);
}

async function pageRequest(event) {
  const req = event.request;
  try {
    const res = await fetch(req);
    if (res.ok && res.type === 'basic') {
      const copy = res.clone();
      event.waitUntil(caches.open(PAGES).then((c) => c.put(req, copy)).then(() => trim(PAGES, MAX_PAGES)));
    }
    return res;
  } catch (err) {
    const cached = (await caches.match(req, { ignoreSearch: true })) || (await caches.match('/offline/'));
    return cached || new Response('You are offline. Call J&J Coastal Complete at 727-283-5676.', {
      status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8' }
    });
  }
}

async function fileRequest(event) {
  const req = event.request;
  const cache = await caches.open(FILES);
  const cached = (await cache.match(req)) || (await caches.match(req));
  const network = fetch(req).then((res) => {
    if (res.ok || res.type === 'opaque') cache.put(req, res.clone()).then(() => trim(FILES, 150));
    return res;
  }).catch(() => null);
  if (cached) { event.waitUntil(network); return cached; }
  const res = await network;
  return res || new Response('', { status: 504 });
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  const sameOrigin = url.origin === self.location.origin;
  const fonts = url.hostname === 'fonts.googleapis.com' || url.hostname === 'fonts.gstatic.com';
  if (!sameOrigin && !fonts) return;
  if (sameOrigin && (url.pathname.startsWith('/api/') || url.pathname === '/sw.js')) return;
  if (req.mode === 'navigate') { event.respondWith(pageRequest(event)); return; }
  event.respondWith(fileRequest(event));
});
