/* Briefing NOTAM du jour : télécharge sur SOFIA-Briefing (sans compte) le PIB de chaque FIR métropolitaine
   et le PIB des aérodromes français (par lots de 40, le maximum de SOFIA), pour la journée UTC entière.
   Résultat : notam/AAAA-MM-JJ/ (PDF, leur texte en .txt, index.json) et notam/dernier.json. Lancé par .github/workflows/notam-quotidien.yml.
   JOUR=demain : briefing du lendemain (préparé l'après-midi). Les jours passés sont retirés de notam/. */
const { chromium } = require('playwright');
const fs = require('fs'), path = require('path');

const B = 'https://sofia-briefing.aviation-civile.gouv.fr';
const FIRS = { LFBB: 'Bordeaux', LFEE: 'Reims', LFFF: 'Paris', LFMM: 'Marseille', LFRR: 'Brest' };
const LOT = 40;                       // aérodromes par PIB (limite de SOFIA)
const pause = ms => new Promise(r => setTimeout(r, ms));

// texte de chaque PDF, lu ici une fois pour toutes avec le même lecteur que l'appli (notam-core.js) :
// le téléphone télécharge ce texte au lieu du PDF et n'a plus à lancer le lecteur PDF
const NotamCore = require('./notam-core.js');
const EnJournee = require('./en-journee.cjs');
let lecteurPdf = null;
async function texteDuPdf(buf) {
  if (!lecteurPdf) lecteurPdf = await import('pdfjs-dist/legacy/build/pdf.mjs');
  return NotamCore.pdfToText(lecteurPdf, new Uint8Array(buf));
}

// liste des aérodromes : base de l'appli (adnames.js)
function aerodromes() {
  const t = fs.readFileSync(path.join(__dirname, 'adnames.js'), 'utf8');
  const m = /window\.TRI_AD\s*=\s*(\{[^}]*\})/.exec(t);
  return Object.keys(JSON.parse(m[1])).filter(k => /^LF[A-Z]{2}$/.test(k)).sort();
}
// identifiants des NOTAM d'une réponse SOFIA (à cocher pour le PDF)
// liste de contrôle d'un PIB (numéro, début, fin, champ A) : l'appli vérifie qu'elle a bien lu chacun de ces NOTAM
function controleNotam(o, acc = new Map()) {
  if (Array.isArray(o)) o.forEach(x => controleNotam(x, acc));
  else if (o && typeof o === 'object') {
    if ('id' in o && 'nof' in o && 'number' in o) {
      const n = `${o.nof}-${o.series}${String(o.number).padStart(4, '0')}/${String(o.year).padStart(2, '0')}`;
      if (!acc.has(n)) acc.set(n, [n, o.startValidity || '', o.endValidity || '', String(o.itemA || '').trim()]);
    }
    Object.values(o).forEach(x => controleNotam(x, acc));
  }
  return acc;
}
function idsNotam(o, acc = new Set()) {
  if (Array.isArray(o)) o.forEach(x => idsNotam(x, acc));
  else if (o && typeof o === 'object') { if ('id' in o && 'nof' in o && 'number' in o) acc.add(String(o.id)); Object.values(o).forEach(x => idsNotam(x, acc)); }
  return acc;
}

