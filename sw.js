const CACHE = 'tri-notam-v138';
const FILES = ['./', './index.html', './notam.html', './manifest.webmanifest', './icon-192.png', './icon-512.png', './apple-touch-icon.png', './reglages.js', './couches.js', './auth.js', './auth-config.js', './diag.js', './notam-core.js', './lib/pdf.min.mjs', './lib/pdf.worker.min.mjs', './nav.html', './lib/maplibre/maplibre-gl.js', './lib/maplibre/maplibre-gl.css', './lib/fonts/Open%20Sans%20Bold/0-255.pbf', './lib/mbtiles.js'];
self.addEventListener('install', e => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES)).then(() => self.skipWaiting())); });
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())); });
/* Ouverture depuis le cache : la version enregistrée s'affiche tout de suite, sans attendre le réseau,
   et le fichier est redemandé en arrière-plan pour la prochaine ouverture. Sans copie en cache, on attend le réseau. */
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET') return;
  const u = new URL(e.request.url);
  if (u.origin !== location.origin) return;
  if (u.pathname.indexOf('/supaip/') >= 0 || u.pathname.indexOf('/cartes/') >= 0 || u.pathname.indexOf('/notam/') >= 0 || e.request.headers.has('range')) return; // gros PDF : jamais mis en cache
  const reseau = fetch(e.request).then(r => {
    if (r.ok) { const copy = r.clone(); return caches.open(CACHE).then(c => c.put(e.request, copy)).then(() => r, () => r); }
    return r;
  });
  const secours = () => caches.match(e.request).then(r => r || caches.match('./index.html'));
  if (u.search) { e.respondWith(reseau.catch(secours)); return; }   // adresses avec ?t=… : voulues fraîches, le cache ne sert que hors ligne
  e.waitUntil(reseau.catch(() => {}));
  e.respondWith(caches.match(e.request).then(c => c || reseau.catch(secours)));
});
