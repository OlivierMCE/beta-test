#!/usr/bin/env python3
"""Lecture des sources officielles du SIA pour les aérodromes, partagée par build_terrains.py et build_adinfo.py.

- AD 1.3 de l'eAIP : liste de tous les aérodromes, avec leur position et leurs pistes (dimensions, revêtement, seuils) ;
- carte VAC : tableau des pistes de la 1re page de texte (QFU, TODA, ASDA, LDA, revêtement).

Les deux sources sont comparées par controler() : un écart est signalé, jamais masqué."""
import html, math, re, subprocess, time

QFU = r'(?:\d{2}[LRC]?|[NSEW]{1,3})'
POS = re.compile(r'(\d{2,3})°(\d{2})\'([\d.]+)"?([NSEW])')


def txt(h):
    return re.sub(r'\s+', ' ', html.unescape(re.sub(r'<[^>]+>', ' ', h))).strip()


BALISE = re.compile(r'<(/?)([a-zA-Z][\w:-]*)\b([^>]*)>')


def en_vigueur(page):
    """Page de l'eAIP sans les valeurs supprimées par l'amendement. À chaque nouveau cycle, le SIA laisse l'ancienne valeur
    barrée à côté de la nouvelle (« <del>02</del> <ins>01</ins> ») : sans ce tri, on lirait « 02 01 »."""
    out, fin, tag, prof = [], 0, None, 0      # tag : élément supprimé en cours, prof : éléments du même nom ouverts dedans
    for m in BALISE.finditer(page):
        ferme, nom, attr = m.group(1), m.group(2).lower(), m.group(3)
        seul = attr.endswith('/') or nom in ('br', 'img', 'hr', 'col')
        if tag is None:
            if not ferme and (nom == 'del' or 'AmdtDeleted' in attr):
                out.append(page[fin:m.start()])
                fin = m.end()
                if not seul:
                    tag, prof = nom, 1
        elif nom == tag and not seul:
            prof += -1 if ferme else 1
            if not prof:
                tag, fin = None, m.end()
    if tag:
        raise ValueError('page de l\'eAIP incomplète : élément supprimé <%s> jamais refermé' % tag)
    return ''.join(out) + page[fin:]


def est_dur(rev):
    """True : piste en dur ; False : herbe, terre, plan d'eau… ; None : revêtement non publié.
    « non revêtue » contient « revêtue » : la négation est toujours cherchée en premier."""
    r = (rev or '').lower()
    if re.search(r'non\s*-?\s*rev|un\s*paved|gazon|herbe|grass|terre|sable|neige|water|\beau\b', r):
        return False
    if re.search(r'rev[êe]tu|b[ée]ton|bitum|enrob|asphalt|macadam', r):
        return True
    return None


def positions(t):
    """Toutes les positions « 47°19'15"N 001°41'20"E » d'une cellule."""
    v = []
    for d, m, s, c in POS.findall(t.replace('’', "'").replace('”', '"')):
        x = int(d) + int(m) / 60 + float(s) / 3600
        v.append(round(-x if c in 'SW' else x, 5))
    return [[v[i], v[i + 1]] for i in range(0, len(v) - 1, 2)]


def liste_ad13(page):
    """{code: {nom, pos, alt, trafic, st, rw: [{q, L, l, rev, dur, pos: [seuil 1, seuil 2], vrai}]}}"""
    out, cur = {}, None
    for tr in re.findall(r'<tr\b.*?</tr>', page, re.S):
        c = [txt(x) for x in re.findall(r'<t[dh]\b.*?</t[dh]>', tr, re.S)]
        if not c:
            continue
        if c[0].startswith('Nom - Name'):       # liste des hélistations : fin des aérodromes
            break
        if len(c) >= 8 and re.fullmatch(r'LF[A-Z]{2}', c[0]):
            p = positions(c[3])
            cur = out[c[0]] = {'nom': c[1], 'pos': p[0] if p else [None, None],
                               'alt': int(c[4]) if c[4].lstrip('-').isdigit() else None, 'trafic': c[5], 'st': c[7], 'rw': []}
        elif len(c) >= 8 and c[0] == '' and positions(c[3]):
            cur = None                          # terrain privé sans code : ses pistes ne sont pas au terrain d'avant
        elif cur is not None and len(c) >= 2 and re.fullmatch(QFU + '(?: ' + QFU + ')?', c[0]):
            m = re.match(r'(\d+)(?:\s*x\s*(\d+(?:\.\d+)?))?\s*(.*)', c[1])
            if not m:
                continue
            rev = m.group(3).strip()
            r = {'q': c[0].replace(' ', '/'), 'L': int(m.group(1)), 'l': round(float(m.group(2))) if m.group(2) else None,
                 'rev': rev, 'dur': est_dur(rev)}
            p = positions(c[3]) if len(c) > 3 else []
            if len(p) == 2 and '/' in r['q']:
                r['pos'] = p
            v = re.match(r'(\d+)\s*°', c[2]) if len(c) > 2 else None
            if v:
                r['vrai'] = int(v.group(1))
            cur['rw'].append(r)
    return out


