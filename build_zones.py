#!/usr/bin/env python3
"""Construit zones.js (contours des zones R, D, P, TRA, TSA, TMA, CTA, LTA, CTR...) à partir de l'eAIP France du SIA.
Lit les sections ENR 5.1, ENR 5.2 et ENR 2.1, et AD 2.17 de chaque aérodrome pour les CTR. Aucune bibliothèque externe n'est nécessaire."""
import html, json, math, os, re, sys, time, unicodedata, urllib.request
from concurrent.futures import ThreadPoolExecutor
from aerodromes import en_vigueur

SITE = 'https://www.sia.aviation-civile.gouv.fr'
SORTIE = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'zones.js')
SORTIE_INFO = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'zinfo.json')   # classe, limites, contact, fréquences (carte Navigation)
SECTIONS = ['FR-ENR-5.1-fr-FR.html', 'FR-ENR-5.2-fr-FR.html', 'FR-ENR-2.1-fr-FR.html']
MOIS = {'JAN': 1, 'FEB': 2, 'MAR': 3, 'APR': 4, 'MAY': 5, 'JUN': 6, 'JUL': 7, 'AUG': 8, 'SEP': 9, 'OCT': 10, 'NOV': 11, 'DEC': 12}
UA = {'User-Agent': 'Mozilla/5.0 (compatible; TriNotam-maj/1.0)'}

NUM = r"(\d+)\s*°\s*(\d+)\s*['’′]\s*(\d+(?:[.,]\d+)?)\s*['’\"″”′]{0,2}\s*([NS])\s*[,\-–]?\s*(\d+)\s*°\s*(\d+)\s*['’′]\s*(\d+(?:[.,]\d+)?)\s*['’\"″”′]{0,2}\s*([EWO])"
RE_TOKEN = re.compile(
    r'(?P<circ>cercle de (?P<cr>[\d.,]+)\s*(?P<cu>NM|km|m)\b\s*(?:\([^)]*\)\s*)?(?:de rayon\s+)?centr[ée]e?\s+sur\s*:?\s*(?:le point\s*:?\s*)?(?:[A-Z]{4}\s*ARP\s*)?(?:PSN\s*:?\s*)?(?P<cc>' + NUM + r'))'
    r'|(?P<arc>arc\s+(?:de\s+cercle\s+)?(?:(?:de\s+)?(?:sens\s+)?(?P<dir>anti[\s-]?horaire|horaire)\s+)?de\s+(?P<ar>[\d.,]+)\s*(?P<au>NM|km|m)\b\s*(?:\([^)]*\)\s*)?(?:de rayon\s+)?centr[ée]e?\s+sur\s*:?\s*(?:le point\s*:?\s*)?(?:[A-Z]{4}\s*ARP\s*)?(?:PSN\s*:?\s*)?(?P<ac>' + NUM + r'))'
    r'|(?P<front>fronti[eè]re\b|c[ôo]te\s+(?:atlantique|m[ée]dit\w+))'
    r'|(?P<mer>limites?\s+des\s+eaux\s+territoriales\s+atlantiques?)'
    r'|(?P<v>' + NUM + r')', re.I)
RE_V = re.compile(NUM)
# Coordonnées compactes « 495834N, 0040854E » (certaines CBA) : réécrites au format 49°58'34"N 004°08'54"E
RE_COMPACT = re.compile(r'(?<!\d)(\d{2})(\d{2})(\d{2}(?:[.,]\d+)?)\s*([NS])\s*[,\-–/]?\s*(\d{3})(\d{2})(\d{2}(?:[.,]\d+)?)\s*([EWO])(?![A-Za-z])', re.I)


def dms_texte(t):
    return RE_COMPACT.sub(lambda m: '%s°%s\'%s"%s %s°%s\'%s"%s' % m.groups(), t)


# Contour de la France métropolitaine (IGN, simplifié à ~150 m) pour suivre les tronçons « Frontière franco-... »
FRONTIERE = json.load(open(os.path.join(os.path.dirname(os.path.abspath(__file__)), 'frontiere.json')))


