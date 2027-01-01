/* Mis viajes · service worker: funciona sin conexión y recibe avisos */
const V = 'viajes-app-5.74.1';
const SHELL = ['./', './index.html', './manifest.webmanifest', './icon-192.png', './icon-512.png', './apple-touch-icon.png'];
const KEEP = [V, 'viajes-docs', 'viajes-tiles', 'viajes-lib'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(V).then(c => c.addAll(SHELL.map(u => new Request(u, { cache: 'reload' })))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => !KEEP.includes(k)).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});

self.addEventListener('fetch', e => {
  const r = e.request;
  if (r.method !== 'GET') return;
  const u = new URL(r.url);
  if (u.pathname.includes('/storage/v1/object/')) { e.respondWith(docFetch(r, u)); return; }   // documentos adjuntos
  if (u.hostname.endsWith('supabase.co')) return;                                              // datos: la app guarda su copia
  if (u.hostname.endsWith('tile.openstreetmap.org')) { e.respondWith(tileFetch(r, u)); return; }
  if (u.hostname === 'tile.openstreetmap.de') { e.respondWith(tileFetchDe(r, u)); return; }
  if (u.hostname === 'cdn.jsdelivr.net') { e.respondWith(cacheFirst(r, 'viajes-lib')); return; }
  // la web: se abre al momento con la copia guardada y se pone al día por detrás (la app avisa y se recarga sola si hay versión nueva);
  // al recargar para actualizar (?v=…) sí se pide primero al servidor
  if (u.origin === location.origin) { e.respondWith(u.searchParams.has('v') || u.pathname.endsWith('version.json') ? networkFirst(r) : staleWhileRevalidate(r)); return; }
});

// La web: pregunta al servidor si hay versión nueva, pero si la red va lenta (más de 1,5 s) abre la copia guardada
// y la versión nueva queda guardada para la próxima vez
async function networkFirst(r) {
  const net = fetch(r, { cache: 'no-cache' }).then(async res => { if (res.ok) { const c = await caches.open(V); await c.put(r, res.clone());
    // tras actualizar (?v=…) la página nueva sustituye también a la normal, para que la próxima vez se abra ya la nueva
    const u = new URL(r.url); if (u.searchParams.has('v')) { await c.put(new Request(u.origin + u.pathname), res.clone()); for (const k of await c.keys()) { const ku = new URL(k.url); if (ku.pathname === u.pathname && ku.search && ku.href !== u.href) await c.delete(k); } } } return res; });
  const cached = () => caches.match(r, { ignoreSearch: true }).then(h => h || caches.match('./index.html'));
  try {
    const slow = new Promise(ok => setTimeout(() => cached().then(h => h && ok(h)), 1500));
    return await Promise.race([net, slow]);
  } catch (_) {
    return (await cached()) || Response.error();
  }
}
async function staleWhileRevalidate(r) {
  const hit = await caches.match(r, { ignoreSearch: true }) || (r.mode === 'navigate' ? await caches.match('./index.html') : null);
  const net = fetch(r, { cache: 'no-cache' }).then(async res => { if (res.ok) { const c = await caches.open(V); await c.put(r, res.clone()); } return res; });
  if (hit) { net.catch(() => {}); return hit; }
  return net.catch(() => Response.error());
}
async function cacheFirst(r, name) {
  const hit = await caches.match(r);
  if (hit) return hit;
  try {
    const res = await fetch(r);
    if (res.ok || res.type === 'opaque') { const c = await caches.open(name); await c.put(r, res.clone()); if (name === 'viajes-tiles' && Math.random() < 0.05) trimCache(c, 4000); }
    return res;
  } catch (_) { return Response.error(); }
}
// Trozos de mapa: se guardan sin el servidor (a., b., c.) delante, así se encuentran sin conexión aunque se pidan a otro servidor
async function tileFetch(r, u) {
  const c = await caches.open('viajes-tiles'), key = 'https://tile.openstreetmap.org' + u.pathname;
  const hit = await c.match(key) || await c.match('https://a.tile.openstreetmap.org' + u.pathname) || await c.match('https://b.tile.openstreetmap.org' + u.pathname) || await c.match('https://c.tile.openstreetmap.org' + u.pathname);
  if (hit) return hit;
  try {
    const res = await fetch(r);
    if (res.ok || res.type === 'opaque') { await c.put(key, res.clone()); if (Math.random() < 0.05) trimCache(c, 6000); }
    return res;
  } catch (_) { return Response.error(); }
}
// Mapa con nombres en letras latinas: se guarda para usarlo sin conexión; si no hay conexión ni copia, se usa el mapa antiguo guardado (en chino) antes que dejarlo en blanco
async function tileFetchDe(r, u) {
  const c = await caches.open('viajes-tiles'), key = 'https://tile.openstreetmap.de' + u.pathname;
  const hit = await c.match(key); if (hit) return hit;
  try {
    const res = await fetch(r);
    if (res.ok || res.type === 'opaque') { await c.put(key, res.clone()); if (Math.random() < 0.05) trimCache(c, 8000); return res; }
    throw new Error('tile');
  } catch (_) {
    const old = await c.match('https://tile.openstreetmap.org' + u.pathname) || await c.match('https://a.tile.openstreetmap.org' + u.pathname) || await c.match('https://b.tile.openstreetmap.org' + u.pathname) || await c.match('https://c.tile.openstreetmap.org' + u.pathname);
    return old || Response.error();
  }
}
// Los mapas que se ven se guardan para usarlos sin conexión, hasta un límite (se borran los más antiguos)
async function trimCache(c, max) { const ks = await c.keys(); for (let i = 0; i < ks.length - max; i++) await c.delete(ks[i]); }
// Un documento se guarda por su ruta (sin el token de acceso), así se puede abrir sin conexión
async function docFetch(r, u) {
  const key = new Request(u.origin + u.pathname);
  const c = await caches.open('viajes-docs');
  try {
    const res = await fetch(r);
    if (res.ok) c.put(key, res.clone());
    else { const hit = await c.match(key); if (hit) return hit; }
    return res;
  } catch (_) {
    return (await c.match(key)) || Response.error();
  }
}

self.addEventListener('push', e => {
  let d = {};
  try { d = e.data.json(); } catch (_) { d = { title: 'Mis viajes', body: e.data ? e.data.text() : '' }; }
  e.waitUntil(self.registration.showNotification(d.title || 'Mis viajes', {
    body: d.body || '', icon: 'icon-192.png', badge: 'icon-192.png', data: { url: d.url || './' }, ...(d.tag ? { tag: d.tag, renotify: true } : {})
  }));
});
self.addEventListener('notificationclick', e => {
  e.notification.close();
  const url = new URL(e.notification.data?.url || './', self.registration.scope).href;
  e.waitUntil(clients.matchAll({ type: 'window', includeUncontrolled: true }).then(ws => {
    for (const w of ws) { if ('focus' in w) { w.navigate(url); return w.focus(); } }
    return clients.openWindow(url);
  }));
});
