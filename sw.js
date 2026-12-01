const CACHE = 'chinchiro-pwa-v4.6.0';
const FILES = ['./', './index.html', './dice.html', './dice.css', './assets/dice.bundle.js', './pwa.js', './rounds.js', './manifest.json', './icon.png'];
const scope = self.registration.scope;
const dicePath = new URL('./dice', scope).pathname;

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
  if (request.method !== 'GET' || new URL(request.url).origin !== self.location.origin) return;
  event.respondWith(caches.open(CACHE).then(async cache => {
    const navigation = request.mode === 'navigate';
    const key = navigation && new URL(request.url).pathname === dicePath ? new URL('./dice.html', scope).href : request;
    const cached = await cache.match(key, { ignoreSearch: navigation });
    return cached || fetch(request);
  }));
});
