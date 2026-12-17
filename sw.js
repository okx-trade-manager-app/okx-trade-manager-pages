const scope = self.registration.scope;
const cachePrefix = 'okx-trade-manager-shell:' + scope + ':';
const cacheName = cachePrefix + 'v7';
const indexUrl = new URL('./index.html', scope).href;
const assets = [
  './index.html',
  './app.css',
  './app.js',
  './database.js',
  './db-client.js',
  './db-worker.js',
  './trades.js',
  './trade-detail.js',
  './trade-display.js',
  './trade-history.mjs',
  './history-evidence.mjs',
  './shared/decimal.mjs',
  './shared/trade-cycle-financials.mjs',
  './vendor/sqlite/sqlite3.mjs',
  './vendor/sqlite/sqlite3.wasm',
  './manifest.webmanifest',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-512.png',
].map(path => new URL(path, scope).href);

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(cacheName);
    await cache.addAll(assets.map(url => new Request(url, { cache: 'reload' })));
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const names = await caches.keys();
    await Promise.all(names
      .filter(name => name.startsWith(cachePrefix) && name !== cacheName)
      .map(name => caches.delete(name)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', event => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (request.mode === 'navigate') {
    url.search = '';
    url.hash = '';
  }
  const asset = url.href === scope ? indexUrl : url.href;
  if (!assets.includes(asset)) return;

  event.respondWith((async () => {
    const cache = await caches.open(cacheName);
    return (await cache.match(asset)) ?? fetch(request);
  })());
});
