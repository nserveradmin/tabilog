/* TabiLog サービスワーカー（v2.31）
   キャッシュするのはアプリ本体（シェル）のみ。旅行データなどの API・認証リクエストは
   常にネットワークへ流し、キャッシュしない。
   画面遷移・静的ファイルは network-first：オンライン時は常に最新を取りに行き、
   デプロイが古いキャッシュに阻まれて固まることを防ぐ。失敗時のみキャッシュで代替する。 */
const CACHE_NAME = 'tabilog-shell-v2.31';
const PRECACHE_URLS = [
  './',
  'index.html',
  'style.css',
  'app.js',
  'qr.js',
  'manifest.webmanifest',
  'favicon.ico',
  'apple-touch-icon.png',
  'icon-192.png',
  'icon-512.png',
  'icon-maskable-512.png'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => cache.addAll(PRECACHE_URLS))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  /* API・認証（Google ログイン含む）はキャッシュ対象外：常にネットワーク */
  if (url.pathname.indexOf('/api/') >= 0 || url.pathname.indexOf('/auth/') >= 0) return;
  event.respondWith(
    fetch(req).then((res) => {
      if (res && res.ok) {
        const copy = res.clone();
        caches.open(CACHE_NAME).then((cache) => { cache.put(req, copy); });
      }
      return res;
    }).catch(() => {
      return caches.match(req, { ignoreSearch: true }).then((hit) => {
        if (hit) return hit;
        if (req.mode === 'navigate') return caches.match('./', { ignoreSearch: true });
        return new Response('', { status: 504, statusText: 'offline' });
      });
    })
  );
});