def _cumul():
    """Distance (NM) parcourue le long du contour depuis le premier point ; une valeur de plus pour le tour complet."""
    c = [0.0]
    for a, b in zip(FRONTIERE, FRONTIERE[1:] + FRONTIERE[:1]):
        c.append(c[-1] + math.hypot((a[0] - b[0]) * 60, (a[1] - b[1]) * 60 * math.cos(math.radians(a[0]))))
    return c


CUMUL = _cumul()


def le_long_eaux(p0, p1, pas=0.02):
    """Limite des eaux territoriales entre p0 et p1 sur la façade atlantique : 12 NM au large de la côte,
    raccordée aux deux points publiés (les lignes de base du SHOM diffèrent un peu du trait de côte)."""
    def large(lat):
        k = math.cos(math.radians(lat))
        return min((o - math.sqrt(144 - ((a - lat) * 60) ** 2) / (60 * k) for a, o in FRONTIERE if abs(a - lat) < 0.2 and o < 0), default=None)
    n = int(abs(p1[0] - p0[0]) / pas)
    if n < 2:
        return []
    e0, e1 = large(p0[0]), large(p1[0])
    if e0 is None or e1 is None or abs(e0 - p0[1]) > 0.15 or abs(e1 - p1[1]) > 0.15:       # pas sur cette limite : segment droit
        return []
    out = []
    for i in range(1, n):
        t = i / n
        lat = p0[0] + (p1[0] - p0[0]) * t
        out.append((lat, large(lat) + (p0[1] - e0) * (1 - t) + (p1[1] - e1) * t))
    return out


def le_long_frontiere(p0, p1):
    """Sommets de la frontière entre p0 et p1 (le plus court des deux sens), si les deux points en sont proches."""
    k = math.cos(math.radians(p0[0]))
    def d2(a, b): return ((a[0] - b[0]) * 60) ** 2 + ((a[1] - b[1]) * 60 * k) ** 2
    i0 = min(range(len(FRONTIERE)), key=lambda i: d2(FRONTIERE[i], p0))
    i1 = min(range(len(FRONTIERE)), key=lambda i: d2(FRONTIERE[i], p1))
    if d2(FRONTIERE[i0], p0) > 9 or d2(FRONTIERE[i1], p1) > 9 or i0 == i1:   # plus de 3 NM : on garde le segment droit
        return []
    n = len(FRONTIERE)
    def longueur(a, b): return CUMUL[b] - CUMUL[a] + (0 if b >= a else CUMUL[n])
    pas = 1 if longueur(i0, i1) <= longueur(i1, i0) else -1          # à la distance : le nombre de points dépend du relief de la côte
    out, i = [], i0
    while True:
        i = (i + pas) % n
        if i == i1:
            break
        out.append(tuple(FRONTIERE[i]))
    return out


def get(url, essais=4):
    for i in range(essais):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=180) as r:
                return r.read()
        except Exception as e:
            if i == essais - 1:
                raise
            print('  nouvel essai (%s)' % e)
            time.sleep(4 * (i + 1))


def dossier_airac():
    """Nom du dossier eAIP en vigueur et date AIRAC, lus sur la page d'accueil du SIA (sinon calculés)."""
    try:
        page = get(SITE + '/').decode('utf-8', 'replace')
        m = re.search(r'dvd(?:/|%2F)eAIP_(\d{1,2})_([A-Z]{3})_(\d{4})(?:/|%2F)FRANCE', page, re.I)
        if m:
            jj, mmm, aaaa = int(m.group(1)), m.group(2).upper(), int(m.group(3))
            return 'eAIP_%02d_%s_%d' % (jj, mmm, aaaa), '%d-%02d-%02d' % (aaaa, MOIS[mmm], jj)
        print('Dossier eAIP non trouvé sur la page d\'accueil : calcul de la date AIRAC.')
    except Exception as e:
        print('Page d\'accueil illisible (%s) : calcul de la date AIRAC.' % e)
    import datetime
    ref = datetime.date(2026, 10, 29)  # début d'un cycle AIRAC, les cycles durent 28 jours
    n = (datetime.date.today() - ref).days // 28
    d = ref + datetime.timedelta(days=28 * n)
    mois = {v: k for k, v in MOIS.items()}
    return 'eAIP_%02d_%s_%d' % (d.day, mois[d.month], d.year), d.isoformat()


