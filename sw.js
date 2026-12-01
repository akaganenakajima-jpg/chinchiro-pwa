const CACHE = 'chinchiro-pwa-v4.5.0-final-icons';
const FILES = ['./', './index.html', './dice.html', './dice.css', './assets/dice.bundle.js', './pwa.js', './rounds.js', './manifest.json', './icon.png'];
self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE).then(cache => cache.addAll(FILES.map(file =>
    new Request(new URL(file, self.registration.scope), { cache: 'reload' })
  ))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', event => {
  event.waitUntil(caches.keys().then(keys => Promise.all(keys
    .filter(key => (key.startsWith('chinchiro-pwa-') || key === 'chinchiro-v3') && key !== CACHE)
    .map(key => caches.delete(key)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET' || new URL(request.url).origin !== self.location.origin) return;
  event.respondWith(caches.open(CACHE).then(async cache => {
    const cached = await cache.match(request, { ignoreSearch: request.mode === 'navigate' });
    return cached || fetch(request);
  }));
});
