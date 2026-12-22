/* Horaires écrits dans le texte d'un NOTAM (RFFS, ATS, AFIS, avitaillement…) : quelle ligne s'applique à l'heure du vol ?
   NotamHoraires.analyser(item, { deco: Date, atterr: Date|null }) → null si le NOTAM n'a pas d'horaires, sinon
     { ok, spans: [[début, fin]…] à mettre en gras dans item.text, lignes: [phrases], niveau: 'ok' | 'non' | 'verif' }
   Prudence : dès qu'une date ou une heure utile n'est pas comprise, ok = false, rien en gras, et l'appli le dit. */
const NotamHoraires = (() => {
  'use strict';
  const JOURS = ['DIM', 'LUN', 'MAR', 'MER', 'JEU', 'VEN', 'SAM'];                      // même ordre que getUTCDay()
  const NOMS = ['dimanche', 'lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi'];
  const MOIS = { JAN: 0, FEV: 1, FEB: 1, MAR: 2, AVR: 3, APR: 3, MAI: 4, MAY: 4, JUIN: 5, JUN: 5, JUIL: 6, JUL: 6, AOU: 7, AUG: 7, SEP: 8, OCT: 9, NOV: 10, DEC: 11 };
  const RFFS_REQUIS = 2;
  /* sujets du code Q qui portent des horaires de service */
  const SERVICES = { FF: 'RFFS', AC: 'ATS / CTR', AT: 'ATS / TMA', ST: 'Contrôle', SF: 'AFIS', AZ: 'AFIS / RMZ', FU: 'Avitaillement', FA: 'Service', FI: 'Dégivrage', FZ: 'Douane / police', MA: 'Service piste (GRF)', MK: 'Parking', WB: 'Voltige' };

  /* même longueur que l'original, pour garder les positions */
  const plat = s => Array.from(String(s), c => { const n = c.normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase(); return n.length === c.length ? n : c; }).join('');
  const fin24 = n => n % 1440 === 0 ? '24:00' : hm(((n % 1440) + 1440) % 1440);
  const hm = n => String(Math.floor(n / 60)).padStart(2, '0') + ':' + String(n % 60).padStart(2, '0');
  const min = h => h.length === 2 ? +h * 60 : +h.slice(0, 2) * 60 + +h.slice(2);

  /* ---------- Découpage en mots ---------- */
  const M_MOIS = '(?:JANVIER|FEVRIER|MARS|AVRIL|JUILLET|AOUT|SEPTEMBRE|OCTOBRE|NOVEMBRE|DECEMBRE|JAN|FEV|FEB|AVR|APR|MAI|MAY|JUIN|JUN|JUIL|JUL|AOU|AUG|SEPT|SEP|OCT|NOV|DEC)';
  const M_JOUR = '(?:LUNDI|MARDI|MERCREDI|JEUDI|VENDREDI|SAMEDI|DIMANCHE|LUN|MAR|MER|JEU|VEN|SAM|DIM)';
  const HEURE = '(?:SS|SR)(?: ?(?:PLUS|MINUS) ?\\d+)?';
  const MOTIFS = [
    '(?<nl>\\n)', '(?<esp>[^\\S\\n]+)',
    '(?<plage>(?:\\d{4}|\\d{2}(?= ?- ?\\d{4})|' + HEURE + ') ?(?:-|A(?= )) ?(?:\\d{4}|' + HEURE + ')(?![\\d]))',
    '(?<h24>\\bH24\\b)',
    '(?<periode>\\bDU \\d{2} ' + M_MOIS + '(?: \\d{4})? AU \\d{2} ' + M_MOIS + '(?: \\d{4})?)',
    '(?<jm>\\d{2}/\\d{2}(?![\\d/]))',
    '(?<niv>\\b(?:NIVEAUX?|RFFS) ?\\d+(?:(?: |, ?| ET | OU )\\d(?![\\d.]))*(?! ?(?:HR|MIN)))',
    '(?<mois>' + M_MOIS + '(?![A-Z]))',
    '(?<jour>' + M_JOUR + '(?![A-Z]))',
    '(?<jf>\\bJF\\b)',
    '(?<sauf>\\bSAUF\\b)',
    '(?<hors>\\b(?:EN )?DEHORS DE CES (?:HORAIRES|HEURES|HOR)\\b|\\bEN DEHORS DES HORAIRES\\b|\\bHORS HORAIRES INDIQUES\\b|\\bAUTRES HORAIRES\\b)',
    '(?<autres>\\bAUTRES JOURS\\b)',
    '(?<neg>\\bNON (?:ASSURE|DISPONIBLE|ACTIVE)E?S?\\b|\\bFERMEE?S?\\b|\\bINDISPONIBLES?\\b|\\bPAS DE SERVICE(?: ATS)?\\b)',
    '(?<dem>\\bSUR DEMANDE\\b|\\bSUR PPR\\b|\\bSUR PN\\b|\\bACTIVABLES? SUR DEMANDE\\b)',
    '(?<aa>A/A(?![A-Z/]))',
    '(?<num>\\d{2}(?= ?-? ?\\d{2}(?!\\d)|[^\\d.]|\\.(?!\\d)|$)(?![A-Z]*\\d)(?! ?(?:HR|MIN|M\\b|FT|NM)))',
    '(?<mot>[A-Z0-9\'(@][\\w\'/()@.+]*)', '(?<ponct>[^])'
  ];
  /* Sans « lookbehind » (absent de Safari avant 16.4) : les motifs interdits après un chiffre, une virgule ou une lettre sont retirés selon le caractère précédent */
  const JEUX = {};
  function motif(avant) {
    const ex = /[\d]/.test(avant) ? 'plage|jm|num' : avant === '/' ? 'plage|jm|num|aa' : /[.,]/.test(avant) ? 'plage|num' : /[A-Z]/.test(avant) ? 'mois|jour|aa' : '';
    return JEUX[ex] || (JEUX[ex] = new RegExp(MOTIFS.filter(m => !ex || !new RegExp('^\\(\\?<(?:' + ex + ')>').test(m)).join('|'), 'g'));
  }

  function mots(x) {
    const out = [];
    for (let i = 0; i < x.length;) {
      const re = motif(i ? x[i - 1] : ''); re.lastIndex = i;
      const m = re.exec(x); if (!m) break;
      i = m.index + m[0].length;
      const g = m.groups; let t = '';
      for (const k in g) if (g[k] != null) { t = k; break; }
      if (t !== 'esp') out.push({ t, v: m[0], a: m.index, b: m.index + m[0].length });
    }
    return out;
  }

  /* ---------- Jours et dates ---------- */
  const LIAISON = { ',': 1, '/': 1, '-': 1 };
  /* lit une suite de jours et de dates à partir du mot i ; null si ce n'en est pas une */
  function selecteur(T, i) {
    const s = { jours: new Set(), dates: [], jf: false, a: T[i].a, b: 0 };
    const nums = [];                                 // { d, m } ; m complété par le mois voisin
    let j = i, dernier = -1, plage = false, dernierJour = -1, moisAvant = null, premier = null, lien = '', telephone = false, jourSeul = null;
    const suite = n => { while (T[n] && T[n].t === 'nl') n++; return T[n]; };
    const finJourSeul = () => { if (jourSeul) { jourSeul.forEach(d => s.jours.add(d)); jourSeul = null; } };
    for (; j < T.length; j++) {
      const k = T[j], v = k.v;
      if (k.t === 'jour') {
        const d = JOURS.indexOf(v.slice(0, 3));
        if (plage && dernierJour >= 0) { jourSeul = jourSeul || []; for (let n = (dernierJour + 1) % 7, c = 0; c < 7; n = (n + 1) % 7, c++) { jourSeul.push(n); if (n === d) break; } }
        else { finJourSeul(); jourSeul = [d]; }
        dernierJour = d; plage = false; lien = '';
        premier = premier || 'jour';
      } else if (k.t === 'num') {
        const d = +v; if (d < 1 || d > 31) telephone = true;
        if (jourSeul && !lien && !plage && jourSeul.length === 1) jourSeul = null;           // « JEU 24 » : la date seule compte
        else finJourSeul();
        if (plage && nums.length && nums[nums.length - 1].i === dernier) { const p = nums[nums.length - 1]; for (let n = p.d + 1; n <= d; n++) nums.push({ d: n, m: moisAvant, i: j }); }
        else nums.push({ d, m: moisAvant, i: j });
        plage = false; lien = ''; premier = premier || 'num';
      } else if (k.t === 'mois') {
        const mo = MOIS[v.slice(0, 4)] != null ? MOIS[v.slice(0, 4)] : MOIS[v.slice(0, 3)];
        const orphelins = nums.filter(n => n.m == null);
        if (premier === 'mois' || !orphelins.length) { moisAvant = mo; premier = premier || 'mois'; }
        else orphelins.forEach(n => { n.m = mo; });                                          // « 24 31 DEC »
        plage = false; lien = '';
      } else if (k.t === 'jm') { finJourSeul(); nums.push({ d: +v.slice(0, 2), m: +v.slice(3) - 1, i: j }); plage = false; lien = ''; premier = premier || 'num'; }
      else if (k.t === 'jf') { finJourSeul(); s.jf = true; plage = false; lien = ''; }
      else if (k.t === 'ponct' && LIAISON[v]) { if (v === '-') plage = true; else lien = v; continue; }
      else if (k.t === 'mot' && /^(?:ET|LE|LES)$/.test(v)) { lien = lien || (v === 'ET' ? 'ET' : ''); continue; }
      else if (k.t === 'mot' && /^AU?$/.test(v) && dernierJour >= 0 && T[j + 1] && T[j + 1].t === 'jour') { plage = true; continue; }
      else if (k.t === 'nl' && dernier >= 0 && suite(j) && /^(?:num|mois|jm)$/.test(suite(j).t) && (lien || /mois|num/.test(T[dernier].t))) continue;   // liste de dates coupée par un retour à la ligne
      else break;
      dernier = j; s.b = k.b;
    }
    finJourSeul();
    if (dernier < 0 || telephone || !(s.jours.size || nums.length || s.jf)) return null;
    s.dates = nums.map(n => ({ d: n.d, m: n.m }));
    return { s, j: dernier + 1 };
  }

  /* ---------- Règles : sélecteur + plages + état ---------- */
  function lire(x) {
    /* précisions saisonnières : « (SUM : -1HR) », « (UTC HIV, ETE : -1HR) » */
    const ete = /(?:SUM|HOR ETE|ETE) ?:? ?- ?1 ?HR/.test(x);
    const y = x.replace(/\((?=[^)]*(?:SUM|ETE|HIV))[^)\n]*\)/g, r => ' '.repeat(r.length)).replace(/(^|[^A-Z])((?:SUM|HOR ETE) ?: ?- ?1 ?HR)/g, (r, av, q) => av + ' '.repeat(q.length));
    const T = mots(y);
    const premPlage = T.findIndex(k => k.t === 'plage'), premNiv = T.findIndex(k => k.t === 'niv');
    const prefixe = premNiv >= 0 && premNiv < premPlage;            // « NIVEAU 5 : LUN 0800-… » ou « LUN 0800-… NIVEAU 5 »
    const R = [], hors = [];
    let bloc = 0, niv = null, nivA = null, label = '', saison = null, cur = null, sel = null, exc = false, autres = null;
    const neuf = s => { cur = { bloc, label, saison, sel: s, exc, plages: [], niv: null, neg: false, dem: false, aa: false, note: '', doute: false, a: s ? s.a : null, b: s ? s.b : null, tete: nivA, nivBloc: niv }; R.push(cur); return cur; };
    const plein = () => cur && (cur.plages.length || cur.neg || cur.dem || cur.aa || cur.niv != null || cur.note);
    const etend = k => { if (cur.a == null) cur.a = k.a; cur.b = k.b; };
    const debutLigne = i => { let j = i - 1; while (j >= 0 && T[j].t === 'ponct' && /[-.\s]/.test(T[j].v)) j--; return j < 0 || T[j].t === 'nl'; };
    for (let i = 0; i < T.length; i++) {
      const k = T[i], dl = debutLigne(i);
      if (k.t === 'nl') continue;
      /* titre « XXX : » en début de ligne → nouveau bloc (AFIS, TWR, JET A1…) ; ETE / HIVER → saison */
      if (dl && k.t === 'mot') {
        const eol = y.indexOf('\n', k.a), L = y.slice(k.a, eol < 0 ? y.length : eol), m = /^([^:\n]*?)\s*:/.exec(L);
        const sa = /^(ETE|HIVER|HIV)\s*:/.exec(L);
        if (sa) { saison = sa[1] === 'ETE' ? 'ete' : 'hiver'; sel = null; cur = null; exc = false; i++; continue; }
        if (m && !new RegExp('\\d{4} ?-|\\bSAUF\\b|DEHORS|NIVEAU ?\\d|RFFS ?\\d|HORAIRES INDIQUES|(?:^|[ ,])' + M_JOUR + '(?![A-Z])|AUTRES (?:JOURS|HORAIRES)|NON ASSURE').test(m[1]) && m[1].length < 90) {
          bloc++; label = m[1].trim(); niv = null; nivA = null; sel = null; cur = null; exc = false; saison = null;
          while (i + 1 < T.length && T[i + 1].b <= k.a + m[0].length) i++;
          continue;
        }
      }
      if (k.t === 'hors' || k.t === 'autres') {
        /* clause « en dehors de ces horaires » : depuis le début de la ligne s'il n'y a pas d'heure avant, jusqu'au tiret ou au jour suivant */
        const l0 = y.lastIndexOf('\n', k.a - 1) + 1, avant = y.slice(l0, k.a);
        const libre = !/\d{4} ?-/.test(avant) && !/\bSAUF\b/.test(avant);
        let a = libre ? l0 + /^[\s.\-]*/.exec(avant)[0].length : k.a, b = k.b;
        const fin = new RegExp('\\n(?=[ \\t]*(?:[-.]|(?:LES? )?' + M_JOUR + '(?![A-Z])|\\n|NIVEAU ))|[A-Z]\\.[ \\t]*(?=\\n|$)', 'g'); fin.lastIndex = k.b - 1;
        const f = fin.exec(y); b = f ? f.index + (y[f.index] === '\n' ? 0 : 1) : y.length;
        if (/:\s*$/.test(y.slice(k.b, b)) && f) { const v = y.indexOf('\n\n', b); b = v < 0 ? y.length : v; }   // « EN DEHORS DE CES HORAIRES : » puis une liste
        b = y.slice(0, b).replace(/\s+$/, '').length;
        const t = y.slice(a, b), c = { a, b, t, bloc, autres: k.t === 'autres' };
        if (libre) while (R.length && R[R.length - 1].a >= a) R.pop();
        /* dates assimilées : « … ET 11 NOVEMBRE, 25 DECEMBRE : NIVEAU 1 » */
        const U = T.filter(q => q.a >= k.b && q.b <= b);
        for (let n = 0; n < U.length && !(U[n].v === ':'); n++) if (/^(?:num|jour|mois|jm)$/.test(U[n].t)) { const r = selecteur(U, n); if (r && U[r.j] && U[r.j].v === ':' || r && !U[r.j]) c.sel = r.s; break; }
        hors.push(c);
        while (i + 1 < T.length && T[i + 1].a < b) i++;
        cur = null; sel = null; exc = false; continue;
      }
      if (k.t === 'sauf') {
        let j = i + 1; while (T[j] && (T[j].v === ':' || T[j].t === 'nl' || /^LES?$/.test(T[j].v))) j++;
        if (T[j] && T[j].t === 'periode') { neuf({ jours: new Set(), dates: [], a: k.a, b: T[j].b, periode: T[j].v }); cur.doute = true; i = j; continue; }
        if (cur && T[j] && /^(?:VOLS?|POUR)$/.test(T[j].v)) { cur.sauf = true; cur.b = T[j].b; while (T[i + 1] && T[i + 1].t !== 'nl') { i++; cur.b = T[i].b; } continue; }   // « SAUF VOLS COMMERCIAUX » : ne nous restreint pas
        if (T[j] && selecteur(T, j)) { exc = true; const r = selecteur(T, j); sel = r.s; sel.a = k.a; neuf(sel); i = r.j - 1; continue; }
      }
      if (/^(?:jour|num|mois|jm|jf)$/.test(k.t)) {
        const r = selecteur(T, i);
        const p = T[i - 1], suite = r && T[r.j];
        /* un nombre isolé n'est une date qu'en tête de ligne ou suivi d'heures / d'un état */
        const plausible = r && (k.t !== 'num' || dl || (p && (/^[,:]$/.test(p.v) || p.t === 'neg')) || r.s.dates.some(d => d.m != null)) && (k.t !== 'num' || !suite || /^(?:plage|neg|dem|niv|nl|h24|aa|sauf)$/.test(suite.t) || /^(?::|\.)$/.test(suite.v) || suite.t === 'mot');
        if (plausible) {
          /* « 0700-1955 MARDI / MERCREDI » : le jour est écrit après l'heure */
          if (cur && cur.plages.length && !cur.sel && cur.ligne === y.lastIndexOf('\n', k.a) && (!suite || suite.t === 'nl')) { cur.sel = r.s; cur.b = r.s.b; sel = null; cur = null; i = r.j - 1; continue; }
          if (r.s.jours.size && !r.s.dates.length) exc = false;
          sel = r.s; neuf(sel); i = r.j - 1; continue;
        }
        if (k.t === 'num') { if (cur) { cur.note += ' ' + k.v; } continue; }
      }
      if (k.t === 'niv') {
        const n = k.v.match(/\d+/g).map(Number), v = Math.min.apply(null, n);
        const memeLigne = cur && cur.b != null && y.slice(cur.b, k.a).indexOf('\n') < 0;
        if (memeLigne && !plein()) { cur.niv = v; etend(k); continue; }                      // « 22 : NIVEAU 5 : … », « SAUF 24 NIVEAU 5 »
        if (memeLigne && plein() && (!prefixe || cur.exc && cur.niv == null) && cur.niv == null) { cur.niv = v; etend(k); continue; }
        if (memeLigne && prefixe && sel) { neuf(Object.assign({}, sel)); cur.niv = v; cur.a2 = k.a; cur.b = k.b; continue; }
        if (!prefixe) { if (cur && cur.niv == null) { cur.niv = v; etend(k); } continue; }
        bloc++; niv = v; nivA = [k.a, k.b]; sel = null; cur = null; exc = false; continue;
      }
      if (k.t === 'plage' || k.t === 'h24') {
        const nl = cur && cur.b != null && y.slice(cur.b, k.a).indexOf('\n') >= 0;
        if (!cur) neuf(sel);
        else if (!prefixe && (cur.niv != null || (cur.neg && cur.plages.length))) neuf(cur.sel), cur.a2 = k.a;
        else if (nl && cur.plages.length && !cur.sel) neuf(null);
        else if (nl && cur.plages.length) { neuf(cur.sel); cur.a2 = k.a; cur.suite = true; }
        let p;
        if (k.t === 'h24') p = { d: 0, f: 1440 };
        else {
          const m = /^(\S+?(?: ?(?:PLUS|MINUS) ?\d+)?) ?(?:-|A) ?(.+)$/.exec(k.v);
          p = /^S/.test(m[1]) || /^S/.test(m[2]) ? { soleil: true, d: /^S/.test(m[1]) ? null : min(m[1]), f: /^S/.test(m[2]) ? null : min(m[2]) } : { d: min(m[1]), f: min(m[2]) };
          if (p.f === 0 || p.f === 1439) p.f = 1440;
          if (p.d > 1440 || p.f > 1440) { cur.doute = true; continue; }
        }
        p.v = k.v; cur.plages.push(p); cur.ligne = y.lastIndexOf('\n', k.a); etend(k); continue;
      }
      if (k.t === 'periode') { neuf({ jours: new Set(), dates: [], a: k.a, b: k.b, periode: k.v }); cur.doute = true; continue; }
      if (k.t === 'neg' || k.t === 'dem' || k.t === 'aa') {
        if (!cur) continue;
        const nl = y.slice(cur.b, k.a).indexOf('\n') >= 0;
        if (nl && cur.plages.length) continue;
        cur[k.t] = true; etend(k); if (k.t === 'dem') { cur.note += ' ' + k.v; } continue;
      }
      if (k.t === 'mot' && cur && !/^(?:ET|LE|LES|DE|DES|UTC|LUI)$/.test(k.v)) {
        const nl = y.slice(cur.b, k.a).indexOf('\n') >= 0;
        if (nl && dl) { cur = null; continue; }
        if (/^\d{4}$/.test(k.v)) cur.doute = true;                                           // heure sans tiret : pas comprise
        cur.note += ' ' + k.v; etend(k);
      }
    }
    return { regles: R.filter(r => r.plages.length || r.neg || r.dem || r.aa || r.niv != null || r.doute || (r.exc && r.sel)), hors, ete, x: y };
  }

  /* ---------- Application à un jour ---------- */
  function paques(a) { const g = a % 19, c = Math.floor(a / 100), h = (c - Math.floor(c / 4) - Math.floor((8 * c + 13) / 25) + 19 * g + 15) % 30, i = h - Math.floor(h / 28) * (1 - Math.floor(29 / (h + 1)) * Math.floor((21 - g) / 11)), j = (a + Math.floor(a / 4) + i + 2 - c + Math.floor(c / 4)) % 7, l = i - j, m = 3 + Math.floor((l + 40) / 44); return Date.UTC(a, m - 1, l + 28 - 31 * Math.floor(m / 4)); }
  function ferie(j) {
    const k = j.getUTCDate() + '/' + (j.getUTCMonth() + 1), n = (j - paques(j.getUTCFullYear())) / 864e5;
    return /^(?:1\/1|1\/5|8\/5|14\/7|15\/8|1\/11|11\/11|25\/12)$/.test(k) || n === 1 || n === 39 || n === 50;
  }
  function heureEte(j) {
    const der = m => { const d = new Date(Date.UTC(j.getUTCFullYear(), m + 1, 0)); d.setUTCDate(d.getUTCDate() - d.getUTCDay()); return d; };
    return j >= der(2) && j < der(9);
  }
  /* 3 = date exacte, 2 = jour de la semaine, 1 = tous les jours, 0 = non ; -1 = date ambiguë */
  function force(r, j, item) {
    const s = r.sel;
    if (r.saison && (r.saison === 'ete') !== heureEte(j)) return 0;
    if (!s) return 1;
    if (s.periode) {
      const m = /DU (\d{2}) (\w{3})\w*(?: \d{4})? AU (\d{2}) (\w{3})/.exec(s.periode), v = (d, mo) => mo * 100 + d;
      const a = v(+m[1], MOIS[m[2]]), b = v(+m[3], MOIS[m[4]]), n = v(j.getUTCDate(), j.getUTCMonth());
      return (a <= b ? n >= a && n <= b : n >= a || n <= b) ? -1 : 0;
    }
    for (const d of s.dates) {
      if (d.d !== j.getUTCDate()) continue;
      if (d.m != null) { if (d.m === j.getUTCMonth()) return 3; continue; }
      /* jour sans mois : ambigu si le NOTAM couvre deux fois ce quantième */
      let n = 0;
      if (item.start && item.end && !item.perm) for (let t = new Date(item.start), c = 0; t <= item.end && c < 400; t = new Date(+t + 864e5), c++) if (t.getUTCDate() === d.d) n++;
      return n > 1 ? -1 : 3;
    }
    if (s.jf && ferie(j)) return 3;
    return s.jours.has(j.getUTCDay()) ? 2 : 0;
  }

  /* règles en vigueur le jour j : dans chaque bloc, une date exacte l'emporte sur un jour de la semaine */
  function duJour(L, j, item) {
    const blocs = {}; let doute = false, special = false;
    L.regles.forEach(r => { const f = force(r, j, item); if (f < 0) { doute = true; return; } if (f) (blocs[r.bloc] = blocs[r.bloc] || []).push({ r, f }); });
    const out = [], etats = {};
    for (const b in blocs) {
      const mx = Math.max.apply(null, blocs[b].map(o => o.f));
      let g = blocs[b].filter(o => o.f === mx).map(o => o.r);
      if (mx === 3) {
        special = true;
        if (g.every(r => !r.plages.length)) {
          const base = blocs[b].filter(o => o.f < 3), niv = g.find(r => r.niv != null && !r.neg);
          if (niv && base.length) g = base.map(o => Object.assign({}, o.r, { niv: niv.niv, extra: [niv.a, niv.b] }));   // « SAUF 24 NIVEAU 5 » : mêmes heures, autre niveau
        } else if (g.some(r => r.plages.length)) g = g.filter(r => r.plages.length || r.neg || r.dem || r.doute);
      }
      if (g.some(r => r.doute)) doute = true;
      etats[b] = mx; out.push.apply(out, g);
    }
    if (special && Object.keys(etats).some(b => etats[b] !== 3) && Object.keys(etats).length > 1) special = 'mixte';
    return { g: out, doute, special };
  }

  function etatA(L, t, item) {
    const j = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth(), t.getUTCDate())), n = t.getUTCHours() * 60 + t.getUTCMinutes();
    const dec = L.ete && heureEte(j) ? -60 : 0;
    const J = duJour(L, j, item), V = duJour(L, new Date(+j - 864e5), item);
    if (J.doute) return { inconnu: true };
    const touche = [], suivantes = [];
    let inconnu = false;
    const voir = (r, p, veille) => {
      if (p.soleil) { if (veille) return; if (p.d == null || n >= p.d + dec) inconnu = true; else suivantes.push(p.d + dec); return; }
      const d = p.d + dec, f = p.f + dec, nuit = f <= d;
      if (veille) { if (nuit && n < f) touche.push({ r, p, d, f }); return; }
      if (n >= d && (nuit || n < f)) touche.push({ r, p, d, f }); else if (n < d && !COMM.test(r.note) && !r.dem && !r.neg) suivantes.push(d);
    };
    J.g.forEach(r => r.plages.forEach(p => voir(r, p, false)));
    if (!V.doute) V.g.forEach(r => r.plages.forEach(p => voir(r, p, true)));
    if (inconnu) return { inconnu: true };
    return { j, n, touche, suivantes, regles: J.g, special: J.special };
  }

  const niveauDe = r => r.niv != null ? r.niv : r.nivBloc;
  const COMM = /(?:VOLS?|AVIONS?) (?:REGULIERS )?COMMERCIAUX/;
  const citation = s => '« ' + s.replace(/\s+/g, ' ').replace(/^[\s.:,-]+|[\s.:,-]+$/g, '') + ' »';

  function phrase(quoi, t, e, L, item, nom, rffs) {
    const tete = quoi + ' à ' + hm(t.getUTCHours() * 60 + t.getUTCMinutes()) + ' : ', spans = [];
    if (e.inconnu) return null;
    const span = r => { if (r.sel) spans.push([r.sel.a, r.sel.b]); if (r.tete) spans.push(r.tete); spans.push([r.a2 != null ? r.a2 : r.a, r.b]); if (r.extra) spans.push(r.extra); };
    let ouv = e.touche.filter(o => !o.r.neg);
    const ferme = e.touche.filter(o => o.r.neg);
    /* RFFS : meilleur niveau assuré à cette heure, hors vols commerciaux et demande */
    const libre = ouv.filter(o => !COMM.test(o.r.note) && !o.r.dem);
    if (libre.length) ouv = rffs ? libre.sort((a, b) => (niveauDe(b.r) || 0) - (niveauDe(a.r) || 0)).slice(0, 1) : libre.slice(0, 1);
    const H = L.hors.filter(h => !h.autres), autres = L.hors.filter(h => h.autres);
    if (ouv.length) {
      const o = ouv[0], r = o.r, cond = COMM.test(r.note), niv = niveauDe(r);
      span(r);
      const jusque = o.f - o.d >= 1440 ? '' : ' jusqu’à ' + fin24(o.f);
      if (cond && !r.dem) return { spans, v: 'verif', s: tete + (rffs && niv != null ? 'RFFS niveau ' + niv + ' ' : '') + 'réservé aux vols commerciaux de ' + hm(o.d) + ' à ' + fin24(o.f) + '.' };
      if (r.dem) return { spans, v: 'verif', s: tete + 'plage de ' + hm(o.d) + ' à ' + fin24(o.f) + ' avec condition, ' + citation(r.note) + '.' };
      if (rffs) {
        if (niv == null) return { spans, v: 'verif', s: tete + 'RFFS assuré' + jusque + ', niveau non précisé.' };
        const ok = niv >= RFFS_REQUIS;
        return { spans, v: ok ? 'ok' : 'non', s: tete + 'RFFS niveau ' + niv + jusque + ', ' + (ok ? 'suffisant pour toi.' : 'sous ton niveau ' + RFFS_REQUIS + '.') };
      }
      if (nom === 'Voltige') return { spans, v: 'verif', s: tete + 'activité possible' + jusque + '.' };
      return { spans, v: 'ok', s: tete + (/^(?:TWR|AFIS|ATC)$/.test(r.label) ? r.label + ', ' : '') + 'dans les horaires' + jusque + '.' + (r.note.trim() ? ' Précision : ' + citation(r.note) + '.' : '') };
    }
    /* hors horaires */
    const jourVu = e.regles.length > 0;
    e.regles.forEach(span);
    if (!jourVu && /(?:PENDANT|DURANT|DANS) LES HORAIRES (?:ATC|ATS|AFIS|TWR)/.test(L.x)) return { spans, v: 'verif', s: tete + 'dépend des horaires ATC de ce terrain, à vérifier dans son NOTAM ATS.' };
    if (!jourVu && !autres.length && H.length !== 1) return { spans, v: 'verif', s: tete + 'aucun horaire indiqué pour ce jour.' };
    const demande = e.regles.filter(r => !r.plages.length && (r.dem || r.aa));
    if (demande.length) return { spans, v: 'verif', s: tete + (demande[0].aa ? 'auto-information (A/A).' : 'sur demande seulement.') };
    const reprise = e.suivantes.length ? ' Ouverture suivante à ' + hm(Math.min.apply(null, e.suivantes)) + '.' : '';
    const c = (!jourVu && autres[0]) || H.filter(h => e.regles.some(r => r.bloc === h.bloc))[0] || H[0];
    if (c) spans.push([c.a, c.b]);
    if (rffs) {
      const m = c && /NIVEAU ?(\d)/.exec(c.t), cd = c && /PPR|SUR DEMANDE|O\/R|PREAVIS|SUR PN|COMMERCIAUX/.test(c.t) && !/NIVEAU ?\d OU/.test(c.t);
      if (m && !cd && !/PAS DE|NON ASSURE/.test(c.t)) { const ok = +m[1] >= RFFS_REQUIS; return { spans, v: ok ? 'ok' : 'non', s: tete + 'hors de ces horaires, RFFS niveau ' + m[1] + ', ' + (ok ? 'suffisant pour toi.' : 'sous ton niveau ' + RFFS_REQUIS + '.') + (ok ? '' : reprise) }; }
      if (m && cd) return { spans, v: 'verif', s: tete + 'hors horaires, RFFS niveau ' + m[1] + ' sous condition (voir la ligne en gras).' + reprise };
    }
    if (nom === 'Voltige') return { spans, v: 'ok', s: tete + 'hors des horaires d’activité.' + (e.suivantes.length ? ' Activité à partir de ' + hm(Math.min.apply(null, e.suivantes)) + '.' : '') };
    if (rffs && !c && !e.regles.some(r => r.neg)) return { spans, v: 'non', s: tete + 'aucun RFFS indiqué à cette heure.' + reprise };
    const cond = c && /PPR|SUR DEMANDE|O\/R|SUR PN|ACTIVABLE|ASTREINTE/.test(c.t);
    const non = ferme.length || e.regles.some(r => r.neg && !r.plages.length) || (c && /NON ASSURE|PAS DE|DESACTIVE|DECLASSE|INCHANGE/.test(c.t));
    const inch = c && c.autres && /INCHANGE/.test(c.t);
    return { spans, v: cond || inch ? 'verif' : 'non', s: tete + (inch ? 'jour non modifié par ce NOTAM.' : (non && !cond ? 'non assuré.' : 'hors horaires' + (cond ? ', possible sous condition (voir la ligne en gras).' : '.')) + reprise) };
  }

  /* même réponse au décollage et à l'atterrissage : une seule phrase */
  function fusion(l) {
    const c = l.map(s => /^(\S+ à \d\d:\d\d) : ([^]*)$/.exec(s));
    return l.length === 2 && c[0] && c[1] && c[0][2] === c[1][2] ? [c[0][1] + ' et ' + c[1][1].toLowerCase() + ' : ' + c[0][2]] : l;
  }

  function analyser(item, vol) {
    const x = plat(item.text || ''), q = item.q && item.q.code ? item.q.code.slice(1, 3) : '';
    const nom = SERVICES[q];
    if (!vol || !vol.deco || !nom || !/\d{4} ?- ?\d{4}|\d{4} ?-SS/.test(x) || /AU LIEU DE|LIRE/.test(x)) return null;
    const rffs = q === 'FF', L = lire(x);
    if (q === 'FU') {                                             // avion à réaction : on ignore le bloc essence
      const g = L.regles.filter(r => !/AVGAS|100 ?LL/.test(r.label) || /JET/.test(r.label)); if (!g.length) return null; L.regles = g;
    }
    if (!L.regles.some(r => r.plages.length)) return null;
    const moments = [['Décollage', vol.deco]]; if (vol.atterr) moments.push(['Atterrissage', vol.atterr]);
    /* seulement les moments où le NOTAM est en vigueur */
    const vus = moments.filter(m => !(item.start && m[1] < item.start) && (item.perm || item.est || !item.end || m[1] <= item.end));
    if (!vus.length) return null;
    const P = vus.map(m => phrase(m[0], m[1], etatA(L, m[1], item), L, item, nom, rffs));
    const jour = NOMS[vol.deco.getUTCDay()] + ' ' + vol.deco.getUTCDate();
    if (P.some(p => !p)) return { ok: false, nom, jour, spans: [], lignes: ['Horaires trop particuliers pour être lus automatiquement : vérifie dans le texte.'], niveau: 'verif' };
    /* zones en gras : fusionnées, sans déborder sur les blancs */
    const sp = [].concat.apply([], P.map(p => p.spans)).filter(s => s[0] != null && s[1] > s[0]).sort((a, b) => a[0] - b[0]), U = [];
    sp.forEach(s => { const d = U[U.length - 1]; if (d && (s[0] <= d[1] || /^[\s:.,-]*$/.test(x.slice(d[1], s[0])))) d[1] = Math.max(d[1], s[1]); else U.push(s.slice()); });
    U.forEach((s, i) => {                                         // parenthèse coupée par un retour à la ligne
      const t = x.slice(s[0], s[1]), f = x.indexOf(')', s[1]);
      if ((t.match(/\(/g) || []).length > (t.match(/\)/g) || []).length && f > 0 && f - s[1] < 80 && !(U[i + 1] && U[i + 1][0] <= f)) s[1] = f + 1;
    });
    const rang = { ok: 0, verif: 1, non: 2 };
    return { ok: true, nom, jour, spans: U, lignes: fusion(P.map(p => p.s)), niveau: P.map(p => p.v).sort((a, b) => rang[b] - rang[a])[0] };
  }

  const api = { analyser, lire: t => lire(plat(t)) };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  return api;
})();
