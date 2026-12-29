#!/usr/bin/env python3
"""Construit supzones.js : contours des zones créées par les SUP AIP (ZRT, ZDT, TSA, R, D...).
Lit les PDF du dossier supaip/. Ne relit que les PDF nouveaux."""
import json, math, os, re, subprocess, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from aerodromes import en_vigueur
from build_zones import SITE, cercle, dossier_airac, get, polygones, rayon_nm, texte

ICI = os.path.dirname(os.path.abspath(__file__))
DOSSIER = os.path.join(ICI, 'supaip')
SORTIE = os.path.join(ICI, 'supzones.js')
VERSION = 16  # à augmenter quand la lecture est améliorée : tout est relu
RE_FICHIER = re.compile(r'SUP-AIP-(\d+)-(\d{4})\.pdf$')

# ---------- liens avec l'AIP : positions d'aérodromes, radiales, renvois vers des zones publiées ----------
_CACHE = {}


def _js(nom, var):
    """Lit window.<var>={...}; dans un fichier .js voisin (zones.js, adnames.js)."""
    if (nom, var) in _CACHE:
        return _CACHE[(nom, var)]
    val = {}
    try:
        t = open(os.path.join(ICI, nom), encoding='utf-8').read()
        m = re.search(r'window\.%s=(\{.*?\});?\s*(?:\n|$)' % var, t, re.S)
        val = json.loads(m.group(1)) if m else {}
    except Exception:
        val = {}
    _CACHE[(nom, var)] = val
    return val


def pos_ad(code):
    p = _js('adnames.js', 'TRI_ADPOS').get(code.upper())
    return tuple(p) if p else None


def _dms(lat, lon):
    def f(v, pos, neg, deg):
        h = pos if v >= 0 else neg
        v = abs(v)
        d = int(v)
        m = int((v - d) * 60)
        s = round(((v - d) * 60 - m) * 60, 1)
        if s >= 60:
            s = 0.0
            m += 1
        return '%0*d°%02d\'%04.1f"%s' % (deg, d, m, s, h)
    return '%s %s' % (f(lat, 'N', 'S', 2), f(lon, 'E', 'W', 3))


def point_rdl(code, cap, nm):
    a = pos_ad(code)
    if not a:
        return None
    b = math.radians(cap)
    k = math.cos(math.radians(a[0]))
    return (a[0] + nm * math.cos(b) / 60, a[1] + nm * math.sin(b) / (60 * k))


def substituer(t):
    """Remplace « RDL 145/4NM LFKG » et « centré sur LFOA ARP » par des coordonnées lisibles par le lecteur de contours."""
    def rdl(m):
        u = (m.group(3) or 'NM').upper()
        d = float(m.group(2).replace(',', '.')) / (1.852 if u == 'KM' else 1)
        p = point_rdl(m.group(4), float(m.group(1)), d)
        return _dms(*p) if p else m.group(0)
    t = re.sub(r"(?:RDL|radial|R)\s*(\d{1,3})\s*°?\s*/\s*(\d+(?:[.,]\d+)?)\s*(NM|KM)?\s*(?:de\s+l['’]?\s*ARP\s+(?:de\s+)?|ARP\s+|de\s+|du\s+)?(LF[A-Z]{2})\b", rdl, t, flags=re.I)

    def centre(m):
        p = pos_ad(m.group(2))
        return m.group(1) + _dms(*p) if p else m.group(0)
    t = re.sub(r"(centr[ée]e?\s+sur\s+(?:le\s+point\s+|l['’]\s*ARP\s+(?:de\s+)?)?)(?:ARP\s+)?(LF[A-Z]{2})(?:\s+ARP)?\b(?![\s,]*\d)", centre, t, flags=re.I)
    return t


def _norm(x):
    import unicodedata
    x = unicodedata.normalize('NFD', x.upper())
    return re.sub(r'[^A-Z0-9]+', ' ', ''.join(c for c in x if unicodedata.category(c) != 'Mn')).strip()


def refs_aip(t):
    """« Identiques à celles de la zone LF-R 124 », « … de la TMA BÂLE » : on reprend le contour publié à l'AIP."""
    if not re.search(r'identiques?|publi[ée]e?s?\s+(?:à|a)\s+l.AIP|voir\s+AIP|AIP\s+(?:France\s+)?ENR', t, re.I):
        return []
    zs = _js('zones.js', 'TRI_ZONES')
    zs = zs.get('z', []) if isinstance(zs, dict) else []
    if not zs:
        return []
    par_cle = {}                                   # « R205 » → toutes ses parties (« R205/11 », « R205/2 »…)
    for z in zs:
        par_cle.setdefault(z['k'].split('/')[0], []).append(z)
    out, vus = [], set()

    def ajoute(l):
        for z in l:
            if z['k'] not in vus:
                vus.add(z['k'])
                out.append(z)
    for m in re.finditer(r'LF[\s-]*(R|D|P|TRA|TSA|CBA)[\s-]*(\d{1,4})\s*([A-Z]{0,2}\d?)(?![A-Za-z0-9])', t):
        tete, lettres = m.group(1) + m.group(2), m.group(3).upper()
        if tete + lettres in par_cle:
            ajoute(par_cle[tete + lettres])
        elif lettres == '' or not any(k.startswith(tete + lettres) for k in par_cle):
            for k, l in par_cle.items():
                if k == tete or (k.startswith(tete) and re.fullmatch(r'[A-Y]{1,2}\d?', k[len(tete):])):
                    ajoute(l)
        for x in re.findall(r'[A-Z]{1,2}\d?', (re.match(r'(?:\s*(?:,|/|et\b)\s*[A-Z]{1,2}\d?(?![A-Za-z0-9]))+', t[m.end():]) or [''])[0]):      # « LF-D 54 CN et CS »
            if tete + x in par_cle:
                ajoute(par_cle[tete + x])
    for m in re.finditer(r'\b(TMA|CTA)\s+([A-ZÀ-Ý][A-ZÀ-Ý\' -]{2,24}?)(?=\s*(?:[.,;(]|$|\d|publi|et\b|\n))', t):
        base = _norm(m.group(1) + ' ' + m.group(2))
        for z in zs:
            if _norm(z.get('b') or z.get('n') or '') == base:
                ajoute([z])
    polys = []
    for z in out:
        polys += z['p']
    return polys


