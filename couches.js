/* Couches nuageuses estimées à partir de plusieurs modèles météo (Open-Meteo : AROME, ARPEGE, ICON-EU, ECMWF, GFS).
   Principe : profil vertical (T, humidité, altitude par niveau de pression) → couches saturées → base / sommet / quantité /
   composition (eau, surfondue, glace) / givrage, puis consensus entre modèles. Estimation indicative, à confronter aux METAR/TAF. */
(function () {
  const FT = 3.28084;
  const MODELES = [
    { id: 'arome',  nom: 'AROME',   api: 'meteofrance_arome_france',  niv: [1000, 950, 925, 900, 850, 800, 750, 700, 650, 600, 550, 500, 450, 400, 350, 300], poids: 1.5, heures: 46 },
    { id: 'arpege', nom: 'ARPEGE',  api: 'meteofrance_arpege_europe', niv: [1000, 950, 925, 900, 850, 800, 700, 600, 500, 400, 300], poids: 1.0, heures: 94 },
    { id: 'icon',   nom: 'ICON-EU', api: 'icon_eu',                   niv: [1000, 975, 950, 925, 900, 850, 800, 700, 600, 500, 400, 300], poids: 1.2, heures: 118 },
    { id: 'ecmwf',  nom: 'ECMWF',   api: 'ecmwf_ifs025',              niv: [1000, 925, 850, 700, 600, 500, 400, 300], poids: 1.2, heures: 238 },
    { id: 'gfs',    nom: 'GFS',     api: 'gfs_global',                niv: [1000, 975, 950, 925, 900, 850, 800, 700, 600, 500, 400, 300], poids: 0.8, heures: 238 }
  ];

  /* ---------- Téléchargement (une requête par modèle, avec repli si une variable n'existe pas) ---------- */
  const cache = new Map();
  async function telecharger(m, lat, lon) {
    const cle = m.id + lat.toFixed(2) + lon.toFixed(2), c = cache.get(cle);
    if (c && Date.now() - c.t < 30 * 60e3) return c.v;
    const niv = (v) => m.niv.map(p => v + '_' + p + 'hPa').join(',');
    const bases = niv('temperature') + ',' + niv('relative_humidity') + ',' + niv('geopotential_height');
    const essais = [
      bases + ',' + niv('cloud_cover') + ',temperature_2m,dew_point_2m,cloud_cover_low,cloud_cover_mid,cloud_cover_high,cape,freezing_level_height',
      bases + ',temperature_2m,dew_point_2m,cloud_cover_low,cloud_cover_mid,cloud_cover_high',
      bases + ',temperature_2m,dew_point_2m'
    ];
    let derniere;
    for (const vars of essais) {
      try {
        const r = await fetch('https://api.open-meteo.com/v1/forecast?latitude=' + lat.toFixed(3) + '&longitude=' + lon.toFixed(3) +
          '&hourly=' + vars + '&models=' + m.api + '&forecast_days=3&timezone=UTC');
        const j = await r.json();
        if (!r.ok || j.error || !j.hourly || !j.hourly.time) { derniere = new Error(j.reason || 'HTTP ' + r.status); continue; }
        const v = { h: j.hourly, elev: j.elevation };
        cache.set(cle, { t: Date.now(), v }); return v;
      } catch (e) { derniere = e; }
    }
    throw derniere || new Error('indisponible');
  }

  /* ---------- Physique ---------- */
  const magnus = (t, td) => { const e = x => Math.exp(17.62 * x / (243.12 + x)); return Math.max(1, Math.min(100, 100 * e(td) / e(t))); };
  const lerp = (a, b, f) => a + (b - a) * f;
  // fraction nuageuse d'un niveau : relation humidité → couverture (type Sundqvist), seuil plus bas en altitude (sursaturation par rapport à la glace)
  function fraction(rh, z, cc) {
    const r = rh / 100, rc = z < 2000 ? 0.85 : z < 5500 ? 0.80 : 0.75;
    const c = r >= rc ? 1 - Math.sqrt(Math.max(0, (1 - Math.min(r, 1)) / (1 - rc))) : 0;
    return cc != null ? (c + cc / 100) / 2 : c;
  }

  /* Profil du modèle à l'heure choisie → liste de points {z (m sol), T, c} triés par altitude */
  function profil(h, i, elev) {
    const pts = [];
    const num = k => (h[k] && h[k][i] != null && !isNaN(h[k][i])) ? +h[k][i] : null;
    const t2 = num('temperature_2m'), td2 = num('dew_point_2m');
    let rhSol = null;
    if (t2 != null && td2 != null) { rhSol = magnus(t2, td2); pts.push({ z: 2, T: t2, rh: rhSol, c: fraction(rhSol, 2, null) }); }
    for (const k of Object.keys(h)) {
      const m = k.match(/^geopotential_height_(\d+)hPa$/); if (!m) continue;
      const p = m[1], Z = num(k), T = num('temperature_' + p + 'hPa'), RH = num('relative_humidity_' + p + 'hPa'), CC = num('cloud_cover_' + p + 'hPa');
      if (Z == null || T == null || RH == null) continue;
      const z = Z - elev; if (z < 40) continue;                              // niveau sous le sol
      pts.push({ z, T, rh: RH, c: fraction(RH, z, CC) });
    }
    pts.sort((a, b) => a.z - b.z);
    let z0 = null;
    for (let j = 1; j < pts.length; j++) if (pts[j - 1].T > 0 && pts[j].T <= 0) { z0 = lerp(pts[j - 1].z, pts[j].z, pts[j - 1].T / (pts[j - 1].T - pts[j].T)); break; }
    if (z0 == null && pts.length && pts[0].T <= 0) z0 = 0;
    return { pts, z0, t2, td2, rhSol, low: num('cloud_cover_low'), mid: num('cloud_cover_mid'), high: num('cloud_cover_high'), cape: num('cape'), frz: num('freezing_level_height') };
  }

  const oktas = c => c >= 0.875 ? 'OVC' : c >= 0.5625 ? 'BKN' : c >= 0.3125 ? 'SCT' : 'FEW';

  /* Couches d'un profil */
  function couches(pr, elevModele) {
    const P = pr.pts; if (P.length < 2) return [];
    const SEUIL = 0.2, PAS = 50, ZMAX = 13000;
    const at = (z, k) => { if (z <= P[0].z) return P[0][k]; for (let j = 1; j < P.length; j++) if (z <= P[j].z) return lerp(P[j - 1][k], P[j][k], (z - P[j - 1].z) / (P[j].z - P[j - 1].z)); return P[P.length - 1][k]; };
    const cells = [];
    for (let z = 0; z <= Math.min(ZMAX, P[P.length - 1].z); z += PAS) cells.push({ z, c: at(z, 'c'), T: at(z, 'T') });
    let L = [], cur = null;
    for (const x of cells) {
      if (x.c >= SEUIL) { if (!cur) cur = { b: x.z, t: x.z + PAS, cmax: x.c, cells: [] }; cur.t = x.z + PAS; cur.cmax = Math.max(cur.cmax, x.c); cur.cells.push(x); }
      else if (cur) { L.push(cur); cur = null; }
    }
    if (cur) L.push(cur);
    // fusion des trous de moins de 150 m
    const M = [];
    for (const l of L) { const p = M[M.length - 1]; if (p && l.b - p.t < 150) { p.t = l.t; p.cmax = Math.max(p.cmax, l.cmax); p.cells = p.cells.concat(l.cells); } else M.push(l); }
    const T = z => at(z, 'T');
    let res = M.map(l => ({ b: l.b, t: Math.max(l.t, l.b + 100), c: Math.min(1, l.cmax), Tb: T(l.b), Tt: T(Math.max(l.t, l.b + 100)), Tm: T((l.b + l.t) / 2), supp: false }));

    // couche basse que les niveaux de pression ne résolvent pas : brouillard / stratus d'après T − Td au sol, ou nébulosité basse du modèle
    if (pr.t2 != null && pr.td2 != null) {
      const ecart = Math.max(0, pr.t2 - pr.td2), lcl = 125 * ecart, plusBas = res.length ? res[0].b : 1e9;
      if (pr.rhSol >= 93 && plusBas > lcl + 150) res.unshift({ b: Math.max(0, lcl), t: Math.min(plusBas, Math.max(lcl, 0) + 250), c: 0.9, Tb: pr.t2, Tt: pr.t2 - 1.5, Tm: pr.t2 - 0.7, supp: true });
      else if (pr.low != null && pr.low >= 50 && ecart <= 9 && !res.some(l => l.b < 2000)) res.unshift({ b: Math.max(lcl, 100), t: Math.max(lcl, 100) + 400, c: Math.min(1, pr.low / 100), Tb: pr.t2 - 0.0065 * lcl, Tt: pr.t2 - 0.0065 * (lcl + 400), Tm: pr.t2 - 0.0065 * (lcl + 200), supp: true });
    }
    res.sort((a, b) => a.b - b.b);

    return res.map(l => {
      const ep = l.t - l.b;
      // composition selon la température
      let phase = 'eau';
      if (l.Tt >= 0) phase = 'eau';
      else if (l.Tm <= -38 || l.Tb <= -38) phase = 'glace';
      else if (l.Tm <= -15) phase = 'mixte';
      else if (l.Tb > 0 && l.Tt <= 0) phase = 'eau';                        // 0 °C dans la couche : base en eau, haut surfondu
      else phase = 'surfondue';
      // givrage : partie de la couche entre 0 et −20 °C
      const dansPlage = (l.Tt <= 0 && l.Tb >= -20) || (l.Tb <= 0 && l.Tt >= -20 && l.Tb > -40) || (l.Tm <= 0 && l.Tm >= -20);
      let givrage = 0;
      if (dansPlage && l.c >= 0.3125) givrage = (ep >= 600 && l.Tm <= -3 && l.Tm >= -12 && l.c >= 0.5625) ? 2 : 1;
      if (l.Tm > 0 && l.Tb > 0) givrage = 0;
      // type probable
      const bas = l.b, cape = pr.cape || 0;
      let type;
      if (cape >= 500 && ep >= 3500) type = 'Cumulonimbus';
      else if (cape >= 150 && ep >= 1500 && bas < 3000) type = 'Cumulus congestus';
      else if (bas < 2000) type = ep >= 1800 ? 'Nimbostratus / stratus épais' : (bas < 150 && ep < 600 ? 'Brouillard / stratus' : (cape >= 100 && ep > 600 ? 'Cumulus / stratocumulus' : 'Stratus / stratocumulus'));
      else if (bas < 6000) type = ep >= 2500 ? 'Nimbostratus' : 'Altocumulus / altostratus';
      else type = phase === 'glace' ? 'Cirrus / cirrostratus' : 'Cirrocumulus / altocumulus';
      return { base: Math.round(l.b * FT / 100) * 100, top: Math.round(l.t * FT / 100) * 100, c: l.c, code: oktas(l.c), phase, givrage, type, Tm: l.Tm, supp: l.supp };
    });
  }

  /* ---------- Consensus entre modèles ---------- */
  function consensus(parModele) {
    const ok = parModele.filter(x => x.couches), W = ok.reduce((s, x) => s + x.poids, 0) || 1;
    const items = [];
    ok.forEach(x => x.couches.forEach(l => items.push({ ...l, modele: x.id, poids: x.poids, force: !!x.force })));
    items.sort((a, b) => a.base - b.base);
    const groupes = [];
    for (const it of items) {
      const g = groupes.find(g => it.base <= g.top + Math.max(300, 0.12 * g.top) && it.top >= g.base - Math.max(300, 0.12 * g.base));
      if (g) { g.items.push(it); g.base = Math.min(g.base, it.base); g.top = Math.max(g.top, it.top); } else groupes.push({ base: it.base, top: it.top, items: [it] });
    }
    const med = (xs) => { xs = xs.filter(x => x.v != null); if (!xs.length) return 0; const s = xs.slice().sort((a, b) => a.v - b.v), tot = s.reduce((q, x) => q + x.w, 0); let a = 0; for (const x of s) { a += x.w; if (a >= tot / 2) return x.v; } return s[0].v; };
    const vote = (xs) => { xs = xs.filter(x => x.v != null); if (!xs.length) return null; const m = {}; xs.forEach(x => m[x.v] = (m[x.v] || 0) + x.w); return Object.entries(m).sort((a, b) => b[1] - a[1])[0][0]; };
    const out = groupes.map(g => {
      const its = g.items, ms = [...new Set(its.map(i => i.modele))], pw = ms.reduce((s, id) => s + (ok.find(o => o.id === id).poids), 0);
      // TAF et METAR ne parlent que des basses couches : au-dessus de leur portée ils ne comptent ni pour ni contre
      const Wg = ok.filter(o => !o.portee || g.base < o.portee || ms.includes(o.id)).reduce((s, o) => s + o.poids, 0) || 1;
      const cm = its.reduce((s, i) => s + i.c * i.poids, 0) / its.reduce((s, i) => s + i.poids, 0);
      return {
        base: med(its.map(i => ({ v: i.base, w: i.poids }))), top: med(its.map(i => ({ v: i.top, w: i.poids }))),
        baseMin: Math.min(...its.map(i => i.base)), baseMax: Math.max(...its.map(i => i.base)),
        c: cm, code: oktas(cm), phase: vote(its.map(i => ({ v: i.phase, w: i.poids }))), type: vote(its.map(i => ({ v: i.type, w: i.poids }))),
        givrage: Math.round(med(its.map(i => ({ v: i.givrage, w: i.poids })))), accord: ms.length, sur: ok.length, part: Math.min(1, pw / Wg),
        prob: its.some(i => i.force) || pw / Wg >= 0.5 ? 'probable' : 'possible', force: its.some(i => i.force), modeles: ms
      };
    }).map(g => {
      if (!g.phase) g.phase = g.base < 7000 ? 'eau' : 'glace';
      if (!g.type) g.type = g.base < 2000 ? (g.c >= .6 ? 'Stratus / stratocumulus' : 'Cumulus / stratocumulus') : g.base < 6000 ? 'Altocumulus / altostratus' : 'Cirrus / cirrostratus';
      return g;
    }).filter(g => g.force || g.part >= 0.25);
    return out.sort((a, b) => a.base - b.base);
  }

  /* ---------- Estimation complète pour un point et une heure ---------- */
  /* TAF / METAR → pseudo-modèle : mêmes couches que les modèles, avec un poids et une portée (basses couches) */
  const COUV = { FEW: .19, SCT: .44, BKN: .69, OVC: 1, VV: 1 }, EPAIS = { FEW: 400, SCT: 600, BKN: 900, OVC: 1300, VV: 1300 };
  function sourceExterne(id, nom, nuages, poids) {
    const lay = (nuages || []).map(x => ({ base: x.h, top: x.h + EPAIS[x.c], c: COUV[x.c], code: x.c === 'VV' ? 'OVC' : x.c }));
    return { id, nom, ext: true, poids, force: poids >= 4, portee: 5000, couches: lay };
  }
  async function estimer(lat, lon, quand, ext) {
    const cible = new Date(Math.round(+quand / 3600e3) * 3600e3), enh = (cible - Date.now()) / 3600e3;
    const rep = await Promise.all(MODELES.map(async m => {
      if (enh > m.heures) return { ...m, erreur: 'hors portée' };
      try {
        const d = await telecharger(m, lat, lon);
        const i = d.h.time.findIndex(t => Math.abs(new Date(t + 'Z') - cible) < 1800e3);
        if (i < 0) return { ...m, erreur: 'heure non couverte' };
        const pr = profil(d.h, i, d.elev);
        if (pr.pts.length < 3) return { ...m, erreur: 'pas de profil vertical' };
        return { ...m, couches: couches(pr, d.elev), frz: pr.z0 != null ? pr.z0 * FT : (pr.frz != null ? Math.max(0, (pr.frz - d.elev) * FT) : null), low: pr.low, mid: pr.mid, high: pr.high, cape: pr.cape, pts: pr.pts.length };
      } catch (e) { return { ...m, erreur: 'indisponible' }; }
    }));
    const extras = (ext ? ext(cible) : []).filter(x => x && x.poids > 0).map(x => sourceExterne(x.id, x.nom, x.nuages, x.poids));
    const cons = consensus(rep.concat(extras));
    const consMod = consensus(rep);
    const frz = rep.filter(x => x.frz != null).map(x => x.frz).sort((a, b) => a - b);
    return { cible, modeles: rep.concat(extras), couches: cons, couchesModeles: consMod, zeroC: frz.length ? Math.round(frz[Math.floor(frz.length / 2)] / 100) * 100 : null };
  }

  /* ---------- Affichage : coupe verticale illustrée + indice de fiabilité ---------- */
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const ft = n => (Math.round(n / 100) * 100).toLocaleString('fr-FR').replace(/[  ]/g, ' ');
  const CL = { eau: 'cw', surfondue: 'cs', mixte: 'cm', glace: 'ci' };

  /* Nuages dessinés : formes arrondies, dégradé gris-blanc (ombre en dessous), contour selon la composition */
  /* Nuages dessinés : silhouette faite de bourgeons posés sur une base plate, ombre douce dessous */
  const alea = g => () => (g = (g * 16807) % 2147483647) / 2147483647;
  function masse(x0, yb, w, h, nb, seed, aplat) {
    const R = alea(Math.floor(Math.abs(seed)) % 2147483646 + 1), pas = w / nb;
    let sh = `<rect x="${x0.toFixed(1)}" y="${(yb - h * .3).toFixed(1)}" width="${w.toFixed(1)}" height="${(h * .3).toFixed(1)}" rx="${(h * .15).toFixed(1)}"/>`;
    for (let i = 0; i < nb; i++) {
      const t = (i + .5) / nb, dome = Math.pow(Math.sin(Math.PI * t), aplat ? .35 : .8), ht = h * (.3 + .7 * dome * (.78 + .44 * R())), r = Math.max(ht / 2, pas * .62);
      sh += `<circle cx="${(x0 + w * t + (R() - .5) * pas * .3).toFixed(1)}" cy="${(yb - Math.min(r, ht / 2 + h * .04)).toFixed(1)}" r="${Math.min(r, Math.max(ht / 2, pas * .62)).toFixed(1)}"/>`;
    }
    return sh;
  }
  const ombre = (cx, yb, w, h) => `<ellipse class="ba" cx="${cx.toFixed(1)}" cy="${(yb - h * .08).toFixed(1)}" rx="${(w * .46).toFixed(1)}" ry="${(h * .16).toFixed(1)}" filter="url(#cpb)"/>`;
  const groupe = (sh, dk) => `<g class="ou${dk ? ' dk' : ''}">${sh}</g><g class="in${dk ? ' dk' : ''}">${sh}</g>`;
  function nuage(fam, cx, yb, yt, w, code) {
    const hpx = Math.max(10, yb - yt), x = cx - w / 2;
    // même nuage = même dessin, où qu'il soit : la forme ne dépend que du type et de la couverture
    const seed = 1000 + 37 * ['cumulus', 'sc', 'alto', 'stratus', 'ns', 'cb', 'cirrus'].indexOf(fam) + 11 * ['FEW', 'SCT', 'BKN', 'OVC'].indexOf(code);
    if (fam === 'cirrus') {
      const y = yb - 6;
      return `<g class="ck"><path d="M${x} ${y + 4} q${w * .22} -9 ${w * .5} -3 t${w * .5} -4"/><path d="M${x + 4} ${y + 10} q${w * .22} -8 ${w * .46} -3 t${w * .4} -3"/><path d="M${x + w * .2} ${y - 2} q${w * .2} -6 ${w * .4} -2"/></g>`;
    }
    if (fam === 'cb') {
      const H = Math.min(Math.max(hpx, 70), 120), r0 = w * .21, R = alea(seed % 2147483646 + 1);
      let tour = `<rect x="${(cx - w * .36).toFixed(1)}" y="${(yb - H * .2).toFixed(1)}" width="${(w * .72).toFixed(1)}" height="${(H * .2).toFixed(1)}" rx="${(r0 * .5).toFixed(1)}"/>`;
      for (let i = 0; i < 11; i++) { const f = i / 10, r = r0 * (1.1 - .25 * f) * (.9 + .2 * R()); tour += `<circle cx="${(cx + (R() - .5) * w * .1 + Math.sin(f * 3) * w * .04).toFixed(1)}" cy="${(yb - H * (.12 + .7 * f)).toFixed(1)}" r="${r.toFixed(1)}"/>`; }
      // enclume : couche plate qui s'étale loin de chaque côté du sommet
      const ay = yb - H * .9, enc = `<ellipse cx="${(cx + w * .06).toFixed(1)}" cy="${ay.toFixed(1)}" rx="${(w * .68).toFixed(1)}" ry="${Math.max(3.5, H * .045).toFixed(1)}"/><ellipse cx="${(cx - w * .02).toFixed(1)}" cy="${(ay + H * .06).toFixed(1)}" rx="${(w * .5).toFixed(1)}" ry="${Math.max(3, H * .04).toFixed(1)}"/><ellipse cx="${(cx + w * .1).toFixed(1)}" cy="${(ay - H * .045).toFixed(1)}" rx="${(w * .36).toFixed(1)}" ry="${Math.max(3, H * .04).toFixed(1)}"/>`;
      return groupe(tour, true) + groupe(enc, false) + ombre(cx, yb, w, H * .3);
    }
    // couverture : FEW = un seul petit nuage, SCT = deux nuages bien séparés, BKN = presque continu avec des trouées, OVC = couche continue d'un bord à l'autre
    const segs = code === 'FEW' ? [[.38, .24]] : code === 'SCT' ? [[0, .32], [.66, .32]] : code === 'BKN' ? [[-.04, .46], [.5, .28], [.86, .2]] : [[-.1, 1.2]];
    const ech = { FEW: .6, SCT: .9, BKN: 1.05, OVC: 1.3 }[code] || 1;
    const hh = 24;
    const P = { ns: [20, 8, true, true], stratus: [11, 9, true, false], alto: [10, 6, true, false], sc: [15, 6, true, false] }[fam] || [hh, 6, false, false];
    let g = '';
    const rangee = (dy, k, aire) => segs.forEach(([a0, b0], i) => {
      const sw = w * b0 * (aire || 1), sx = x + w * a0 + (w * b0 - sw) / 2, h = P[0] * ech * (aire ? .75 : 1);
      g += groupe(masse(sx, yb - dy - (fam === 'cumulus' && i % 2 ? 2 : 0), sw, h, Math.max(3, Math.round(P[1] * b0)), seed + i * 7 + k, P[2]), P[3]) + (aire ? '' : ombre(sx + sw / 2, yb - dy, sw, h));
    });
    if (fam === 'sc' && (code === 'BKN' || code === 'OVC')) rangee(10, 5, .85);     // deuxième rangée au-dessus
    if (code === 'OVC' && fam !== 'sc') rangee(P[0] * .45, 9, .92);                 // couche épaisse : deuxième rang qui comble les creux
    rangee(0, 0);
    return g;
  }
  const familleDe = t => /Cumulonimbus/.test(t) ? 'cb' : /Nimbostratus/.test(t) ? 'ns' : /Cirr/.test(t) ? 'cirrus' : /Alto/.test(t) ? 'alto' : /strato?cum|Cumulus \/ strato/i.test(t) ? 'sc' : /^(Brouillard|Stratus)/.test(t) && !/cumulus/i.test(t) ? 'stratus' : 'cumulus';

  /* Symboles météo à la manière des cartes TEMSI (tracés simples) */
  const SYM = {
    fg: '<path d="M2 3.5h10M2 7h10M2 10.5h10"/>',                                    // brouillard étendu
    pl: '<path d="M2.5 11.5L5 2.5M6 11.5L8.5 2.5M9.5 11.5L12 2.5"/>',                // pluie ///
    av: '<path d="M2 2.5h10L7 12.5z"/>',                                              // averses ▽
    or: '<path d="M3 1.5V13M3 1.5H11.2M11.2 1.5L4.2 7.4M4.2 7.4L10.6 12.6M8.5 12.7L11 13.2L10.3 10.7"/>',   // orages
    gi: '<path d="M1.5 2Q7 9.5 12.5 2M5.5 5.4V13M8.5 5.4V13"/>',                      // givrage modéré : arc + 2 traits
    gf: '<path d="M1.5 2Q7 9.5 12.5 2M4.5 4.9V13M7 5.7V13M9.5 4.9V13"/>'                // givrage fort : arc + 3 traits
  };
  const NOMSYM = { fg: 'Brouillard', pl: 'Pluie', av: 'Averses', or: 'Orages', gi: 'Givrage modéré', gf: 'Givrage fort' };
  const symG = (k, cx, cy, sz) => `<g class="sy" transform="translate(${(cx - sz / 2).toFixed(1)} ${(cy - sz / 2).toFixed(1)}) scale(${(sz / 14).toFixed(3)})">${SYM[k]}</g>`;
  const symH = k => `<svg class="sy" viewBox="0 0 14 14" width="15" height="15" aria-label="${NOMSYM[k]}">${SYM[k]}</svg>`;
  const estBrouillard = c => c.base < 150 && c.top < 1500 && (c.code === 'BKN' || c.code === 'OVC' || /Brouillard/.test(c.type));
  const phenomenes = r => {
    const o = new Set();
    r.couches.forEach(c => {
      if (estBrouillard(c)) o.add('fg');
      else if (/Cumulonimbus/.test(c.type)) { o.add('or'); o.add('av'); }
      else if (/congestus/.test(c.type)) o.add('av');
      else if (/Nimbostratus/.test(c.type) && c.c >= .6) o.add('pl');
      if (c.givrage) o.add(c.givrage >= 2 ? 'gf' : 'gi');
    });
    return ['fg', 'pl', 'av', 'or', 'gi', 'gf'].filter(k => o.has(k));
  };
  const hautDessin = (fam, yb, yt) => fam === 'cb' ? yb - Math.min(Math.max(10, yb - yt), 110) - 6 : fam === 'ns' ? yb - 26 : fam === 'stratus' || fam === 'alto' || fam === 'cirrus' ? yb - 17 : yb - Math.min(30, Math.max(14, (yb - yt) * .65)) * 1.2;

  // indice de fiabilité global (0 à 1) : accord entre modèles, nombre de modèles, cohérence avec l'observation
  function fiabilite(res, obs, plaf) {
    const ok = res.modeles.filter(m => m.couches && !m.ext);
    if (!ok.length) return null;
    const C = res.couches;
    let sc;
    if (C.length) { const tot = C.reduce((s, c) => s + c.c, 0) || 1; sc = C.reduce((s, c) => s + c.part * c.c, 0) / tot; }
    else sc = ok.filter(m => !m.couches.length).length / ok.length;
    if (ok.length < 3) sc -= 0.15;
    let cmp = null;
    if (obs && obs.length) {
      const pl = a => { const b = a.filter(x => x.c === 'BKN' || x.c === 'OVC' || x.c === 'VV').map(x => x.h); return b.length ? Math.min(...b) : null; };
      const po = pl(obs), pm = plaf ? plaf.base : null;
      if (po == null && pm == null) cmp = 'ok';
      else if (po != null && pm != null && Math.abs(po - pm) <= Math.max(700, 0.3 * po)) cmp = 'ok';
      else cmp = 'ecart';
      sc += cmp === 'ok' ? 0.05 : -0.2;
    }
    sc = Math.max(0, Math.min(1, sc));
    return { sc, niveau: sc >= 0.72 ? 3 : sc >= 0.5 ? 2 : 1, mot: sc >= 0.72 ? 'Bonne' : sc >= 0.5 ? 'Moyenne' : 'Faible', cmp, n: ok.length, N: res.modeles.filter(m => !m.ext).length };
  }

  /* Plusieurs heures d'un coup : les téléchargements sont partagés (une requête par modèle) */
  async function estimerSerie(lat, lon, quand, n, pas, ext) {
    const t0 = Math.round(+quand / 3600e3) * 3600e3;
    return Promise.all(Array.from({ length: n || 5 }, (_, k) => estimer(lat, lon, new Date(t0 + k * (pas || 3) * 3600e3), ext)));
  }

  function dessiner(serie, obs) {
    const bons = serie.filter(r => r.modeles.some(m => m.couches && !m.ext));
    if (!bons.length) return '<p class="couches-vide">Les modèles météo n’ont pas répondu (réseau ou limite de requêtes).</p><button type="button" class="cp-retry">Réessayer</button>';
    const N = serie.length, r0 = serie[0];
    const plafDe = r => (r.couches.find(c => (c.code === 'BKN' || c.code === 'OVC') && c.prob === 'probable') || r.couches.find(c => c.code === 'BKN' || c.code === 'OVC')) || null;
    const F = fiabilite(r0, obs, plafDe({ couches: r0.couchesModeles || r0.couches })) || fiabilite(bons[0], null, null);

    const tops = [];
    serie.forEach(r => r.couches.forEach(c => tops.push(Math.min(c.top, c.base + 4000))));   // un cumulonimbus de 30 000 ft n'écrase pas l'échelle
    (obs || []).forEach(o => tops.push(o.h));
    const ZM = Math.min(40000, Math.max(8000, Math.ceil((Math.max(0, ...tops) + 1500) / 2000) * 2000));
    const W = 360, H = 300, X0 = 46, RW = W - X0 - 8, CW = RW / N, Y0 = 8, Y1 = H - 26, y = f => Y1 - (Y1 - Y0) * Math.min(1, Math.max(0, f) / ZM);
    let s = `<svg class="cp-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="Coupe verticale des nuages estimés">
<defs><filter id="cpb" x="-20%" y="-50%" width="140%" height="200%"><feGaussianBlur stdDeviation="2"/></filter><linearGradient id="cpg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" style="stop-color:var(--ciel1)"/><stop offset="1" style="stop-color:var(--ciel2)"/></linearGradient>
<linearGradient id="cpn" x1="0" y1="0" x2="0" y2="1"><stop offset="0" style="stop-color:var(--n1)"/><stop offset="1" style="stop-color:var(--n2)"/></linearGradient>
<linearGradient id="cps" x1="0" y1="0" x2="0" y2="1"><stop offset="0" style="stop-color:var(--s1)"/><stop offset="1" style="stop-color:var(--s2)"/></linearGradient></defs>
<rect x="${X0}" y="${Y0}" width="${RW}" height="${Y1 - Y0}" rx="12" class="cp-ciel"/>`;
    const pas = ZM <= 12000 ? 2000 : ZM <= 20000 ? 5000 : 10000;
    for (let f = pas; f <= ZM; f += pas) s += `<line x1="${X0}" x2="${X0 + RW}" y1="${y(f)}" y2="${y(f)}" class="cp-g"/><text x="${X0 - 6}" y="${y(f) + 3.5}" class="cp-t" text-anchor="end">${ft(f)}</text>`;
    s += `<text x="${X0 - 6}" y="${Y1 + 3.5}" class="cp-t" text-anchor="end">Sol</text>`;
    for (let k = 1; k < N; k++) s += `<line x1="${X0 + k * CW}" x2="${X0 + k * CW}" y1="${Y0 + 6}" y2="${Y1}" class="cp-v"/>`;
    // ligne du 0 °C
    const z = serie.map((r, k) => r.zeroC != null ? [X0 + (k + .5) * CW, y(r.zeroC), r.zeroC] : null).filter(Boolean);
    if (z.length) { s += `<polyline class="cp-0" points="${z.map(p => p[0].toFixed(1) + ',' + p[1].toFixed(1)).join(' ')}"/><text x="${X0 + 6}" y="${Math.max(Y0 + 10, z[0][1] - 5)}" class="cp-z">0 °C</text>`; }
    // nuages, colonne par colonne
    serie.forEach((r, k) => {
      const cx = X0 + (k + .5) * CW, wc = CW * .78; let labY = -1e9;
      const ok = r.modeles.some(m => m.couches && !m.ext);
      if (!ok) { s += `<text x="${cx}" y="${(Y0 + Y1) / 2}" class="cp-vide" text-anchor="middle">–</text>`; return; }
      const labs = [];
      r.couches.slice().sort((a, b) => a.base - b.base).forEach((c, i) => {
        const fam = familleDe(c.type), cls = CL[c.phase] + (c.prob === 'probable' ? '' : ' pp'), fog = estBrouillard(c), yb = y(Math.max(c.base, 0)) - (c.base < 150 ? 4 : 0), yt = y(c.top);
        let haut;
        if (fog) { s += `<g class="cp-n cp-fog" style="animation-delay:${k * 90}ms"><path d="M${cx - wc / 2} ${Y1 - 5}h${wc}M${cx - wc / 2 + 6} ${Y1 - 11}h${wc - 12}M${cx - wc / 2 + 2} ${Y1 - 17}h${wc - 4}"/></g>`; haut = Y1 - 19; }
        else { s += `<g class="cp-n ${cls}" style="animation-delay:${k * 90 + i * 60}ms">${nuage(fam, cx, yb, yt, wc, c.code)}</g>`; haut = hautDessin(fam, yb, yt); }
        const sy = fog ? ['fg'] : phenomenes({ couches: [c] });
        sy.forEach((q, j) => { s += symG(q, cx + (j - (sy.length - 1) / 2) * 15, haut - 8, 13); });
        const txt = fog ? '' : c.code + (c.base < 100 ? ' <100' : ' ' + ft(c.base).replace(' ', ''));
        if (!fog) labs.push({ ly: Math.min(yb + 10, Y1 - 3), yb, haut, txt, fog });
      });
      // étiquettes : une par couche, décalées pour ne pas se chevaucher (de bas en haut)
      let prev = 1e9;
      labs.sort((a, b) => b.yb - a.yb).forEach(l => {
        let ly = l.fog ? Y1 - 22 : l.ly > Y1 - 4 ? l.haut - 18 : l.ly;
        if (ly > prev - 12) ly = prev - 12;
        if (ly < Y0 + 9) return;
        prev = ly; s += `<text x="${cx}" y="${ly.toFixed(1)}" class="cp-lb" text-anchor="middle">${l.txt}</text>`;
      });
    });
    // sol et heures
    s += `<rect x="${X0}" y="${Y1}" width="${RW}" height="4" class="cp-sol"/>`;
    serie.forEach((r, k) => { const cx = X0 + (k + .5) * CW; s += `<text x="${cx}" y="${H - 6}" class="cp-h${k === 0 ? ' d0' : ''}" text-anchor="middle">${r.cible.toISOString().slice(11, 13)}h</text>`; });
    s += `<path d="M${X0 + CW / 2 - 4} ${Y1 + 9} h8 l-4 -5 z" class="cp-dep"/>`;
    (obs || []).forEach(o => { if (o.h <= ZM && (o.c === 'BKN' || o.c === 'OVC' || o.c === 'VV')) s += `<path d="M${X0 - 1} ${y(o.h) - 5} l8 5 l-8 5 z" class="cp-obs"/>`; });
    s += '</svg>';

    const dots = n => '<span class="fb-d">' + [1, 2, 3].map(i => `<i class="${i <= n ? 'on' : ''}"></i>`).join('') + '</span>';
    const jour = r0.cible.toISOString().slice(8, 10) + '/' + r0.cible.toISOString().slice(5, 7);
    const bandeau = `<div class="cp-tete"><div><b>Coupe verticale</b><span>${jour} · UTC</span></div>
      <div class="cp-fiab f${F.niveau}">${dots(F.niveau)}<span>Fiabilité <b>${F.mot}</b></span></div></div>`;
    const lw = (X0 / W * 100).toFixed(2) + '%';
    const ligne = (nom, f) => `<div class="cp-r"><span style="width:${lw}">${nom}</span>${serie.map(r => `<b style="width:${(CW / W * 100).toFixed(2)}%">${f(r)}</b>`).join('')}</div>`;
    const tab = `<div class="cp-tab">${ligne('Plafond', r => { const p = plafDe(r); return !p ? '—' : p.base < 150 ? (estBrouillard(p) ? symH('fg') : '< 100 ft') : ft(p.base) + ' ft'; })}${ligne('0 °C', r => r.zeroC != null ? ft(r.zeroC) + ' ft' : '—')}${ligne('Temps', r => { const q = phenomenes(r); return q.length ? q.map(symH).join('') : '—'; })}</div>`;
    const presents = ['fg', 'pl', 'av', 'or', 'gi', 'gf'].filter(q => serie.some(r => phenomenes(r).includes(q)));
    const leg = presents.length ? `<p class="cp-leg">${presents.map(q => symH(q) + ' ' + NOMSYM[q]).join('<span class="sp"></span>')}</p>` : '';
    const srcExt = [...new Set(serie.flatMap(r => r.modeles.filter(m => m.ext).map(m => m.nom)))].join(' + ');
    const raison = F.cmp === 'ok' ? ' · cohérent avec le TAF/METAR' : F.cmp === 'ecart' ? ' · écart avec le TAF/METAR' : '';
    const sous = `<p class="cp-sous">${F.n} modèle${F.n > 1 ? 's' : ''} sur ${F.N}${srcExt ? ' + ' + srcExt : ''}${raison} · altitudes en pieds au-dessus du sol · indicatif, ne remplace pas METAR et TAF</p>`;
    return `<div class="couches-res">${bandeau}${s}${tab}${leg}${sous}</div>`;
  }

  window.Couches = { estimer, estimerSerie, dessiner, MODELES, _t: { profil, couches, consensus, fraction } };
})();