def dms(m, o):
    lat = int(m.group(o + 1)) + int(m.group(o + 2)) / 60 + float(m.group(o + 3).replace(',', '.')) / 3600
    lon = int(m.group(o + 5)) + int(m.group(o + 6)) / 60 + float(m.group(o + 7).replace(',', '.')) / 3600
    return (-lat if m.group(o + 4).upper() == 'S' else lat, -lon if m.group(o + 8).upper() in ('W', 'O') else lon)


def vertex(texte):
    m = RE_V.search(texte)
    return dms(m, 0)


def rayon_nm(val, unite):
    r = float(val.replace(',', '.'))
    u = unite.lower()
    return r / 1.852 if u == 'km' else (r / 1852 if u == 'm' else r)


def arc(p0, p1, c, horaire):
    """Points d'un arc de cercle de p0 à p1 autour de c (sens horaire, anti-horaire, ou None : sens non précisé → le plus court)."""
    k = math.cos(math.radians(c[0]))
    def xy(p): return ((p[1] - c[1]) * k * 60, (p[0] - c[0]) * 60)
    (x0, y0), (x1, y1) = xy(p0), xy(p1)
    a0, a1 = math.atan2(x0, y0), math.atan2(x1, y1)
    r = (math.hypot(x0, y0) + math.hypot(x1, y1)) / 2
    if horaire is None:
        horaire = (a1 - a0) % (2 * math.pi) <= math.pi
    bal = (a1 - a0) % (2 * math.pi) if horaire else -((a0 - a1) % (2 * math.pi))
    if abs(bal) < 1e-9:
        bal = 2 * math.pi if horaire else -2 * math.pi
    n = max(2, int(abs(math.degrees(bal)) / 5))
    out = []
    for i in range(1, n):
        a = a0 + bal * i / n
        out.append((c[0] + r * math.cos(a) / 60, c[1] + r * math.sin(a) / (60 * k)))
    return out


def cercle(c, r_nm):
    k = math.cos(math.radians(c[0]))
    return [(c[0] + r_nm * math.cos(2 * math.pi * i / 48) / 60, c[1] + r_nm * math.sin(2 * math.pi * i / 48) / (60 * k)) for i in range(48)]


def polygones(geo):
    """Texte des limites latérales -> liste de polygones [(lat, lon), ...]."""
    polys, pts, attente, tete, front = [], [], None, None, False
    for m in RE_TOKEN.finditer(dms_texte(geo)):
        if m.group('front') or m.group('mer'):
            front = bool(pts) and (le_long_eaux if m.group('mer') else le_long_frontiere)
        elif m.group('circ'):
            polys.append(cercle(vertex(m.group('cc')), rayon_nm(m.group('cr'), m.group('cu'))))
        elif m.group('arc'):
            attente = (vertex(m.group('ac')), (m.group('dir').lower() == 'horaire') if m.group('dir') else None)
        else:
            v = vertex(m.group('v'))
            if front:
                pts += front(pts[-1], v)
            elif attente and pts:
                pts += arc(pts[-1], v, attente[0], attente[1])
            elif attente:
                tete = attente          # limites qui commencent par un arc : il ferme le contour (dernier sommet → premier)
            attente, front = None, False
            pts.append(v)
            if len(pts) >= 4 and abs(pts[0][0] - v[0]) < 1e-9 and abs(pts[0][1] - v[1]) < 1e-9:
                polys.append(pts[:-1])
                pts = []
    if tete and len(pts) >= 2:
        pts = pts + arc(pts[-1], pts[0], tete[0], tete[1])
    if len(pts) >= 3:
        polys.append(pts)
    return [p for p in polys if len(p) >= 3]