_CTR = {}


def ctr_ad(code):
    """Contour de la CTR d'un aérodrome, lu dans l'eAIP (AD 2.17) : les CTR ne sont pas dans zones.js. Liste vide si la page est illisible."""
    if code not in _CTR:
        _CTR[code] = []
        try:
            nom, airac = dossier_airac()
            page = get('%s/media/dvd/%s/FRANCE/AIRAC-%s/html/eAIP/FR-AD-2.%s-fr-FR.html' % (SITE, nom, airac, code), essais=2).decode('utf-8', 'replace')
            page = en_vigueur(page)
            i = page.find('AD 2.17')
            j = page.find('AD 2.18', i + 10)
            t = texte(page[i:j]) if 0 <= i < j else ''
            m = re.search(r'\bCTR\b(.*)', t)
            _CTR[code] = polygones(m.group(1))[:1] if m else []
        except Exception as e:
            print('  CTR', code, ':', e)
    return _CTR[code]


def polys_ou_ref(t):
    p = polygones(substituer(t))
    if p:
        return p
    m = re.search(r'identiques?\s+(?:à|a)\s+(?:la|celles?\s+de\s+la)\s+CTR\b[^()]{0,60}\((LF[A-Z]{2})\)', t, re.I)
    if m:
        return ctr_ad(m.group(1).upper())
    return [[(a, b) for a, b in q] for q in refs_aip(t)]



def textes_pdf(chemin):
    """Texte du PDF lu par deux outils différents (on garde le meilleur résultat)."""
    out = []
    try:
        from pypdf import PdfReader
        out.append(' '.join((p.extract_text() or '') for p in PdfReader(chemin).pages))
    except Exception as e:
        print('  pypdf:', e)
    for mode in (['-layout'], []):
        try:
            out.append(subprocess.run(['pdftotext'] + mode + [chemin, '-'], capture_output=True, text=True).stdout)
        except Exception as e:
            print('  pdftotext:', e)
            break
    return out


COORD_MOT = re.compile(r"\d+\s*°")


