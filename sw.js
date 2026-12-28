const CACHE = 'tri-notam-v193';
const FILES = ['./', './index.html', './notam.html', './manifest.webmanifest', './icon-192.png', './icon-512.png', './apple-touch-icon.png', './compte.js', './reglages.js', './couches.js', './auth.js', './auth-config.js', './diag.js', './notam-core.js', './notam-horaires.js', './lib/pdf.min.mjs', './lib/pdf.worker.min.mjs', './nav.html', './lib/maplibre/maplibre-gl.js', './lib/maplibre/maplibre-gl.css', './lib/fonts/Open%20Sans%20Bold/0-255.pbf', './lib/mbtiles.js', './lib/opfs-ecrire.js', './adinfo.json', './lib/jspdf/jspdf.umd.min.js', './lib/jspdf/jspdf.plugin.autotable.min.js'];
self.addEventListener('install', e => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES.map(f => new Request(f, { cache: 'reload' })))).then(() => self.skipWaiting())); });   // copies fraîches, pas celles du cache HTTP
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())); });
/* Réseau d'abord : avec une connexion, la dernière version publiée s'affiche (revalidée auprès du serveur, sans le cache HTTP).
   Sans réponse au bout de 3 s, en cas d'erreur du serveur, ou hors connexion, la copie enregistrée prend le relais. */
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET') return;
  const u = new URL(e.request.url);
  if (u.origin !== location.origin) return;
  if (u.pathname.indexOf('/supaip/') >= 0 || u.pathname.indexOf('/cartes/') >= 0 || u.pathname.indexOf('/notam/') >= 0 || e.request.headers.has('range')) return; // gros PDF : jamais mis en cache
  const reseau = fetch(u.href, { cache: 'no-cache', credentials: 'same-origin' }).then(r => {
    if (r.ok) { const copy = r.clone(); e.waitUntil(caches.open(CACHE).then(c => c.put(e.request, copy)).catch(() => {})); }
    return r;
  });
  const copie = () => caches.match(e.request, { ignoreSearch: !!u.search }).then(r => r || (e.request.mode === 'navigate' ? caches.match('./index.html') : null));
  e.respondWith(new Promise(ok => {
    let fini = false; const rendre = r => { if (!fini && r) { fini = true; ok(r); } };
    const t = setTimeout(() => copie().then(rendre), 3000);
    reseau.then(r => { clearTimeout(t); if (r.ok) rendre(r); else copie().then(c => rendre(c || r), () => rendre(r)); }, () => { clearTimeout(t); copie().then(r => { if (r) rendre(r); else { fini = true; ok(Response.error()); } }); });
  }));
});