def texte(cell):
    t = re.sub(r'<[^>]+>', ' ', cell)
    return re.sub(r'\s+', ' ', html.unescape(t).replace('\xa0', ' ')).strip()


RE_NOM_LF = re.compile(r'^(?:LF|EU)[\s-]*(?:\(P/R\)|([A-Z]{1,4}))\s*(\d+(?:\.\d+)?)\s*((?!(?:LE|LA|DE|DU|ST)\b)[A-Z]{1,2}\d?Z?\d?(?![A-Z0-9]))?')
RE_NOM_ESP = re.compile(r'^(CTA|LTA|UTA|TMA|CTR|RMZ|TMZ|RMZ[-/]TMZ)\s+[A-Z]')     # espaces de l'ENR 2.1 (CTA et LTA : partie haute, du FL 115 au FL 195 et au-dessus)
RE_NOM_EU = re.compile(r'^EU[\s-]*((?:CBA\s*)?[A-Z]?)\s*(\d+)\s*([A-Z]{1,4})?\b')


def cle_et_type(nom):
    m = RE_NOM_EU.match(nom)          # EU CBA 1 HZ → CBA1HZ, EU CBA C 25 FC → CBAC25FC, EU-C 25 SL → C25SL
    if m:
        return re.sub(r'\s', '', m.group(1) + m.group(2) + (m.group(3) or '')).upper(), 'CBA'
    m = RE_NOM_LF.match(nom)
    if m:
        genre, suite = (m.group(1) or 'P').upper(), m.group(3) or ''        # « LF-(P/R) 86 » : interdite
        tampon = 'Z' if re.search(r'\b(?:(?:GLOBALE|NORD|SUD) [A-Z]Z|HIGH Z|/UZ)\b', nom) else ''   # zone tampon : à part
        return (genre + m.group(2) + suite + tampon).upper(), genre
    n = re.sub(r'(?<=\d)[.-](?=\d)', '_', nom)        # partie 1.1 ≠ partie 11
    return re.sub(r'[^A-Z0-9_]', '', n.upper()), nom.split(' ')[0].upper()


def base(nom):
    b = re.sub(r'\s+partie\s*\d+.*$', '', nom, flags=re.I)
    return re.sub(r'\s+', ' ', b).strip().upper()


def lire_section(contenu, zones):
    courant = ''
    for tr in re.finditer(r'<tr\b[^>]*>(.*?)</tr>', contenu, re.S | re.I):
        cells = re.findall(r'<td\b[^>]*>(.*?)</td>', tr.group(1), re.S | re.I)
        if not cells:
            continue
        t = texte(cells[0])
        iv = re.search(r"\d+\s*°\s*\d+\s*['’′]|cercle de|\d{6}(?:[.,]\d+)?\s*[NS]\s*[,\-–/]?\s*\d{7}", t, re.I)
        if not iv:
            if len(t) < 90 and (RE_NOM_LF.match(t) or RE_NOM_EU.match(t) or RE_NOM_ESP.match(t)):
                courant = t                   # nom seul sur sa ligne (CTA, LTA…) : les contours suivent
            continue
        nom = re.sub(r'\s*\(\d\)\s*$', '', t[:iv.start()].strip(' -'))
        if nom and (RE_NOM_LF.match(nom) or RE_NOM_EU.match(nom) or RE_NOM_ESP.match(nom)):
            courant = nom                 # une ligne suivante sans nom (2e partie) appartient à cette zone
        nom = nom or courant
        if not nom or len(nom) > 90 or re.match(r'^(FIR|UIR|Il est)\b', nom):
            continue
        polys = polygones(t[iv.start():])
        if not polys:
            continue
        cle, typ = cle_et_type(nom)
        vert = texte(cells[1]) if len(cells) > 1 else ''
        vert = re.sub(r'\s*-{3,}\s*', ' / ', separer_limites(vert))
        # une fiche par nom et par limites : « LF R 205 /11 » et « /2 » n'ont ni le même plafond ni le même plancher
        z = zones.setdefault((cle, nom, vert), {'k': cle, 'n': nom, 't': typ, 'b': base(nom), 'v': vert, 'p': []})
        z['p'] += [[[round(a, 4), round(b, 4)] for a, b in p] for p in polys]
        if (cle, nom, vert) not in INFOS:
            INFOS[(cle, nom, vert)] = infos_zone([texte(c) for c in cells], 'ENR-2.1' in SECTION_EN_COURS[0])