def telecharger_ad13(get, url, essais=4):
    """AD 1.3, redemandé si la page reçue est incomplète (le site du SIA renvoie parfois une page d'attente)."""
    ads = {}
    for i in range(essais):
        ads = liste_ad13(en_vigueur(get(url).decode('utf-8', 'replace')))
        if len(ads) >= 400:
            break
        print('AD 1.3 incomplet (%d aérodromes), nouvel essai.' % len(ads))
        time.sleep(10 * (i + 1))
    return ads


def oppose(q):
    m = re.fullmatch(r'(\d{2})([LRC]?)', q)
    return '%02d%s' % ((int(m.group(1)) + 17) % 36 + 1, {'L': 'R', 'R': 'L'}.get(m.group(2), m.group(2))) if m else None


VALEUR = r'(\d{2,4}|-|—|_|NU|NIL)(?:/\d{2,4})?'
DISTANCES = re.compile(r'(?:^|\s)' + VALEUR + r'\s+' + VALEUR + r'\s+' + VALEUR + r'\s*$')


# « 04 039 », « 30 299° », « 06R Planeurs 060 » ; ou « 23R » seul quand son orientation est tombée sur la ligne d'avant
LIGNE_QFU = re.compile(r'\s*(\d{2})(?:\s?([LRC]))?\b(?!\s*x)(?:.*?\s(\d{3})\s?°?(?=\s|$)|(?<=[LRC])(?=\s|$))')
COLONNES = ('TODA', 'ASDA', 'LDA')


def tableaux_vac(pdf):
    """Tableaux de pistes de la VAC (un par configuration) : [(centre des colonnes TODA, ASDA et LDA, lignes)]."""
    t = subprocess.run(['pdftotext', '-layout', pdf, '-'], capture_output=True, text=True).stdout
    tables, cols, lignes = [], None, t.split('\n')
    for i, l in enumerate(lignes):
        if re.search(r'\bLDA\b\s*(\([\d*]\))?\s*$', l) and re.search(r'\bRWY\b.*\bQFU\b|\bQFU\b.*\bRWY\b', ' '.join(lignes[max(0, i - 2):i + 3])):
            cols = {}
            for c in COLONNES:
                m = re.search(r'\b%s\b' % c, l)
                if m:
                    cols[c.lower()] = (m.start() + m.end()) / 2
            tables.append((cols, []))
        elif cols is not None:
            if re.search(r'Aides\s+lumi|Lighting aids|Consignes|AMDT|PROFIL|©', l):
                cols = None
                continue
            l = re.sub(r'\([\d*]\)|\*|←', lambda m: ' ' * len(m.group(0)), l)
            if l.strip() and not re.match(r'\s*\d{2}[LRC]?\s+TWY\b', l):       # « 09 TWY A1 » : départ d'une intersection
                tables[-1][1].append(l.rstrip())
    return [x for x in tables if any(LIGNE_QFU.match(l) for l in x[1])]


def par_colonne(cols, lignes, rang):
    """Distances lues colonne par colonne : gardées si la colonne a exactement une valeur par QFU, dans l'ordre."""
    val = {c: [] for c in cols}
    if len(cols) < 2:
        return {}
    ecart = min(abs(a - b) for a in cols.values() for b in cols.values() if a != b) / 2
    for i, l in enumerate(lignes):
        for m in re.finditer(r'(?<!\S)(\d{2,4}|-|—|_|NU|NIL)(?!\S)', l):
            x = (m.start() + m.end()) / 2
            c = min(cols, key=lambda k: abs(cols[k] - x))
            if abs(cols[c] - x) <= ecart:
                val[c].append((i, m.group(1)))
    return {c: [v for _, v in vs] for c, vs in val.items()
            if len(vs) == len(rang) and all(abs(v[0] - r[0]) <= 3 for v, r in zip(vs, rang))
            } | {c: [vs[0][1]] * 2 for c, vs in val.items()     # une piste seule, une valeur centrée pour ses deux sens
                 if len(vs) == 1 and len(rang) == 2 and rang[0][0] < vs[0][0] < rang[1][0]}


def pistes_vac(pdf):
    """Pistes de tous les tableaux de la VAC. Un QFU répété dans un autre tableau (travaux, planeurs) garde ses premières valeurs."""
    out = {}
    for cols, lignes in tableaux_vac(pdf):
        for q, v in lire_tableau(cols, lignes).items():
            out.setdefault(q, v)
    return out


def cap_ok(q, mag):
    """Une orientation à plus de 20° du QFU est en fait une distance (« 34R   968   968   968 »)."""
    return bool(mag) and abs((int(mag) - int(q[:2]) * 10 + 180) % 360 - 180) <= 20


