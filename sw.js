const scope = self.registration.scope;
const cachePrefix = 'okx-trade-manager-shell:' + scope + ':';
const cacheName = cachePrefix + 'v16';
const indexUrl = new URL('./index.html', scope).href;
const integrityByPath = {"okx-read.mjs":"sha256-GKWrMK3GtOcEKvH+LrPP/QtCJ+3kCUQMVGaRIEEjSes=","okx-vault.mjs":"sha256-gB8cGgAag8PltmxKcRopkQyzab5pmmjrl4deDr4Bw10=","okx-settings.js":"sha256-pn2d4Nftu0Zn5BczFRIWCJKQsi/yuzi8W6o631ASum8=","sync-pull.mjs":"sha256-PvAwCjNwh2oVcC0f5pxJJfpeH6hSyH22hed73cWiWqo=","sync-stage.mjs":"sha256-RDPZu0Coro4sCHfFmtPwZd3Jfe6ZvbyI2VnO00oqlPY=","sync-commit.mjs":"sha256-JvJz242EkKETMKS84KMi9yUhx3CQIQqdEK+ydse37r0=","shared/group-trade-fills.mjs":"sha256-0hmDL5dC949IsbnChoHxpznSLpEXbGWCO/8i2vbkV3U=","review-ui.js":"sha256-KD/h3+KHjzIn2PYjH5X24QbR7SG4Kv8hB31li2yHgZQ=","reviews.mjs":"sha256-NkHo1/cN6oTebQAjovyw6xN3qYXIFerm8nYhB5zqC74=","quantity.mjs":"sha256-LsXP64708gBIu8j4DfrkXvaaPhoB3kQIKc/JvyCpBEE=","dashboard.js":"sha256-ruV/N0WpHDjT7IIatFnlb33t9EDheEosunU7n1T8Vzo=","trade-stats.mjs":"sha256-ppXIoa5kXS6aaV9TuJ+uYjZiZvF2zJOeLVPAgdZ+0LA=","backup-guard.mjs":"sha256-OxzKKwAHEUfb6mW0+LPPORcgZrR7CCIRGqF/RbAPPcU=","index.html":"sha256-XTR1g5WEnK9Z9B8fkwiBvNIOgsTK0wxt3J8rWpz/8hE=","app.css":"sha256-Jlox/f13n6Tz496VpX5NTjblrCc0p7YTXo2/tqiODjQ=","app.js":"sha256-WRmx7yQKXGrfXl8C+haVypOLiYhz1JdyYyS+t5jIhNU=","database.js":"sha256-Ka6xRQAjrkJLHSjCiDMnMqrXZlQbAiigaNEFHHg591A=","db-client.js":"sha256-ufHRcnbp2+sKirAUpb1tokxdFawfpUQRXtVJp52B1Gk=","db-worker.js":"sha256-QXg4iiXUUjcgsvaA5dl6/NWytTBg8vbtU1Y0yZemiX4=","ui-state.js":"sha256-UChjtOK+/Ef5SYMtZsKB/HR9OyQjgQC1dOHitfayWU8=","position-path.mjs":"sha256-H/aR8lFWtPskQITLSTAi7M2se8IPztYm3F1ltRVDlfM=","pwa-update.js":"sha256-KWD4GgPRxS/TaJcjc2b+hd1DwC6M2+7pJ0SM4KNnmZA=","trades.js":"sha256-Sh2+YwF0qEUB4glpoHlm3Zgz84MmSCzjLiiTkyg87MA=","trade-detail.js":"sha256-QbC+vjh3fA01xWlqe3QXzCzDL7k1rH7WWWW3jsTWkcQ=","trade-display.js":"sha256-qjQIqaKqzmDhztYUbXyvJlW26Tdam/g68hpxLZcCpXk=","trade-history.mjs":"sha256-TVln3VZktfU3xWSsXtUcIXTuMPdnKH5+SxGs5z3LrJI=","history-evidence.mjs":"sha256-prHGGwmQnbxeZBm/+HFUTqITMGMEDiCso6xFNcEXg+c=","shared/decimal.mjs":"sha256-+m2EWfPP4DaoATQIczZ7pWpAXzDroRX28n0I6U6EY/Y=","shared/trade-cycle-financials.mjs":"sha256-mC32JfGmMkQLV1B9xdX7e9RaCM2cGipamUfR2GN/g2U=","vendor/sqlite/sqlite3.mjs":"sha256-f2YSD1u3nQZGr4j1wnUQ7SbXMegB2W5AJNJIeN7FqGo=","vendor/sqlite/sqlite3.wasm":"sha256-EP1yezeSR1XtwSwvPq0NVBVdjy2fKr9qHvmysll+ClE=","manifest.webmanifest":"sha256-A1nnEr5cUQ3BIgS1F5Pzev7m9B5PbtmpYiX1AZGD7BI=","icons/icon-192.png":"sha256-zrPfcLShhCz2EfMaHlfKLT3kccwqUTr+sGmTeWSJGWU=","icons/icon-512.png":"sha256-wtlRCesICr9NfkkgEOXP9d4X9saP3T/9SFxOZobh/tc=","icons/icon-maskable-512.png":"sha256-kwA/BTaYF1oaDnG9fzda59Ig/zRfTQRRtG3ZcGF17ac="};
const assets = [
  './index.html',
  './app.css',
  './app.js',
  './review-ui.js',
  './reviews.mjs',
  './quantity.mjs',
  './dashboard.js',
  './trade-stats.mjs',
  './backup-guard.mjs',
  './okx-read.mjs',
  './okx-vault.mjs',
  './okx-settings.js',
  './sync-pull.mjs',
  './sync-stage.mjs',
  './sync-commit.mjs',
  './shared/group-trade-fills.mjs',
  './ui-state.js',
  './position-path.mjs',
  './pwa-update.js',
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
    try {
      await cache.addAll(assets.map(url => new Request(url, {
        cache: 'reload', integrity: integrityByPath[url.slice(scope.length)] ?? '',
      })));
    } catch (error) {
      await caches.delete(cacheName);
      throw error;
    }
  })());
});

let activating = false;
self.addEventListener('message', event => {
  if (event.data?.type!=='activate-ready-release' || event.source?.type!=='window' ||
      !event.source.url.startsWith(scope) || !event.ports[0]) return;
  event.waitUntil((async()=>{
    const windows=await self.clients.matchAll({includeUncontrolled:true,type:'window'});
    if (activating || windows.some(client=>client.id!==event.source.id && client.url.startsWith(scope))) {
      event.ports[0].postMessage('other-clients');
      return;
    }
    activating=true;
    event.ports[0].postMessage('activating');
    await self.skipWaiting();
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
    const hit=await cache.match(asset);
    if(hit) return hit;
    // An evicted cached entry must not be replaced with bytes from another deployed version.
    const integrity=integrityByPath[asset.slice(scope.length)];
    if (!integrity) return fetch(request);
    try { return await fetch(new Request(asset,{cache:'reload',integrity})); }
    catch { return Response.error(); }
  })());
});