RE_LIMITE = r'(?:\d+\s*(?:ft)?\s*(?:AMSL|ASFC|AGL)|FL\s*\d+|SFC|GND|MSL|UNL)'


def separer_limites(t):
    """« FL065 SFC » (plafond puis plancher, sans le trait qui les sépare d'habitude) → « FL065 --- SFC »."""
    return re.sub(r'^(%s)\s+(%s)$' % (RE_LIMITE, RE_LIMITE), r'\1 --- \2', t.strip(), flags=re.I)


def regrouper(zones):
    """Zones lues → {clé : zone}. Quand plusieurs parties partagent une clé, chacune reçoit la sienne : « R205/11 », « R205/2 ».
    La partie avant « / » reste la clé citée par les NOTAM et les SUP AIP, qui retrouvent ainsi toutes les parties."""
    groupes, out, infos = {}, {}, {}
    for cle in zones:
        groupes.setdefault(cle[0], []).append(cle)
    for k, l in groupes.items():
        for i, cle in enumerate(l):
            z = zones[cle]
            if len(l) > 1:
                m = RE_NOM_LF.match(z['n'])
                part = re.sub(r'[^A-Z0-9]+', ' ', z['n'][m.end():].upper()).strip().replace(' ', '_') if m else ''
                z['k'] = '%s/%s' % (k, part or i + 1)
                if z['k'] in out:
                    z['k'] += '_%d' % (i + 1)
            out[z['k']] = z
            if cle in INFOS:
                infos[z['k']] = INFOS[cle]
    INFOS.clear()
    INFOS.update(infos)
    return out


INFOS = {}
SECTION_EN_COURS = ['']
RE_UNITE = re.compile(r'^([A-Z]{4})\s+(.*?)\s+(APP|ACC|TWR|CTL|FIS|AFIS|INFO)\s+(.*)$')


def court(t, n=260):
    """Début d'un texte, pour y chercher les fréquences. zinfo.json garde les textes entiers : la fiche de zone les replie elle-même."""
    return t if len(t) <= n else t[:n - 3].rsplit(' ', 1)[0] + '…'


def infos_zone(c, enr21):
    """Colonnes d'une ligne de l'eAIP → classe, plafond, plancher, contact, horaires, nature, observations."""
    if SECTION_EN_COURS[0] == 'AD-2.17' and len(c) >= 5:      # mêmes colonnes que l'ENR 2.1, mais organismes sans code OACI
        sup, _, inf = re.sub(r'\s*-{3,}\s*', '|', separer_limites(c[2])).partition('|')
        l = indicatifs(c[3])
        return {'cl': c[1], 'sup': sup.strip(), 'inf': inf.strip(), 'org': c[3], 'obs': c[4], 'ind': l[0] if l else '', 'inds': l}
    if enr21 and len(c) >= 5:            # ENR 2.1 : limites latérales | classe | limites verticales | organisme et indicatif | observations
        sup, _, inf = re.sub(r'\s*-{3,}\s*', '|', separer_limites(c[2])).partition('|')
        m = RE_UNITE.match(c[3])
        d = {'cl': c[1], 'sup': sup.strip(), 'inf': inf.strip(), 'org': c[3], 'obs': c[4]}
        if m:
            d['ad'] = m.group(1)
            d['ind'] = re.sub(r'\s*\((FR|EN)\).*$', '', m.group(4)).strip()
        return d
    sup, _, inf = re.sub(r'\s*-{3,}\s*', '|', separer_limites(c[1]) if len(c) > 1 else '').partition('|')   # ENR 5.x : limites | horaires | nature | organisme
    return {'sup': sup.strip(), 'inf': inf.strip(), 'hor': c[2] if len(c) > 2 else '',
            'nat': c[3] if len(c) > 3 else '', 'org': c[4] if len(c) > 4 else ''}


