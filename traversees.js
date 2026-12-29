/* Zones traversées par la route de la Navigation : entrées, sorties, contacts radio. Aucun lien avec la page.
   Une route R donne, à une distance d (NM) du départ : pos(d), alt(d) en ft, sol(d) en ft, min(d) en minutes ; R.D est sa longueur. */
const TRAV = (() => {
const radT = d => d * Math.PI / 180;
const dansAnneau = (p, r) => { let c = false; for (let i = 0, j = r.length - 1; i < r.length; j = i++) { const [yi, xi] = r[i], [yj, xj] = r[j]; if ((yi > p[0]) !== (yj > p[0]) && p[1] < (xj - xi) * (p[0] - yi) / (yj - yi) + xi) c = !c; } return c; };
const dansZone = (p, z) => z.p.some(r => dansAnneau(p, r));
/* « 2500 ft AMSL ou 2000 ft sol » : la plus haute des deux ; une hauteur sol suit le relief */
const niveau = (l, sol) => Math.max(...l.map(([r, v]) => r === 'S' ? sol + v : v));
/* distance (NM) d'un point au bord d'une zone */
function distBord(pt, z) {
  const cx = Math.cos(radT(pt[0])) * 60; let m = Infinity;
  for (const r of z.p) for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
    const ax = (r[j][1] - pt[1]) * cx, ay = (r[j][0] - pt[0]) * 60, dx = (r[i][1] - pt[1]) * cx - ax, dy = (r[i][0] - pt[0]) * 60 - ay;
    const l = dx * dx + dy * dy, t = l ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / l)) : 0;
    m = Math.min(m, Math.hypot(ax + t * dx, ay + t * dy));
  }
  return m;
}
function analyser(zones, R, marge) {
  const n = Math.max(60, Math.min(2500, Math.ceil(R.D / 0.1))), ech = [];
  for (let i = 0; i <= n; i++) { const d = R.D * i / n; ech.push({ d, p: R.pos(d), h: R.alt(d), s: R.sol(d) }); }
  const la = ech.map(e => e.p[0]), lo = ech.map(e => e.p[1]), m = marge.nm / 60 + .02, bb = [Math.min(...la) - m, Math.max(...la) + m, Math.min(...lo) - m * 1.6, Math.max(...lo) + m * 1.6];
  const trav = [], pres = [], coupe = [];
  for (const z of zones) {
    if (!z.bb) { const a = z.p.flat(); z.bb = [Math.min(...a.map(q => q[0])), Math.max(...a.map(q => q[0])), Math.min(...a.map(q => q[1])), Math.max(...a.map(q => q[1]))]; }
    if (z.bb[1] < bb[0] || z.bb[0] > bb[1] || z.bb[3] < bb[2] || z.bb[2] > bb[3]) continue;
    const bas = s => z.lo.length === 1 && z.lo[0][0] === 'S' && !z.lo[0][1] ? -9999 : niveau(z.lo, s), haut = s => niveau(z.hi, s);
    const plan = d => dansZone(R.pos(d), z);
    const dedans = d => { const s = R.sol(d), h = R.alt(d); return h >= bas(s) && h <= haut(s) && plan(d); };
    const bord = (f, a, b) => { const v = f(a); for (let k = 0; k < 14; k++) { const c = (a + b) / 2; if (f(c) === v) a = c; else b = c; } return (a + b) / 2; };
    const passages = (f, l) => { const o = []; let deb = l[0] ? 0 : null; for (let i = 1; i <= n; i++) { if (l[i] && deb == null) deb = bord(f, ech[i - 1].d, ech[i].d); if (!l[i] && deb != null) { o.push([deb, bord(f, ech[i - 1].d, ech[i].d)]); deb = null; } } if (deb != null) o.push([deb, R.D]); return o; };
    const lp = ech.map(e => e.p[0] >= z.bb[0] && e.p[0] <= z.bb[1] && e.p[1] >= z.bb[2] && e.p[1] <= z.bb[3] && dansZone(e.p, z));
    const ld = ech.map((e, i) => lp[i] && e.h >= bas(e.s) && e.h <= haut(e.s));
    if (lp.some(Boolean)) passages(plan, lp).forEach(([a, b]) => coupe.push({ z, a, b }));
    const t = passages(dedans, ld).filter(([a, b]) => b - a > .02);
    if (t.length) { t.forEach(([a, b]) => trav.push({ z, a, b })); continue; }
    /* frôlée : verticalement au-dessus ou au-dessous de la route, sinon à côté */
    let v = null; ech.forEach((e, i) => { if (!lp[i]) return; const e1 = bas(e.s) - e.h, e2 = e.h - haut(e.s), x = Math.max(e1, e2); if (!v || x < v.x) v = { x, d: e.d, sens: e1 > e2 ? 'sous' : 'sur' }; });
    if (v) { if (v.x <= marge.ft) pres.push({ z, d: v.d, ft: Math.round(v.x), sens: v.sens }); continue; }
    let l = null; for (let i = 0; i <= n; i += 3) { const e = ech[i]; if (e.h < bas(e.s) || e.h > haut(e.s)) continue; const x = distBord(e.p, z); if (!l || x < l.x) l = { x, d: e.d }; }
    if (l && l.x <= marge.nm) pres.push({ z, d: l.d, nm: l.x });
  }
  /* la LTA ne vaut qu'en dehors des CTR, TMA et CTA */
  const ctl = trav.filter(t => /^(CTR|TMA|CTA)$/.test(t.z.t));
  const net = trav.flatMap(t => { if (t.z.t !== 'LTA') return [t]; let r = [[t.a, t.b]]; ctl.forEach(c => { r = r.flatMap(([a, b]) => c.b <= a || c.a >= b ? [[a, b]] : [[a, c.a], [c.b, b]].filter(([x, y]) => y - x > .1)); }); return r.map(([a, b]) => ({ z: t.z, a, b })); });
  net.sort((x, y) => x.a - y.a || x.b - y.b); pres.sort((x, y) => x.d - y.d);
  return { ech, trav: net, pres, coupe, contacts: contacts(net, R.D, marge.ann) };
}
/* qui contacter, dans l'ordre : CTR, puis TMA et CTA de classe A à D, puis classe E, puis SIV */
/* une zone R dont le gestionnaire a une fréquence passe avant la classe E et le SIV : c'est lui qui autorise le passage quand elle est active */
const rangContact = z => z.t === 'CTR' ? 0 : /^(TMA|CTA|UTA|LTA)$/.test(z.t) ? (z.cl === 'E' ? 3 : 1) : z.t === 'R' ? 2 : z.t === 'SIV' ? 4 : 9;
function gestionnaire(z, ann) { const m = /Gestionnaires?\s*:?\s*([A-ZÉ\- ]+?) (APP|TWR)\b/.exec(z.org || ''); return m && (ann || {})[(m[1] + (m[2] === 'APP' ? ' APPROCHE' : ' TOUR')).toUpperCase()] || null; }
const nomContact = (z, ann) => { if (z.t !== 'R') return z.ind || (z.f.length ? z.n : ''); if (regle(z)[0] === 'Interdite aux drones seulement') return ''; const g = gestionnaire(z, ann); return g ? g.ind : z.f.length ? z.f[0][1] || z.n : ''; };
function contacts(trav, D, ann) {
  const l = trav.filter(t => rangContact(t.z) < 9 && nomContact(t.z, ann)), cut = [...new Set([0, D, ...l.flatMap(t => [t.a, t.b])])].sort((a, b) => a - b), o = [];
  for (let i = 1; i < cut.length; i++) {
    const a = cut[i - 1], b = cut[i]; if (b - a < 1e-6) continue; const c = (a + b) / 2;
    const ici = l.filter(x => c > x.a && c < x.b).sort((x, y) => rangContact(x.z) - rangContact(y.z) || niveau(x.z.lo, 0) - niveau(y.z.lo, 0)), t = ici[0]; let der = o[o.length - 1];
    const cle = t ? nomContact(t.z, ann) + '|' + (t.z.t === 'SIV' ? ((t.z.f || [])[0] || [])[0] : '') : '';
    if (der && (der.cle === cle || b - a < .15)) { der.b = b; if (t && der.cle === cle) der.zones.add(t.z); } else o.push(der = { cle, a, b, z: t && t.z, zones: new Set(t ? [t.z] : []), sans: null });
    if (t && t.z.t === 'R' && der.cle === cle) { const s = ici.find(x => x.z.t !== 'R'); if (s && nomContact(s.z, ann) !== nomContact(t.z, ann) && !der.sans && b - a > .5) der.sans = { z: s.z, d: a }; }   // contact si la zone R n'est pas active
  }
  return o;
}