def zones_tableau(chemin):
    """SUP où les zones sont dans un tableau (nom à gauche, coordonnées dans une colonne) : lecture par positions."""
    try:
        import pdfplumber
    except Exception:
        try:
            subprocess.run([sys.executable, '-m', 'pip', 'install', '-q', 'pdfplumber'], check=True)
            import pdfplumber
        except Exception as e:
            print('  pdfplumber indisponible:', e)
            return []
    from build_zones import RE_TOKEN, vertex, rayon_nm, arc, cercle
    out = []
    with pdfplumber.open(chemin) as pdf:
        for page in pdf.pages:
            mots = page.extract_words(use_text_flow=False, keep_blank_chars=False)
            cm = [m for m in mots if COORD_MOT.search(m['text'])]
            if len(cm) < 3 or max(m['x1'] for m in cm) - min(m['x0'] for m in cm) > 140 or min(m['x0'] for m in cm) < 90:
                continue
            x0 = min(m['x0'] for m in cm) - 3
            x1 = max(m['x1'] for m in cm) + 25
            col = sorted([m for m in mots if m['x0'] >= x0 and m['x1'] <= x1], key=lambda m: (round(m['top']), m['x0']))
            texte, offs = '', []
            for m in col:
                offs.append((len(texte), m['top']))
                texte += m['text'] + ' '
            def haut(pos):
                y = offs[0][1]
                for o, top in offs:
                    if o <= pos: y = top
                return y
            # noms : mots à gauche de la colonne des coordonnées
            gauche = sorted([m for m in mots if m['x1'] < x0 + 3 and m['top'] > cm[0]['top'] - 40 and not re.match(r'^(Page|FR|©|SIA|SUP|AIP|Date|\d{1,3}/\d{2,4}$)', m['text'])], key=lambda m: (round(m['top']), m['x0']))
            lignes = []
            for m in gauche:
                if lignes and abs(lignes[-1]['top'] - m['top']) < 3:
                    lignes[-1]['t'] += ' ' + m['text']
                else:
                    lignes.append({'top': m['top'], 't': m['text']})
            # lignes d'organisme / téléphone (sous les limites) : ce ne sont pas des noms de zone
            lignes = [l for l in lignes if not re.search(r'Soci[ée]t[ée]|\bT[ée]l\b|\+33|ORGANISME|CONTACTER|Avant et pendant|Op[ée]rateur', l['t'], re.I)]
            noms = []
            for l in lignes:
                if noms and l['top'] - noms[-1]['bas'] < 14 and not re.match(r'^(ZRT|ZDT|TSA|TRA|ZIT|[A-Z]{1,3}\s?\d)', l['t']):
                    noms[-1]['t'] += ' ' + l['t']; noms[-1]['bas'] = l['top']
                else:
                    noms.append({'t': l['t'], 'haut': l['top'], 'bas': l['top']})
            def quel(y):
                if not noms:
                    return 0
                return min(range(len(noms)), key=lambda i: abs((noms[i]['haut'] + noms[i]['bas']) / 2 - y))
            def lire(par_fermeture):
                """par_fermeture : une zone se termine quand on revient à son premier sommet (tableaux où chaque
                contour est refermé) ; sinon, une zone se termine quand le nom le plus proche change."""
                polys, pts, ys, grp, attente, ouvert = [], [], [], None, None, False
                def vider():
                    nonlocal pts, ys, grp
                    if len(pts) >= 4 and abs(pts[0][0] - pts[-1][0]) < 1e-9 and abs(pts[0][1] - pts[-1][1]) < 1e-9:
                        pts = pts[:-1]
                    if len(pts) >= 3:
                        polys.append((pts, ys, grp))
                    pts, ys, grp = [], [], None
                for m in RE_TOKEN.finditer(texte):
                    y = haut(m.start()); g = quel(y)
                    if m.group('circ'):
                        vider(); polys.append((cercle(vertex(m.group('cc')), rayon_nm(m.group('cr'), m.group('cu'))), [y], g))
                    elif m.group('arc'):
                        attente = (vertex(m.group('ac')), (m.group('dir').lower() == 'horaire') if m.group('dir') else None)
                    else:
                        if grp is not None and g != grp and not par_fermeture:
                            if len(pts) == 1 and ouvert:
                                # 1er sommet d'une zone, juste après la fermeture de la précédente : il reste dans cette zone
                                grp = g
                            else:
                                vider(); attente = None
                        v = vertex(m.group('v'))
                        if attente and pts:
                            pts += arc(pts[-1], v, attente[0], attente[1])
                        attente = None
                        ouvert = ouvert and not pts
                        pts.append(v); ys.append(y); grp = g
                        # retour au premier sommet : le contour est fermé, le sommet suivant ouvre la zone suivante
                        if len(pts) >= 4 and abs(pts[0][0] - v[0]) < 1e-9 and abs(pts[0][1] - v[1]) < 1e-9:
                            vider(); attente = None; ouvert = True
                reste = len(pts)
                vider()
                return polys, reste
            polys, reste = lire(True)
            fermes = bool(polys) and reste == 0 and noms and all(len(p) < 200 for p, y, g in polys)
            if not fermes:
                polys, reste = lire(False)
            hl = sorted(m['bottom'] - m['top'] for m in col)[len(col) // 2] if col else 10
            for p, y, g in polys:
                if not noms:
                    les_noms = ['']
                elif fermes:
                    # noms à hauteur du contour (deux noms pour un même contour : « ZRT X » et « ZRT X HIGH »)
                    les_noms = [n['t'] for n in noms if min(y) - 2 * hl <= (n['haut'] + n['bas']) / 2 <= max(y) + 2 * hl] or [noms[g]['t']]
                else:
                    les_noms = [noms[g]['t']]
                for nom in les_noms:
                    out.append({'n': nom[:80], 'p': [[[round(a, 4), round(b, 4)] for a, b in p]]})
    return out


def _centre(p):
    return (sum(a for a, b in p) / len(p), sum(b for a, b in p) / len(p))


def _proche(p, liste):
    """Vrai si le contour p double un contour de la liste (même centre à 0,02° près et même taille à 15 % près)."""
    c = _centre(p)
    et = max(max(a for a, b in p) - min(a for a, b in p), max(b for a, b in p) - min(b for a, b in p))
    return any(abs(c[0] - v[0]) < 0.02 and abs(c[1] - v[1]) < 0.02 and abs(et - v[2]) <= 0.15 * max(et, v[2], 1e-6) for v in liste)


def _sig(p):
    c = _centre(p)
    return (c[0], c[1], max(max(a for a, b in p) - min(a for a, b in p), max(b for a, b in p) - min(b for a, b in p)))


def _croise(p):
    """Vrai si le contour se recoupe : signe d'une lecture qui a mélangé deux colonnes de coordonnées."""
    def cote(a, b, c):
        return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])
    seg = [(p[i], p[(i + 1) % len(p)]) for i in range(len(p))]
    for i in range(len(seg)):
        for j in range(i + 2, len(seg)):
            if i == 0 and j == len(seg) - 1:
                continue
            (a, b), (c, d) = seg[i], seg[j]
            if cote(a, b, c) * cote(a, b, d) < 0 and cote(c, d, a) * cote(c, d, b) < 0:
                return True
    return False


RE_TYPE = re.compile(r'\b(?:ZRT|ZDT|ZIT|TSA|TRA|CTR|TMA|CTA|SIV|RMZ|TMZ)\b')


def colle(nom):
    """Nom qui enchaîne plusieurs zones (« ZRT A ZRT B ») : lecture qui a mélangé les colonnes."""
    return len(RE_TYPE.findall(re.sub(r'\b(ZRT|ZDT)\s*/\s*(?:ZRT|ZDT)\b', r'\1', nom))) >= 2


def propre(z):
    """Au moins deux zones, chacune avec son propre nom, sans nom collé."""
    noms = [o['n'].strip() for o in z]
    return len(z) >= 2 and all(noms) and not any(colle(n) for n in noms) and len(set(noms)) == len(noms)