def pages_ad(base_url):
    """Fiche AD 2 en vigueur de chaque aérodrome du menu de l'eAIP : {code : page}. Une page illisible arrête tout :
    mieux vaut garder les zones du cycle précédent que d'oublier une CTR."""
    menu = en_vigueur(get(base_url + 'FR-menu-fr-FR.html').decode('utf-8', 'replace'))
    codes = sorted(set(re.findall(r'FR-AD-2\.([A-Z]{4})-fr-FR\.html', menu)))
    with ThreadPoolExecutor(6) as ex:
        return dict(zip(codes, ex.map(lambda c: en_vigueur(get(base_url + 'FR-AD-2.%s-fr-FR.html' % c).decode('utf-8', 'replace')), codes)))


def sans_accent(t):
    return ''.join(c for c in unicodedata.normalize('NFD', t.upper()) if unicodedata.category(c) != 'Mn')


def indicatifs(t):
    """« APP COGNAC Approche (FR) COGNAC Approach (EN) TWR COGNAC Tour (FR)… » → indicatifs français, la tour en premier."""
    out, service = [], ''
    for m in re.finditer(r'\s*(?:(APP|TWR|AFIS|CTL|ACC|FIS)\s+)?([^()]+?)\s*\((FR|EN)\)', t):
        service = m.group(1) or service
        if m.group(3) == 'FR' and not re.search(r'\bSol$', m.group(2)):
            out.append((service != 'TWR', m.group(2).strip()))
    return [n for _, n in sorted(out, key=lambda x: x[0])]


def lire_ctr(pages, zones):
    """CTR publiées dans la rubrique AD 2.17 des aérodromes. Une CTR commune à plusieurs terrains (CTR PARIS) n'est gardée qu'une fois."""
    SECTION_EN_COURS[0] = 'AD-2.17'
    for code, page in pages.items():
        i = page.find('AD 2.17')
        j = page.find('AD 2.18', i + 10)
        if not 0 <= i < j:
            continue
        lues = {}
        lire_section(page[i:j], lues)
        for cle, z in lues.items():
            if z['t'] != 'CTR':                     # RMZ, TMZ : pas dessinées
                continue
            zones.setdefault(cle, z)
            INFOS[cle].setdefault('ads', []).append(code)


def frequences(base_url, fiches):
    """Fréquences des zones contrôlées (AD 2.18 du terrain de l'organisme) et fréquences citées dans le texte des autres zones."""
    pages = {}
    for ad in sorted({a for d in INFOS.values() for a in d.get('ads', [d.get('ad')]) if a}):
        try:
            s = fiches.get(ad) or en_vigueur(get(base_url + 'FR-AD-2.%s-fr-FR.html' % ad).decode('utf-8', 'replace'))
        except Exception as e:
            print('  AD 2.18 %s illisible (%s)' % (ad, e))
            continue
        i = s.find('AD 2.18'); j = s.find('AD 2.19', i + 10)
        lignes = []
        for tr in re.findall(r'<tr\b[^>]*>(.*?)</tr>', s[i:j if j > 0 else i + 60000], re.S | re.I):
            c = [texte(x) for x in re.findall(r'<td\b[^>]*>(.*?)</td>', tr, re.S | re.I)]
            if len(c) >= 3 and 'MHz' in c[2]:
                lignes.append(c)
        pages[ad] = lignes
    for d in INFOS.values():
        if d.get('ads'):                 # CTR : fréquences de la tour puis de l'approche, sans la détresse, le roulage ni les secours
            vues = {'121.500', '243.000'}
            for ind in d.pop('inds'):
                for c in (c for ad in d['ads'] for c in pages.get(ad, [])):
                    f, rem = c[2].replace(' MHz', ''), c[4] if len(c) > 4 else ''
                    if sans_accent(re.sub(r'\s*\((FR|EN)\).*$', '', c[1])) != sans_accent(ind) or f in vues or re.search(r'roulage|\bfeu\b', rem, re.I):
                        continue
                    vues.add(f)
                    rem = re.split(r'\.(?:\s|$)|\s/\s', re.sub(r'\s*Canal 8\.33\s*', '', rem))[0].strip()[:60]
                    d.setdefault('fr', []).append({'f': f, 'o': ind + (' · ' + rem if rem else '')})
            continue
        ind = (d.get('ind') or '').upper()
        if ind and d.get('ad') in pages:
            fr = [{'f': c[2].replace(' MHz', ''), 'o': re.split(r'\.\s', c[4] if len(c) > 4 else '')[0][:90]}
                  for c in pages[d['ad']] if re.sub(r'\s*\((FR|EN)\).*$', '', c[1]).upper() == ind]
            if fr:
                d['fr'] = fr
                continue
        t = ' '.join(court(d.get(k, '')) for k in ('org', 'obs', 'nat'))      # début du texte : la suite répète les mêmes en anglais
        fs = re.findall(r'([A-Z][A-Za-zÉé ]{2,40}?)\s*(?::|sur)?\s*(1[1-3]\d[.,]\d{2,3})\s*MHz', t)
        if fs:
            d['fr'] = [{'f': f.replace(',', '.'), 'o': o.strip()} for o, f in fs[:3]]
    for d in INFOS.values():
        d.pop('ad', None)
        d.pop('ads', None)


