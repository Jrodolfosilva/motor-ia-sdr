// Faz o painel ser instalável e abrir rápido. Só guarda arquivos do próprio app:
// nada de /api, conversas ou mídias. A página sempre vem da rede, então um deploy novo aparece na hora.
const CACHE = 'hub-ia-1';
const KEEP = ['/offline.html', '/icon-192.png'];
const MAX_ASSETS = 20;

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(KEEP)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => k.startsWith('hub-ia-') && k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

/** Nome do arquivo tem hash do conteúdo: o que está guardado nunca fica velho. */
async function asset(request) {
  const cache = await caches.open(CACHE);
  const hit = await cache.match(request);
  if (hit) return hit;
  const res = await fetch(request);
  if (res.ok) {
    await cache.put(request, res.clone());
    const old = (await cache.keys()).filter((r) => new URL(r.url).pathname.startsWith('/assets/'));
    await Promise.all(old.slice(0, Math.max(0, old.length - MAX_ASSETS)).map((r) => cache.delete(r)));
  }
  return res;
}

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  if (url.pathname.startsWith('/assets/')) e.respondWith(asset(e.request));
  else if (e.request.mode === 'navigate' && /^\/($|agentes|usuarios)/.test(url.pathname)) e.respondWith(fetch(e.request).catch(() => caches.match('/offline.html')));
  else if (KEEP.includes(url.pathname)) e.respondWith(fetch(e.request).catch(() => caches.match(e.request)));
});
