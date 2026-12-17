const scope = self.registration.scope;
const cachePrefix = 'okx-trade-manager-shell:' + scope + ':';
const cacheName = cachePrefix + 'v15';
const indexUrl = new URL('./index.html', scope).href;
const integrityByPath = {"okx-read.mjs":"sha256-kHKvcWIc8fILDmjM4nslH7ZyEg2YYOUtGIyT2H+H42U=","okx-vault.mjs":"sha256-gB8cGgAag8PltmxKcRopkQyzab5pmmjrl4deDr4Bw10=","okx-settings.js":"sha256-cS0N0i+xearUhSIQI3H9OMIXJ3dpKJP+CPvxgWBYjSg=","sync-pull.mjs":"sha256-PvAwCjNwh2oVcC0f5pxJJfpeH6hSyH22hed73cWiWqo=","sync-stage.mjs":"sha256-RDPZu0Coro4sCHfFmtPwZd3Jfe6ZvbyI2VnO00oqlPY=","sync-commit.mjs":"sha256-JvJz242EkKETMKS84KMi9yUhx3CQIQqdEK+ydse37r0=","shared/group-trade-fills.mjs":"sha256-0hmDL5dC949IsbnChoHxpznSLpEXbGWCO/8i2vbkV3U=","dashboard.js":"sha256-ApAd0GzLJaKraIfGfNr147cskpkjCr7r3h4mCJmhpNI=","trade-stats.mjs":"sha256-ppXIoa5kXS6aaV9TuJ+uYjZiZvF2zJOeLVPAgdZ+0LA=","backup-guard.mjs":"sha256-nf5MF6n5AGqJ6IwXRgIkkyUT1Sk2cDEnvZIvXGwIWD0=","index.html":"sha256-8mAReDLkJ9O8ppLnPH62N/n1krxmtsaUq5XVIqLJYyg=","app.css":"sha256-PHabQBjr8RU98suFvJz4QR3MOVoxSlad0YaYjqYQPyA=","app.js":"sha256-WD26VpaW3+rXMLNjQnNG7Ij4lCIrtPn5iTKpqmP2MJI=","database.js":"sha256-mhrmR6zngzd0BBmmmSgTqq/ZocaJ7g39YQTEGGAbC0U=","db-client.js":"sha256-ufHRcnbp2+sKirAUpb1tokxdFawfpUQRXtVJp52B1Gk=","db-worker.js":"sha256-S9Y5QmdA2oqc2NGU4W0icgmmlZYVCK/yaP+2h3q2tKM=","ui-state.js":"sha256-UChjtOK+/Ef5SYMtZsKB/HR9OyQjgQC1dOHitfayWU8=","position-path.mjs":"sha256-H/aR8lFWtPskQITLSTAi7M2se8IPztYm3F1ltRVDlfM=","pwa-update.js":"sha256-P2Uazpm6NAj5gjxqqaqWwbzkYvNnyK/W7V54VN4UFew=","trades.js":"sha256-Sh2+YwF0qEUB4glpoHlm3Zgz84MmSCzjLiiTkyg87MA=","trade-detail.js":"sha256-3FC4jw+zSEQqSVq7Z7A2UyremfErewEe9wC6qpid+ns=","trade-display.js":"sha256-qjQIqaKqzmDhztYUbXyvJlW26Tdam/g68hpxLZcCpXk=","trade-history.mjs":"sha256-gmIrQavis1i8s4S+syRTvYNOO7IhhgHpxC7UyO374mU=","history-evidence.mjs":"sha256-prHGGwmQnbxeZBm/+HFUTqITMGMEDiCso6xFNcEXg+c=","shared/decimal.mjs":"sha256-+m2EWfPP4DaoATQIczZ7pWpAXzDroRX28n0I6U6EY/Y=","shared/trade-cycle-financials.mjs":"sha256-mC32JfGmMkQLV1B9xdX7e9RaCM2cGipamUfR2GN/g2U=","vendor/sqlite/sqlite3.mjs":"sha256-f2YSD1u3nQZGr4j1wnUQ7SbXMegB2W5AJNJIeN7FqGo=","vendor/sqlite/sqlite3.wasm":"sha256-EP1yezeSR1XtwSwvPq0NVBVdjy2fKr9qHvmysll+ClE=","manifest.webmanifest":"sha256-A1nnEr5cUQ3BIgS1F5Pzev7m9B5PbtmpYiX1AZGD7BI=","icons/icon-192.png":"sha256-zrPfcLShhCz2EfMaHlfKLT3kccwqUTr+sGmTeWSJGWU=","icons/icon-512.png":"sha256-wtlRCesICr9NfkkgEOXP9d4X9saP3T/9SFxOZobh/tc=","icons/icon-maskable-512.png":"sha256-kwA/BTaYF1oaDnG9fzda59Ig/zRfTQRRtG3ZcGF17ac="};
const assets = [
  './index.html',
  './app.css',
  './app.js',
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
