/* Relais METAR / TAF pour EasyBrief (Cloudflare Worker, offre gratuite).
   aviationweather.gov (NOAA) refuse les appels faits directement depuis une page web (pas de CORS) :
   ce Worker les fait à la place du navigateur et renvoie la même forme que CheckWX, { data: [messages bruts] }.

     GET /metar/LFBG,LFBL,LFBU   → dernier METAR de chaque terrain
     GET /taf/LFBG,LFBL          → TAF en vigueur de chaque terrain

   Chaque réponse est gardée 2 minutes dans le cache de Cloudflare : plusieurs appareils qui demandent
   les mêmes terrains ne font qu'une seule demande à aviationweather.gov (limite : 100 par minute). */

const SOURCE = 'https://aviationweather.gov/api/data/';
const CACHE_S = 120;
const MAX_TERRAINS = 200;

const entetes = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
  'Content-Type': 'application/json; charset=utf-8',
};
const repondre = (corps, statut = 200, plus = {}) =>
  new Response(JSON.stringify(corps), { status: statut, headers: { ...entetes, ...plus } });

export default {
  async fetch(req, env, ctx) {
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: entetes });
    if (req.method !== 'GET') return repondre({ erreur: 'GET seulement' }, 405);

    const url = new URL(req.url);
    const m = url.pathname.match(/^\/(metar|taf)\/([A-Za-z0-9,]+)\/?$/);
    if (!m) return repondre({ erreur: 'Adresse attendue : /metar/LFBG,LFBL ou /taf/LFBG,LFBL' }, 404);
    const type = m[1];
    const ids = [...new Set(m[2].toUpperCase().split(',').filter(s => /^[A-Z0-9]{4}$/.test(s)))].sort();
    if (!ids.length) return repondre({ erreur: 'Aucun code OACI valable' }, 422);
    if (ids.length > MAX_TERRAINS) return repondre({ erreur: `${MAX_TERRAINS} terrains au plus par demande` }, 422);

    // clé de cache indépendante de l'ordre des terrains et de l'origine de la demande
    const cle = new Request(`https://relais.cache/${type}/${ids.join(',')}`);
    const cache = caches.default;
    const deja = await cache.match(cle);
    if (deja) return deja;

    let r;
    try {
      r = await fetch(`${SOURCE}${type}?ids=${ids.join(',')}&format=json`, {
        headers: { 'User-Agent': 'EasyBrief-relais-meteo', Accept: 'application/json' },
      });
    } catch (e) {
      return repondre({ erreur: 'aviationweather.gov injoignable' }, 502);
    }
    if (r.status === 204) return garder(ctx, cache, cle, repondre({ data: [] }, 200, { 'Cache-Control': `max-age=${CACHE_S}` }));
    if (!r.ok) return repondre({ erreur: `aviationweather.gov a répondu ${r.status}` }, 502);

    let liste;
    try { liste = await r.json(); } catch (e) { liste = []; }
    if (!Array.isArray(liste)) liste = [];

    // un seul message par terrain : le plus récent
    const champ = type === 'metar' ? 'rawOb' : 'rawTAF';
    const date = x => {
      const v = type === 'metar' ? (x.reportTime || x.obsTime) : (x.issueTime || x.bulletinTime);
      return typeof v === 'number' ? v * 1000 : Date.parse(v) || 0;   // obsTime : secondes Unix ; les autres : texte ISO
    };
    const parTerrain = new Map();
    for (const x of liste) {
      if (!x || typeof x[champ] !== 'string' || !x.icaoId) continue;
      const avant = parTerrain.get(x.icaoId);
      if (!avant || date(x) > date(avant)) parTerrain.set(x.icaoId, x);
    }
    const data = ids.filter(id => parTerrain.has(id)).map(id => parTerrain.get(id)[champ].trim());
    return garder(ctx, cache, cle, repondre({ data, source: 'aviationweather.gov' }, 200, { 'Cache-Control': `max-age=${CACHE_S}` }));
  },
};

function garder(ctx, cache, cle, rep) {
  ctx.waitUntil(cache.put(cle, rep.clone()));
  return rep;
}
