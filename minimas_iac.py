"""Lecture du tableau des minimums (MNM AD) d'une carte IAC du SIA, à partir de `pdftotext -bbox`."""
import html, re, subprocess

RE_W = re.compile(r'<word xMin="([\d.]+)" yMin="([\d.]+)" xMax="([\d.]+)" yMax="([\d.]+)">(.*?)</word>')
CATS = ('A', 'B', 'C', 'D', 'DL', 'E', 'H')
RE_TYPE = re.compile(r'\b(ILS|LOC|LPV|LNAV|VNAV|VOR|NDB|MVL|VPT|RNP|GNSS|SRA|PAR|GLS|TACAN)\b|Circling')
RE_QUAL = re.compile(r'QNH|ATS|seulement|only|\bH[JN]\b|nuit|night|Nord|Sud|North|South|\bEst\b|East|Ouest|West', re.I)


def propre(t):
    t = re.sub(r'^\d*\.?\s*MINIMA\s+', '', t.strip(' ,:'))
    t = re.sub(r'\s*/\s*', '/', t)
    t = re.sub(r'LNAV\s*-\s*VNAV|LNAV/VNAV', 'LNAV/VNAV', t)
    return re.sub(r'\s*\(\d\)', '', t).strip()


def qualif(t):
    """Conditions d'emploi d'une colonne, en clair : sans ATS, sans QNH local, de jour..."""
    q = []
    if re.search(r'\bATS\b', t): q.append('sans ATS' if re.search(r'absence|sans|without', t, re.I) else 'ATS')
    if 'QNH' in t: q.append('sans QNH local' if re.search(r'absence|sans|without', t, re.I) else 'QNH local')
    m = re.search(r'API\s*([\d.,]+)\s*%', t)
    if m: q.append('API %s %%' % m.group(1))
    if re.search(r'\bHJ\b|daytime|jour', t, re.I): q.append('de jour')
    if re.search(r'\bHN\b|night|nuit', t, re.I): q.append('de nuit')
    return q


def section(ws, hy):
    """Pages MINIMA : titre « 2. MINIMA LNAV/VNAV : » quelques lignes au-dessus du tableau."""
    best = None
    for l in lignes([w for w in ws if hy - 140 < w['y0'] < hy - 3]):
        txt = ' '.join(w['t'] for w in l)
        m = re.search(r'MINIMA\s+(.+?)\s*:?$', txt)
        if m and RE_TYPE.search(m.group(1)):
            best = propre(m.group(1))
    return best


def mots(pdf):
    out = subprocess.run(['pdftotext', '-bbox', pdf, '-'], capture_output=True, text=True, timeout=120).stdout
    pages = []
    for p in out.split('</page>')[:-1]:
        pages.append([dict(x0=float(a), y0=float(b), x1=float(c), y1=float(d), t=html.unescape(t).strip())
                      for a, b, c, d, t in RE_W.findall(p)])
    return pages


def lignes(ws, tol=2.5):
    """Regroupe les mots par ligne (même hauteur)."""
    res = []
    for w in sorted(ws, key=lambda w: (w['y0'], w['x0'])):
        for l in res:
            if abs(l[0]['y0'] - w['y0']) < tol:
                l.append(w); break
        else:
            res.append([w])
    return [sorted(l, key=lambda w: w['x0']) for l in res]


def fusion(ligne, ecart, paren=False):
    """Colle les mots voisins d'une ligne : « 320 » « (200) » → « 320 (200) »."""
    out = []
    for w in ligne:
        if out and w['x0'] - out[-1]['x1'] < ecart and (not paren or w['t'].startswith('(')):
            o = out[-1]; o['t'] += ' ' + w['t']; o['x1'] = w['x1']; o['y1'] = max(o['y1'], w['y1'])
        else:
            out.append(dict(w))
    return out


