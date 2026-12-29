// 有網路時拿最新版，沒網路時用上次的版本。只處理 APP 自己的檔案，不碰 Google 資料。
const NAME = 'emerald-5';
const FILES = ['./', 'config.js', 'google.js', 'account.js', 'manifest.webmanifest', 'apple-touch-icon.png', 'icon-192.png', 'fonts/cactus.css', 'fonts/emerald-sans-400.woff2?v=4', 'fonts/emerald-sans-700.woff2?v=4'];
self.addEventListener('install', e => e.waitUntil(caches.open(NAME).then(c => c.addAll(FILES)).then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(caches.keys().then(k => Promise.all(k.filter(n => n.startsWith('emerald-') && n !== NAME).map(n => caches.delete(n)))).then(() => self.clients.claim())));
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin) return;
  // 只有 APP 首頁存成 './'；privacy.html 等其他頁面用自己的網址，才不會蓋掉首頁
  const key = e.request.mode === 'navigate' && /\/(index\.html)?$/.test(u.pathname) ? './' : e.request;
  // 中文字體切成很多小檔，內容不會變，下載過就直接用
  if (u.pathname.includes('/fonts/cactus/')) {
    e.respondWith(caches.match(e.request).then(h => h || fetch(e.request).then(r => {
      if (r.ok) { const c = r.clone(); e.waitUntil(caches.open(NAME).then(s => s.put(e.request, c))); }
      return r;
    })));
    return;
  }
  e.respondWith(fetch(e.request, { cache: 'no-cache' }).then(r => {
    if (r.ok) { const c = r.clone(); e.waitUntil(caches.open(NAME).then(s => s.put(key, c))); }
    return r;
  }).catch(() => caches.match(key).then(r => r || Response.error())));
});