(async () => {
  const maintenant = new Date();
  const decalage = process.env.JOUR === 'demain' ? 1 : 0;
  const aujourdhui = maintenant.toISOString().slice(0, 10);
  const jour = new Date(Date.parse(aujourdhui) + decalage * 864e5).toISOString().slice(0, 10);
  console.log('Briefing du', jour, decalage ? '(lendemain)' : '(jour même)');
  const debut = jour + 'T00:00:00Z';                       // toute la journée UTC
  const DOSSIER = path.join('notam', jour);
  const tmp = DOSSIER + '.tmp';
  fs.rmSync(tmp, { recursive: true, force: true }); fs.mkdirSync(tmp, { recursive: true });

  const browser = await chromium.launch();
  const ctx = await browser.newContext({ locale: 'fr-FR', timezoneId: 'Europe/Paris', viewport: { width: 1366, height: 900 },
    userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36' });
  const page = await ctx.newPage();
  await page.goto(B + '/sofia/pages/homepage.html', { waitUntil: 'networkidle', timeout: 90000 });
  await page.goto(B + '/sofia/pages/prepavol.html', { waitUntil: 'networkidle', timeout: 90000 });

  // requête faite par la page elle-même (jQuery de SOFIA), comme un clic de l'utilisateur
  const post = (url, data) => page.evaluate(([url, data]) => new Promise(res => $.ajax({ type: 'POST', url, data, dataType: 'text', timeout: 120000,
    success: (t, s, x) => res({ status: x.status, text: t }), error: x => res({ status: x.status, text: x.responseText || '' }) })), [url, data]);
  const lireReponse = async texte => {
    const m = /<div id="Message">([\s\S]*?)<\/div>/.exec(texte || '');
    if (!m) return null;
    const brut = await page.evaluate(h => { const t = document.createElement('textarea'); t.innerHTML = h; return t.value; }, m[1]);
    try { return JSON.parse(brut); } catch (e) { return null; }
  };

  // un PIB : demande, puis PDF avec tous les NOTAM cochés
  async function pib(type, liste, fichier) {
    for (let essai = 1; essai <= 3; essai++) {
      try {
        const uuid = await page.evaluate(() => generateUUID());
        const dem = type === 'fir'
          ? { ':operation': 'postAreaPibRequest', valid_from: debut, duration: '2400', traffic: 'VI', fl_lower: '000', fl_upper: '999', fir: liste, uuid, isFromSofia: 'true' }
          : { ':operation': 'postAeroPibRequest', valid_from: debut, duration: '2400', traffic: 'VI', aero: liste, uuid, isFromSofia: 'true' };
        const r = await post('/sofia', dem);
        const json = await lireReponse(r.text);
        if (!json) throw new Error('réponse illisible (HTTP ' + r.status + ') ' + String(r.text).replace(/\s+/g, ' ').slice(0, 200));
        const ids = [...idsNotam(json)];
        let taille = 0;
        if (ids.length) {
          const op = type === 'fir' ? 'AreaPibPdf' : 'AeroPibPdf';
          const p = type === 'fir'
            ? { ':operation': op, selected: ids, fir: liste, fl_lower: '000', fl_upper: '999', title: 'prepa_NOTAMFIR', duration: '2400', validFrom: debut, uuid, isFromSofia: 'true' }
            : { ':operation': op, selected: ids, aerodromes: liste, title: 'prepa_notamaero', duration: '2400', validFrom: debut, uuid, isFromSofia: 'true' };
          const r2 = await post('/content/sofia/' + op, p);
          if (r2.status !== 200) throw new Error('préparation du PDF : HTTP ' + r2.status);
          const g = await ctx.request.get(`${B}/content/sofia/${op}?${new URLSearchParams({ ':operation': op, uuid, isFromSofia: 'true' })}`, { timeout: 120000 });
          const buf = await g.body();
          if (!g.ok() || buf.subarray(0, 5).toString() !== '%PDF-') throw new Error('PDF : HTTP ' + g.status() + ' ' + (g.headers()['content-type'] || ''));
          fs.writeFileSync(path.join(tmp, fichier), buf); taille = buf.length;
          try {                                    // sans texte, l'appli lit le PDF elle-même, comme avant
            const t = await texteDuPdf(buf);
            if (t && t.replace(/\s/g, '').length > 20) { fs.writeFileSync(path.join(tmp, fichier.replace(/\.pdf$/, '.txt')), t); textes[fichier] = fichier.replace(/\.pdf$/, '.txt'); }
            else console.log(fichier, ': texte vide, l\'appli lira le PDF');
          } catch (e) { console.log(fichier, ': lecture du texte impossible (' + e.message + '), l\'appli lira le PDF'); }
        }
        console.log(fichier, ':', ids.length, 'NOTAM', taille ? '· ' + Math.round(taille / 1024) + ' ko' : '(aucun, pas de PDF)');
        if (taille) controle[fichier] = [...controleNotam(json).values()];
        await pause(2500);
        return { nb: ids.length, fichier: taille ? fichier : null };
      } catch (e) {
        console.log(fichier, 'essai', essai, ':', e.message);
        await pause(5000 * essai);
      }
    }
    return null;
  }

  const controle = {}, textes = {};
  const index = { date: jour, produit: maintenant.toISOString(), debut, fin: new Date(Date.parse(debut) + 864e5).toISOString().replace('.000Z', 'Z'),
                  source: 'SOFIA-Briefing (SIA)', fir: {}, lots: [], ad: {}, absents: [] };

  for (const [code, nom] of Object.entries(FIRS)) {
    const r = await pib('fir', [code], `FIR_${code}.pdf`);
    index.fir[code] = r ? { nom, nb: r.nb, fichier: r.fichier } : { nom, erreur: true };
  }

  // aérodromes par lots ; un lot refusé est coupé en deux jusqu'à isoler le terrain inconnu de SOFIA
  const ads = aerodromes();
  const file = []; for (let i = 0; i < ads.length; i += LOT) file.push(ads.slice(i, i + LOT));
  let n = 0;
  while (file.length) {
    const lot = file.shift();
    const nomF = `AD_${String(++n).padStart(2, '0')}.pdf`;
    const r = await pib('ad', lot, nomF);
    if (r) {
      index.lots.push({ fichier: r.fichier, nb: r.nb, ad: lot });
      lot.forEach(a => { index.ad[a] = r.fichier; });       // null : terrain sans NOTAM aujourd'hui
    } else if (lot.length > 1) {
      n--; const m = Math.ceil(lot.length / 2); file.unshift(lot.slice(0, m), lot.slice(m));
    } else index.absents.push(lot[0]);
  }
  await browser.close();

  const firOk = Object.values(index.fir).filter(f => !f.erreur).length;
  console.log(`FIR : ${firOk}/${Object.keys(FIRS).length} · aérodromes : ${Object.keys(index.ad).length}/${ads.length} · absents : ${index.absents.join(' ') || 'aucun'}`);
  if (!firOk && !index.lots.length) { console.log('Rien obtenu de SOFIA : on garde le briefing précédent.'); process.exit(1); }

  index.fichiers = [...Object.values(index.fir).map(f => f.fichier), ...index.lots.map(l => l.fichier)].filter(Boolean);
  index.texte = textes;                     // PDF → texte déjà lu (FIR_LFBB.pdf → FIR_LFBB.txt)
  const lireAvant = f => { try { return JSON.parse(fs.readFileSync(path.join(DOSSIER, f), 'utf8')); } catch (e) { return null; } };
  const avant = { index: lireAvant('index.json'), controle: lireAvant('controle.json'), matin: lireAvant('matin.json') };
  const publie = avant.index && avant.controle;
  // mise à jour en journée : une réponse partielle de SOFIA ne remplace pas un briefing complet
  if (process.env.COMPLET && publie && (Object.values(index.fir).some((f, k) => f.erreur && !Object.values(avant.index.fir)[k].erreur) || index.absents.some(a => !avant.index.absents.includes(a)))) {
    console.log('Réponse incomplète de SOFIA : on garde le briefing précédent.'); fs.rmSync(tmp, { recursive: true, force: true }); process.exit(1);
  }
  const { matin, ajouts } = EnJournee.comparer(index, controle, publie ? avant : null, maintenant);
  index.ajouts = ajouts;
  console.log(ajouts ? `Apparus depuis la préparation de ${ajouts.depuis} : ${ajouts.n.length}` : 'Préparation du matin');
  fs.writeFileSync(path.join(tmp, 'index.json'), JSON.stringify(index, null, 1));
  fs.writeFileSync(path.join(tmp, 'controle.json'), JSON.stringify(controle));
  fs.writeFileSync(path.join(tmp, 'matin.json'), JSON.stringify(matin));
  fs.rmSync(DOSSIER, { recursive: true, force: true });
  fs.renameSync(tmp, DOSSIER);
  ['vus.json', 'listes.json'].forEach(f => fs.rmSync(path.join('notam', f), { force: true }));   // anciennes mémoires des « nouveaux »
  // on ne garde que le jour même et le lendemain : les briefings passés sont déjà dans iCloud
  fs.readdirSync('notam').filter(d => /^\d{4}-\d{2}-\d{2}(\.tmp)?$/.test(d) && d.slice(0, 10) < aujourdhui)
    .forEach(d => { fs.rmSync(path.join('notam', d), { recursive: true, force: true }); console.log('Retiré :', d); });
  const jours = fs.readdirSync('notam').filter(d => /^\d{4}-\d{2}-\d{2}$/.test(d) && fs.existsSync(path.join('notam', d, 'index.json'))).sort().reverse();
  // dernier.json (lu par le Raccourci iCloud) : le briefing du jour avant 13 h UTC, celui du lendemain ensuite
  // (s'il existe) — quel que soit le passage qui l'écrit, même un passage « demain » lancé le matin.
  const demainJ = new Date(Date.now() + 864e5).toISOString().slice(0, 10);
  let vise = new Date().getUTCHours() < 13 ? aujourdhui : demainJ;
  if (!jours.includes(vise)) vise = jours.includes(aujourdhui) ? aujourdhui : jour;
  const iv = vise === jour ? index : JSON.parse(fs.readFileSync(path.join('notam', vise, 'index.json'), 'utf8'));
  fs.writeFileSync(path.join('notam', 'dernier.json'), JSON.stringify({ date: vise, produit: iv.produit, dossier: `notam/${vise}/`, fichiers: iv.fichiers, jours }, null, 1));
  console.log('dernier.json →', vise);
})().catch(e => { console.error(e); process.exit(1); });