def meilleur(chemin):
    best = []
    cand = []
    try:
        cand.append(zones_positions(chemin))
    except Exception as e:
        print('  positions:', e)
    cand += [zones_du_texte(t) for t in textes_pdf(chemin)]
    try:
        cand.append(zones_colonnes(chemin))
    except Exception as e:
        print('  colonnes:', e)
    try:
        cand.append(zones_tableau(chemin))
    except Exception as e:
        print('  tableau:', e)
    try:
        titres = zones_titres(chemin)
    except Exception as e:
        print('  intertitres:', e)
        titres = []
    # on écarte les « zones » dont le nom est un mot de description (arc, cercle, limites…) : lecture ratée
    cand = [[o for o in z if not re.match(r'\s*(arc|cercle|limites?|lat[ée]rales?)\b', o['n'], re.I)] for z in cand]

    def score(z):
        return (sum(len(o['p']) for o in z), len(z), -sum(len(o['n']) for o in z), sum(len(p) for o in z for p in o['p']))
    for z in cand:
        if score(z) > score(best):
            best = z
    # lecture par colonnes complète et propre (un nom par zone) : elle passe devant une lecture du texte
    # qui a trouvé autant de contours mais en mélangeant les colonnes (noms collés, contours en double)
    pos = cand[0] if cand else []
    if pos is not best and propre(pos) and any(colle(o['n']) for o in best):
        distincts = []
        for o in best:
            for p in o['p']:
                if not _proche(p, distincts):
                    distincts.append(_sig(p))
        if sum(len(o['p']) for o in pos) >= len(distincts) - 1:
            best = pos
    # on ajoute les zones trouvées par les autres méthodes et absentes du meilleur résultat
    connus = [_sig(p) for o in best for p in o['p']]
    sommets = {tuple(p[0]) for o in best for p in o['p']}
    for z in cand:
        if z is best:
            continue
        for o in z:
            # nom qui enchaîne plusieurs zones (« CTR … 1 CTR … 2 ») : lecture qui a mélangé les colonnes
            if len(best) >= 2 and len(re.findall(r'\b(?:ZRT|ZDT|ZIT|TSA|TRA|CTR|TMA|CTA|SIV|RMZ|TMZ)\b', o['n'])) >= 2:
                continue
            neufs = [p for p in o['p'] if tuple(p[0]) not in sommets and not _proche(p, connus) and not _croise(p)]
            if neufs and len(neufs) == len(o['p']):
                best.append(o)
                connus += [_sig(p) for p in neufs]
                sommets |= {tuple(p[0]) for p in neufs}
    # zone nommée dans un intertitre et absente jusqu'ici, même si elle est voisine et de même taille qu'une autre :
    # il faut un nom nouveau et au moins la moitié de sommets nouveaux
    noms = {_norm(o['n']) for o in best}
    points = {tuple(q) for o in best for p in o['p'] for q in p}
    for o in titres if best else []:
        if o['p'] and not nom_faible(o['n']) and _norm(o['n']) not in noms and not any(_croise(p) for p in o['p']):
            q = [tuple(v) for p in o['p'] for v in p]
            if sum(v not in points for v in q) * 2 >= len(q):
                best.append(o)
                noms.add(_norm(o['n']))
                points |= set(q)
    # noms collés (« CTR … TMA … 1 TMA … 2 ») : on reprend le nom de la même zone lue colonne par colonne
    propres = [o for z in cand if z is not best for o in z if o['n'].strip() and not colle(o['n'])]
    for o in best:
        if colle(o['n']):
            for q in propres:
                if q['p'] and o['p'] and _proche(o['p'][0], [_sig(q['p'][0])]) and tuple(o['p'][0][0]) == tuple(q['p'][0][0]):
                    o['n'] = q['n']
                    break
    # reste d'une mention « (ERNIP : LFR1P11) » coupée sur deux lignes : « ZRT CHARLIE 1.1 LFR1P11) »
    for o in best:
        if o['n'].count(')') > o['n'].count('('):
            o['n'] = re.sub(r'\s*[^\s()]*\)\s*$', '', o['n'])
    # en-têtes et pieds de page collés au nom (« SUP AIP 045/26 », « Page 2/4 », « Date de publication : … »)
    for o in best:
        o['n'] = re.sub(r'^(?:SUP AIP(?: AIRAC)?\s+(?:N°\s*)?\d+/\d+\s*|Page \d+/\d+\s*|Date (?:AIRAC|de publication)\s*:\s*\d{1,2} [A-Z]{3} \d{4}\s*)+', '', o['n'])
    reparer_noms(best, titres)
    if len(best) == 1 and nom_faible(best[0]['n']):
        try:
            t = layout(chemin)
            m = re.search(r"\b((?:ZRT|ZDT|ZIT|TSA|TRA)(?:/(?:ZRT|ZDT))?\s+['‘’\"][^'‘’\"\n]{2,40}['‘’\"])", t)
            m = m or re.search(r'^\s+((?:ZRT|ZDT|ZIT|TSA|TRA)\s+[^\s(].{2,50}?)\s*$', t, re.M)       # titre au-dessus de la carte
            if m:
                best[0]['n'] = m.group(1).strip()
        except Exception:
            pass
    # même zone (nom et géométrie) publiée deux fois dans le SUP : on n'en garde qu'une
    vus, uniques = set(), []
    for o in best:
        cle = (o['n'].strip(), json.dumps(o['p']))
        if cle not in vus:
            vus.add(cle)
            uniques.append(o)
    return uniques


RE_DMS = re.compile(r"(\d{1,3})\s*°\s*(\d{1,2})\s*['’′]\s*(\d{1,2}(?:[.,]\d+)?)?\s*(?:\"|”|″|''|’’|′′)?\s*([NSEWO])\b")


