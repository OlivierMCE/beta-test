/* « Apparu dans la journée » : NOTAM apparu dans une mise à jour de la journée, absent de la préparation du matin (la dernière avant 6 h, heure de Paris).
   Calculé ici, sur le serveur : tous les appareils affichent la même chose.
   notam/AAAA-MM-JJ/matin.json retient cette préparation { produit, z: FIR et aérodromes obtenus, n: numéros des NOTAM }. */
const HEURE_MATIN = 6;

function avantMatin(maintenant, jour) {
  const p = {};
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Paris', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' })
    .formatToParts(maintenant).forEach(x => { p[x.type] = x.value; });
  const j = `${p.year}-${p.month}-${p.day}`;
  return j < jour || (j === jour && +p.hour < HEURE_MATIN);
}

const zonesDe = (index, fichier) => {
  const lot = index.lots.find(l => l.fichier === fichier);
  return lot ? lot.ad : Object.keys(index.fir).filter(c => index.fir[c].fichier === fichier);
};

function preparation(index, controle) {
  const n = new Set();
  Object.values(controle).forEach(l => l.forEach(e => n.add(e[0])));
  return { produit: index.produit, z: [...Object.keys(index.fir).filter(f => !index.fir[f].erreur), ...Object.keys(index.ad)], n: [...n].join(' ') };
}

/* avant : { index, controle, matin } du briefing publié pour ce jour, ou null.
   Rend { matin, ajouts } ; ajouts : { depuis: heure de la préparation du matin, n: numéros }, ou null avant 6 h. */
function comparer(index, controle, avant, maintenant) {
  if (avantMatin(maintenant, index.date)) return { matin: preparation(index, controle), ajouts: null };
  const matin = (avant && (avant.matin || preparation(avant.index, avant.controle))) || preparation(index, controle);
  const vus = new Set(matin.n.split(' ')), zones = new Set(matin.z), n = new Set();
  Object.keys(controle).forEach(f => {
    const z = zonesDe(index, f);
    if (z.every(c => zones.has(c))) { controle[f].forEach(e => { if (!vus.has(e[0])) n.add(e[0]); }); return; }
    // FIR ou terrain qui manquait le matin : impossible de conclure, ses NOTAM complètent la référence
    z.forEach(c => zones.add(c)); controle[f].forEach(e => vus.add(e[0]));
  });
  vus.forEach(k => n.delete(k));
  return { matin: { produit: matin.produit, z: [...zones], n: [...vus].join(' ') }, ajouts: { depuis: matin.produit, n: [...n] } };
}

module.exports = { avantMatin, comparer };
