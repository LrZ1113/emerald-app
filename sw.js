// 有網路時拿最新版，沒網路時用上次的版本。只處理 APP 自己的檔案，不碰 Google 資料。
const NAME = 'emerald-1';
const FILES = ['./', 'config.js', 'google.js', 'manifest.webmanifest', 'apple-touch-icon.png', 'icon-192.png', 'fahkwang-latin-500-normal.woff2', 'fahkwang-latin-700-normal.woff2'];
self.addEventListener('install', e => e.waitUntil(caches.open(NAME).then(c => c.addAll(FILES)).then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(caches.keys().then(k => Promise.all(k.filter(n => n.startsWith('emerald-') && n !== NAME).map(n => caches.delete(n)))).then(() => self.clients.claim())));
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin) return;
  const key = e.request.mode === 'navigate' ? './' : e.request;
  e.respondWith(fetch(e.request, { cache: 'no-cache' }).then(r => {
    if (r.ok) { const c = r.clone(); e.waitUntil(caches.open(NAME).then(s => s.put(key, c))); }
    return r;
  }).catch(() => caches.match(key).then(r => r || Response.error())));
});