def zones_colonnes(chemin):
    """Mise en page en colonnes (ex. 4 zones côte à côte : noms sur une ligne, puis « CERCLE DE 2 NM… »,
    les latitudes sur une ligne et les longitudes sur la suivante)."""
    t = subprocess.run(['pdftotext', '-layout', chemin, '-'], capture_output=True, text=True).stdout
    lignes = t.split('\n')
    out = []
    i = 0
    while i < len(lignes) - 1:
        suiv = ''
        j = i + 1
        while j < len(lignes) and not lignes[j].strip():
            j += 1
        if j < len(lignes):
            suiv = lignes[j]
        k = len(re.findall(r'LIMITES LAT[ÉE]RALES', suiv, re.I))
        noms = [n.strip() for n in re.split(r'\s{2,}', lignes[i].strip()) if n.strip()]
        if k >= 2 and len(noms) == k and not re.search(r'LIMITES', lignes[i], re.I):
            bloc = []
            m = j + 1
            while m < len(lignes) and not re.search(r'LIMITES VERTICALES', lignes[m], re.I):
                bloc.append(lignes[m])
                m += 1
            txt = '\n'.join(bloc)
            rays = re.findall(r'CERCLE\s+DE\s+(\d+(?:[.,]\d+)?)\s*(NM|KM|M)\b', txt, re.I)
            lats, lons = [], []
            for mm in RE_DMS.finditer(txt):
                v = int(mm.group(1)) + int(mm.group(2)) / 60 + float((mm.group(3) or '0').replace(',', '.')) / 3600
                h = mm.group(4).upper()
                if h in 'NS':
                    lats.append(-v if h == 'S' else v)
                else:
                    lons.append(-v if h in 'WO' else v)
            if len(lats) == k and len(lons) == k and rays:
                for n in range(k):
                    r = rayon_nm(*rays[n if len(rays) == k else 0])
                    p = cercle((lats[n], lons[n]), r)
                    out.append({'n': noms[n][:80], 'p': [[[round(a, 4), round(b, 4)] for a, b in p]]})
            i = m
        i += 1
    return out


def zones_positions(chemin):
    """Zones présentées côte à côte (2 à 5 colonnes) : on s'appuie sur la position horizontale du texte.
    Chaque colonne = un nom en tête + ses sommets en dessous."""
    t = subprocess.run(['pdftotext', '-layout', chemin, '-'], capture_output=True, text=True).stdout
    lignes = t.split('\n')

    def segs(l):
        return [(m.start(), m.group(0).strip()) for m in re.finditer(r'\S+(?: {1,2}\S+)*', l)]

    out = []
    i = 0
    suite = False
    while i < len(lignes):
        if not suite and not re.search(r'LIMITES LAT[ÉE]RALES ET VERTICALES', lignes[i], re.I):
            i += 1
            continue
        suite = False
        j = i + 1
        fin = len(lignes)
        for m in range(j, len(lignes)):
            if re.search(r'LIMITES VERTICALES|ORGANISMES|INFORMATION DES USAGERS', lignes[m], re.I):
                fin = m
                break
        # lignes d'en-tête / pied de page (« Page 12/15 », « FR », « © SIA », « SUP AIP 077/26 … Date de publication ») ignorées
        bande = ['' if re.search(r'Date de publication\s*:|^\s*(?:Page \d+/\d+|FR|©?\s*SIA|©)\s*$', l) else l
                 for l in lignes[j:fin]]
        # en-têtes : lignes avant la première ligne contenant un sommet, un cercle ou un arc
        premiere = next((k for k, l in enumerate(bande) if re.search(r"°|identiques?\s+à|cercle|arc\s+(?:(?:anti[\s-]?)?horaire|de\s+[\d.,]+\s*(?:NM|km|m)\b)", l, re.I)), len(bande))
        ancres = []
        for l in bande[:premiere]:
            if re.search(r'LIMITES', l, re.I):
                continue
            for x, tx in segs(l):
                if not re.match(r'\(', tx):
                    ancres.append(x)
        cols = []
        for x in sorted(ancres):
            if not cols or x - cols[-1][-1] > 12:
                cols.append([x])
            else:
                cols[-1].append(x)
        starts = [min(c) for c in cols]
        if len(starts) >= 2:
            bornes = [(starts[k] + starts[k + 1]) / 2 for k in range(len(starts) - 1)]
            def col_de(x):
                return sum(1 for b in bornes if x >= b)
            noms = [[] for _ in starts]
            corps = [[] for _ in starts]
            for k, l in enumerate(bande):
                for x, tx in segs(l):
                    c = col_de(x)
                    if k < premiere:
                        if not re.search(r'LIMITES|ERNIP|^\(|^\)', tx, re.I):
                            noms[c].append(tx)
                    else:
                        corps[c].append(tx)
            for c in range(len(starts)):
                polys = polys_ou_ref(' '.join(corps[c]))
                if polys:
                    nom = re.sub(r'\s+', ' ', ' '.join(noms[c])).strip()[:80]
                    out.append({'n': nom, 'p': [[[round(a, 4), round(b, 4)] for a, b in p] for p in polys]})
        i = fin
        # deuxième rangée de colonnes sous la première (noms, puis « LIMITES LATÉRALES » répété) :
        # on saute les limites verticales de la rangée précédente et on relit à partir des noms
        if i < len(lignes) and re.search(r'LIMITES VERTICALES', lignes[i], re.I):
            k = i + 1
            while k < len(lignes) and lignes[k].strip():
                k += 1
            while k < len(lignes) and not lignes[k].strip():
                k += 1
            if any(len(re.findall(r'LIMITES LAT[ÉE]RALES', l, re.I)) >= 2 for l in lignes[k:k + 15]):
                i = k - 1
                suite = True
    return out