def poser_limites(zones):
    """TMA, CTA, CTR… : « v » ne donne que la classe ; « l » ajoute « plafond / plancher » (bulle de la carte des NOTAM)."""
    for k, z in zones.items():
        d = INFOS.get(k) or {}
        if ' / ' not in z['v'] and d.get('sup') and d.get('inf'):
            z['l'] = d['sup'] + ' / ' + d['inf']


def main():
    nom, airac = dossier_airac()
    if os.path.exists(SORTIE) and '--force' not in sys.argv:
        if ('"airac":"%s"' % airac) in open(SORTIE, encoding='utf-8').read(400) and os.path.exists(SORTIE_INFO):
            print('zones.js est déjà à jour (AIRAC %s).' % airac)
            return
    zones = {}
    for f in SECTIONS:
        url = '%s/media/dvd/%s/FRANCE/AIRAC-%s/html/eAIP/%s' % (SITE, nom, airac, f)
        print('Lecture de', f)
        SECTION_EN_COURS[0] = f
        lire_section(en_vigueur(get(url).decode('utf-8', 'replace')), zones)
    base_url = '%s/media/dvd/%s/FRANCE/AIRAC-%s/html/eAIP/' % (SITE, nom, airac)
    print('Lecture des CTR (AD 2.17)')
    fiches = pages_ad(base_url)
    lire_ctr(fiches, zones)
    n_ctr = sum(1 for z in zones.values() if z['t'] == 'CTR')
    if n_ctr < 50:
        sys.exit('Résultat suspect (%d CTR seulement) : zones.js n\'est pas modifié.' % n_ctr)
    zones = regrouper(zones)
    if len(zones) < 300:
        sys.exit('Résultat suspect (%d zones seulement) : zones.js n\'est pas modifié.' % len(zones))
    poser_limites(zones)
    data = {'airac': airac, 'z': sorted(zones.values(), key=lambda z: z['k'])}
    with open(SORTIE, 'w', encoding='utf-8') as f:
        f.write('window.TRI_ZONES=' + json.dumps(data, ensure_ascii=False, separators=(',', ':')) + ';\n')
    print('%d zones enregistrées, dont %d CTR (AIRAC %s).' % (len(zones), n_ctr, airac))
    print('Fréquences (AD 2.18)')
    frequences(base_url, fiches)
    with open(SORTIE_INFO, 'w', encoding='utf-8') as f:
        json.dump({k: INFOS[k] for k in zones if k in INFOS}, f, ensure_ascii=False, separators=(',', ':'))
    print('%d fiches de zone, dont %d avec fréquence.' % (len(INFOS), sum(1 for d in INFOS.values() if d.get('fr'))))


if __name__ == '__main__':
    main()
