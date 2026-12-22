// Service worker: caches the app shell so the app opens offline.
// Clips are stored in IndexedDB by the app itself, so clips/ is not cached here.
// App files are fetched network-first, so deploys show up without bumping VERSION;
// bump it only if you rename or remove files in SHELL.
const VERSION = 'v1.0.0';
const CACHE = `clip-scroller-${VERSION}`;
const SHELL = [
  './',
  'index.html',
  'css/app.css',
  'js/app.js',
  'js/scheduler.js',
  'js/stats.js',
  'js/db.js',
  'js/zip.js',
  'js/manifest.js',
  'js/importer.js',
  'js/modules.js', 'js/renames.js',
  'modules.json',
  'manifest.webmanifest',
  'icons/icon.svg',
  'icons/icon-192.png',
  'icons/icon-512.png',
  'icons/maskable-512.png',
  'icons/apple-touch-icon.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE)
      .then((cache) => cache.addAll(SHELL.map((u) => new Request(u, { cache: 'reload' }))))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('clip-scroller-') && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  const scope = new URL(self.registration.scope);
  const path = url.pathname.slice(scope.pathname.length);
  if (path.startsWith('clips/')) return; // clip downloads go straight to the network

  // Network first (so a new deploy shows up straight away), falling back to the
  // cache when offline or when the network takes more than 3 seconds.
  event.respondWith(networkFirst(req));
});

async function networkFirst(req) {
  const cache = await caches.open(CACHE);
  const key = req.mode === 'navigate' ? 'index.html' : req;
  const network = fetch(req).then((res) => {
    if (res.ok && res.type === 'basic') cache.put(key, res.clone());
    return res;
  });
  const timeout = new Promise((resolve) => setTimeout(resolve, 3000));
  try {
    const res = await Promise.race([network, timeout]);
    if (res) return res;
  } catch { /* offline */ }
  const hit = await cache.match(key, { ignoreSearch: true });
  return hit || network;
}