def sans_qfu(l):
    m = LIGNE_QFU.match(l)
    if not m:
        return l
    return l[m.end():] if cap_ok(m.group(1), m.group(3)) else re.sub(r'^\s*\d{2}\s?[LRC]?\b', ' ', l)


def lire_tableau(cols, lignes):
    """{QFU: {mag, toda, asda, lda, dur}}. Dans le PDF, les distances sont parfois une ligne au-dessus ou au-dessous du QFU :
    on les prend dans l'ordre, piste par piste, et seulement si leur nombre correspond. Sinon elles manquent, sans être devinées."""
    rang = [(i, m.group(1) + (m.group(2) or ''), m.group(3)) for i, l in enumerate(lignes) for m in [LIGNE_QFU.match(l)] if m]
    dist = [(i, m.groups()) for i, l in enumerate(lignes) for m in [DISTANCES.search(re.sub(r'\d+\s*x\s*\d+', ' ', sans_qfu(l)))] if m]
    out = {q: {'mag': mag} if cap_ok(q, mag) else {} for _, q, mag in rang}
    if len(out) != len(rang) or not rang:
        return {}
    ent = lambda v: int(v) if v.isdigit() else None
    if len(dist) == len(rang) and all(abs(d[0] - r[0]) <= 3 for d, r in zip(dist, rang)):
        for (_, q, _), (_, d) in zip(rang, dist):
            out[q].update(toda=ent(d[0]), asda=ent(d[1]), lda=ent(d[2]))
    for c, vs in par_colonne(cols, lignes, rang).items():       # deux lectures : en cas de désaccord, aucune n'est gardée
        for (_, q, _), v in zip(rang, vs):
            if c in out[q] and out[q][c] != ent(v):
                out[q][c] = None
            else:
                out[q][c] = ent(v)
    revs = re.findall(r'(non\s+)?rev[êe]tue', '\n'.join(lignes), re.I)
    paires = [q for k, (_, q, _) in enumerate(rang) if not (k and oppose(q) == rang[k - 1][1])]
    if len(revs) == len(paires):
        for q, non in zip(paires, revs):
            for x in (q, oppose(q)):
                if x in out:
                    out[x]['dur'] = not non
    return out


def completer(pistes, vac):
    """Fiche AD 2 : distances vides, ou écrites « ancienne nouvelle » pendant un amendement, reprises de la VAC."""
    n = []
    for p in pistes:
        for k in ('toda', 'asda', 'lda'):
            v = vac.get(p['q'], {}).get(k)
            a = p.get(k)
            if v is None or isinstance(a, int):
                continue
            if not a or str(v) in str(a).split():       # un texte (« atterrissage interdit ») est gardé tel quel
                p[k] = v
                if k == 'lda':
                    n.append(p['q'])
        t = str(p.get('tora', '')).split()
        if len(t) == 2 and all(x.isdigit() for x in t):
            p['tora'] = int(t[1])
    return n


def controler(code, rw, vac, fiche=None):
    """Écarts entre AD 1.3 (rw), la VAC et, s'il y en a une, la fiche AD 2 (liste de pistes)."""
    ec = []
    qs = {q: r for r in rw for q in r['q'].split('/')}
    for r in rw:
        if r['dur'] is None:
            ec.append('%s %s : revêtement non publié (%s)' % (code, r['q'], r['rev'] or 'vide'))
        if r.get('pos'):
            (a, b), (c, d) = r['pos']
            m = math.hypot((a - c) * 111120, (b - d) * 111120 * math.cos(math.radians(a)))
            if m > r['L'] * 1.25 + 50 or m < r['L'] * 0.5:
                ec.append('%s %s : seuils à %d m pour une piste de %d m' % (code, r['q'], m, r['L']))
    for q, v in vac.items():
        if q not in qs:
            ec.append('%s %s : sur la VAC, absente de AD 1.3' % (code, q))
        elif v.get('dur') is not None and qs[q]['dur'] is not None and v['dur'] != qs[q]['dur']:
            ec.append('%s %s : revêtement différent (AD 1.3 : %s ; VAC : %s)' % (code, q, qs[q]['rev'], 'revêtue' if v['dur'] else 'non revêtue'))
    if vac:
        ec += ['%s %s : dans AD 1.3, absente du tableau de la VAC' % (code, q) for q in qs if q not in vac]
    for p in fiche or []:
        if p['q'] not in qs:
            ec.append('%s %s : dans la fiche AD 2, absente de AD 1.3' % (code, p['q']))
        else:
            r = qs[p['q']]
            if est_dur(p.get('rev')) is not None and r['dur'] is not None and est_dur(p.get('rev')) != r['dur']:
                ec.append('%s %s : revêtement différent (AD 1.3 : %s ; AD 2 : %s)' % (code, p['q'], r['rev'], p.get('rev')))
            if isinstance(p.get('L'), int) and p['L'] != r['L']:
                ec.append('%s %s : longueur différente (AD 1.3 : %s m ; AD 2 : %s m)' % (code, p['q'], r['L'], p['L']))
    return ec
