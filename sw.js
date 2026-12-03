const CACHE = 'chinchiro-pwa-v4.6.1-guide-feedback';
const FILES = [
  './',
  './index.html',
  './dice.html',
  './guide.html',
  './dice.css',
  './info.css',
  './assets/dice.bundle.js',
  './pwa.js',
  './rounds.js',
  './manifest.json',
  './icon.png',
];
const scope = self.registration.scope;
const dicePath = new URL('./dice', scope).pathname;
const guidePath = new URL('./guide', scope).pathname;
const feedbackPaths = new Set([
  new URL('./feedback', scope).pathname,
  new URL('./feedback.html', scope).pathname,
  new URL('./feedback/', scope).pathname,
]);

function feedbackOfflineResponse() {
  return new Response(`<!doctype html>
<html lang="ja" data-reading-page>
<head>
  <base href="${scope}">
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
  <meta name="robots" content="noindex">
  <meta name="theme-color" content="#205b49">
  <title>ご要望・不具合の連絡｜割り勘ゲームズ</title>
  <link rel="stylesheet" href="./info.css">
  <script src="./pwa.js" defer></script>
</head>
<body>
  <header class="site-header">
    <div class="site-header-inner">
      <a class="site-name" href="./">割り勘ゲームズ</a>
    </div>
  </header>
  <main>
    <h1>オンラインで開いてください</h1>
    <div class="card">
      <p>ご要望・不具合の連絡ページに接続できませんでした。Google フォームの利用にはインターネット接続が必要です。</p>
      <p>接続を確認して、もう一度開いてください。</p>
      <p><a class="primary-link" href="./feedback">もう一度開く</a></p>
    </div>
  </main>
  <footer class="site-footer">
    <a href="./">割り勘に戻る</a>
    <a href="./guide">使い方を見る</a>
  </footer>
</body>
</html>`, {
    status: 200,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Robots-Tag': 'noindex',
    },
  });
}

async function installFiles() {
  const files = await Promise.all(FILES.map(async file => {
    const url = new URL(file, scope);
    const response = await fetch(new Request(url, { cache: 'reload' }));
    const isPage = file === './' || file.endsWith('.html');
    const isHtml = response.headers.get('Content-Type')?.toLowerCase().startsWith('text/html');
    if (!response.ok || isPage !== Boolean(isHtml)) throw new Error('Missing app file: ' + file);
    if (!response.redirected) return [url.href, response];

    // Pages serves index.html at the directory URL and dice.html at /dice.
    const canonical = file === './index.html' ? scope : new URL(file.replace(/\.html$/, ''), scope).href;
    if (response.url !== canonical) throw new Error('Unexpected redirect: ' + file);
    // A redirected Response cannot satisfy a browser navigation in manual redirect mode.
    const clean = new Response(response.body, { status: response.status, headers: response.headers });
    clean.headers.delete('Content-Encoding');
    clean.headers.delete('Content-Length');
    return [url.href, clean];
  }));
  const cache = await caches.open(CACHE);
  await Promise.all(files.map(([url, response]) => cache.put(url, response)));
  await self.skipWaiting();
}

self.addEventListener('install', event => event.waitUntil(installFiles()));
self.addEventListener('activate', event => {
  event.waitUntil(caches.keys().then(keys => Promise.all(keys
    .filter(key => (key.startsWith('chinchiro-pwa-') || key === 'chinchiro-v3') && key !== CACHE)
    .map(key => caches.delete(key)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', event => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin) return;

  if (request.mode === 'navigate' && feedbackPaths.has(url.pathname)) {
    event.respondWith(
      fetch(new Request(request, { cache: 'no-store' }))
        .catch(() => feedbackOfflineResponse())
    );
    return;
  }

  event.respondWith(caches.open(CACHE).then(async cache => {
    const navigation = request.mode === 'navigate';
    const page = url.pathname === dicePath ? './dice.html'
      : url.pathname === guidePath ? './guide.html'
      : null;
    const key = navigation && page ? new URL(page, scope).href : request;
    const cached = await cache.match(key, { ignoreSearch: navigation });
    return cached || fetch(request);
  }));
});
