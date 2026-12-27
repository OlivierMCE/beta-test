/* « Nouveau » : NOTAM absent du briefing précédent. Calculé ici, sur le serveur, pour que tous les appareils affichent la même chose.
   La branche « notam » ne garde que le jour même et le lendemain : notam/listes.json retient les numéros des derniers briefings
   { jour: { z: FIR et aérodromes obtenus ce jour-là, n: numéros des NOTAM } }. */
const fs = require('fs'), path = require('path');
const GARDES = 6;                       // jours retenus : de quoi comparer même si SOFIA ne répond pas pendant quelques jours

function listeDuJour(index, controle) {
  const n = new Set();
  Object.values(controle).forEach(l => l.forEach(e => n.add(e[0])));
  return { z: [...Object.keys(index.fir).filter(f => !index.fir[f].erreur), ...Object.keys(index.ad)], n: [...n].join(' ') };
}

/* listes retenues, complétées par les briefings encore présents dans le dossier */
function lireListes(dossier) {
  let l = {};
  try { l = JSON.parse(fs.readFileSync(path.join(dossier, 'listes.json'), 'utf8')) || {}; } catch (e) { /* premier passage */ }
  if (!fs.existsSync(dossier)) return l;
  fs.readdirSync(dossier).filter(d => /^\d{4}-\d{2}-\d{2}$/.test(d)).forEach(d => {
    try {
      const lire = f => JSON.parse(fs.readFileSync(path.join(dossier, d, f), 'utf8'));
      l[d] = listeDuJour(lire('index.json'), lire('controle.json'));
    } catch (e) { console.log('Liste du', d, 'illisible :', e.message); }
  });
  return l;
}

function ecrireListes(dossier, listes) {
  const g = {};
  Object.keys(listes).sort().slice(-GARDES).forEach(d => { g[d] = listes[d]; });
  fs.writeFileSync(path.join(dossier, 'listes.json'), JSON.stringify(g));
}

/* { depuis: jour comparé, n: numéros nouveaux, sans: fichiers non comparables }, ou null sans briefing précédent.
   Un FIR ou un terrain qui manquait au briefing précédent ne permet pas de conclure : les NOTAM de son fichier ne sont pas signalés. */
function comparer(index, controle, listes) {
  const depuis = Object.keys(listes).filter(d => d < index.date).sort().pop();
  if (!depuis) return null;
  const avant = new Set(listes[depuis].n.split(' ')), zones = new Set(listes[depuis].z), n = new Set(), sans = [];
  Object.keys(controle).forEach(f => {
    const lot = index.lots.find(l => l.fichier === f);
    const z = lot ? lot.ad : Object.keys(index.fir).filter(c => index.fir[c].fichier === f);
    if (!z.every(c => zones.has(c))) { sans.push(f); return; }
    controle[f].forEach(e => { if (!avant.has(e[0])) n.add(e[0]); });
  });
  return { depuis, n: [...n], sans };
}

module.exports = { listeDuJour, lireListes, ecrireListes, comparer };