def colonnes(ligne):
    """Colonnes du sous-titre : DA (H), MDA (H), OCA (H), RVR, OCH, VIS."""
    cols, i = [], 0
    while i < len(ligne):
        t = ligne[i]['t'].upper()
        if t in ('DA', 'MDA', 'OCA', 'DA/MDA', 'DA/H', 'MDA/H') or t in ('DA(H)', 'MDA(H)', 'OCA(H)'):
            w = dict(ligne[i])
            if i + 1 < len(ligne) and ligne[i + 1]['t'] in ('(H)', '(OCH)') and ligne[i + 1]['x0'] - w['x1'] < 6:
                w['x1'] = ligne[i + 1]['x1']; i += 1
            k = t.split('(')[0].split('/')[0]
            cols.append(dict(k='DA' if k == 'DA' else ('OCA' if k == 'OCA' else 'MDA'), x0=w['x0'], x1=w['x1']))
        elif t in ('RVR', 'OCH', 'VIS', 'RVR/VIS'):
            cols.append(dict(k='VIS' if t == 'RVR/VIS' else t, x0=ligne[i]['x0'], x1=ligne[i]['x1']))
        i += 1
    return cols


def tableaux(ws):
    """Repère chaque tableau de minimums d'une page et le lit."""
    out = []
    ls = lignes(ws)
    for n, l in enumerate(ls):
        cols = colonnes(l)
        if cols:
            hy0 = l[0]['y0']
            for w in ws:   # en-têtes sur deux lignes (« OCH » au-dessus de « CAT 1 »)
                if w['t'] in ('OCH', 'RVR', 'VIS') and hy0 - 11 < w['y0'] < hy0 - 1 and not any(c['x0'] - 2 < w['x0'] < c['x1'] + 2 for c in cols):
                    cols.append(dict(k=w['t'], x0=w['x0'], x1=w['x1']))
        if sum(c['k'] in ('DA', 'MDA', 'OCA') for c in cols) < 1 or not any(c['k'] in ('RVR', 'OCH', 'VIS') for c in cols):
            continue
        hy = l[0]['y0']
        gauche = min(c['x0'] for c in cols)
        droite = max(c['x1'] for c in cols)
        # lettres des catégories, à gauche des colonnes, sous le sous-titre
        rangs = {}
        for w in ws:
            if w['t'] in CATS and w['x1'] < gauche + 2 and hy + 4 < w['y0'] < hy + 60 and w['x0'] > gauche - 120 and (w['y1'] - w['y0']) > 6:
                if w['t'] not in rangs:
                    rangs[w['t']] = (w['y0'] + w['y1']) / 2
        if not rangs:
            continue
        rangs = dict(sorted(rangs.items(), key=lambda kv: kv[1]))
        ordre = list(rangs)
        pas = (rangs[ordre[-1]] - rangs[ordre[0]]) / (len(ordre) - 1) if len(ordre) > 1 else 10
        bas = rangs[ordre[-1]] + pas * 0.6
        # groupes de colonnes : chaque DA / MDA / OCA ouvre un groupe
        groupes = []
        for c in sorted(cols, key=lambda c: c['x0']):
            if c['k'] in ('DA', 'MDA', 'OCA') or not groupes:
                groupes.append([c])
            else:
                groupes[-1].append(c)
        # titres des groupes (ILS, LOC, LPV, MVL / Circling...) : ligne(s) juste au-dessus
        titres = []
        for w in ws:
            if hy - 32 < w['y0'] < hy - 3 and gauche - 10 < w['x0'] < droite + 10:
                titres.append(w)
        titres = [t for ll in lignes(titres) for t in fusion(ll, 7)]
        titres = [t for t in titres if t['t'].upper() not in ('CAT', 'MNM', 'MINIMA')]
        noms = []
        prec = None
        for g in groupes:
            cx = (g[0]['x0'] + g[-1]['x1']) / 2
            gx0, gx1 = g[0]['x0'] - 12, g[-1]['x1'] + 12
            cand = [t for t in titres if t['x1'] > gx0 and t['x0'] < gx1]
            cles = [t for t in cand if RE_TYPE.search(t['t'])]
            autres = [t for t in cand if not RE_TYPE.search(t['t']) and not re.match(r'^\(?\d+\)?$', t['t'])]
            cles.sort(key=lambda t: abs((t['x0'] + t['x1']) / 2 - cx))
            nom = propre(cles[0]['t']) if cles else None
            if not nom:
                nom = section(ws, hy) or (prec or '?').split(' (')[0]
            prec = nom
            q = qualif(' '.join(t['t'] for t in autres if g[0]['x0'] - 4 < (t['x0'] + t['x1']) / 2 < g[-1]['x1'] + 4 and len(t['t']) < 60))
            if q:
                nom += ' (' + ', '.join(q) + ')'
            noms.append(nom)
        # valeurs
        allc = [c for g in groupes for c in g]
        vals = [w for w in ws if hy + 4 < w['y0'] and (w['y0'] + w['y1']) / 2 < bas and gauche - 8 < w['x0'] and w['x1'] < droite + 14
                and w['t'] not in CATS]
        vals = [v for ll in lignes(vals) for v in fusion(ll, 4, True)]
        cell = {}   # (colonne, rang) -> texte
        flot = {}   # colonne -> [valeurs entre deux rangs]
        for v in vals:
            if not re.match(r'^[\d(\-]|^NA|^N/A|^NIL', v['t']):
                continue
            cx = (v['x0'] + v['x1']) / 2
            ci = min(range(len(allc)), key=lambda i: abs((allc[i]['x0'] + allc[i]['x1']) / 2 - cx))
            if abs((allc[ci]['x0'] + allc[ci]['x1']) / 2 - cx) > 22:
                continue
            cy = (v['y0'] + v['y1']) / 2
            r = min(ordre, key=lambda r: abs(rangs[r] - cy))
            if abs(rangs[r] - cy) < pas * 0.25:
                cell[(ci, r)] = v['t']
            else:
                flot.setdefault(ci, []).append((cy, v['t']))
        # cellules fusionnées : la valeur est centrée sur les rangs qu'elle couvre
        for ci, lst in flot.items():
            libres = [r for r in ordre if (ci, r) not in cell]
            for cy, t in lst:
                best = None
                for i in range(len(libres)):
                    for j in range(i + 1, len(libres)):
                        sub = libres[i:j + 1]
                        if ordre.index(sub[-1]) - ordre.index(sub[0]) != len(sub) - 1:
                            continue
                        m = sum(rangs[r] for r in sub) / len(sub)
                        if abs(m - cy) < pas * 0.3 and (best is None or len(sub) > len(best)):
                            best = sub
                for r in best or []:
                    cell[(ci, r)] = t
        # cellule fusionnée sur un nombre impair de rangs : centrée sur le rang du milieu, voisins vides
        for ci in range(len(allc)):
            pris = [r for r in ordre if (ci, r) in cell]
            if len(pris) != 1:
                continue
            i = ordre.index(pris[0]); k = 1
            while i - k >= 0 and i + k < len(ordre):
                cell[(ci, ordre[i - k])] = cell[(ci, ordre[i + k])] = cell[(ci, pris[0])]; k += 1
        aps = []
        k = 0
        for g, nom in zip(groupes, noms):
            cats = {}
            for c in g:
                ci = allc.index(c)
                for r in ordre:
                    if (ci, r) in cell:
                        cats.setdefault(r, {})[c['k']] = cell[(ci, r)]
            k += len(g)
            if cats:
                aps.append({'type': nom, 'cat': cats})
        if aps:
            out.append(aps)
    return out


def lire(pdf):
    res = []
    for ws in mots(pdf):
        for t in tableaux(ws):
            res.extend(t)
    return res


if __name__ == '__main__':
    import json, sys
    for f in sys.argv[1:]:
        print(f, json.dumps(lire(f), ensure_ascii=False))
