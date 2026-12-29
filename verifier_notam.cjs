#!/usr/bin/env node
/* Contrôle du tracé des NOTAM sur la carte, à partir de briefings enregistrés (branche « notam », dossier AAAA-MM-JJ).

     node verifier_notam.cjs <dossier de briefings .txt> [<autre dossier>…]

   Ne modifie aucun fichier. Écrit les NOTAM dont le contour est douteux et sort en erreur s'il y en a. */
'use strict';
const fs = require('fs'), path = require('path');
const C = require('./notam-core.js');

const window = {};
for (const f of ['adnames.js', 'zones.js', 'supzones.js']) new Function('window', fs.readFileSync(path.join(__dirname, f), 'utf8'))(window);
C.setAdNames(window.TRI_AD); C.setAdPos(window.TRI_ADPOS); C.setZones(window.TRI_ZONES); C.setSupz(window.TRI_SUPZ);

const dossiers = process.argv.slice(2);
if (!dossiers.length) { console.error('Usage : node verifier_notam.cjs <dossier de briefings>'); process.exit(2); }
const nm = (a, b) => Math.hypot((a[0] - b[0]) * 60, (a[1] - b[1]) * 60 * Math.cos(a[0] * Math.PI / 180));

/* distance (NM) du point au contour : 0 s'il est dedans, sinon le côté le plus proche */
function ecart(q, s) {
  if (s.t === 'circle') return Math.max(0, nm(q, [s.lat, s.lon]) - (s.r || 0));
  const k = Math.cos(q[0] * Math.PI / 180), p = s.p.map(v => [(v[1] - q[1]) * 60 * k, (v[0] - q[0]) * 60]);
  let dedans = false, d = Infinity;
  for (let i = 0, j = p.length - 1; i < p.length; j = i++) {
    const [x1, y1] = p[j], [x2, y2] = p[i];
    if ((y1 > 0) !== (y2 > 0) && 0 < (x2 - x1) * -y1 / (y2 - y1) + x1) dedans = !dedans;
    const dx = x2 - x1, dy = y2 - y1, t = Math.max(0, Math.min(1, -(x1 * dx + y1 * dy) / (dx * dx + dy * dy || 1)));
    d = Math.min(d, Math.hypot(x1 + t * dx, y1 + t * dy));
  }
  return dedans ? 0 : d;
}

function defauts(it) {
  const out = [], t = it.text.toUpperCase().replace(/\s+/g, ' '), g = it.geo, s = C.shapesOf(it), refs = C.supRefs(it);
  const zone = refs.length || /\b(ZRT|ZDT|ZIT|TSA|TRA)\b|\bLF[\s-]*[RDP]\s*\d/.test(t);
  if (s.warn) out.push(s.warn);
  if (g.exact && /(?:CERCLE|CIRCLE|RAYON|RADIUS)[^.;]{0,30}\d\s*(?:NM|KM|M)\b|\d\s*(?:NM|KM|M) (?:DE )?(?:RAYON|RADIUS)/.test(t) && !/RAYON DE (?:VIRAGE|BRAQUAGE|GIRATION)|HELISTATION|\bFATO\b/.test(t)
      && g.shapes.every(x => x.t === 'circle' && !x.r)) out.push('rayon écrit mais non lu : dessiné en point');
  if (!g.exact && /\d{4,6}(?:[.,]\d+)?\s*[NS][\s,\/\-–]*\d{5,7}(?:[.,]\d+)?\s*[EWO]\b|\d\s*°\s*\d+\s*['’]/.test(t)) out.push('coordonnées écrites mais non lues');
  for (const k of refs) {
    const z = window.TRI_SUPZ[k];
    if (!z) out.push('SUP AIP ' + k + ' cité mais pas téléchargé');
    else if (!z.length && /\b(?:ZRT|ZDT|ZIT|ZONES? (?:REGLEMENTEE|INTERDITE|DANGEREUSE))/.test(t)) out.push('SUP AIP ' + k + ' : zone annoncée mais aucun contour');
  }
  if (zone && !s.src && !g.exact && /^\W*(?:ZONES? )?LF[\s-]*[RDP]\s*\d/.test(t)) out.push('zone de l\'AIP citée mais absente de zones.js');
  // le contour doit toucher le cercle du champ Q ; il n'est arrondi qu'à la minute et au mille, et décentré pour un NOTAM d'aérodrome
  if (g.q && g.q.r < 900 && s.shapes.length && !/^[A-Z]{4}$/.test(it.place || '') && !(it.locs || []).some(l => !/^LF[A-Z]{2}$/.test(l) || !/^LF(?:FF|EE|BB|MM|RR)$/.test(l))) {
    const d = Math.min(...s.shapes.map(x => ecart([g.q.lat, g.q.lon], x)));
    if (d > g.q.r + 5) out.push('contour à ' + Math.round(d) + ' NM du point publié (rayon ' + g.q.r + ' NM)');
  }
  return out;
}

const vus = new Set(), douteux = [];
let contours = 0;
for (const d of dossiers) for (const f of fs.readdirSync(d).filter(x => x.endsWith('.txt'))) {
  for (const r of C.analyze(fs.readFileSync(path.join(d, f), 'utf8')).results) {
    const k = C.keyOf(r.item);
    if (vus.has(k)) continue;
    vus.add(k);
    const s = C.shapesOf(r.item);
    if (s.src || r.item.geo.exact) contours++;
    const l = defauts(r.item);
    if (l.length) douteux.push([k, l, r.item.text.replace(/\s+/g, ' ').slice(0, 140)]);
  }
}
if (!vus.size) { console.error('Aucun NOTAM lu.'); process.exit(2); }
console.log(vus.size + ' NOTAM, dont ' + contours + ' placés par leur texte, l\'AIP ou un SUP AIP. ' + (douteux.length ? douteux.length + ' à vérifier :' : 'Rien à signaler.'));
for (const [k, l, t] of douteux) console.log('  ' + k + ' : ' + l.join(' ; ') + '\n      ' + t);
process.exit(douteux.length ? 1 : 0);
