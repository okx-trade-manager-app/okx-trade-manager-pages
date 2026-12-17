const scope = self.registration.scope;
const cachePrefix = 'okx-trade-manager-shell:' + scope + ':';
const cacheName = cachePrefix + 'v19';
const indexUrl = new URL('./index.html', scope).href;
const integrityByPath = {"okx-read.mjs":"sha256-B4a8pbXJfjP3QlfMcJQS5z5+UeeqjmdW4k12ylSRqSA=","okx-vault.mjs":"sha256-gB8cGgAag8PltmxKcRopkQyzab5pmmjrl4deDr4Bw10=","okx-settings.js":"sha256-mMA4p0r8ohz38vlPnuyFI/PzDQSezU8KmN/2Qzu/b9w=","sync-pull.mjs":"sha256-PvAwCjNwh2oVcC0f5pxJJfpeH6hSyH22hed73cWiWqo=","sync-stage.mjs":"sha256-RDPZu0Coro4sCHfFmtPwZd3Jfe6ZvbyI2VnO00oqlPY=","sync-commit.mjs":"sha256-JvJz242EkKETMKS84KMi9yUhx3CQIQqdEK+ydse37r0=","shared/group-trade-fills.mjs":"sha256-0hmDL5dC949IsbnChoHxpznSLpEXbGWCO/8i2vbkV3U=","review-ui.js":"sha256-UyVpgWknoqpDVDs/6d6mRHkMGOf/dJtBrto2Sx2BvbE=","reviews.mjs":"sha256-M8iJQJlP5CXrAl/Wytg2MhFJ51TNAc3zv/SrQPm4XfE=","quantity.mjs":"sha256-5HM0QXcI7IWoW3wh02/XmHHMvApxSl/ktK22b7kgaD0=","dashboard.js":"sha256-cxMBAZyVgTDaihK3r76NwAWmBqB1j351tSOpP+Xpj/I=","trade-stats.mjs":"sha256-pNKaMJbxlVIHMaejPtzdO4PYJESB8VNL+iT5Nf3CBTc=","backup-guard.mjs":"sha256-N418G0iWOG8RZ2KaaQLT/FTWooPfjjwcgFr+sczvRFU=","index.html":"sha256-D12gKkXWusQ2C4NygzXV1YwaYKq8qsY5Ihqf/Y14yLo=","app.css":"sha256-yy0ngA7iwBoRcS/+fP8QYeUaZiRaIlmqQooDJDIIz58=","app.js":"sha256-y1isKR1AhRSmAtyCG3axi7U7yi7G6ANHuVAOK8oxN6M=","database.js":"sha256-hkNYoWA1Ad7vRMRCQ30YaTRPcJvljKeunVI/9mhgO0g=","db-client.js":"sha256-ufHRcnbp2+sKirAUpb1tokxdFawfpUQRXtVJp52B1Gk=","db-worker.js":"sha256-SfAbjpq7AepOeINeLGVIanMcyQQVBw7b9+wuZp8Btns=","ui-state.js":"sha256-UChjtOK+/Ef5SYMtZsKB/HR9OyQjgQC1dOHitfayWU8=","position-path.mjs":"sha256-H/aR8lFWtPskQITLSTAi7M2se8IPztYm3F1ltRVDlfM=","pwa-update.js":"sha256-8XfWxMtKOLQ+zXD+3xxE7QpjnccpIdiOhOe8Q6+b+9s=","trades.js":"sha256-Ny8hjdIzCks/3ZUAjXTZBVKNFuXkkDkaF4//PRKMbLY=","trade-detail.js":"sha256-emfAf+FMj9aSESFqpMOdx+hvafTE6rnJ/0Yal0tasg4=","trade-display.js":"sha256-qjQIqaKqzmDhztYUbXyvJlW26Tdam/g68hpxLZcCpXk=","trade-history.mjs":"sha256-tInFfYMfCCSUWOhnD1ZK+UmgZiMKPESUVtLne1Zr9O8=","history-evidence.mjs":"sha256-prHGGwmQnbxeZBm/+HFUTqITMGMEDiCso6xFNcEXg+c=","shared/decimal.mjs":"sha256-+m2EWfPP4DaoATQIczZ7pWpAXzDroRX28n0I6U6EY/Y=","shared/trade-cycle-financials.mjs":"sha256-mC32JfGmMkQLV1B9xdX7e9RaCM2cGipamUfR2GN/g2U=","vendor/sqlite/sqlite3.mjs":"sha256-f2YSD1u3nQZGr4j1wnUQ7SbXMegB2W5AJNJIeN7FqGo=","vendor/sqlite/sqlite3.wasm":"sha256-EP1yezeSR1XtwSwvPq0NVBVdjy2fKr9qHvmysll+ClE=","manifest.webmanifest":"sha256-A1nnEr5cUQ3BIgS1F5Pzev7m9B5PbtmpYiX1AZGD7BI=","icons/icon-192.png":"sha256-zrPfcLShhCz2EfMaHlfKLT3kccwqUTr+sGmTeWSJGWU=","icons/icon-512.png":"sha256-wtlRCesICr9NfkkgEOXP9d4X9saP3T/9SFxOZobh/tc=","icons/icon-maskable-512.png":"sha256-kwA/BTaYF1oaDnG9fzda59Ig/zRfTQRRtG3ZcGF17ac="};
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
