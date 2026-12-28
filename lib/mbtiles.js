/* Lecture d'un fichier MBTiles (base SQLite) directement depuis un Blob, sans le charger en mémoire.
   Seules les pages utiles sont lues (File.slice), ce qui permet d'ouvrir des fichiers de plusieurs Go sur iPhone.
   Gère les deux schémas courants : table « tiles », ou vue « tiles » sur les tables « map » + « images ».
   Lecture seule, sans dépendance. */
(function () {
  'use strict';

  function MBTiles(blob) { this.blob = blob; this.pages = new Map(); this.attente = new Map(); }

  MBTiles.prototype.lire = async function (debut, n) {
    return new Uint8Array(await this.blob.slice(debut, debut + n).arrayBuffer());
  };

  MBTiles.prototype.page = function (no) {
    const c = this.pages.get(no);
    if (c) { this.pages.delete(no); this.pages.set(no, c); return Promise.resolve(c); }
    if (this.attente.has(no)) return this.attente.get(no);
    const p = this.lire((no - 1) * this.taille, this.taille).then(b => {
      this.attente.delete(no); this.pages.set(no, b);
      if (this.pages.size > this.maxPages) this.pages.delete(this.pages.keys().next().value);
      return b;
    }, e => { this.attente.delete(no); throw e; });    // une lecture ratée pourra être retentée
    this.attente.set(no, p);
    return p;
  };

  const u16 = (b, o) => (b[o] << 8) | b[o + 1];
  const u32 = (b, o) => ((b[o] << 24) >>> 0) + (b[o + 1] << 16) + (b[o + 2] << 8) + b[o + 3];
  function varint(b, o) {
    let v = 0;
    for (let i = 0; i < 8; i++) { const c = b[o + i]; v = v * 128 + (c & 0x7f); if (c < 0x80) return [v, i + 1]; }
    return [v * 256 + b[o + 8], 9];
  }

  /* contenu complet d'une cellule (avec ses pages de débordement) */
  MBTiles.prototype.charge = async function (b, o, total, index) {
    const U = this.utile, X = index ? Math.floor((U - 12) * 64 / 255) - 23 : U - 35;
    if (total <= X) return b.subarray(o, o + total);
    const M = Math.floor((U - 12) * 32 / 255) - 23, K = M + ((total - M) % (U - 4)), local = K <= X ? K : M;
    const out = new Uint8Array(total);
    out.set(b.subarray(o, o + local), 0);
    let pos = local, suiv = u32(b, o + local);
    /* les pages de débordement d'une tuile se suivent presque toujours dans le fichier : on les lit d'un seul bloc,
       puis on vérifie le chaînage ; si une page n'est pas à la suite, on reprend page par page (sans encombrer le cache) */
    while (pos < total && suiv) {
      const reste = Math.ceil((total - pos) / (U - 4)), bloc = await this.lire((suiv - 1) * this.taille, reste * this.taille);
      let i = 0, no = suiv;
      while (pos < total && no && i < reste && (i + 1) * this.taille <= bloc.length) {
        const p = bloc.subarray(i * this.taille, (i + 1) * this.taille), n = Math.min(U - 4, total - pos);
        out.set(p.subarray(4, 4 + n), pos); pos += n;
        const prochain = u32(p, 0);
        if (prochain !== no + 1) { no = prochain; i = reste; break; }
        no = prochain; i++;
      }
      suiv = no;
    }
    return out;
  };

  /* enregistrement SQLite → tableau de valeurs */
  function record(r, nb = Infinity) {
    const [lh, n0] = varint(r, 0); let o = n0; const types = [];
    while (o < lh && types.length < nb) { const [t, n] = varint(r, o); types.push(t); o += n; }
    const vals = []; let p = lh;
    for (const t of types) {
      if (t === 0) vals.push(null);
      else if (t >= 1 && t <= 6) {
        const n = [0, 1, 2, 3, 4, 6, 8][t]; let v = 0;
        for (let i = 0; i < n; i++) v = v * 256 + r[p + i];
        if (r[p] & 0x80) v -= Math.pow(2, 8 * n);
        vals.push(v); p += n;
      } else if (t === 7) { vals.push(new DataView(r.buffer, r.byteOffset + p, 8).getFloat64(0)); p += 8; }
      else if (t === 8 || t === 9) vals.push(t - 8);
      else if (t >= 12) {
        const n = (t - (t % 2 ? 13 : 12)) / 2, s = r.subarray(p, p + n);
        vals.push(t % 2 ? new TextDecoder().decode(s) : s); p += n;
      } else vals.push(null);
    }
    return vals;
  }

  const entete = (b, no) => (no === 1 ? 100 : 0);

  /* les « nb » premières colonnes d'une ligne, sans lire l'image qui suit (elle déborde sur d'autres pages) ;
     null si ces colonnes ne tiennent pas dans la page */
  function premieres(b, o, total, nb, utile) {
    const X = utile - 35, M = Math.floor((utile - 12) * 32 / 255) - 23, K = M + ((total - M) % (utile - 4));
    const local = total <= X ? total : K <= X ? K : M;
    const [lh, n0] = varint(b, o); if (lh > local) return null;
    let p = n0, corps = 0; const types = [];
    while (p < lh && types.length < nb) {
      const [t, n] = varint(b, o + p); types.push(t); p += n;
      corps += t < 7 ? [0, 1, 2, 3, 4, 6, 8][t] : t === 7 ? 8 : t >= 12 ? (t - (t % 2 ? 13 : 12)) / 2 : 0;
    }
    return lh + corps > local ? null : record(b.subarray(o, o + local), nb);
  }

  /* premières colonnes de toutes les lignes d'une grande table, sans charger les images */
  MBTiles.prototype.parcourirLeger = async function (racine, nb, f) {
    const b = await this.page(racine), h = entete(b, racine), type = b[h], n = u16(b, h + 3);
    if (type === 13) {
      for (let i = 0; i < n; i++) {
        let o = u16(b, h + 8 + 2 * i); const [tot, a] = varint(b, o); o += a; const [rowid, c] = varint(b, o); o += c;
        f(rowid, premieres(b, o, tot, nb, this.utile) || record(await this.charge(b, o, tot, false)));
      }
    } else if (type === 5) {
      const filles = []; for (let i = 0; i < n; i++) filles.push(u32(b, u16(b, h + 12 + 2 * i)));
      filles.push(u32(b, h + 8));
      for (let i = 0; i < filles.length; i += 16) await Promise.all(filles.slice(i, i + 16).map(p => this.parcourirLeger(p, nb, f)));
    }
  };

  /* toutes les lignes d'une table (petites tables : sqlite_master, metadata) */
  MBTiles.prototype.parcourir = async function (racine, f) {
    const b = await this.page(racine), h = entete(b, racine), type = b[h], n = u16(b, h + 3);
    const debutPtr = h + (type === 13 || type === 10 ? 8 : 12);
    for (let i = 0; i < n; i++) {
      let o = u16(b, debutPtr + 2 * i);
      if (type === 5) await this.parcourir(u32(b, o), f);
      else if (type === 13) {
        const [tot, a] = varint(b, o); o += a; const [rowid, c] = varint(b, o); o += c;
        f(rowid, record(await this.charge(b, o, tot, false)));
      }
    }
    if (type === 5) await this.parcourir(u32(b, h + 8), f);
  };

  /* ligne d'une table par son rowid */
  MBTiles.prototype.ligne = async function (racine, rowid) {
    let no = racine;
    for (;;) {
      const b = await this.page(no), h = entete(b, no), type = b[h], n = u16(b, h + 3);
      if (type === 5) {
        let suiv = u32(b, h + 8);
        for (let i = 0; i < n; i++) {
          const o = u16(b, h + 12 + 2 * i), [cle] = varint(b, o + 4);
          if (rowid <= cle) { suiv = u32(b, o); break; }
        }
        no = suiv;
      } else if (type === 13) {
        for (let i = 0; i < n; i++) {
          let o = u16(b, h + 8 + 2 * i); const [tot, a] = varint(b, o); o += a; const [r, c] = varint(b, o); o += c;
          if (r === rowid) return record(await this.charge(b, o, tot, false));
        }
        return null;
      } else return null;
    }
  };

  const rang = x => x == null ? 0 : typeof x === 'number' ? 1 : typeof x === 'string' ? 2 : 3;   // ordre SQLite : NULL, nombres, texte, blob
  const cmp1 = (a, b) => { const ra = rang(a), rb = rang(b); if (ra !== rb) return ra - rb; return a < b ? -1 : a > b ? 1 : 0; };
  const comparer = (v, cle) => { for (let i = 0; i < cle.length; i++) { const d = cmp1(v[i], cle[i]); if (d) return d; } return 0; };

  /* entrée d'un index : premières colonnes égales à « cle » → valeurs de l'index (la dernière est le rowid) */
  MBTiles.prototype.chercher = async function (racine, cle) {
    let no = racine;
    for (;;) {
      const b = await this.page(no), h = entete(b, no), type = b[h], n = u16(b, h + 3);
      if (type === 2) {
        let suiv = u32(b, h + 8);
        let bas = 0, haut = n - 1, trouve = -1;
        while (bas <= haut) {                      // premier enregistrement ≥ cle
          const mi = (bas + haut) >> 1; let o = u16(b, h + 12 + 2 * mi) + 4; const [tot, a] = varint(b, o); o += a;
          const v = record(await this.charge(b, o, tot, true)), d = comparer(v, cle);
          if (d === 0) return v;
          if (d > 0) { trouve = mi; haut = mi - 1; } else bas = mi + 1;
        }
        if (trouve >= 0) suiv = u32(b, u16(b, h + 12 + 2 * trouve));
        no = suiv;
      } else if (type === 10) {
        let bas = 0, haut = n - 1;
        while (bas <= haut) {
          const mi = (bas + haut) >> 1; let o = u16(b, h + 8 + 2 * mi); const [tot, a] = varint(b, o); o += a;
          const v = record(await this.charge(b, o, tot, true)), d = comparer(v, cle);
          if (d === 0) return v;
          if (d > 0) haut = mi - 1; else bas = mi + 1;
        }
        return null;
      } else return null;
    }
  };

  const colonnes = sql => {
    const m = /\(([\s\S]*)\)/.exec(sql || ''); if (!m) return [];
    return m[1].split(',').map(s => s.trim().split(/\s+/)[0].replace(/["`[\]]/g, '').toLowerCase());
  };

  /* colonnes des index que SQLite crée seul pour les contraintes UNIQUE et PRIMARY KEY d'une table, dans l'ordre
     (sqlite_autoindex_<table>_1, _2…). Ces index n'ont pas de SQL à eux : on lit celui de la table. */
  const contraintes = sql => {
    const m = /\(([\s\S]*)\)/.exec(sql || ''), parts = []; if (!m) return [];
    let d = 0, cur = '';
    for (const ch of m[1]) { if (ch === '(') d++; if (ch === ')') d--; if (ch === ',' && !d) { parts.push(cur); cur = ''; } else cur += ch; }
    parts.push(cur);
    const out = [];
    for (const p of parts.map(s => s.trim())) {
      const t = /^(?:CONSTRAINT\s+\S+\s+)?(?:PRIMARY\s+KEY|UNIQUE)\s*(\([\s\S]*?\))/i.exec(p);
      if (t) out.push(/\bDESC\b/i.test(t[1]) ? [] : colonnes(t[1]));
      else if (/\bUNIQUE\b/i.test(p) || (/\bPRIMARY\s+KEY\b/i.test(p) && !/^\S+\s+INTEGER\s+PRIMARY\s+KEY\b(?!\s+DESC)/i.test(p))) out.push(colonnes('(' + p + ')'));
    }
    return out;
  };

  /* ouverture : schéma, index utiles et métadonnées. « table » : liste des tuiles déjà dressée pour ce fichier (voir indexer) */
  MBTiles.prototype.ouvrir = async function (table) {
    const t = await this.lire(0, 100);
    if (new TextDecoder().decode(t.subarray(0, 15)) !== 'SQLite format 3') throw new Error("Ce fichier n'est pas une base MBTiles (SQLite).");
    this.taille = u16(t, 16) === 1 ? 65536 : u16(t, 16);
    this.utile = this.taille - t[20];
    this.maxPages = Math.max(32, Math.floor((8 << 20) / this.taille));   // 8 Mo gardés par carte, quelle que soit la taille des pages
    const objets = [];
    await this.parcourir(1, (r, v) => objets.push({ type: v[0], nom: String(v[1]).toLowerCase(), table: String(v[2]).toLowerCase(), racine: v[3], sql: v[4] || '' }));
    const obj = (type, nom) => objets.find(o => o.type === type && o.nom === nom);
    const colsIndex = o => {
      if (o.sql) return /\bDESC\b|\bWHERE\b/i.test(o.sql) ? [] : colonnes(o.sql);
      const n = /_(\d+)$/.exec(o.nom), t = obj('table', o.table); return (n && t && contraintes(t.sql)[n[1] - 1]) || [];
    };
    const indexSur = (table, cols) => objets.find(o => { if (o.type !== 'index' || o.table !== table || !o.racine) return false; const ci = colsIndex(o); return cols.every((c, i) => ci[i] === c); });
    const XYZ = ['zoom_level', 'tile_column', 'tile_row'];
    const tiles = obj('table', 'tiles');
    if (objets.some(o => o.type === 'table' && /^(tiles|map|images)$/.test(o.nom) && /\)\s*WITHOUT\s+ROWID/i.test(o.sql))) throw new Error('Structure de carte non prise en charge (table WITHOUT ROWID).');
    if (tiles) {
      const cols = colonnes(tiles.sql), ix = indexSur('tiles', XYZ);
      this.mode = { racine: tiles.racine, data: cols.indexOf('tile_data'), index: ix && ix.racine };
      if (!this.mode.index) await this.indexer(tiles.racine, cols, table);
    } else {
      const map = obj('table', 'map'), img = obj('table', 'images');
      if (!map || !img) throw new Error('Table des tuiles introuvable dans ce fichier.');
      const cm = colonnes(map.sql), ci = colonnes(img.sql);
      const ixm = indexSur('map', XYZ), ixi = indexSur('images', ['tile_id']);
      this.mode = { racine: map.racine, id: cm.indexOf('tile_id'), index: ixm && ixm.racine,
        img: img.racine, imgIndex: ixi && ixi.racine, imgData: ci.indexOf('tile_data'), imgId: ci.indexOf('tile_id') };
      if (!this.mode.index) await this.indexer(map.racine, cm, table);
    }
    this.meta = {};
    const md = obj('table', 'metadata');
    if (md) await this.parcourir(md.racine, (r, v) => { this.meta[String(v[0])] = v[1] instanceof Uint8Array ? new TextDecoder().decode(v[1]) : v[1]; });
    const m = this.meta;
    this.minzoom = m.minzoom != null ? +m.minzoom : null;
    this.maxzoom = m.maxzoom != null ? +m.maxzoom : null;
    this.format = String(m.format || 'png').toLowerCase();
    if (m.bounds) { const b = String(m.bounds).split(',').map(Number); if (b.length === 4 && b.every(isFinite)) this.bounds = b; }
    if (this.minzoom == null || this.maxzoom == null) await this.zoomsParSondage();
    return this;
  };

  /* fichier sans index : on dresse la liste des tuiles une fois (z, x, y → rowid), sans lire les images. Deux tableaux
     de nombres triés : 16 octets par tuile, pour les tablettes qui ont peu de mémoire. */
  const cleTuile = (z, x, y) => (z * 16777216 + x) * 16777216 + y;   // exact jusqu'au niveau 24
  MBTiles.prototype.indexer = async function (racine, cols, table) {
    if (table) { this.table = table; return; }
    const iz = cols.indexOf('zoom_level'), ix = cols.indexOf('tile_column'), iy = cols.indexOf('tile_row');
    let c = new Float64Array(4096), l = new Float64Array(4096), n = 0;
    await this.parcourirLeger(racine, Math.max(iz, ix, iy) + 1, (rowid, v) => {
      if (n === c.length) { const c2 = new Float64Array(2 * n), l2 = new Float64Array(2 * n); c2.set(c); l2.set(l); c = c2; l = l2; }
      c[n] = cleTuile(v[iz], v[ix], v[iy]); l[n++] = rowid;
    });
    const ordre = new Uint32Array(n); for (let i = 0; i < n; i++) ordre[i] = i;
    ordre.sort((a, b) => c[a] - c[b]);
    const cles = new Float64Array(n), lignes = new Float64Array(n);
    for (let i = 0; i < n; i++) { cles[i] = c[ordre[i]]; lignes[i] = l[ordre[i]]; }
    this.table = { cles, lignes };
  };
  const rowidDe = (t, cle) => {
    let bas = 0, haut = t.cles.length - 1;
    while (bas <= haut) { const mi = (bas + haut) >> 1, d = t.cles[mi] - cle; if (!d) return t.lignes[mi]; if (d > 0) haut = mi - 1; else bas = mi + 1; }
    return null;
  };

  MBTiles.prototype.zoomsParSondage = async function () {
    if (this.table) { const c = this.table.cles, z = i => Math.floor(c[i] / 281474976710656); this.minzoom = c.length ? z(0) : 0; this.maxzoom = c.length ? z(c.length - 1) : 18; return; }
    // index (z, x, y) : on cherche les niveaux présents en sondant chaque zoom
    const presents = [];
    for (let z = 0; z <= 20; z++) if (await this.niveauPresent(z)) presents.push(z);
    this.minzoom = presents.length ? presents[0] : 0; this.maxzoom = presents.length ? presents[presents.length - 1] : 18;
  };
  MBTiles.prototype.niveauPresent = async function (z) {
    let no = this.mode.index;
    for (;;) {                                     // descend toujours à gauche du premier enregistrement ≥ (z)
      const b = await this.page(no), h = 0, type = b[h], n = u16(b, h + 3);
      const lireV = async i => { let o = u16(b, h + (type === 2 ? 12 : 8) + 2 * i) + (type === 2 ? 4 : 0); const [tot, a] = varint(b, o); o += a; return record(await this.charge(b, o, tot, true)); };
      let k = -1;
      for (let i = 0; i < n; i++) { const v = await lireV(i); if (v[0] >= z) { if (v[0] === z) return true; k = i; break; } }
      if (type === 10) return false;
      no = k >= 0 ? u32(b, u16(b, h + 12 + 2 * k)) : u32(b, h + 8);
    }
  };

  /* tuile au format XYZ (celui de la carte) → Blob image, ou null */
  MBTiles.prototype.tuile = async function (z, x, y) {
    const ty = Math.pow(2, z) - 1 - y, md = this.mode;  // MBTiles numérote les lignes depuis le sud (TMS)
    let rowid;
    if (this.table) rowid = rowidDe(this.table, cleTuile(z, x, ty));
    else { const v = await this.chercher(md.index, [z, x, ty]); rowid = v && v[v.length - 1]; }
    if (rowid == null) return null;
    const l = await this.ligne(md.racine, rowid); if (!l) return null;
    let data;
    if (md.img == null) data = l[md.data];
    else {
      const id = l[md.id];
      if (md.imgIndex) { const v = await this.chercher(md.imgIndex, [id]); const li = v && await this.ligne(md.img, v[v.length - 1]); data = li && li[md.imgData]; }
      else {
        if (!this.images) { const im = new Map(); this.images = this.parcourirLeger(md.img, md.imgId + 1, (r, v) => im.set(v[md.imgId], r)).then(() => im, e => { this.images = null; throw e; }); }
        const r = (await this.images).get(id), li = r != null && await this.ligne(md.img, r); data = li && li[md.imgData];
      }
    }
    if (!(data instanceof Uint8Array)) return null;
    const type = this.format === 'jpg' || this.format === 'jpeg' ? 'image/jpeg' : this.format === 'webp' ? 'image/webp' : 'image/png';
    return new Blob([data], { type });
  };

  window.MBTiles = MBTiles;
})();