/* ---------- fiche d'une zone : limites, contact et fréquences lisibles, à partir de zinfo.json ---------- */
function limites(t) {
  const o = [];
  for (const m of String(t || '').matchAll(/FL\s*(\d+)|(\d+)\s*(?:ft\s*(AMSL|ASFC|AGL|)|AMSL)|(SFC|GND)|(UNL)/gi))
    o.push(m[1] ? ['F', m[1] * 100] : m[2] ? [m[3] && m[3].toUpperCase() !== 'AMSL' ? 'S' : 'M', +m[2]] : m[4] ? ['S', 0] : ['U', 99999]);
  return o;
}
const remarque = s => String(s || '').replace(/Secteurs\/Sectors/g, 'Secteurs').replace(/Secteur\/Sector/g, 'Secteur').replace(/et\/and/g, 'et').replace(/à\/to/g, 'à').replace(/\/Auxiliary frequency/g, '')
  .replace(/\s*\(REF ENR.*?\)/g, '').replace(/Non-8.33.*/, '').split(/\s+\/\s+|\/(?=[A-Z][a-z])/)[0].replace(/\s+/g, ' ').replace(/^[ .]+|[ .]+$/g, '');
const deTour = (f, ind) => ind && f[1].toUpperCase().startsWith(ind.toUpperCase());
function trierFreqs(l, ind, ctr) {
  const a = [], b = [];
  (l || []).forEach(x => { const f = Array.isArray(x) ? x : [x.f, remarque(x.o)]; if (f[0] === '121.500' || f[0] === '243.000') return; (+f[0] >= 118 && +f[0] < 137 ? a : b).push(f); });
  const rang = f => (/suppl[ée]tive|\(s\)/i.test(f[1]) ? 4 : 0) + (/transit/i.test(f[1]) ? 0 : 1) + (ctr && !deTour(f, ind) ? 8 : 0);
  return [a.sort((x, y) => rang(x) - rang(y)), b];
}
function nomOrganisme(o) { const m = /([A-ZÉÈ][A-ZÉÈ\- ]+? (?:Contrôle|Approche|Tour|Essais|Radar|Delta))(?![a-zé])/.exec(o || ''); return m ? m[1].split(/\s+/).slice(-2).join(' ') : ''; }
/* complète la zone z (t, p, limites en texte) avec sa fiche d */
function preparer(z, d) {
  d = d || {}; const v = String(z.v || '').split(' / '), esp = /^(CTR|TMA|CTA|LTA|UTA)$/.test(z.t);
  let lo = limites(d.inf || (z.t === 'SUP' ? v[0] : v[v.length - 1])), hi = limites(d.sup || (z.t === 'SUP' ? v[v.length - 1] : v[0]));
  z.x = !lo.length || !hi.length; if (!lo.length) lo = [['S', 0]]; if (!hi.length) hi = [['U', 99999]];
  if (z.t === 'SUP' && niveau(lo, 0) > niveau(hi, 0)) [lo, hi] = [hi, lo];
  z.lo = lo; z.hi = hi; z.cl = d.cl || ''; z.hor = d.hor || ''; z.nat = d.nat || ''; z.org = d.org || z.org || ''; z.obs = d.obs || '';
  let ind = d.ind || ''; if (/\d{3}\.\d/.test(ind) || ind.length > 40) ind = '';
  z.ind = ind || (esp ? nomOrganisme(z.org) || (/GENEVE ACC/.test(z.org) ? 'GENEVE Radar' : '') : '');
  let l = d.f || d.fr; if (!(l && l.length) && (z.t === 'CTA' || z.t === 'TMA')) { const m = /\b(1[1-3]\d\.\d{1,3})\b/.exec(z.org); if (m) l = [{ f: (m[1] + '000').slice(0, 7), o: '' }]; }
  [z.f, z.fx] = trierFreqs(l, z.ind, z.t === 'CTR');
  return z;
}
/* organisme → ses fréquences, pour les zones R et D qui citent seulement leur gestionnaire */
function annuaire(zones) { const o = {}; zones.forEach(z => { const k = z.ind && z.ind.toUpperCase(); if (!k || !z.f.length || o[k] || /^[RDP]$/.test(z.t)) return; const l = z.t === 'CTR' ? z.f.filter(f => deTour(f, z.ind)) : z.f; if (l.length) o[k] = { f: l, ind: z.ind }; }); return o; }
/* fréquences à utiliser à l'altitude h : { l: [[fréquence, remarque]], nom, g : vrai si ce sont celles du gestionnaire } */
function freqs(z, h, ann) {
  const hors = o => { const a = /> ?FL ?(\d+)/.exec(o), b = /(?:< ?|SFC\/)FL ?(\d+)/.exec(o); return (a && h < a[1] * 100) || (b && h > b[1] * 100); };
  let l = z.f, g = '';
  if (z.t === 'R' || !l.length) { const q = gestionnaire(z, ann); if (q) { l = q.f; g = q.ind; } }
  if (z.t === 'CTR') { const t = l.filter(f => deTour(f, z.ind)); if (t.length) l = t; }
  const b = l.filter(f => !/suppl/i.test(f[1]) && !hors(f[1])); return { l: b.length ? b : l, nom: g || z.ind || (l[0] && l[0][1]) || '', g: !!g };
}
/* ce que la zone impose ; le second élément est vrai si elle est interdite ou illisible */
function regle(z) {
  if (z.x) return ['Limites non lues : à vérifier', true];
  if (/^[PRD]$/.test(z.t) && /interdite à tout aéronef sans équipage/i.test(z.org)) return ['Interdite aux drones seulement', false];
  if (z.t === 'P') return ['Interdite : à contourner', true];
  if (z.t === 'R') return ['Si active : autorisation ou contournement', false];
  if (z.t === 'D') return ['Dangereuse quand elle est active', false];
  if (z.t === 'SUP') return ['À vérifier : ' + z.org, false];
  if (z.t === 'SIV') return ['Information de vol', false];
  if (/^(CTR|TMA|CTA|UTA|LTA)$/.test(z.t)) return z.cl === 'A' ? ['Classe A : interdite au VFR', true] : z.cl === 'E' ? ['Classe E : pas de clairance en VFR', false] : ['Classe ' + (z.cl || '?') + ' : clairance obligatoire', false];
  return ['À vérifier avant le vol', false];
}
return { preparer, annuaire, analyser, freqs, regle, niveau, limites, dansZone };
})();
if (typeof module !== 'undefined') module.exports = TRAV;