RE_LL = re.compile(r'LIMITES\s+LAT[ÉE]RALES(?!\s*(?:ET|/)\s*(?:LIMITES\s+)?VERTICALES)', re.I)
RE_BORD = re.compile(r'Date de publication\s*:|^\s*(?:Page \d+/\d+.*|FR|©?\s*SIA|©)\s*$')


def layout(chemin):
    return subprocess.run(['pdftotext', '-layout', chemin, '-'], capture_output=True, text=True).stdout


def zones_titres(chemin):
    """Zones repérées par leurs intertitres : une ligne « LIMITES LATÉRALES » (une fois par colonne), le nom de chaque zone
    juste au-dessus, ses sommets en dessous jusqu'à « LIMITES VERTICALES ». Une entrée par intertitre, même sans contour lisible."""
    lignes = ['' if RE_BORD.search(l) else l for l in layout(chemin).replace('\x0c', '\n').split('\n')]

    def segs(l):
        return [((m.start() + m.end()) / 2, m.group(0).strip()) for m in re.finditer(r'\S+(?: {1,2}\S+)*', l)]

    out = []
    for i, l in enumerate(lignes):
        centres = [(m.start() + m.end()) / 2 for m in RE_LL.finditer(l)]
        if not centres or re.search(r'°|\w\s*:', l):
            continue

        def col(x):
            return min(range(len(centres)), key=lambda c: abs(centres[c] - x))
        noms = [[] for _ in centres]
        k, vus = i - 1, 0
        while k >= 0 and i - k < 9 and vus < 4:          # le nom : jusqu'à 4 lignes au-dessus, la plus haute commence par ZRT, TMA…
            if re.search(r'LIMITES|AMSL|ASFC|\bSFC\b|\bFL ?\d|°|SERVICES|\w\.\s*$', lignes[k]):
                break
            if lignes[k].strip():
                vus += 1
                for x, tx in segs(lignes[k]):
                    if not re.match(r'\(?ERNIP|\(', tx):
                        noms[col(x)].insert(0, tx)
            if all(n and RE_TYPE.match(n[0]) for n in noms):
                break
            k -= 1
        corps = [[] for _ in centres]
        for m in range(i + 1, len(lignes)):
            if re.search(r'LIMITES\s+(?:VERTICALES|LAT)|ORGANISMES|INFORMATION DES USAGERS|DISPOSITIONS', lignes[m], re.I):
                break
            for x, tx in segs(lignes[m]):
                corps[col(x)].append(tx)
        for c in range(len(centres)):
            nom = re.sub(r'\s+', ' ', ' '.join(noms[c])).strip()[:80]
            polys = polys_ou_ref(' '.join(corps[c]))
            out.append({'n': nom if RE_TYPE.match(nom) else '', 'p': [[[round(a, 4), round(b, 4)] for a, b in p] for p in polys]})
    return out


def nom_faible(nom):
    """Nom vide, réduit à « ZRT » ou à une lettre : la lecture ne l'a pas trouvé."""
    return len(re.sub(RE_TYPE, '', nom).strip(" /'\"«»-")) < 2


def reparer_noms(zones, titres):
    """Noms vides, tronqués ou répétés : remplacés par ceux des intertitres (même contour, à la même place)."""
    def pris(o):
        return [q['n'] for q in titres if q['n'] and q['p'] and o['p'] and _proche(o['p'][0], [_sig(q['p'][0])]) and tuple(o['p'][0][0]) == tuple(q['p'][0][0])]
    noms = [o['n'].strip() for o in zones]
    for o in zones:
        if nom_faible(o['n']) or noms.count(o['n'].strip()) > 1:
            n = pris(o)
            if n:
                o['n'] = n[0]


def zones_du_texte(t):
    t = re.sub(r'\s+', ' ', t.replace('\xa0', ' '))
    t = re.sub(r'Page \d+/\d+ FR ©? ?SIA SUP AIP \d+/\d+ Date de publication : \d+ \w+ \d{4}', ' ', t)
    morceaux = re.split(r'LIMITES LAT[ÉE]RALES', t, flags=re.I)
    out = []
    dernier = ''
    for i in range(1, len(morceaux)):
        avant = morceaux[i - 1][-300:]
        j = [m.end() for m in re.finditer(r'ET VERTICALES|ET LAT[ÉE]RALES|(?:AMSL|AGL|ASFC|GND|SFC|FL\s*\d+)(?=\s)', avant, re.I)]
        nom = (avant[j[-1]:] if j else avant[-60:]).strip(' -:/')
        nom = re.split(r'Date de publication\s*:\s*\d+ \w+ \d{4}', nom)[-1].strip(' -:/')
        nom = re.sub(r'^(?:Page \d+/\d+\s*)?(?:FR\s*)?©?\s*(?:SIA\s*)?', '', nom).strip()
        nom = re.sub(r'\s*\(ERNIP[^)]*\)', '', nom).strip()[:80]
        if not j or re.search(r'exclusion|conserve|statut|AIP ENR', nom, re.I) or '°' in nom:
            nom = dernier
        dernier = nom
        bloc = re.split(r'LIMITES VERTICALES', morceaux[i], flags=re.I)[0]
        polys = polys_ou_ref(bloc)
        if polys:
            out.append({'n': nom, 'p': [[[round(a, 4), round(b, 4)] for a, b in p] for p in polys]})
    return out


