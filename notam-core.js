'use strict';
/* Noyau NOTAM : lecture du briefing imprimé de SOFIA-Briefing (PIB), rangement par catégorie, surlignage. Aucune dépendance DOM. */
const NotamCore = (() => {
  const pad = n => String(n).padStart(2, '0');
  const MONTHS = ['janv.', 'févr.', 'mars', 'avr.', 'mai', 'juin', 'juil.', 'août', 'sept.', 'oct.', 'nov.', 'déc.'];

  function fmtDate(d) {
    if (!d) return '—';
    return pad(d.getUTCDate()) + ' ' + MONTHS[d.getUTCMonth()] + ' ' + pad(d.getUTCHours()) + ':' + pad(d.getUTCMinutes()) + 'Z';
  }

  /* ---------- Catégories, dans l'ordre d'affichage ---------- */
  const CATEGORIES = [
    { id: 'aerodrome', label: 'Aérodromes', tone: 'ink' },
    { id: 'sup_on', label: 'SUP AIP actifs', tone: 'red' },
    { id: 'sup_maybe', label: 'SUP AIP potentiellement actifs', tone: 'amber' },
    { id: 'sup_off', label: 'SUP AIP inactifs', tone: 'slate' },
    { id: 'zones_on', label: 'Zones actives', tone: 'red' },
    { id: 'parachute', label: 'Zone de parachutage', tone: 'blue' },
    { id: 'treuil', label: 'Treuillage', tone: 'olive' },
    { id: 'aeromodel', label: 'Zone aéromodélisme', tone: 'green' },
    { id: 'radio', label: 'Radiocommunications', tone: 'violet' },
    { id: 'obstacle', label: 'Obstacle', tone: 'brown' },
    { id: 'other', label: 'Autre', tone: 'grey' },
    { id: 'autres_ad', label: 'Autres aérodromes (en route)', tone: 'slate' },
    { id: 'nonfact', label: 'Non facteurs', tone: 'grey' }
  ];
  /* Marqueurs d'importance des NOTAM d'aérodrome */
  const LEVELS = [
    { id: 'red', label: 'Rouge', hint: 'aérodrome inaccessible' },
    { id: 'orange', label: 'Orange', hint: 'fort impact sur le vol' },
    { id: 'yellow', label: 'Jaune', hint: 'impact mineur' },
    { id: 'grey', label: 'Gris', hint: 'information' }
  ];
  const CAT = {};
  CATEGORIES.forEach(c => { CAT[c.id] = c; });

  /* ---------- Champs d'un NOTAM ---------- */
  const ORDER_PIB = ['A', 'Q', 'D', 'E', 'F', 'G']; /* dans le PIB, A) précède Q) */

  function parseQ(s) {
    if (!s) return null;
    const p = s.replace(/\s+/g, '').split('/');
    if (p.length < 2) return null;
    const lo = /^\d{3}$/.test(p[5] || '') ? parseInt(p[5], 10) : null;
    const up = /^\d{3}$/.test(p[6] || '') ? parseInt(p[6], 10) : null;
    const g = /^(\d{2})(\d{2})([NS])(\d{3})(\d{2})([EW])(\d{3})$/.exec(p[7] || '');
    const pos = g ? { lat: (+g[1] + g[2] / 60) * (g[3] === 'S' ? -1 : 1), lon: (+g[4] + g[5] / 60) * (g[6] === 'W' ? -1 : 1), r: +g[7] } : null;
    return { fir: p[0], code: /^Q[A-Z]{4}$/.test(p[1]) ? p[1] : '', lower: lo, upper: up, pos: pos };
  }

  /* ---------- Géométrie : contours exacts du texte E), sinon cercle du champ Q ---------- */
  const COORD_RE = /(\d{4}(?:\d{2})?(?:[.,]\d+)?)\s*([NS])[\s,\/\-–]*(\d{5}(?:\d{2})?(?:[.,]\d+)?)\s*([EW])/g;   // « 484033N 0012602E », « 452841.71N / 0040241.76E »
  function toDeg(v, hem) {
    const dl = (hem === 'N' || hem === 'S') ? 2 : 3;
    v = v.replace(',', '.');
    const sec = v.split('.')[0].length > dl + 2;             // sans secondes, les décimales sont celles des minutes
    const d = +v.slice(0, dl), m = +(sec ? v.slice(dl, dl + 2) : v.slice(dl)), s = sec ? +v.slice(dl + 2) : 0;
    if (m >= 60 || s >= 60) return null;
    const x = d + m / 60 + s / 3600;
    return (hem === 'S' || hem === 'W') ? -x : x;
  }
  /* Rayon (NM) du cercle centré sur la position citée entre deb et fin : écrit avant (« CERCLE DE 1NM DE RAYON CENTRE SUR <psn> »)
     ou après, jusqu'à la position suivante (« PSN : <psn>. CERCLE DE 1NM DE RAYON CENTRE SUR PSN »). 0 si aucun rayon n'est donné. */
  const VAL = '(\\d+(?:[.,]\\d+)?)\\s*(NM|KM|METRES?|M)(?![A-Z])';
  const RAYON_MOT = new RegExp('(?:RAYON|RADIUS)(?!\\s*DE\\s*(?:VIRAGE|BRAQUAGE|GIRATION))\\s*(?:DE\\s*|OF\\s*|MAX\\w*\\s*|[:=]\\s*)*' + VAL);
  const RAYON_AVANT = [RAYON_MOT, new RegExp(VAL + '\\s*(?:DE\\s*RAYON|RADIUS)'), /(\d+(?:[.,]\d+)?)\s*(NM|KM)\b[^.]{0,40}(?:CENTR[EÉ]E?\s*(?:SUR|AUTOUR)|CENTER)/];
  const RAYON_APRES = [new RegExp(VAL + '\\s*(?:DE\\s*)?RAYON(?!\\s*DE\\s*(?:VIRAGE|BRAQUAGE|GIRATION))'), RAYON_MOT, new RegExp('(?:CERCLE|CIRCLE)\\s*(?:DE|OF)?\\s*' + VAL + '\\s*CENTR')];
  function toNm(v, u) { const r = parseFloat(String(v).replace(',', '.')); return u === 'KM' ? r / 1.852 : (/^M/.test(u) ? r / 1852 : r); }
  function rayonDe(t, deb, fin, suivante) {
    const cherche = function (x, res) { for (let i = 0; i < res.length; i++) { const m = res[i].exec(x); if (m) return toNm(m[1], m[2]); } return 0; };
    return cherche(t.slice(Math.max(0, deb - 160), deb).toUpperCase(), RAYON_AVANT)
      || cherche(t.slice(fin, Math.min(fin + 250, suivante == null ? t.length : suivante)).toUpperCase(), RAYON_APRES);
  }

  /* positions données par rapport à un aérodrome : « RDL 145/4NM LFKG », « CERCLE DE 3NM DE RAYON CENTRE SUR LFOA ARP » */
  function refShapes(it, out) {
    const t = ((it.fields && it.fields.E) || it.text || '').replace(/\s+/g, ' ').toUpperCase();
    let m, pts = [];
    const re = /(?:RDL|RADIAL|R)\s*(\d{1,3})\s*°?\s*\/\s*(\d+(?:[.,]\d+)?)\s*(NM|KM)?\s*(?:DE\s+|DU\s+|ARP\s+|DE\s+L['’]?ARP\s+(?:DE\s+)?)*(LF[A-Z]{2})\b/g;
    while ((m = re.exec(t))) { const p = rdlPoint(m[4], parseInt(m[1], 10), toNm(m[2], m[3])); if (p) pts.push({ lat: p.lat, lon: p.lon, at: m.index, end: re.lastIndex }); }
    const rc = /(\d+(?:[.,]\d+)?)\s*(NM|KM|M)\s+(?:DE\s+RAYON\s+)?CENTR[ÉE]E?\s+SUR\s+(?:L['’]?ARP\s+(?:DE\s+)?|ARP\s+)?(LF[A-Z]{2})\b(?!\s*\d)/g;
    while ((m = rc.exec(t))) { const a = AD_POS[m[3]]; if (a) out.shapes.push({ t: 'circle', lat: a[0], lon: a[1], r: toNm(m[1], m[2]) }); }
    if (out.shapes.length) return;
    // un contour seulement si les positions se suivent ; des obstacles cités un par un restent des points
    const suite = pts.length >= 3 && pts.every(function (p, i) { return !i || /^[\s,;\-–—]*(?:(?:ET|PUIS)\s+)?$/.test(t.slice(pts[i - 1].end, p.at)); });
    if (suite) out.shapes.push({ t: 'poly', p: pts.map(function (p) { return [p.lat, p.lon]; }) });
    else pts.forEach(function (p, i) { out.shapes.push({ t: 'circle', lat: p.lat, lon: p.lon, r: rayonDe(t, p.at, p.end, pts[i + 1] && pts[i + 1].at) }); });
  }

  /* points d'un arc autour de c, de a à b (horaire : true / false ; null = le plus court) */
  function arcPts(a, b, c, horaire) {
    const k = Math.cos(c.lat * Math.PI / 180);
    const xy = function (p) { return [(p.lon - c.lon) * k * 60, (p.lat - c.lat) * 60]; };
    const pa = xy(a), pb = xy(b), a0 = Math.atan2(pa[0], pa[1]), a1 = Math.atan2(pb[0], pb[1]);
    const r = (Math.hypot(pa[0], pa[1]) + Math.hypot(pb[0], pb[1])) / 2, T = 2 * Math.PI, mod = function (x) { return ((x % T) + T) % T; };
    if (horaire == null) horaire = mod(a1 - a0) <= Math.PI;
    let bal = horaire ? mod(a1 - a0) : -mod(a0 - a1);
    if (Math.abs(bal) < 1e-9) bal = horaire ? T : -T;
    const n = Math.max(2, Math.floor(Math.abs(bal) * 180 / Math.PI / 5)), out = [];
    for (let i = 1; i < n; i++) { const g = a0 + bal * i / n; out.push([c.lat + r * Math.cos(g) / 60, c.lon + r * Math.sin(g) / (60 * k)]); }
    return out;
  }

  function geoOf(it) {
    const q = it.q && it.q.pos ? it.q.pos : null;
    const out = { q: q, shapes: [], exact: false };
    // « AU LIEU DE : » (ancienne version citée par un NOTAM qui modifie un SUP AIP) : ces coordonnées ne sont plus valables
    const t = (it.fields.E || '').replace(/\s*\n\s*/g, '').replace(/AU\s*LIEU\s*DE\s*:[\s\S]*?(?=-{5,}|MODIFICATION\s*\d|$)/g, ' ');
    const hits = [];
    let m;
    COORD_RE.lastIndex = 0;
    while ((m = COORD_RE.exec(t))) {
      const lat = toDeg(m[1], m[2]), lon = toDeg(m[3], m[4]);
      if (lat == null || lon == null || lat < 30 || lat > 62 || lon < -20 || lon > 30) continue;
      hits.push({ lat: lat, lon: lon, at: m.index, end: m.index + m[0].length });
    }
    /* sommets à la suite ; « ARC [ANTI-]HORAIRE DE 0.8NM DE RAYON CENTRE SUR <centre>, <fin> » : le centre n'est pas un sommet,
       l'arc est tracé du sommet précédent jusqu'à <fin> (sens non précisé : le plus court) */
    const SEP = /^[\s,\-–—]*$/;
    const ARC = /^[\s,\-–—]*(?:PUIS\s+|THEN\s+)?(?:UN\s+|AN\s+)?ARC\s+(?:DE\s+CERCLE\s+)?(?:(ANTI[\s-]?HORAIRE|HORAIRE|ANTI[\s-]?CLOCKWISE|COUNTER[\s-]?CLOCKWISE|CLOCKWISE)\s+)?(?:DE\s+|OF\s+|RADIUS\s+)?(\d+(?:[.,]\d+)?)\s*(NM|KM|M)\s+(?:DE\s+RAYON\s+|RADIUS\s+)?(?:CENTR[EÉ]E?\s+SUR|CENT(?:RED|ERED)\s+ON)\s*(?:LE\s+POINT\s*)?$/;
    const runs = [];
    let pend = null, prev = null;
    hits.forEach(function (h) {
      const last = runs[runs.length - 1], gap = prev ? t.slice(prev.end, h.at) : '';
      const am = last && !pend && ARC.exec(gap);
      if (am) { pend = { c: h, dir: am[1] ? !/ANTI|COUNTER/.test(am[1]) : null }; prev = h; return; }
      if (pend && SEP.test(gap)) {
        const a = last[last.length - 1];
        arcPts(a, h, pend.c, pend.dir).forEach(function (p) { last.push({ lat: p[0], lon: p[1], arc: true }); });
        last.push(h);
      } else if (pend) { runs.push([pend.c]); runs.push([h]); }   // arc mal formé : le centre redevient un point
      else if (last && SEP.test(gap)) last.push(h);
      else runs.push([h]);
      pend = null; prev = h;
    });
    if (pend) runs.push([pend.c]);
    runs.forEach(function (r) {
      if (r.length >= 3) {
        const p = r.map(function (h) { return [h.lat, h.lon]; });
        out.shapes.push({ t: 'poly', p: p });
      } else {
        r.forEach(function (h) {
          const n = hits[hits.indexOf(h) + 1];
          out.shapes.push({ t: 'circle', lat: h.lat, lon: h.lon, r: rayonDe(t, h.at, h.end, n && n.at) });
        });
      }
    });
    if (!out.shapes.length) refShapes(it, out);
    out.exact = out.shapes.length > 0;
    if (!out.exact && q && q.r < 999) out.shapes.push({ t: 'circle', lat: q.lat, lon: q.lon, r: 0 });
    return out;
  }

  function splitFields(body) {
    const re = /^[ \t]*([QABCDEFG])\)[ \t]*/gm;
    const marks = [];
    let last = -1, m;
    while ((m = re.exec(body))) {
      const k = ORDER_PIB.indexOf(m[1]);
      if (k > last) { marks.push({ L: m[1], at: m.index, from: re.lastIndex }); last = k; }
    }
    const f = {};
    marks.forEach((mk, i) => {
      const to = i + 1 < marks.length ? marks[i + 1].at : body.length;
      f[mk.L] = body.slice(mk.from, to).replace(/\s+$/, '').replace(/^\s+/, '');
    });
    return f;
  }

  function makeItem(o) {
    const f = o.fields;
    const it = {
      id: o.id, origin: o.origin || '', q: parseQ(f.Q), fields: f,
      locs: (f.A || '').split(/[\s,]+/).filter(x => /^[A-Z]{4}$/.test(x)),
      start: o.start, end: o.end, perm: !!o.perm, est: !!o.est,
      schedule: f.D || '', text: (f.E || '').replace(/[ \t]+\n/g, '\n').trim(),
      lowerTxt: f.F || '', upperTxt: f.G || '',
      place: o.place || '', section: o.section || '', major: o.major || '',
      area: o.area || 'route', role: o.role || '',
      dupes: 0, raw: o.raw || ''
    };
    it.geo = geoOf(it);
    return it;
  }

  /* ---------- Format imprimé de SOFIA-Briefing (PIB) ---------- */
  const ID_RE = /^(\s*)([A-Z]{4})-([A-Z]\d{4}\/\d{2})\s*$/;
  const FOOT_RE = /^\s*SIA France - SOFIA-Briefing\b.*$/i;
  const PAGE_RE = /^\s*\d+\s*\/\s*\d+\s*$/;
  const MAJOR_RE = /^\s*(?:EN-ROUTE|A[ÉE]RODROMES?|ROUTES?)\s*$/i;
  const SECTION_RE = /^\s*(?:ORGANISATION DE L.ESPACE A[ÉE]RIEN ET PROC[ÉE]DURES|SERVICES DE LA CIRCULATION A[ÉE]RIENNE ET VOLMET|INSTALLATIONS DE COMMUNICATION ET DE SURVEILLANCE|GNSS - INSTALLATIONS DE RADIONAVIGATION|RESTRICTIONS DE L.ESPACE A[ÉE]RIEN|AVERTISSEMENTS|OBSTACLES|AUTRES INFORMATIONS)\s*$/i;
  const AD_MAJOR_RE = /^\s*A[ÉE]RODROMES\s+S[ÉE]LECTIONN[ÉE]S\s*$/i;
  const AD_ROLE_RE = /^\s*A[ÉE]RODROMES?\s+(?:DE|D['’])\s*\S.*$/i;
  const AD_SECTION_RE = /^\s*(?:INSTALLATIONS ET SERVICES|AIRE DE (?:MANŒUVRE|MANOEUVRE|MOUVEMENT|TRAFIC)|BALISAGE|PROC[ÉE]DURES|M[ÉE]T[ÉE]OROLOGIE ET [ÉE]QUIPEMENTS|OBSTACLES|AIDES?\b.*|ORGANISATION\b.*|AIRE\b.*|SERVICES\b.*)\s*$/i;
  const PLACE_RE = /^\s*([A-Z]{2}[A-Z0-9]{2})\s+(?!-)[A-Z]/;
  const DU_RE = /DU:\s*(\d{2}) (\d{2}) (\d{4}) (\d{2}):(\d{2})\s+AU:\s*(?:(\d{2}) (\d{2}) (\d{4}) (\d{2}):(\d{2})|PERM)(\s*EST)?/;
  const indentOf = l => /^ */.exec(l)[0].length;

  function parseHeader(text) {
    const t = String(text || '').replace(/\f/g, '\n');
    const cut = t.search(/^\s*(?:(?:EN-ROUTE|A[ÉE]RODROMES?)\s*|[A-Z]{4}-[A-Z]\d{4}\/\d{2}\s*)$/m);
    const chunk = (cut >= 0 ? t.slice(0, cut) : t.slice(0, 2500)).slice(0, 3000);
    if (!/Date et Heure de production|R[èe]gle de vol|^\s*PIB\b/im.test(chunk)) return null;
    const h = { title: (chunk.split('\n').map(s => s.trim()).filter(Boolean)[0] || ''), production: null, departure: null, durationMin: null, to: null, firs: [] };
    const dre = /(\d{2})-(\d{2})-(\d{4})\s+(\d{2}):(\d{2})/g;
    const ds = [];
    let m;
    while ((m = dre.exec(chunk)) && ds.length < 2) ds.push({ at: m.index + m[0].length, d: new Date(Date.UTC(+m[3], +m[2] - 1, +m[1], +m[4], +m[5])) });
    if (ds[0]) h.production = ds[0].d;
    if (ds[1]) {
      h.departure = ds[1].d;
      const dm = /(?:^|\s)(\d{4})(?=\s|$)/.exec(chunk.slice(ds[1].at));
      if (dm) {
        const n = parseInt(dm[1], 10);
        h.durationMin = Math.floor(n / 100) * 60 + (n % 100);
        h.to = new Date(h.departure.getTime() + h.durationMin * 60000);
      }
    }
    const lm = /Liste des FIR/i.exec(chunk);
    if (lm) h.firs = chunk.slice(lm.index + lm[0].length).match(/\b[A-Z]{4}\b/g) || [];
    return h;
  }

  /* classe des lignes de titre en {major, section, place} */
  function applyHeadings(lines, ctx) {
    const out = Object.assign({ area: 'route', role: '' }, ctx);
    let placeOpen = false;
    lines.forEach(l => {
      const t = l.trim();
      if (!t) return;
      if (AD_MAJOR_RE.test(t)) { out.major = t; out.area = 'ad'; out.role = ''; out.section = ''; out.place = ''; placeOpen = false; return; }
      if (MAJOR_RE.test(t)) { out.major = t; out.area = 'route'; out.role = ''; out.section = ''; out.place = ''; placeOpen = false; return; }
      if (AD_ROLE_RE.test(t)) { out.area = 'ad'; if (!out.major) out.major = t; }
      if (out.area === 'ad') {
        placeOpen = false;
        if (AD_ROLE_RE.test(t)) { out.role = t; out.place = ''; out.section = ''; return; }
        if (!AD_SECTION_RE.test(t) && PLACE_RE.test(t)) { out.place = t; out.section = ''; return; }
        out.section = t; return;
      }
      if (SECTION_RE.test(t)) { out.section = t; out.place = ''; placeOpen = false; return; }
      if (PLACE_RE.test(t)) { out.place = t; placeOpen = true; return; }
      if (placeOpen && / FIR\b/.test(out.place) && /^[A-ZÉÈ' -]+$/.test(t)) { out.place += ' ' + t; return; }
      placeOpen = false;
      out.section = t; out.place = '';
    });
    return out;
  }

  /* sépare le texte d'un NOTAM des titres qui le suivent (indentation, ou ligne vide + titre reconnu) */
  function splitTrailingHeadings(lines, baseIndent, hasIndent, nextLocs) {
    let end = lines.length;
    while (end > 0 && !lines[end - 1].trim()) end--;
    let j = end;
    if (hasIndent) {
      let k = end;
      while (k > 0) {
        const l = lines[k - 1];
        if (!l.trim()) { k--; continue; }
        if (indentOf(l) < baseIndent - 2) k--; else break;
      }
      j = k;
      while (j < end && !lines[j].trim()) j++;
      if (j >= end) j = end;
    } else {
      let b = -1;
      for (let i = end - 1; i >= 0; i--) if (!lines[i].trim()) { b = i; break; }
      if (b >= 0) {
        const cand = lines.slice(b + 1, end);
        let ok = cand.length > 0, placeOpen = false;
        cand.forEach(l => {
          const t = l.trim();
          if (MAJOR_RE.test(t) || SECTION_RE.test(t)) { placeOpen = false; return; }
          const pm = PLACE_RE.exec(t);
          if (pm && nextLocs && nextLocs.indexOf(pm[1]) >= 0 && !/[0-9:.]/.test(t)) { placeOpen = true; return; }
          if (placeOpen && /^[A-ZÉÈÀ' -]+$/.test(t)) return;
          ok = false;
        });
        if (ok) j = b + 1;
      }
    }
    let keep = j;
    while (keep > 0 && !lines[keep - 1].trim()) keep--;
    return { body: lines.slice(0, keep), heads: lines.slice(j, end) };
  }

  function parsePib(text) {
    const src = String(text || '').replace(/\r\n?/g, '\n').replace(/\f/g, '\n').split('\n');
    const lines = [];
    let seenId = false;
    for (let i = 0; i < src.length; i++) {
      if (ID_RE.test(src[i])) seenId = true;
      /* en-tête « PIB FIR / PIB Aérodromes » d'un fichier suivant (briefings mis bout à bout) :
         on le saute jusqu'au premier titre ou NOTAM, sinon il se colle au dernier NOTAM du fichier précédent */
      if (seenId && /^\s*PIB\b/.test(src[i]) && src.slice(i + 1, i + 4).some(l => /Date et Heure de production/i.test(l))) {
        let k = i + 1;
        while (k < src.length && !(ID_RE.test(src[k]) || MAJOR_RE.test(src[k]) || AD_MAJOR_RE.test(src[k]) || AD_ROLE_RE.test(src[k]))) k++;
        lines.push('');
        i = k - 1;
        continue;
      }
      if (FOOT_RE.test(src[i])) {
        lines.push('');
        let k = i + 1;
        while (k < src.length && !src[k].trim()) k++;
        if (k < src.length && PAGE_RE.test(src[k])) i = k;
        continue;
      }
      lines.push(src[i]);
    }
    const blocks = [];
    const pre = [];
    let cur = null;
    lines.forEach(l => {
      const m = ID_RE.exec(l);
      if (m) { cur = { origin: m[2], id: m[3], indent: m[1].length, lines: [] }; blocks.push(cur); return; }
      if (cur) cur.lines.push(l); else pre.push(l);
    });
    const hasIndent = blocks.some(b => b.indent > 0);
    const header = parseHeader(pre.join('\n'));
    const firstMajor = pre.findIndex(l => MAJOR_RE.test(l) || AD_MAJOR_RE.test(l) || AD_ROLE_RE.test(l));
    const preHeads = firstMajor >= 0 ? pre.slice(firstMajor) : [];

    let ctx = applyHeadings(preHeads, { major: '', section: '', place: '', area: 'route', role: '' });
    const items = [];
    blocks.forEach((b, i) => {
      const next = blocks[i + 1];
      const nextLocs = next ? (() => {
        const al = next.lines.find(l => /^\s*A\)/.test(l));
        return al ? al.replace(/^\s*A\)/, '').trim().split(/[\s,]+/) : [];
      })() : [];
      const sp = splitTrailingHeadings(b.lines, b.indent, hasIndent, nextLocs);
      const itemCtx = ctx;
      ctx = applyHeadings(sp.heads, ctx);

      const body = sp.body.slice();
      const du = body.findIndex(l => /^\s*DU:/.test(l));
      let start = null, end = null, perm = false, est = false;
      if (du >= 0) {
        const dm = DU_RE.exec(body[du]);
        if (dm) {
          start = new Date(Date.UTC(+dm[3], +dm[2] - 1, +dm[1], +dm[4], +dm[5]));
          if (dm[6]) end = new Date(Date.UTC(+dm[8], +dm[7] - 1, +dm[6], +dm[9], +dm[10])); else perm = true;
          est = !!dm[11];
        }
        body.splice(du, 1);
      }
      const first = body.find(l => l.trim());
      const base = first ? indentOf(first) : 0;
      const txt = body.map(l => l.slice(Math.min(base, indentOf(l)))).join('\n');
      items.push(makeItem({
        id: b.id, origin: b.origin, fields: splitFields(txt), raw: txt.trim(), start, end, perm, est,
        place: itemCtx.place, section: itemCtx.section, major: itemCtx.major, area: itemCtx.area, role: itemCtx.role
      }));
    });
    return { items, header };
  }

  function parse(text) {
    const r = parsePib(String(text || ''));
    const map = new Map(), items = [];
    let dup = 0;
    r.items.forEach(it => {
      const key = it.origin + '-' + it.id;
      const seen = map.get(key);
      if (seen) {
        it.locs.forEach(l => { if (seen.locs.indexOf(l) < 0) seen.locs.push(l); });
        seen.dupes += 1; dup += 1;
        return;
      }
      map.set(key, it); items.push(it);
    });
    return { items, header: r.header, dup };
  }

  /* ---------- Rangement par catégorie ---------- */
  const normText = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().replace(/\s+/g, ' ');
  const RE_SUP = /SUP[ -]*AIP/;
  const RE_TRIGGER = /NOTAM[ -]*TRIGGER/;
  /* « activable par NOTAM » et ses variantes : ACTIVABLES / ACTIVEES / ACTIVATION ANNONCEE / PREVISION D'ACTIVITE PAR NOTAM */
  const RE_BYNOTAM = /(?:ACTIV|ANNONC)[^]{0,90}?PAR NOTAM/;
  const RE_SUP_ACTIVE = /SUP[ -]*AIP(?: AIRAC)?(?: [0-9]+\/[0-9]+)? (?:ACTIFS?|ACTIVES?|ACTIVEES?)\b|\b(?:ACTIFS?|ACTIVES?|ACTIVEES?) (?:SUP[ -]*AIP)/;
  const RE_ZTEMP = /ZONES? (?:REGLEMENTEES?|INTERDITES?) TEMPORAIRES?|ZONES? TEMPORAIREMENT (?:REGLEMENTEES?|INTERDITES?)|\bZ(?:RT|IT)\b/;
  const RE_ZACT = /\b(?:LF-?[RDP] ?\d+|R ?\d{1,3}[A-Z]?|RTBA|AIRFORCE)\b[^]{0,200}?\bACT(?:IVE|IVEE|IVES|IVEES)?\b/;
  const RE_PARACHUTE = /PARACHUT|\bPJE\b|LARGAGE/;
  const RE_TREUIL = /\bTREUILLAGES?\b|\bWINCH(?:ING\b|[ -]LAUNCH)/;   // mot entier : pas « hélitreuillage »
  const RE_AEROMODEL = /AEROMODEL|MODELES? REDUITS?/;

  const RE_HS = /HORS SERVICE|INUTILISABLES?|\bINOP\b|INOPERANT|INDISPONIBLES?|\bU\/S\b|NON DISPONIBLES?|NON ASSURE|NON UTILISABLES?|DEGRADE|INTERROMPU|UNSERVICEABLE/;
  const RE_CLOSED = /FERME|\bCLSD\b|CLOSED/;
  const RE_AD_CLOSED = /(?:AERODROME|\bAD\b|PLATEFORME|TERRAIN) (?:EST )?(?:FERME|NON UTILISABLE|INUTILISABLE|CLSD|CLOSED)|FERME(?:E)? A LA CIRCULATION AERIENNE|TOUTES (?:LES )?PISTES (?:SONT )?(?:FERMEES|NON UTILISABLES)|TOUS LES MOUVEMENTS (?:SONT )?INTERDITS/;
  const RE_UNPAVED = /NON REVETUE|HERBE|GAZON|UNPAVED|\bGRASS\b/;
  const RE_TWY = /\b(?:TWY|TAXIWAY|VOIE DE ROULAGE|VOIES? DE CIRCULATION)\b/;
  const RE_RWY = /\b(?:PISTE|RWY|RUNWAY)\b/;
  const RE_FREQCHG = /FREQ|\bMHZ\b|KHZ/;

  /* ---------- Profil de l'avion ---------- */
  const PROFILE = {
    runwayMain: 1600, runwayAlt: 1000, rffsMin: 2, maxFL: 250,
    approaches: 'ILS, VOR, RNP (LNAV/VNAV compris), hors NDB', fuel: 'F-34, JET A1, JP-8'
  };
  const WEEK = ['LUN', 'MAR', 'MER', 'JEU', 'VEN', 'SAM', 'DIM'];
  const RE_DAYS = /((?:LUN|MAR|MER|JEU|VEN|SAM|DIM)(?:\s*(?:-|,|ET)\s*(?:LUN|MAR|MER|JEU|VEN|SAM|DIM))*)\s*:\s*((?:\d{4}\s*-\s*\d{4}\s*)+)/g;

  /* Niveaux RFFS lus dans le NOTAM : ranges[jour 0=lundi] = [[début, fin] en minutes UTC] pour les niveaux >= rffsMin */
  function rffsRanges(x) {
    const ranges = [[], [], [], [], [], [], []];
    let found = false;
    x.split(/NIVEAUX?\s*(?=\d)/).slice(1).forEach(chunk => {
      const lvl = parseInt(chunk, 10);
      if (!(lvl >= PROFILE.rffsMin)) return;
      if (/\bH24\b/.test(chunk)) { ranges.forEach(r => r.push([0, 1440])); found = true; }
      let m;
      RE_DAYS.lastIndex = 0;
      while ((m = RE_DAYS.exec(chunk))) {
        const toks = m[1].match(/LUN|MAR|MER|JEU|VEN|SAM|DIM/g).map(d => WEEK.indexOf(d));
        let days = toks;
        if (/-/.test(m[1]) && toks.length === 2) { days = []; for (let d = toks[0]; d <= toks[1]; d++) days.push(d); }
        const times = m[2].match(/\d{4}\s*-\s*\d{4}/g).map(t => { const q = t.replace(/\s/g, '').split('-'); return [q[0], q[1]]; });
        days.forEach(d => times.forEach(t => {
          const a = parseInt(t[0].slice(0, 2), 10) * 60 + parseInt(t[0].slice(2), 10);
          let b = parseInt(t[1].slice(0, 2), 10) * 60 + parseInt(t[1].slice(2), 10);
          if (b >= 1439) b = 1440;
          if (b > a) ranges[d].push([a, b]);
          else { ranges[d].push([a, 1440]); ranges[(d + 1) % 7].push([0, b]); }
        }));
        found = true;
      }
    });
    return found ? ranges : null;
  }
  function rffsCovered(ranges, item, win) {
    const from = Math.max(win.from.getTime(), item.start ? item.start.getTime() : 0);
    const to = Math.min(win.to.getTime(), item.perm || !item.end ? Infinity : item.end.getTime());
    for (let t = from; t <= to; t += 600000) {
      const d = new Date(t), day = (d.getUTCDay() + 6) % 7, mn = d.getUTCHours() * 60 + d.getUTCMinutes();
      if (!ranges[day].some(r => mn >= r[0] && mn < r[1])) return false;
    }
    return true;
  }

  /* Approches : lesquelles sont utilisables avec cet avion ? Toutes (LNAV/VNAV compris) sauf NDB */
  function approachInfo(x) {
    const useful = /\b(?:ILS|LOC|LOCALIZER|VOR|LPV|LP|LNAV|VNAV|RNP|RNAV)\b/.test(x);
    return { useful, unusable: !useful && /\bNDB\b/.test(x) };
  }

  const RE_JET = /\bJET\b|JET ?A-?1|\bF-?34\b|JP-?8|KEROSENE|\bTR0\b/;
  const RE_AVGAS = /AVGAS|100 ?LL|\bUL ?91\b|MOGAS|\bSP ?9[58]\b/;
  const RE_SHORT = /RACCOURCI|REDUIT|\bTORA\b|\bTODA\b|\bASDA\b|\bLDA\b|DISTANCES? DECLAREES|LONGUEUR/;

  /* Marqueur d'un NOTAM d'aérodrome : rouge = inaccessible pour ton avion, orange = fort impact, jaune = impact mineur, gris = information ou sans objet pour ton avion */
  function adLevel(item, x, subj, ctx) {
    const q = item.q && item.q.code || '';
    const f = subj.charAt(0), hs = RE_HS.test(x), closed = RE_CLOSED.test(x);
    const main = /DEPART|ARRIVEE|DESTINATION/.test(normText(item.role));
    if (RE_AD_CLOSED.test(x) || /^QFALC$/.test(q)) return { id: 'red', why: 'Aérodrome fermé ou inutilisable' };

    /* Aérodrome inutilisable comme dégagement */
    if (/NE PEUT (?:PAS )?ETRE (?:CHOISI|UTILISE|RETENU|PRIS)[^]{0,60}DEGAGEMENT|(?:NON|PAS) UTILISABLE (?:COMME|EN|POUR) (?:AD |AERODROME )?(?:DE )?DEGAGEMENT|INTERDIT (?:COMME|EN) DEGAGEMENT/.test(x))
      return main ? { id: 'yellow', why: 'Ne peut servir de dégagement' } : { id: 'red', why: 'Ne peut pas être utilisé comme dégagement' };

    /* ATS / contrôle non assuré */
    if (/\bATS NON ASSURES?|\bATS NON DISPONIBLES?|(?:CONTROLE|TOUR|\bTWR\b|\bAPP\b|APPROCHE|\bAFIS\b|SERVICE ATC|\bATC\b)[^]{0,60}NON ASSURE/.test(x))
      return { id: main ? 'orange' : 'yellow', why: 'ATS non assuré' };

    /* RFFS : niveau 2 requis */
    if (subj === 'FF' || /\bRFFS\b|\bSSLIA\b/.test(x)) {
      const rg = rffsRanges(x);
      if (!rg || !ctx || !ctx.win) return { id: 'orange', why: 'Niveau RFFS à vérifier (niveau ' + PROFILE.rffsMin + ' requis)' };
      return rffsCovered(rg, item, ctx.win)
        ? { id: 'grey', why: 'RFFS niveau ' + PROFILE.rffsMin + ' ou plus assuré sur ton créneau' }
        : { id: main ? 'red' : 'orange', why: 'RFFS niveau ' + PROFILE.rffsMin + ' non assuré sur tout ton créneau' };
    }

    /* Carburant : F-34 / JET A1 / JP-8 */
    if (subj === 'FU' || /AVITAILLEMENT|CARBURANT/.test(x)) {
      if (RE_JET.test(x)) {
        return /INDISPONIBLE|NON ASSURE|HORS SERVICE|FERME|NON DISPONIBLE|EPUISE|PAS DE (?:JET|CARBURANT)/.test(x)
          ? { id: main ? 'orange' : 'yellow', why: 'Carburant jet indisponible' }
          : { id: 'yellow', why: 'Avitaillement jet : horaires ou conditions' };
      }
      if (RE_AVGAS.test(x)) return { id: 'grey', why: 'Avgas seulement : sans objet pour ton avion' };
      return { id: 'grey', why: '' };
    }

    /* Piste : longueur utilisable */
    if ((subj.charAt(0) === 'M' || RE_RWY.test(x)) && RE_SHORT.test(x) && !RE_UNPAVED.test(x)) {
      const need = main ? PROFILE.runwayMain : PROFILE.runwayAlt;
      const vals = [];
      let m;
      const rg = /(?:TORA|TODA|ASDA|LDA)[^0-9]{0,18}(\d{3,4})/g;
      while ((m = rg.exec(x))) vals.push(parseInt(m[1], 10));
      if (!vals.length) { const rm = /(\d{3,4}) ?M\b/g; while ((m = rm.exec(x))) vals.push(parseInt(m[1], 10)); }
      if (!vals.length) return { id: 'orange', why: 'Piste raccourcie : vérifie les ' + need + ' m requis' };
      const mn = Math.min.apply(null, vals);
      return mn < need ? { id: 'red', why: 'Piste ' + mn + ' m, moins que les ' + need + ' m requis' } : { id: 'yellow', why: 'Piste modifiée, ' + mn + ' m (' + need + ' m requis)' };
    }

    if (subj === 'MR' || (RE_RWY.test(x) && closed && !RE_TWY.test(x))) {
      if (closed) return RE_UNPAVED.test(x) ? { id: 'grey', why: 'Piste non revêtue fermée' } : { id: 'red', why: 'Piste revêtue fermée' };
    }
    if (subj === 'MX' || (RE_TWY.test(x) && closed)) return { id: 'yellow', why: 'Voie de circulation fermée ou limitée' };

    /* Approches et aides : ILS, VOR, RNP (LNAV/VNAV compris), pas NDB */
    if (f === 'P' || f === 'I' || f === 'N') {
      const ap = approachInfo(x);
      if (ap.unusable) return { id: 'grey', why: 'NDB : non utilisable par ton avion' };
      const susp = hs || (subj === 'PI' && /SUSPENDUE?S?\b/.test(x) && !/\bLVP\b/.test(x));   // PI : procédure d’approche aux instruments ; LVP : faible visibilité, pas une approche
      if (f === 'P') return { id: susp ? 'orange' : 'yellow', why: susp ? 'Procédure d’approche indisponible' : 'Procédure ou minima modifiés' };
      if (f === 'I') return { id: hs || closed ? 'orange' : 'yellow', why: hs || closed ? 'ILS / aide à l’atterrissage indisponible' : 'ILS / aide à l’atterrissage modifié' };
      if (f === 'N') return { id: hs || closed ? 'orange' : 'yellow', why: hs || closed ? 'Radionavigation indisponible' : 'Radionavigation modifiée' };
    }
    if (f === 'L') return { id: hs || closed ? 'orange' : 'yellow', why: hs || closed ? 'Balisage lumineux hors service' : 'Balisage modifié' };
    if (subj === 'FT' || f === 'G') return hs ? { id: 'orange', why: 'Équipement météo ou aide indisponible' } : { id: 'grey', why: '' };
    if (f === 'C') return { id: 'yellow', why: 'Fréquence ou radiocommunication' };
    if (f === 'O') return { id: 'grey', why: 'Obstacle' };
    if (f === 'S') return hs ? { id: 'yellow', why: 'Service ATS limité' } : { id: 'grey', why: '' };
    if (subj === 'FI') return hs ? { id: 'yellow', why: 'Dégivrage indisponible' } : { id: 'grey', why: '' };
    if (f === 'R') return { id: 'yellow', why: 'Zone réglementée ou interdite' };
    if (f === 'W') return { id: 'yellow', why: 'Activité sur ou près de l’aérodrome' };
    if (f === 'A') return { id: 'yellow', why: 'Altitudes ou espace modifiés' };
    if (hs) return { id: 'yellow', why: 'Service ou équipement indisponible' };
    if (RE_FREQCHG.test(x) && /MODIF|LIRE|CHANG/.test(x)) return { id: 'yellow', why: 'Fréquence modifiée' };
    return { id: 'grey', why: '' };
  }

  /* Renvoie { cat, why } ; les règles sont examinées dans l'ordre */
  function categorize(item, ctx) {
    const x = normText(item.text);
    const subj = item.q && item.q.code ? item.q.code.slice(1, 3) : '';
    /* NOTAM d'aérodrome : section « aérodromes », ou NOTAM en route dont le lieu est un aérodrome (pas une FIR) */
    /* zone R/D qui n'est plus « activable par NOTAM » mais active en permanence (H24) : à traiter comme zone active */
    if (/\bLF[\s-]*[RDP]\s*\d/.test(x) && /(?:ANNOUNCED BY NOTAM|ANNONCEE?S? PAR NOTAM|ACTIVABLE PAR NOTAM|ACTIVITY ANNOUNCED)/.test(x) && /LIRE\s*:?\s*H24/.test(x)) {
      return { cat: CAT.zones_on, why: 'Zone désormais active en permanence (H24), plus activable par NOTAM' };
    }
    const isAd = item.area === 'ad' || (item.place && PLACE_RE.test(item.place) && !/ FIR\b/.test(item.place));
    /* un NOTAM TRIGGER ou « SUP AIP actif » reste un SUP AIP, même rangé sous un aérodrome */
    if (isAd && RE_SUP.test(x)) {
      if (RE_SUP_ACTIVE.test(x)) return { cat: CAT.sup_on, why: 'Le NOTAM indique « SUP AIP actif »' };
      if (RE_TRIGGER.test(x)) {
        return RE_BYNOTAM.test(x)
          ? { cat: CAT.sup_off, why: 'NOTAM TRIGGER SUP AIP, activable par NOTAM' }
          : { cat: CAT.sup_maybe, why: 'NOTAM TRIGGER SUP AIP, sans mention d’activation par NOTAM' };
      }
    }
    /* création ou activation d'une zone (ZRT, ZIT, zone réglementée « activée ») : « Zones actives », même sous un aérodrome */
    if (isAd && (RE_ZTEMP.test(x) || (subj.charAt(0) === 'R' && item.q && item.q.code && item.q.code.slice(3, 5) === 'CA'))) {
      return { cat: CAT.zones_on, why: 'Zone interdite ou réglementée temporaire' };
    }
    if (isAd) {
      const lv = adLevel(item, x, subj, ctx);
      return { cat: CAT.aerodrome, level: lv.id, why: lv.why };
    }
    if (RE_SUP.test(x)) {
      if (RE_SUP_ACTIVE.test(x)) return { cat: CAT.sup_on, why: 'Le NOTAM indique « SUP AIP actif »' };
      if (!RE_TRIGGER.test(x) && /\bACTIV(?:E|ES|EE|EES|F|FS)\b/.test(x) && !/\b(?:NON|PAS|NE SERA PAS) ACTIV|DESACTIV|INACTIV/.test(x)) return { cat: CAT.sup_on, why: 'Zone d’un SUP AIP indiquée active' };
      if (RE_TRIGGER.test(x)) {
        return RE_BYNOTAM.test(x)
          ? { cat: CAT.sup_off, why: 'NOTAM TRIGGER SUP AIP, activable par NOTAM' }
          : { cat: CAT.sup_maybe, why: 'NOTAM TRIGGER SUP AIP, sans mention d’activation par NOTAM' };
      }
    }
    const cond = item.q && item.q.code ? item.q.code.slice(3, 5) : '';
    if (subj === 'RT' || RE_ZTEMP.test(x) || (subj.charAt(0) === 'R' && cond === 'CA') || RE_ZACT.test(x)) return { cat: CAT.zones_on, why: 'Zone interdite ou réglementée temporaire' };
    if (subj === 'WP' || (/^W/.test(item.id) && RE_PARACHUTE.test(x))) return { cat: CAT.parachute, why: 'Parachutage' };
    if (RE_TREUIL.test(x) || (/^W/.test(subj) && /\bTREUILS?\b/.test(x))) return { cat: CAT.treuil, why: 'Treuillage' };
    if (subj === 'WZ' || RE_AEROMODEL.test(x)) return { cat: CAT.aeromodel, why: 'Aéromodélisme' };
    if (/^[CNG]/.test(subj) || /MODIFICATION (?:DEFINITIVE )?(?:DE )?FREQ|FREQ(?:UENCES?)? MODIFIEES?|CHANGEMENT DE FREQ/.test(x)
      || (/^S/.test(subj) && /FREQ|MHZ|VOLMET|ATIS/.test(x))) return { cat: CAT.radio, why: 'Radiocommunication, radionavigation ou fréquence' };
    if (item.section && /OBSTACLES/i.test(item.section) || /^O/.test(subj)) return { cat: CAT.obstacle, why: 'Obstacle' };
    return { cat: CAT.other, why: '' };
  }

  /* Noms d'aérodromes : base fournie par l'appli (adnames.js) + noms lus dans les titres du PDF */
  let AD_NAMES = {}, AD_POS = {};
  function setAdNames(o) { AD_NAMES = o || {}; }
  function setAdPos(o) { AD_POS = o || {}; }
  /* point à (cap vrai, distance NM) d'un aérodrome : les radiales des NOTAM sont données par rapport au point de référence de l'aérodrome */
  function rdlPoint(code, brg, nm) {
    const a = AD_POS[code]; if (!a) return null;
    const b = brg * Math.PI / 180, k = Math.cos(a[0] * Math.PI / 180);
    return { lat: a[0] + nm * Math.cos(b) / 60, lon: a[1] + nm * Math.sin(b) / (60 * k) };
  }
  function fillNames(items) {
    const known = {};
    items.forEach(it => { const m = /^([A-Z]{4})\s+(\S.*)$/.exec(it.place || ''); if (m && !/ FIR\b/.test(it.place)) known[m[1]] = m[2]; });
    items.forEach(it => {
      const pl = (it.place || '').trim();
      if (/^[A-Z]{4}\s+\S/.test(pl) && !/^[A-Z]{4}\s+FIR\b/.test(pl)) return;
      if (pl && !/^[A-Z]{4}$/.test(pl) && !/ FIR\b/.test(pl)) return;
      const code = /^[A-Z]{4}$/.test(pl) ? pl : (it.locs.length === 1 ? it.locs[0] : '');
      const nm = code && (known[code] || AD_NAMES[code]);
      if (nm) it.place = code + ' ' + nm;
    });
  }

  function analyze(text) {
    const parsed = parse(text);
    fillNames(parsed.items);
    const h = parsed.header;
    const ctx = { win: h && h.departure && h.to ? { from: h.departure, to: h.to } : null };
    const results = parsed.items.map(item => {
      const r = Object.assign({ item }, categorize(item, ctx));
      if (item.area !== 'ad' && item.q && item.q.lower != null && item.q.lower >= PROFILE.maxFL && r.cat.id !== 'aerodrome') r.dim = 'Au-dessus de FL' + PROFILE.maxFL + ' : hors de ton plafond';
      return r;
    });
    const counts = {};
    CATEGORIES.forEach(c => { counts[c.id] = 0; });
    const levels = { red: 0, orange: 0, yellow: 0, grey: 0 };
    results.forEach(r => { counts[r.cat.id] += 1; if (r.level) levels[r.level] += 1; });
    return { items: parsed.items, levels, results, counts, header: parsed.header, dup: parsed.dup, total: results.length };
  }

  /* ---------- Surlignage ---------- */
  /* pas de « lookbehind » (?<!…) : Safari ne le comprend qu'à partir d'iOS 16.4 ; le caractère d'avant est capturé à la place */
  const B = '(^|[^A-Za-zÀ-ÿ0-9])', A = '(?![A-Za-zÀ-ÿ0-9])';
  const HL_DANGER = 'CLSD|CLOSED|FERM(?:É|E)(?:E|ES|S)?|FERMETURE|U\\/S|UNSERVICEABLE|HORS SERVICE|INOP|INTERDIT(?:E|ES|S)?|PROHIBITED|NOT AVBL|NON DISPONIBLE|INDISPONIBLES?|IMPRATICABLE|NON UTILISABLE|NOT AVAILABLE|NON ASSUR(?:É|E)(?:E|ES|S)?|D(?:É|E)CLASS(?:É|E)(?:E|ES|S)?';
  const HL_WARN = 'ACTIVEE?S?|ACTIVITE|ACTIVITY|ACTIVABLES?|PARACHUTAGES?|PARACHUTE|PJE|DRONES?|AERONEFS SANS EQUIPAGE A BORD|AEROMODELISME|UAS|UAV|GNSS|GPS|BROUILLAGE|PERTURBATIONS?|INTERFERENCES?|JAMMING|TRAVAUX|GRUE|CRANE|OBSTACLE|RESTRICTED|RESTREINTE?S?|DANGER(?:EUSE)?|PLANEURS?|GLIDERS?|MEETING|AIRSHOW|DEMONSTRATION|TIRS?|FIRING|VOLTIGE|AEROBATICS|BALLONS?|MIGRATION|OISEAUX|LIMITE(?:E|ES|S)?|LIMITED';
  const HL_NAV = '(?:RWY|PISTE|THR|SEUIL)[ ]?\\d{2}[LRC]?(?:\\/\\d{2}[LRC]?)?|(?:TWY|TAXIWAY|VOIE)[ ]?[A-Z]{1,2}\\d?|ILS|LOC|VOR|DME|NDB|RNAV|RNP|LPV|SID|STAR|IAP|APCH|ATIS|AFIS|TWR|APP|FREQ|PAPI|CTR|TMA|ATZ|FIR|SUP AIP|NOTAM TRIGGER|PAR NOTAM|ZRT|ZIT|ZDT';
  const HL_NUM = 'FL ?\\d{2,3}|\\d{3,5} ?(?:FT|M)(?: ?(?:AMSL|AGL|ASFC|MSL))?|SFC|GND|UNL|\\d{4} ?(?:-|TO|A) ?\\d{4}(?: ?(?:Z|UTC))?|\\d{3}[.,]\\d{1,3} ?(?:MHZ)?|\\d{1,3} ?NM|\\d{1,3} ?HR';
  const escRe = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

  function highlight(text, keywords, esc) {
    const ks = (keywords || []).filter(Boolean).map(escRe);
    const user = ks.length ? '(?<user>' + ks.join('|') + ')|' : '';
    const re = new RegExp(B + '(?:' + user + '(?<danger>' + HL_DANGER + ')|(?<num>' + HL_NUM + '))' + A, 'gi');
    let out = '', last = 0, m;
    while ((m = re.exec(text))) {
      const at = m.index + m[1].length, word = m[0].slice(m[1].length);
      if (!word) { re.lastIndex = at + 1; continue; }
      const g = m.groups;
      const cls = g.user ? 'user' : g.danger ? 'danger' : 'num';
      out += esc(text.slice(last, at)) + '<mark class="hl hl-' + cls + '">' + esc(word) + '</mark>';
      last = at + word.length;
    }
    return out + esc(text.slice(last));
  }

  /* Numéros de SUP AIP cités dans un NOTAM, au format du site du SIA : « 013/26 » devient « 013/2026 » */
  function supRefs(item) {
    const x = normText(item.text), out = [];
    const re = /SUP[ -]*AIP(?: AIRAC)?\s+(\d{1,3})\s*\/\s*(\d{2,4})/g;
    let m;
    while ((m = re.exec(x))) {
      const n = m[1].padStart(3, '0'), y = m[2].length === 2 ? '20' + m[2] : m[2];
      if (out.indexOf(n + '/' + y) < 0) out.push(n + '/' + y);
    }
    return out;
  }

  /* ---------- Contours à dessiner pour un NOTAM : ses coordonnées, sinon les zones citées (AIP : zones.js, SUP AIP : supzones.js) ---------- */
  const ZN = { by: {}, cles: [], bases: [], ready: false };
  let SUPZ = null;
  function znNorm(s) { return String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().replace(/[^A-Z0-9]+/g, ' ').trim(); }
  function setZones(d) {
    if (!d || !d.z) return false;
    const bm = {};
    ZN.by = {};
    d.z.forEach(function (z) {
      ZN.by[z.k] = z;
      if (!/^(R|D|P|TRA|TSA|CBA|ZIT|[A-Z]{1,4})\d/.test(z.k) || /^(TMA|CTR|CTA|CTL|SIV|ATZ|TIZ|TIA|FIZ)/.test(z.t)) {
        const b = znNorm(z.b || z.n); if (b.length >= 7) (bm[b] = bm[b] || []).push(z.k);
      }
    });
    // parties d'une même zone (« R205/11 », « R205/2 ») : la clé citée par les NOTAM (« R205 ») les désigne toutes
    d.z.forEach(function (z) {
      const i = z.k.indexOf('/'); if (i < 0) return;
      const g = z.k.slice(0, i);
      (ZN.by[g] = ZN.by[g] || { parties: [] }).parties.push(z.k);
    });
    ZN.cles = Object.keys(ZN.by).filter(function (k) { return k.indexOf('/') < 0; });
    ZN.bases = Object.keys(bm).sort(function (a, b) { return b.length - a.length; }).map(function (b) { return { b: b, re: new RegExp('\\b' + b.replace(/ /g, '[^A-Z0-9]+') + '(?![A-Z0-9])', 'g'), keys: bm[b] }; });
    return (ZN.ready = true);
  }
  function setSupz(d) { SUPZ = d || null; }

  /* numéro de partie d'une zone (« TMA PARIS partie 4.1 » → 4.1) et parties énumérées après son nom (« TMA PARIS 4.1 5.1 », « PARTIES A ET B ») */
  function partieDe(z) { const m = /\bPARTIE\s*(\d+(?:[.-]\d+)?|[A-Z]\b)/i.exec(z.n); return m ? m[1].replace('-', '.').toUpperCase() : ''; }
  function partiesCitees(apres) {
    const m = /^['’"»\s]*(PARTIES?\s*)?((?:(?:\d{1,2}(?:\.\d)?|[A-H])(?![A-Z0-9])(?!\.\d)[\s,\/&]*(?:(?:ET|AND)\s+)?)+)/.exec(apres);
    if (!m) return [];
    return (m[2].match(/\d{1,2}(?:\.\d)?|\b[A-H]\b/g) || []).filter(function (x) { return m[1] || /\d/.test(x); });
  }

  /* parties d'une zone nommées juste après elle (« LF-R205/2 », « LF-R157 HIGH », « LF-R217/1.1, /3 ») ; toutes si aucune ne l'est */
  function partiesDe(k, suite) {
    const l = ZN.by[k].parties, vues = [];
    let t = suite;
    for (;;) {
      const sep = /^['"\s\/,.\-]*(?:ET\s+[\/\s]*)?/.exec(t)[0], reste = t.slice(sep.length);
      let pris = null, long = 0;
      l.forEach(function (c) {
        const mots = c.slice(k.length + 1).split('_');
        for (let n = mots.length; n > 0; n--) {
          const m = new RegExp('^' + mots.slice(0, n).join('[^A-Z0-9]+') + '(?![A-Z0-9]|\\.\\d)').exec(reste);
          if (!m) continue;
          if (/^\d+$/.test(mots[0]) && !/[\/.,\-]/.test(sep)) break;      // « R205 2 … » : pas une partie
          if (m[0].length > long) { long = m[0].length; pris = [c]; } else if (m[0].length === long) pris.push(c);
          break;
        }
      });
      if (!pris) break;
      pris.forEach(function (c) { if (vues.indexOf(c) < 0) vues.push(c); });
      t = reste.slice(long);
    }
    return vues.length ? vues : l;
  }

  /* zones de l'AIP citées dans un texte */
  function zonesCitees(text) {
    const found = {}, out = [];
    function add(k, suite) {
      if (!ZN.by[k] || found[k]) return;
      if (ZN.by[k].parties) { partiesDe(k, suite || '').forEach(function (p) { add(p); }); return; }
      found[k] = 1; out.push(ZN.by[k]);
    }
    function resolve(head, tail) {
      const par = /^\s*\(\s*((?:[A-Z]\d?(?![A-Z0-9])\s*(?:,|\/|ET\b)?\s*)+)\)/.exec(tail);           // « LF-R31 (A1, A2, A3) »
      const lm = par || /^((?:\s*(?:[\/,&-]|ET|AND|OU)?\s*[A-Z]\d?(?![A-Z0-9]))+)/.exec(tail);
      const letters = (lm ? lm[1].match(/[A-Z]\d?(?![A-Z0-9])/g) || [] : []).filter(function (x) { return ZN.by[head + x]; });
      const mot = /^[\s-]*([A-Z]{1,4}\d?Z?\d?)(?![A-Z0-9])/.exec(tail);   // suffixe de plusieurs lettres : « CBA1 HZ », « TRA200 AZ1 »
      if (letters.length) letters.forEach(function (x) { add(head + x, letters.length === 1 ? tail.replace(/^[\s-]*[A-Z]\d?/, '') : ''); });
      else if (mot && ZN.by[head + mot[1]]) add(head + mot[1], tail.slice(mot[0].length));
      else if (ZN.by[head]) add(head, tail);
      else {
        // toutes les sous-zones ; les zones tampons (FBZ : suffixe en Z) seulement s'il n'y a rien d'autre
        const l = ZN.cles.filter(function (k) { return k.indexOf(head) === 0 && /^[A-Z]{1,3}\d?Z?\d?$/.test(k.slice(head.length)); });
        const v = l.filter(function (k) { return !/[A-Z0-9]Z\d?$/.test(k.slice(head.length)); });
        (v.length ? v : l).forEach(function (k) { add(k); });
      }
    }
    const re = /(?:LF[\s-]*|\bEU[\s-]*|\bZONES?\s+|\b(?=CBA|TSA|TRA))(R|D|P|TRA|TSA|CBA|ZIT)[\s-]*(\d{1,4}(?:\.\d)?)(?![\d])/g;
    let m;
    while ((m = re.exec(text))) {
      resolve(m[1] + m[2], text.slice(re.lastIndex));
      // zones citées à la suite : « LF-R65-R66 ET D67 »
      const more = /^(?:\s*[A-Z]\d?(?![A-Z0-9]))*((?:\s*(?:[-\/,&]|ET|AND|OU)\s*(?:R|D|P)\s*\d{1,4}(?:\s*[A-Z]\d?(?![A-Z0-9]))*)+)/.exec(text.slice(re.lastIndex));
      if (more) {
        const rr = /(R|D|P)\s*(\d{1,4})((?:\s*[A-Z]\d?(?![A-Z0-9]))*)/g;
        let q;
        while ((q = rr.exec(more[1]))) resolve(q[1] + q[2], q[3] || '');
      }
    }
    // CBA transfrontalières à lettre : « EU-C 25 SL », « CBA C25 FC »
    const rc = /(?:\bEU[\s-]*|\bCBA[\s-]*)C[\s-]*(\d{1,3})[\s-]*([A-Z]{1,4})(?![A-Z0-9])/g;
    while ((m = rc.exec(text))) { add('CBAC' + m[1] + m[2]); add('C' + m[1] + m[2]); }
    const tn = ' ' + znNorm(text) + ' ';
    ZN.bases.forEach(function (o) {
      if (tn.indexOf(' ' + o.b + ' ') < 0) return;
      const pris = {}; let x, tout = false;
      o.re.lastIndex = 0;
      while ((x = o.re.exec(text))) {
        const l = partiesCitees(text.slice(o.re.lastIndex));
        const k = o.keys.filter(function (c) { const p = partieDe(ZN.by[c]); return l.some(function (n) { return p === n || p.indexOf(n + '.') === 0; }); });
        if (k.length) k.forEach(function (c) { pris[c] = 1; }); else tout = true;
      }
      const choix = Object.keys(pris);
      (choix.length && !tout ? choix : o.keys).forEach(function (k) { add(k); });
    });
    return out;
  }
  function zonesAip(it) {
    if (!ZN.ready) return [];
    const text = (it.text || '').toUpperCase().replace(/\s+/g, ' ');
    const id = /\bIDENTIQUES?\s+(?:A|AUX?)\b.*?(?=\.(?:\s|$)|$)/.exec(text);            // « LIMITES LATERALES : IDENTIQUES A LA LF-R175A »
    const l = id ? zonesCitees(id[0]) : [];
    if (l.length) return l;
    // zones seulement évoquées : « COEXISTE AVEC… », « SE SUBSTITUE A… », « A L'EXCLUSION DE… »
    const net = text.replace(/\b(?:COEXISTE\w*|SE\s+SUBSTITUE\w*|EXCLUSION|EXCEPTION|SAUF|EXCEPTE\w*)\b.*?(?=\.(?!\d)|;|$)/g, ' ');
    const v = zonesCitees(net);
    return v.length ? v : zonesCitees(text);
  }

  /* zones du SUP AIP nommées dans le texte (« TRANSIT A ET B », « CTR TEMPORAIRE ORANGE 1 ») */
  function supNommees(zones, texte) {
    const t = ' ' + znNorm(texte) + ' ';
    const noms = zones.map(function (z) { return znNorm(String(z.n || '').replace(/\([^)]*\)/g, ' ')).replace(/^(?:(?:ZRT|ZDT|ZIT|TRA|TSA|CTR|TMA|RMZ|TMZ|TEMPORAIRE|EXPERIMENTALE)\s+)+/, ''); });
    const vus = zones.filter(function (z, i) {
      const n = noms[i]; if (n.length < 3) return false;
      if (t.indexOf(' ' + n + ' ') >= 0) return true;
      const c = n.lastIndexOf(' '); if (c < 3) return false;
      const re = new RegExp(' ' + n.slice(0, c) + ' ((?:(?:ET|ZRT|[A-Z]?\\d{1,2}|[A-Z]\\d?|ALPHA|BRAVO|CHARLIE|DELTA|ECHO|NORD|SUD|EST|OUEST) )+)', 'g');   // énumération après le radical commun
      let m;
      while ((m = re.exec(t))) if ((' ' + m[1]).indexOf(' ' + n.slice(c + 1) + ' ') >= 0) return true;
      return false;
    });
    // « ORANGE » n'est pas nommée quand seule « ORANGE 1 » l'est
    return vus.filter(function (z) {
      const n = noms[zones.indexOf(z)];
      return t.indexOf(' ' + znNorm(z.n) + ' ') >= 0 || !vus.some(function (y) { return y !== z && noms[zones.indexOf(y)].indexOf(n + ' ') === 0; });
    });
  }

  /* plancher et plafond d'une zone : supzones.js écrit « plancher / plafond », zones.js « plafond / plancher » (dans « l » quand « v » est une classe) ; null si inconnus */
  function limitesZone(z, src) {
    const l = String(z.l || z.v || '').split(' / ');
    if (l.length !== 2) return null;
    const f = l.map(function (x) { return x.replace(/(\d)ft\b/gi, '$1 ft').replace(/\bFL(?=\d)/g, 'FL ').replace(/(AMSL|ASFC|FL \d+)\s+(?=\d|FL)/g, '$1 / '); });
    return src === 'aip' ? { bas: f[1], haut: f[0] } : { bas: f[0], haut: f[1] };
  }

  /* → { shapes (z : rang de la zone), zones, zn : noms des zones dessinées, src : 'aip' | 'sup' | '', warn } */
  function shapesOf(it) {
    const g = it.geo || { shapes: [] }, refs = supRefs(it), out = { shapes: g.shapes, zn: '', src: '', warn: '' };
    let sup = [];
    if (SUPZ) refs.forEach(function (k) { sup = sup.concat(SUPZ[k] || []); });
    const prend = function (l, src) {
      out.shapes = []; out.src = src; out.zones = l;
      l.forEach(function (z, i) { z.p.forEach(function (p) { out.shapes.push({ t: 'poly', p: p, z: i }); }); });
      out.zn = l.map(function (z) { return z.n; }).filter(function (n, i, a) { return n && a.indexOf(n) === i; }).join(' · ');
    };
    const trigger = /NOTAM\s+TRIGGER|TRIGGER\s+NOTAM/.test(it.text || '');
    if (g.exact) {
      // SUP AIP modifié : les coordonnées du NOTAM remplacent celles de la zone qu'il nomme, les autres zones restent
      const polys = g.shapes.filter(function (s) { return s.t === 'poly'; });
      if (trigger && sup.length > polys.length) {
        const vus = supNommees(sup, (it.text || '').split(/-{5,}/).slice(1).join(' '));
        prend(polys.length && vus.length === polys.length ? sup.map(function (z) { const i = vus.indexOf(z); return i < 0 ? z : { n: z.n, p: [polys[i].p], v: z.v }; }) : sup, 'sup');
      }
    } else {
      const nom = trigger ? sup : supNommees(sup, it.text), aip = trigger && sup.length || nom.length ? [] : zonesAip(it);
      if (nom.length) prend(nom, 'sup');
      else if (aip.length) prend(aip, 'aip');
      else if (sup.length) prend(sup, 'sup');
    }
    const ck = SUPZ && SUPZ._chk;
    if (ck && out.src !== 'aip') refs.forEach(function (rf) {
      if (ck[rf]) out.warn = 'Contours incomplets dans ce SUP AIP : ' + ck[rf][0] + ' zone' + (ck[rf][0] > 1 ? 's lues' : ' lue') + ' sur ' + ck[rf][1] + '. Vérifie sur le SUP.';
    });
    return out;
  }

  /* ---------- Identité d'un NOTAM : clé (origine-numéro) et empreinte du contenu ---------- */
  function keyOf(it) { return (it.origin ? it.origin + '-' : '') + it.id; }
  function cyrb53(str) {
    let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
    for (let i = 0; i < str.length; i++) {
      const ch = str.charCodeAt(i);
      h1 = Math.imul(h1 ^ ch, 2654435761); h2 = Math.imul(h2 ^ ch, 1597334677);
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16);
  }
  function fingerprint(it) {
    const n = t => String(t || '').replace(/\s+/g, ' ').trim();
    return cyrb53([keyOf(it), it.q ? it.q.code + it.q.lower + '/' + it.q.upper : '',
      it.start ? it.start.toISOString() : '', it.perm ? 'PERM' : it.end ? it.end.toISOString() : '',
      n(it.text), n(it.schedule), n(it.lowerTxt), n(it.upperTxt)].join('|'));
  }

  /* ---------- Export texte ---------- */
  /* Aérodromes dans l'ordre du briefing ; dans chacun, du plus grave au moins grave */
  function adGroups(results) {
    const rank = { red: 0, orange: 1, yellow: 2, grey: 3 };
    const map = new Map();
    results.forEach((r, n) => {
      if (r.cat.id !== 'aerodrome') return;
      const k = r.item.place || r.item.locs[0] || 'Aérodrome';
      if (!map.has(k)) map.set(k, { place: k, role: r.item.role, items: [] });
      if (!map.get(k).role && r.item.role) map.get(k).role = r.item.role;
      map.get(k).items.push({ r, n });
    });
    return Array.from(map.values()).map(g => ({
      place: g.place, role: g.role,
      items: g.items.sort((a, b) => rank[a.r.level] - rank[b.r.level] || a.n - b.n).map(x => x.r)
    }));
  }

  function buildSummary(results, notes) {
    const lines = [];
    CATEGORIES.forEach(c => {
      const list = results.filter(r => r.cat.id === c.id);
      if (!list.length) return;
      lines.push('== ' + c.label.toUpperCase() + ' (' + list.length + ') ==');
      const ordered = c.id === 'aerodrome' ? [].concat.apply([], adGroups(list).map(g => g.items)) : list;
      ordered.forEach(r => {
        const it = r.item;
        lines.push((r.level ? '[' + r.level.toUpperCase() + '] ' : '') + (it.area === 'ad' && it.place ? it.place.split(' ')[0] + ' ' : '') + (it.origin ? it.origin + '-' : '') + it.id + ' ' + (it.locs.join(' ') || (it.q ? it.q.fir : '')) + ' — ' + fmtDate(it.start) + ' → ' + (it.perm ? 'PERM' : fmtDate(it.end)));
        lines.push('  ' + it.text.replace(/\s+/g, ' '));
        if (it.schedule) lines.push('  D) ' + it.schedule.replace(/\s+/g, ' '));
        const nt = notes && notes.get(keyOf(it));
        if (nt) lines.push('  NOTE : ' + nt.replace(/\s+/g, ' '));
      });
      lines.push('');
    });
    return lines.join('\n').trim();
  }

  /* ---------- PDF : reconstruit un texte « mise en page » à partir de pdf.js ---------- */
  async function pdfToText(pdfjs, data, opts) {
    const doc = await pdfjs.getDocument(Object.assign({ data: data instanceof Uint8Array ? data : new Uint8Array(data) }, opts || {})).promise;
    const pages = [];
    for (let n = 1; n <= doc.numPages; n++) {
      const page = await doc.getPage(n);
      const tc = await page.getTextContent();
      const its = tc.items.filter(i => typeof i.str === 'string' && i.str.length && i.transform)
        .map(i => ({ s: i.str, x: i.transform[4], y: i.transform[5], w: i.width || 0 }));
      if (!its.length) { pages.push(''); continue; }
      const widths = its.filter(i => i.s.length >= 5 && i.w > 0).map(i => i.w / i.s.length).sort((a, b) => a - b);
      const cw = Math.max(3, Math.min(8, widths.length ? widths[Math.floor(widths.length / 2)] : 4.6));
      const left = Math.min.apply(null, its.map(i => i.x));
      its.sort((a, b) => (b.y - a.y) || (a.x - b.x));
      const rows = [];
      its.forEach(i => {
        const r = rows[rows.length - 1];
        if (r && Math.abs(r.y - i.y) <= 3) r.items.push(i); else rows.push({ y: i.y, items: [i] });
      });
      const gaps = [];
      for (let k = 1; k < rows.length; k++) gaps.push(rows[k - 1].y - rows[k].y);
      gaps.sort((a, b) => a - b);
      const lineGap = gaps.length ? Math.max(6, gaps[Math.floor(gaps.length / 2)]) : 12;
      const out = [];
      rows.forEach((r, k) => {
        if (k > 0) {
          const g = rows[k - 1].y - r.y;
          if (g > lineGap * 1.55) out.push('');
        }
        r.items.sort((a, b) => a.x - b.x);
        let cur = '', prevEnd = null;
        r.items.forEach(i => {
          const col = Math.round((i.x - left) / cw);
          if (col > cur.length) cur += ' '.repeat(col - cur.length);
          else if (cur.length && !/\s$/.test(cur) && !/^\s/.test(i.s) && prevEnd != null && i.x - prevEnd > cw * 0.3) cur += ' ';
          cur += i.s;
          prevEnd = i.x + i.w;
        });
        out.push(cur.replace(/\s+$/, ''));
      });
      pages.push(out.join('\n'));
    }
    return pages.join('\n');
  }

  const api = { setAdNames, setAdPos, rdlPoint, supRefs, setZones, setSupz, shapesOf, limitesZone, keyOf, fingerprint, PROFILE, adGroups, LEVELS, CATEGORIES, parse, parseHeader, categorize, analyze, highlight, buildSummary, pdfToText, fmtDate };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  return api;
})();
