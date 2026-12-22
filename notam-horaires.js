/* Horaires écrits dans un NOTAM (texte ou champ D) : quelles lignes touchent le vol, et avec quelles heures ?
   NotamHoraires.analyser(item, { deco: Date, atterr: Date|null }) → null si le NOTAM n'a pas d'horaires, sinon
     { ok, jour, lignes: [{ t: 'Pas d’AFIS', q: 'jusqu’à 12:30' }, { t: 'AFIS disponible', q: 'jusqu’à 17:30', suite: true }…], spans: [[début, fin]…] à mettre en gras dans item.text, spansD: idem dans item.schedule }
   Constat seulement, sans avis : l'appli sert à plusieurs pilotes et avions.
   Prudence : dès qu'une date ou une heure utile n'est pas comprise, ok = false, rien en gras, et l'appli le dit. */
const NotamHoraires = (() => {
  'use strict';
  const JOURS = ['DIM', 'LUN', 'MAR', 'MER', 'JEU', 'VEN', 'SAM'];                      // même ordre que getUTCDay()
  const NOMS = ['dimanche', 'lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi'];
  const MOIS = { JAN: 0, FEV: 1, FEB: 1, MAR: 2, AVR: 3, APR: 3, MAI: 4, MAY: 4, JUIN: 5, JUN: 5, JUIL: 6, JUL: 6, AOU: 7, AUG: 7, SEP: 8, OCT: 9, NOV: 10, DEC: 11 };
  /* sujets du code Q qui portent des horaires de service */
  const SERVICES = { FF: 'RFFS', AC: 'ATS', AT: 'ATS', ST: 'ATS', SF: 'AFIS', AZ: 'AFIS', FU: 'Avitaillement', FA: 'Service', FI: 'Dégivrage', FZ: 'Douane', MA: 'Service piste', MK: 'Parking' };

  /* même longueur que l'original, pour garder les positions */
  const plat = s => Array.from(String(s), c => { const n = c.normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase(); return n.length === c.length ? n : c; }).join('');
  const hm = n => String(Math.floor(n / 60)).padStart(2, '0') + ':' + String(n % 60).padStart(2, '0');
  /* heure fixe en minutes, ou lever (SR) / coucher (SS) du soleil avec son écart */
  const heure = v => { const m = /^S([SR]) ?(PLUS|MINUS|\+|-)? ?(\d+)?$/.exec(v); return m ? { s: m[1], e: (m[3] ? +m[3] : 0) * (/^(?:MINUS|-)$/.test(m[2]) ? -1 : 1) } : min(v); };
  const min = h => h.length === 2 ? +h * 60 : +h.slice(0, 2) * 60 + +h.slice(2);

  /* ---------- Découpage en mots ---------- */
  const M_MOIS = '(?:JANVIER|FEVRIER|MARS|AVRIL|JUILLET|AOUT|SEPTEMBRE|OCTOBRE|NOVEMBRE|DECEMBRE|JAN|FEV|FEB|AVR|APR|MAI|MAY|JUIN|JUN|JUIL|JUL|AOU|AUG|SEPT|SEP|OCT|NOV|DEC)';
  const M_JOUR = '(?:LUNDI|MARDI|MERCREDI|JEUDI|VENDREDI|SAMEDI|DIMANCHE|LUN|MAR|MER|JEU|VEN|SAM|DIM)';
  const HEURE = '(?:SS|SR)(?: ?(?:PLUS|MINUS|\\+|-(?! ?\\d{4})) ?\\d{1,3}(?!\\d))?';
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
      /* « .18 DEC » : un point en début de ligne est une puce */
      const re = motif(!i || (x[i - 1] === '.' && /^(?:|\s)$/.test(x[i - 2] || '')) ? '' : x[i - 1]); re.lastIndex = i;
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
    const T = mots(y.replace(/\b20[2-4]\d ?- ?20[2-4]\d\b/g, r => +r.slice(-4) - +r.slice(0, 4) === 1 ? ' '.repeat(r.length) : r));   // « 2025-2026 » : des années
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
          const m = /^(\d{4}|\d{2}|S[SR](?: ?(?:PLUS|MINUS|\+|-(?! ?\d{4}|S)) ?\d{1,3}(?!\d))?) ?(?:-|A) ?(.+)$/.exec(k.v);
          p = { d: heure(m[1]), f: heure(m[2]) };
          if (p.f === 0 || p.f === 1439) p.f = 1440;
          if (p.d > 1440 || p.f > 1440) { cur.doute = true; continue; }
        }
        p.v = k.v; p.a = k.a; p.b = k.b; cur.plages.push(p); cur.ligne = y.lastIndexOf('\n', k.a); etend(k); continue;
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

  /* ---------- Lever et coucher du soleil (minutes UTC, formule NOAA, environ 1 min près) ---------- */
  function soleil(j, pos, quoi) {
    const rad = Math.PI / 180, an = Date.UTC(j.getUTCFullYear(), 0, 1);
    let mn = 720 - 4 * pos.lon;
    for (let i = 0; i < 2; i++) {
      const g = 2 * Math.PI / 365 * ((j - an) / 864e5 + (mn / 60 - 12) / 24), c = Math.cos, n = Math.sin;
      const eq = 229.18 * (.000075 + .001868 * c(g) - .032077 * n(g) - .014615 * c(2 * g) - .040849 * n(2 * g));
      const de = .006918 - .399912 * c(g) + .070257 * n(g) - .006758 * c(2 * g) + .000907 * n(2 * g) - .002697 * c(3 * g) + .00148 * n(3 * g);
      const x = c(90.833 * rad) / (c(pos.lat * rad) * c(de)) - Math.tan(pos.lat * rad) * Math.tan(de);
      if (x < -1 || x > 1) return null;
      mn = 720 - 4 * (pos.lon + (quoi === 'R' ? 1 : -1) * Math.acos(x) / rad) - eq;
    }
    return Math.round(mn);
  }
  /* bornes d'une plage le jour j ; null si le soleil ne peut pas être calculé */
  function bornes(p, j, item, dec) {
    const pos = item.q && item.q.pos, un = v => {
      if (typeof v === 'number') return v + dec;
      const m = pos && pos.r < 100 ? soleil(j, pos, v.s) : null; return m == null ? null : m + v.e;
    };
    const d = un(p.d), f = un(p.f);
    return d == null || f == null ? null : { d, f: f <= d ? f + 1440 : f, sd: typeof p.d !== 'number', sf: typeof p.f !== 'number' };
  }

  const JOUR = 864e5, minuit = t => new Date(Math.floor(+t / JOUR) * JOUR);

  /* ---------- Horaires dans le texte (français) ---------- */
  /* état à l'instant t pour les règles d'un ou plusieurs blocs */
  function etatA(L, t, item) {
    const j = minuit(t), n = (t - j) / 6e4;
    const dec = d => L.ete && heureEte(d) ? -60 : 0;
    const J = duJour(L, j, item), hier = new Date(+j - JOUR), V = duJour(L, hier, item);
    if (J.doute) return null;
    const touche = [], v = [];                       // v : plages en cours à cet instant
    for (const r of J.g) for (const p of r.plages) { const b = bornes(p, j, item, dec(j)); if (!b) return null; if (n >= b.d && n < b.f) { touche.push(r); v.push(p); } }
    if (!V.doute) for (const r of V.g) for (const p of r.plages) { const b = bornes(p, hier, item, dec(hier)); if (b && n + 1440 < b.f) { touche.push(r); v.push(p); } }
    /* « en dehors de ces horaires, et 25 décembre : … » : la clause vaut toute la journée */
    const exclu = L.hors.filter(h => h.sel && force({ sel: h.sel }, j, item) > 0)[0];
    return exclu ? { touche: [], regles: [], exclu, v: [] } : { touche, regles: J.g, v };
  }

  const niveauDe = r => r.niv != null ? r.niv : r.nivBloc;
  const COMM = /(?:VOLS?|AVIONS?) (?:REGULIERS )?COMMERCIAUX/;
  /* condition écrite à côté des heures : PPR, préavis, demande, vols commerciaux */
  function condition(t) {
    const c = []; t = t.replace(/\s+/g, ' ').replace(/SANS (?:AUCUN )?PREAVIS/g, '');
    const p = /\bPPR(?: (\d+) ?(HR|H|JOURS?|MIN))?/.exec(t), a = /(?:\bPN\b|PREAVIS(?: DE)?)(?: (\d+) ?(HR|H|JOURS?|MIN))?/.exec(t);
    const u = m => m[1] ? ' ' + (+m[1]) + ' ' + ({ HR: 'h', H: 'h', MIN: 'min' }[m[2]] || 'jours') : '';
    if (p) c.push('sur PPR' + u(p)); else if (a) c.push('avec préavis' + u(a)); else if (/SUR DEMANDE|O\/R|ACTIVABLE|ASTREINTE/.test(t)) c.push('sur demande');
    if (COMM.test(t)) c.push('réservé aux vols commerciaux');
    return c.length ? ' (' + c.join(', ') + ')' : '';
  }

  /* nom court du service, tiré du titre du bloc ou du NOTAM */
  function nommer(titre, q) {
    const t = titre, ctr = /\bCTR\b/.test(t), ats = /\bAT[SC]\b|CONTROLE D/.test(t);
    const o = (n, oui, non) => ({ n, oui: oui || 'assuré', non: non || 'non assuré' });
    if (q === 'FF') return o('RFFS');
    if (/^[RW]/.test(q)) return o('Zone', 'active', 'non active');
    if (q === 'FU') return o('Avitaillement' + (/JET ?A?-?1?/.test(t) ? (/100 ?LL/.test(t) ? '' : ' JET A1') : /100 ?LL/.test(t) ? ' 100LL' : ''));
    if (/\bTWR\b/.test(t)) return o('TWR');
    if (/\bAFIS\b/.test(t)) return o('AFIS');
    if (ctr && !ats && /^A/.test(q)) return /\bTMA\b/.test(t) ? o('CTR et TMA', 'actives', 'non actives') : o('CTR', 'active', 'non active');
    if (q === 'FZ') return /\bPAF\b|POLICE/.test(t) ? o('Police aux frontières', 'assurée', 'non assurée') : o('Douane', 'assurée', 'non assurée');
    if (/\bGRF\b/.test(t)) return o('Service GRF');
    if (/\bSPPA\b/.test(t)) return o('SPPA');
    if (/ASSISTANCE|HANDLING|ESCALE/.test(t)) return o('Assistance', 'assurée', 'non assurée');
    if (/EXPLOITANT|GESTIONNAIRE/.test(t)) return o('Exploitant AD', 'présent', 'absent');
    if (q === 'MK') return o('Parking', 'dans les horaires', 'hors horaires');
    return o(SERVICES[q]);
  }

  /* { t: état en clair, s: zones à mettre en gras } ; null si l'instant n'est pas lisible */
  function decrire(L, e, nom, rffs, blocs) {
    const s = [], span = r => { if (r.sel) s.push([r.sel.a, r.sel.b]); if (r.tete) s.push(r.tete); s.push([r.a2 != null ? r.a2 : r.a, r.b]); if (r.extra) s.push(r.extra); };
    const R = e.regles.filter(r => blocs.has(r.bloc)), T = e.touche.filter(r => blocs.has(r.bloc));
    const niv = n => n != null ? ' ' + n : '';
    let ouv = T.filter(r => !r.neg);
    const libre = ouv.filter(r => !COMM.test(r.note) && !r.dem);
    if (libre.length) ouv = libre;
    if (rffs) ouv.sort((a, b) => (niveauDe(b) || 0) - (niveauDe(a) || 0));
    if (ouv.length) {
      const r = ouv[0], c = condition(r.note); span(r);
      return { t: rffs ? 'RFFS' + (niveauDe(r) != null ? niv(niveauDe(r)) : ' assuré, niveau non précisé') + c : nom.n + ' ' + nom.oui + c, s };
    }
    const ferme = T.filter(r => r.neg);
    if (ferme.length) { ferme.forEach(span); return { t: nom.n + ' ' + nom.non, s }; }
    /* pas dans une plage : ligne du jour, puis clause « en dehors de ces horaires » */
    const ligne = () => R.forEach(span);             // la clause seule suffit quand elle répond
    const sansHeure = R.filter(r => !r.plages.length), dem = sansHeure.filter(r => r.dem || r.aa)[0];
    if (dem) { ligne(); return { t: dem.aa ? nom.n + ' ' + nom.non + ', auto-information (A/A)' : nom.n + (condition(dem.note) || ' (sur demande)'), s }; }
    const H = L.hors.filter(h => blocs.size === 1 && !rffs ? blocs.has(h.bloc) || L.hors.length === 1 : true);
    const c = e.exclu || (!R.length && H.filter(h => h.autres)[0]) || H.filter(h => !h.autres && R.some(r => r.bloc === h.bloc))[0] || H.filter(h => !h.autres)[0];
    if (sansHeure.some(r => r.neg) && !(c && condition(c.t))) { ligne(); return { t: nom.n + ' ' + nom.non, s }; }
    if (!R.length && /(?:PENDANT|DURANT|DANS) LES HORAIRES (?:ATC|ATS|AFIS|TWR)/.test(L.x)) return { t: nom.n + ' selon les horaires ATC du terrain', s };
    if (!c) { ligne(); return { t: R.length ? nom.n + (/^(?:Zone|CTR)/.test(nom.n) ? ' ' + nom.non : ' hors horaires') : nom.n === 'Zone' ? 'Zone non active' : nom.n + ' : aucun horaire indiqué ce jour', s }; }
    s.push([c.a, c.b]);
    if (c.autres && /INCHANGE/.test(c.t)) return { t: nom.n + ' : jour non modifié par ce NOTAM', s };
    const cd = condition(c.t);
    if (rffs) {
      const m = /NIVEAU ?(\d)/.exec(c.t);
      if (m && !/PAS DE|NON ASSURE/.test(c.t)) {
        const plus = /NIVEAU ?\d OU|EXTENSION|POSSIBLE/.test(c.t);
        return { t: 'RFFS ' + m[1] + (plus ? cd.replace('(', '(plus élevé ') : cd), s };
      }
    }
    if (cd) return { t: nom.n + ' hors horaires' + cd, s };
    return { t: nom.n + (/NON ASSURE|PAS DE|DESACTIVE|DECLASSE/.test(c.t) || (/^(?:Zone|CTR)/.test(nom.n) && !/SUSCEPTIBLE/.test(c.t)) ? ' ' + nom.non : ' hors horaires, voir le texte'), s };            // clause sans refus net (« susceptible d'être maintenue ») : ne pas écrire « Pas de »
  }

  /* services qui se relaient : celui qui est ouvert, sinon l'état commun sous le nom « ATS » */
  function relais(E) {
    if (E.length === 1) return E[0].e;
    const ouv = E.filter(o => o.e.t.indexOf(o.nom.n + ' ' + o.nom.oui) === 0), l = ouv.length ? ouv : E;
    const t = l.map(o => ouv.length ? o.e.t : o.e.t.replace(o.nom.n, 'ATS')).filter((x, i, a) => a.indexOf(x) === i);
    return { t: t.join(' et '), s: [].concat.apply([], l.map(o => o.e.s)) };
  }

  /* ---------- Champ D (anglais) : jours, dates, EXC, H24, SR / SS ---------- */
  const JE = { SUN: 0, MON: 1, TUE: 2, WED: 3, THU: 4, FRI: 5, SAT: 6 }, ME = { JAN: 0, FEB: 1, MAR: 2, APR: 3, MAY: 4, JUN: 5, JUL: 6, AUG: 7, SEP: 8, OCT: 9, NOV: 10, DEC: 11 };
  function lireD(x) {
    const H = '(?:\\d{4}|S[SR](?: ?(?:PLUS|MINUS) ?\\d{1,3})?)';
    const re = new RegExp('\\s+|(' + H + ') ?- ?(' + H + ')|(H24)|(EXC)\\b|(DAILY|AND)\\b|(MON|TUE|WED|THU|FRI|SAT|SUN)\\b|(JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)\\b|(\\d{2})(?!\\d)|(-)|([,;.])', 'g');
    const R = []; let i = 0, cur = null, S = null, mois = null, plage = false;
    const sel = () => ({ jours: new Set(), dates: [] }), neuf = a => { cur = { a, b: a, sel: sel(), exc: sel(), plages: [] }; S = cur.sel; mois = null; R.push(cur); };
    while (i < x.length) {
      re.lastIndex = i; const m = re.exec(x);
      if (!m || m.index !== i) return null;
      i += m[0].length;
      if (/^\s+$/.test(m[0])) continue;
      if (m[10]) { if (cur && cur.plages.length) cur = null; continue; }
      if (!cur || (cur.plages.length && S === cur.sel && (m[6] || m[7] || m[8]))) neuf(m.index);
      if (m[1]) { S = cur.sel; cur.plages.push({ d: heure(m[1]), f: m[2] === '2359' ? 1440 : heure(m[2]), a: m.index, b: i }); }
      else if (m[3]) { S = cur.sel; cur.plages.push({ d: 0, f: 1440, a: m.index, b: i }); }
      else if (m[4]) { S = cur.exc; mois = null; }
      else if (m[6]) {
        const d = JE[m[6]];
        if (plage && S.dernier != null) for (let n = S.dernier; n !== d;) { n = (n + 1) % 7; S.jours.add(n); } else S.jours.add(d);
        S.dernier = d; plage = false;
      } else if (m[7]) mois = ME[m[7]];
      else if (m[8]) {
        const d = +m[8]; if (d < 1 || d > 31) return null;
        if (plage && S.dates.length) { const p = S.dates[S.dates.length - 1]; p.d2 = d; p.m2 = mois; } else S.dates.push({ d, m: mois });
        plage = false;
      } else if (m[9]) { plage = true; continue; }
      cur.b = i;
    }
    return R.length && R.every(r => r.plages.length) ? R : null;
  }
  /* le sélecteur vise-t-il le jour j ? null = date sans mois ambiguë */
  function vise(s, j, item) {
    if (s.jours.has(j.getUTCDay())) return true;
    const d = j.getUTCDate(), n = j.getUTCMonth() * 100 + d;
    for (const p of s.dates) {
      if (p.m == null) {
        if (p.d2 != null ? !(p.d <= p.d2 ? d >= p.d && d <= p.d2 : d >= p.d || d <= p.d2) : d !== p.d) continue;
        if (item.start && item.end && item.end - item.start > 62 * JOUR) return null;
        return true;
      }
      if (p.d2 == null) { if (n === p.m * 100 + p.d) return true; continue; }
      const a = p.m * 100 + p.d, b = p.m2 * 100 + p.d2;
      if (a <= b ? n >= a && n <= b : n >= a || n <= b) return true;
    }
    return false;
  }
  function actifD(R, t, item) {
    const s = [], pl = [], jours = [minuit(t), new Date(+minuit(t) - JOUR)];
    let oui = false;
    for (let k = 0; k < 2; k++) for (const r of R) {
      const j = jours[k], tous = !r.sel.jours.size && !r.sel.dates.length, v = tous || vise(r.sel, j, item), x = vise(r.exc, j, item);
      if (v === null || x === null) return null;
      if (!v || x) continue;
      if (!k) s.push([r.a, r.b]);
      for (const p of r.plages) {
        const b = bornes(p, j, item, 0); if (!b) return null;
        const n = (t - j) / 6e4; if (n >= b.d && n < b.f) { oui = true; pl.push(p); if (k) s.push([r.a, r.b]); }
      }
    }
    return { oui, s, v: pl };
  }

  /* ---------- Chronologie : ce qui touche le vol, avec les heures du NOTAM ---------- */
  /* instants où quelque chose peut changer entre a et b, avec ceux qui viennent du soleil */
  function coupures(plages, a, b, item, ete) {
    const c = {}, met = (t, sol) => { if (t > +a && t < +b) c[t] = c[t] === false ? false : !!sol; };
    if (plages.length) for (let j = +minuit(a) - JOUR; j < +b; j += JOUR) {
      met(j, false);
      const d = new Date(j), dec = ete && heureEte(d) ? -60 : 0;
      plages.forEach(p => { const o = bornes(p, d, item, dec); if (o) { met(j + o.d * 6e4, o.sd); met(j + o.f * 6e4, o.sf); } });
    }
    [item.start, item.perm || item.est ? null : item.end].forEach(t => { if (t) met(+t, false); });
    return c;
  }
  const COURT = ['janv.', 'févr.', 'mars', 'avr.', 'mai', 'juin', 'juil.', 'août', 'sept.', 'oct.', 'nov.', 'déc.'];
  /* « jusqu’à 17:30 », « jusqu’à lundi 07:00 », « jusqu’au 17 févr. 23:59 » ; le jour n'est écrit que s'il diffère de celui du vol.
     Sans fin connue : « à partir de 17:00 » si l'état commence pendant le vol, sinon « pendant tout le créneau ». */
  function periode(o, vol, env) {
    const j0 = minuit(vol), t = o.fin != null ? o.fin : o.de;
    if (t == null) return 'pendant tout le créneau';
    const d = new Date(t), n = Math.round((minuit(d) - j0) / JOUR), h = hm(Math.floor((t - minuit(d)) / 6e4)) + (env[t] ? ' env.' : '');
    const jour = k => NOMS[(d.getUTCDay() + k) % 7] + ' ', loin = Math.abs(n) >= 7;
    const quand = !n ? h
      : loin ? (d.getUTCDate() === 1 ? '1er' : d.getUTCDate()) + ' ' + COURT[d.getUTCMonth()] + ' ' + h
      : o.fin != null && t === +minuit(d) ? (n === 1 ? '' : jour(6)) + '24:00'                // minuit : « vendredi 24:00 », pas « samedi 00:00 »
      : jour(0) + h;
    return o.fin != null ? 'jusqu’' + (loin ? 'au ' : 'à ') + quand : 'à partir ' + (loin ? 'du ' : 'de ') + quand;
  }
  /* « AFIS hors horaires » → « Pas d’AFIS » ; « AFIS assuré » → « AFIS disponible ». Une condition entre parenthèses est gardée telle quelle. */
  function clair(t, suite) {
    const bas = x => /^[A-ZÉ][a-zé]/.test(x) ? x.charAt(0).toLowerCase() + x.slice(1) : x;
    const m = /^(?!Parking)(.+?) (?:non assurée?|hors horaires)((?:, auto-information \(A\/A\))?)$/.exec(t);
    const r = m ? 'Pas ' + (/^[aeiouyéh]/i.test(m[1]) ? 'd’' : 'de ') + bas(m[1]) + m[2] : t.replace(/(^| et )(.+?) assurée?(?= et |$|,| \()/g, '$1$2 disponible');
    return suite ? bas(r) : r;
  }
  /* etat(t) → { t, s } ou null. Renvoie { lignes, s } ou null si un moment du vol n'est pas lisible.
     Le vol choisit les lignes ; leurs heures de fin sont celles du NOTAM, cherchées jusqu'à 7 jours après le vol. */
  function chrono(etat, plages, vol, item, ete) {
    const a = +vol.deco, seul = !vol.atterr || +vol.atterr <= a, b = seul ? a + 1 : +vol.atterr;
    const s = [], garde = e => { s.push.apply(s, e.s); (e.v || []).forEach(p => { p.vu = true; }); };
    const essai = marge => {
      const x = plages.length ? a - marge : Math.min(a, item.start ? +item.start : a) - 1, y = plages.length ? b + marge : Math.max(b, item.end ? +item.end : b) + 1;
      const c = coupures(plages, x, y, item, ete), T = [x].concat(Object.keys(c).map(Number).sort((m, n) => m - n)), out = [];
      T.forEach((t, i) => {
        const e = etat(new Date(t)), fin = i + 1 < T.length ? T[i + 1] : null, d = out[out.length - 1], k = e ? e.t : null;
        if (d && d.t === k) { d.fin = fin; d.e.push([t, fin, e]); } else out.push({ t: k, de: i ? t : null, fin, e: [[t, fin, e]] });
      });
      /* « 0700-1500 » puis « 1501-0659 » : la minute entre les deux n'est pas un trou */
      for (let i = 1; i < out.length - 1; i++) if (out[i].t != null && out[i].fin - out[i].de <= 6e4) { out[i - 1].fin = out[i].fin; out.splice(i--, 1); if (out[i + 1] && out[i].t === out[i + 1].t) { out[i].fin = out[i + 1].fin; out[i].e = out[i].e.concat(out[i + 1].e); out.splice(i + 1, 1); } }
      const i0 = out.findIndex(o => o.fin == null || o.fin > a);
      return { c, out, x, i0, vus: out.filter(o => (o.fin == null || o.fin > a) && (o.de == null || o.de < b)) };
    };
    let r = essai(JOUR);
    if (plages.length && (r.vus[0].de == null || r.vus[r.vus.length - 1].fin == null)) r = essai(7 * JOUR);
    if (r.vus.some(o => o.t == null)) return null;
    r.vus.forEach(o => o.e.forEach(q => { if ((q[1] == null || q[1] > a) && q[0] < b) garde(q[0] < a ? etat(new Date(a)) || q[2] : q[2]); }));
    /* la fin n'est pas connue si le moment suivant est illisible */
    const ap = r.out[r.i0 + r.vus.length];
    return { s, lignes: r.vus.map((o, i) => {
      const fin = i < r.vus.length - 1 || !(ap && ap.t == null) ? o.fin : null;
      return { t: clair(o.t, i > 0), q: periode({ de: i ? o.de : null, fin }, vol.deco, r.c), suite: i > 0 };
    }) };
  }
  /* une ligne « 0800-1100 1500-1700 » dont seule la première plage sert : la seconde sort du gras */
  function sansAutres(s, R) {
    let l = s.slice();
    R.forEach(r => { if (r.plages.some(p => p.vu)) r.plages.forEach(p => {
      if (p.vu || p.a == null) return;
      l = [].concat.apply([], l.map(z => z[0] == null || p.b <= z[0] || p.a >= z[1] ? [z] : [[z[0], p.a], [p.b, z[1]]]));
    }); });
    return l;
  }
  /* zones en gras : triées et fusionnées, sans déborder sur les blancs */
  function zones(l, x) {
    const U = [];
    l.filter(s => s[0] != null && s[1] > s[0]).sort((a, b) => a[0] - b[0]).forEach(s => { const d = U[U.length - 1]; if (d && (s[0] <= d[1] || /^[\s:.,-]*$/.test(x.slice(d[1], s[0])))) d[1] = Math.max(d[1], s[1]); else U.push(s.slice()); });
    U.forEach((s, i) => {                                         // parenthèse coupée par un retour à la ligne
      const t = x.slice(s[0], s[1]), f = x.indexOf(')', s[1]);
      if ((t.match(/\(/g) || []).length > (t.match(/\)/g) || []).length && f > 0 && f - s[1] < 80 && !(U[i + 1] && U[i + 1][0] <= f)) s[1] = f + 1;
    });
    return U.map(s => { const t = x.slice(s[0], s[1]); return [s[0] + /^[\s:.,-]*/.exec(t)[0].length, s[1] - /[\s:,-]*$/.exec(t)[0].length]; }).filter(s => s[1] > s[0]);
  }

  const vigueur = (item, t) => !(item.start && t < item.start) && (item.perm || item.est || !item.end || t < item.end);

  function analyser(item, vol) {
    if (!vol || !vol.deco) return null;
    const code = item.q && item.q.code || '', q = code.slice(1, 3), zone = /^[RW]/.test(q);
    const jour = NOMS[vol.deco.getUTCDay()] + ' ' + vol.deco.getUTCDate();
    const rend = (l, s, d) => ({ ok: true, jour, lignes: l, spans: s || [], spansD: d || [] }), illisible = { ok: false, jour, lignes: [], spans: [], spansD: [] };
    const oui = zone ? 'Zone active' : 'NOTAM actif', non = zone ? 'Zone non active' : 'NOTAM inactif';
    if (item.schedule) {
      const x = plat(item.schedule), R = lireD(x); if (!R) return illisible;
      const e = t => { const o = actifD(R, t, item); return o && { t: o.oui && vigueur(item, t) ? oui : non, s: o.s, v: o.v }; };
      const c = chrono(e, [].concat.apply([], R.map(r => r.plages)), vol, item, false);
      return c ? rend(c.lignes, [], zones(sansAutres(c.s, R), x)) : illisible;
    }
    const x = plat(item.text || '');
    const activ = zone && /(?:CA|LW)$/.test(code) && !/ACTIVABLE|TRIGGER/.test(x);      // zone réellement activée, pas créée ni « activable »
    if ((SERVICES[q] || activ) && /\d{4} ?- ?(?:\d{4}|SS)|SR ?- ?(?:\d{4}|SS)/.test(x) && !/AU LIEU DE/.test(x)) {
      const L = lire(x), rffs = q === 'FF', B = [];
      L.regles.forEach(r => { if (r.plages.length && B.indexOf(r.bloc) < 0) B.push(r.bloc); });
      if (B.length) {
        const titre = x.split(/:|\n\n/)[0], G = rffs ? [new Set(L.regles.map(r => r.bloc))] : B.map(b => new Set([b]));
        const lignes = [], s = [];
        const suites = G.map(g => {
          const lab = rffs ? '' : (L.regles.filter(r => g.has(r.bloc))[0].label || '');
          return [{ g, nom: nommer(G.length > 1 && lab ? lab : titre + ' ' + lab, q) }];
        });
        /* TWR et AFIS se relaient : un seul service ATS, une seule chronologie */
        const ats = suites.filter(u => /^(?:TWR|AFIS)$/.test(u[0].nom.n));
        if (ats.some(u => u[0].nom.n === 'TWR') && ats.some(u => u[0].nom.n === 'AFIS')) {
          const i = suites.indexOf(ats[0]), uni = [].concat.apply([], ats);
          ats.forEach(u => suites.splice(suites.indexOf(u), 1)); suites.splice(i, 0, uni);
        }
        for (const u of suites) {
          const pl = [].concat.apply([], L.regles.filter(r => u.some(o => o.g.has(r.bloc))).map(r => r.plages));
          const c = chrono(t => {
            if (!vigueur(item, t)) return { t: non, s: [] };
            const o = etatA(L, t, item); return o && Object.assign(relais(u.map(k => ({ nom: k.nom, e: decrire(L, o, k.nom, rffs, k.g) }))), { v: o.v });
          }, pl, vol, item, L.ete);
          if (!c) return illisible;
          c.lignes.forEach(l => { if (!lignes.some(o => o.t === l.t && o.q === l.q)) lignes.push(l); }); s.push.apply(s, c.s);
        }
        return rend(lignes, zones(sansAutres(s, L.regles), x));
      }
    }
    /* zone activée par les seules dates de début et de fin */
    if (zone && /(?:CA|LW)$/.test(code) && item.start && item.end && !item.perm && !/ACTIVABLE|ACTIVITE REELLE|INFO(?:RMATION)? (?:D')?ACTIVITE|TRIGGER|MODIFI|HORAIRE|\d{4} ?- ?\d{4}/.test(x)) {
      const c = chrono(t => ({ t: vigueur(item, t) ? oui : non, s: [] }), [], vol, item, false);
      return c && rend(c.lignes);
    }
    return null;
  }

  const api = { analyser, soleil, lire: t => lire(plat(t)) };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  return api;
})();