# ---------- limites verticales de chaque zone ----------
_ALT = r'(?:SFC|GND|UNL|FL ?\d{2,3}|\d[\d ]{1,6} ?(?:ft|m)(?: ?(?:AMSL|ASFC|AGL|AAL))?)'
RE_LIM = re.compile(r'(%s)\s*(?:/|-{1,3}|–|à|au)\s*(%s)(?!\w)' % (_ALT, _ALT), re.I)
RE_LV = re.compile(r'LIMITES\s+VERTICALES', re.I)


def _alt(x):
    """« FL65 » → « FL 065 », « 500FT ASFC » → « 500 ft ASFC »."""
    x = re.sub(r'\s+', ' ', x.strip()).upper().replace('GND', 'SFC')
    m = re.match(r'FL ?(\d+)$', x)
    if m:
        return 'FL ' + m.group(1).zfill(3)
    m = re.match(r'(\d[\d ]*?) ?(FT|M)(?: ?(AMSL|ASFC|AGL|AAL))?$', x)
    return m.group(1).replace(' ', '') + ' ' + m.group(2).lower() + (' ' + m.group(3) if m.group(3) else '') if m else x


def _lim(t):
    m = RE_LIM.search(t)
    return _alt(m.group(1)) + ' / ' + _alt(m.group(2)) if m else ''


def blocs_limites(chemin):
    """Chaque intertitre « LIMITES LATÉRALES » : le nom au-dessus, les sommets en dessous, puis « plancher / plafond »
    sous le « LIMITES VERTICALES » de la même colonne."""
    lignes = ['' if RE_BORD.search(l) else l for l in layout(chemin).replace('\x0c', '\n').split('\n')]

    def segs(l):
        return [((m.start() + m.end()) / 2, m.group(0).strip()) for m in re.finditer(r'\S+(?: {1,2}\S+)*', l)]

    def intertitres(l):
        # seul dans sa colonne : « Identiques aux limites latérales de la zone… » n'en est pas un
        return [(m.start() + m.end()) / 2 for m in RE_LL.finditer(l)
                if re.search(r'(?:^|\s\s)\s*$', l[:m.start()]) and re.match(r'\s*:?(?:\s\s|\s*$)', l[m.end():])]

    out, faits = [], -1
    for i in range(len(lignes)):
        if i <= faits or not intertitres(lignes[i]):
            continue
        centres, faits = intertitres(lignes[i]), i
        for d in (1, 2):                                # intertitres décalés d'une ou deux lignes d'une colonne à l'autre
            for x in intertitres(lignes[i + d]) if i + d < len(lignes) else []:
                if min(abs(x - c) for c in centres) > 30:
                    centres.append(x)
                    faits = i + d

        def col(x):
            return min(range(len(centres)), key=lambda c: abs(centres[c] - x))
        noms, k, vus = [[] for _ in centres], i - 1, 0
        while k >= 0 and i - k < 9 and vus < 4:
            if re.search(r'LIMITES|AMSL|ASFC|\bSFC\b|\bFL ?\d|°|SERVICES|\w\.\s*$', lignes[k]):
                break
            if lignes[k].strip():
                vus += 1
                for x, tx in segs(lignes[k]):
                    if not re.match(r'\(?ERNIP|\(', tx):
                        noms[col(x)].insert(0, tx)
            if all(n and RE_TYPE.match(n[0]) for n in noms):
                break
            k -= 1
        corps, lim, titre = [[] for _ in centres], [''] * len(centres), [None] * len(centres)
        for m in range(i + 1, len(lignes)):
            if all(lim) or m > faits and intertitres(lignes[m]) or re.search(r'ORGANISMES?\s+[AÀ]|INFORMATION DES USAGERS', lignes[m]):
                break
            for h in RE_LV.finditer(lignes[m]):
                titre[col((h.start() + h.end()) / 2)] = m
            for x, tx in segs(lignes[m]):
                c = col(x)
                if titre[c] is None:
                    corps[c].append(tx)
                elif not lim[c] and m - titre[c] <= 5:
                    lim[c] = _lim(tx)
        for c in range(len(centres)):
            out.append({'n': re.sub(r'\s+', ' ', ' '.join(noms[c])).strip(), 't': ' '.join(corps[c]), 'v': lim[c]})
    return out


def lignes_limites(chemin):
    """Tableaux sans intertitre (« ZRT PARTHENAY … FL125/FL135 ») : la limite écrite au plus près du nom de la zone."""
    out = []
    for page in layout(chemin).split('\x0c'):
        l = page.split('\n')
        noms = [(i, m.group(1)) for i, x in enumerate(l) for m in [re.match(r'\s*((?:ZRT|ZDT|TSA|TRA|ZIT)\S*(?: \S+)+)', x)] if m]
        for k, (i, n) in enumerate(noms):               # nom sur deux lignes : « ZRT SAUMUR », puis « HIGH »
            for x in l[i + 1:i + 4]:
                m = re.match(r'\s*((?:(?:LIFT|DELAY|EXTENDED) )?(?:HIGH|LOW))\b', x)
                if m:
                    noms[k] = (i, n + ' ' + m.group(1))
                    break
                if RE_TYPE.match(x.strip()):
                    break
        lims = [(i, _lim(x)) for i, x in enumerate(l) if _lim(x)]
        for i, n in noms:
            pres = sorted((abs(i - j), v) for j, v in lims)
            if pres and pres[0][0] <= 2 and (len(pres) < 2 or pres[1][0] > pres[0][0]):
                out.append({'n': n, 'v': pres[0][1]})
    return out


def poser_limites(chemin, zones):
    """Ajoute « v » (plancher / plafond) à chaque zone. Rien n'est écrit quand la lecture est ambiguë : l'appli renvoie alors au SUP."""
    def cle(n):
        return _norm(re.sub(r'\([^)]*\)', ' ', n))

    def choix(l):
        return l[0]['v'] if len({b['v'] for b in l}) == 1 else ''
    blocs = [b for b in blocs_limites(chemin) if b['v']]
    for b in blocs:
        p = polys_ou_ref(b['t'])
        b['p'] = [(round(x, 4), round(y, 4)) for x, y in p[0]] if p else []
    for z in zones:
        p = [tuple(q) for q in z['p'][0]]
        meme = [b for b in blocs if b['p'] == p]
        nom = [b for b in blocs if cle(b['n']) and cle(b['n']) == cle(z['n'])]
        v = choix([b for b in meme if b in nom]) or choix(meme) or choix(nom)
        if v:
            z['v'] = v
    reste = [z for z in zones if 'v' not in z]
    if reste and not blocs:
        l = lignes_limites(chemin)
        for z in reste:
            v = choix([b for b in l if cle(b['n']) == cle(z['n'])])
            if v:
                z['v'] = v


MOTS = {'UNE': 1, 'UN': 1, 'DEUX': 2, 'TROIS': 3, 'QUATRE': 4, 'CINQ': 5, 'SIX': 6, 'SEPT': 7, 'HUIT': 8, 'NEUF': 9, 'DIX': 10, 'ONZE': 11, 'DOUZE': 12,
        'TREIZE': 13, 'QUATORZE': 14, 'QUINZE': 15, 'SEIZE': 16, 'DIX-SEPT': 17, 'DIX-HUIT': 18, 'DIX-NEUF': 19, 'VINGT': 20}


def attendu(chemin):
    """Nombre de zones annoncé dans le titre du SUP AIP (« création de 16 zones… »), ou None."""
    try:
        t = layout(chemin)
    except Exception:
        return None
    t = re.sub(r'\s+', ' ', t.upper())
    # une zone d'espace aérien, pas une « zone de stationnement »
    m = re.search(r"CR[ÉE]ATION (?:[ÀA] TITRE EXP[ÉE]RIMENTAL )?(?:D['’]|DE )\s*(UNE?|\d+|[A-Z-]+) (?:NOUVELLES? )?"
                  r"(?:ZONES? (?:R[ÉE]GLEMENT|INTERDIT|DANGER|R[ÉE]SERV|TEMPOR)|ZRT|ZDT|TSA|TRA|ZIT|ESPACES? A[ÉE]RIEN)", t)
    if not m:
        return None
    w = m.group(1)
    return int(w) if w.isdigit() else MOTS.get(w)


def manque(chemin, zones):
    """(zones lues, zones attendues) si le SUP AIP en annonce plus qu'on n'en a lu, sinon None.
    Deux repères : le nombre donné dans le titre et le nombre d'intertitres « LIMITES LATÉRALES »."""
    n, att = sum(len(o['p']) for o in zones), attendu(chemin)
    if att and n < att:
        return [n, att]
    try:
        noms = {o['n'] for o in zones_titres(chemin) if o['n']}
    except Exception:
        return None
    return [len(zones), len(noms)] if zones and len(zones) < len(noms) else None


def main():
    ancien = {}
    if os.path.exists(SORTIE):
        try:
            ancien = json.loads(open(SORTIE, encoding='utf-8').read().split('=', 1)[1].rstrip().rstrip(';'))
        except Exception:
            ancien = {}
    if ancien.get('_v') != VERSION:
        ancien = {}
    res = {'_v': VERSION}
    chk = dict(ancien.get('_chk') or {})
    for f in sorted(os.listdir(DOSSIER)) if os.path.isdir(DOSSIER) else []:
        m = RE_FICHIER.search(f)
        if not m:
            continue
        cle = '%s/%s' % (m.group(1).zfill(3), m.group(2))
        if cle in ancien and cle not in chk:       # un SUP aux contours incomplets est relu à chaque passage
            res[cle] = ancien[cle]
            continue
        print('Lecture', f)
        try:
            z = meilleur(os.path.join(DOSSIER, f))
        except Exception as e:
            print('  erreur', e)
            z = []
        try:
            poser_limites(os.path.join(DOSSIER, f), z)
        except Exception as e:
            print('  limites verticales:', e)
        res[cle] = z
        k = manque(os.path.join(DOSSIER, f), z)
        if k:
            chk[cle] = k
        else:
            chk.pop(cle, None)
    res['_chk'] = {k: v for k, v in chk.items() if k in res}
    if res == ancien and os.path.exists(SORTIE):
        print('supzones.js est déjà à jour.')
        return
    with open(SORTIE, 'w', encoding='utf-8') as f:
        f.write('window.TRI_SUPZ=' + json.dumps(res, ensure_ascii=False, separators=(',', ':')) + ';\n')
    sups = [k for k in res if k not in ('_v', '_chk')]
    print('%d SUP AIP, dont %d avec des contours.' % (len(sups), sum(1 for k in sups if res[k])))
    with open(os.path.join(ICI, 'supzones_rapport.txt'), 'w', encoding='utf-8') as f:
        f.write('SUP AIP dont les contours sont incomplets (trouvées / annoncées) :\n')
        for k, v in sorted(res['_chk'].items()):
            f.write('  %s : %d / %d\n' % (k, v[0], v[1]))
        f.write('Total : %d\n' % len(res['_chk']))
    print('%d SUP AIP à contours incomplets (voir supzones_rapport.txt).' % len(res['_chk']))


if __name__ == '__main__':
    main()
