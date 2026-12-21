#!/usr/bin/env python3
"""Construit terrains.json : pour chaque aérodrome, les pistes (dimensions, revêtement, distances déclarées)
et les minimums des approches aux instruments.

Sources :
- eAIP France du SIA, AD 2.12 et AD 2.13 de chaque aérodrome (pistes) et cartes IAC (minimums, lus dans
  le tableau « MNM AD » du PDF avec pdftotext, paquet poppler-utils) ;
- pour les terrains sans fiche AD 2 (terrains VFR), base libre OurAirports (pistes seulement, non officielle).

Le fichier n'est refait que lorsque le cycle AIRAC change (ou avec --force)."""
import csv, html, io, json, os, re, sys, tempfile, urllib.parse
from concurrent.futures import ThreadPoolExecutor

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from build_zones import SITE, dossier_airac, get
import minimas_iac

ICI = os.path.dirname(os.path.abspath(__file__))
SORTIE = os.path.join(ICI, 'terrains.json')
CROQUIS = os.path.join(ICI, 'pistes.json')
OA_PISTES = 'https://raw.githubusercontent.com/davidmegginson/ourairports-data/main/runways.csv'


def txt(h):
    return re.sub(r'\s+', ' ', html.unescape(re.sub(r'<[^>]+>', ' ', h))).strip()


def section(page, code, n):
    i = page.find('id="%s-AD-2.%d"' % (code, n))
    j = page.find('id="%s-AD-2.%d"' % (code, n + 1))
    return page[i:j] if i >= 0 else ''


def span(tr, champ):
    m = re.search(r'<span[^>]*id="[^"]*%s[^"]*"[^>]*>(.*?)</span>' % re.escape(champ), tr, re.S)
    return txt(m.group(1)) if m else ''


def dms(t):
    m = re.match(r"(\d{2,3})°(\d{2})'([\d.]+)\"?([NSEW])", t.replace(' ', ''))
    if not m:
        return None
    v = int(m.group(1)) + int(m.group(2)) / 60 + float(m.group(3)) / 3600
    return round(-v if m.group(4) in 'SW' else v, 5)


def pistes_aip(page, code):
    """AD 2.12 (QFU, dimensions, résistance, revêtement, altitude du seuil) et AD 2.13 (distances déclarées)."""
    out = []
    for tr in re.findall(r'<tr\b.*?</tr>', section(page, code, 12), re.S):
        q = span(tr, 'RUNWAY_DIRECTION.TXT_DESIG')
        if not q or not re.fullmatch(r'\d{2}[LRC]?|[A-Z]{1,3}', q):
            continue
        L, l = span(tr, 'RWY.VAL_LEN'), span(tr, 'RWY.VAL_WID')
        if not L or q in [p['q'] for p in out]:   # 2e tableau (bandes, prolongements) : déjà vu
            continue
        p = {'q': q, 'L': int(float(L)) if re.fullmatch(r'[\d.]+', L) else L,
             'l': int(float(l)) if re.fullmatch(r'[\d.]+', l) else l}
        mag = re.search(r'\d{3}', span(tr, 'VAL_MAG_BRG'))
        if mag:
            p['mag'] = mag.group(0)
        rev = span(tr, 'CODE_COMPOSITION')
        if rev:
            p['rev'] = rev.split(' / ')[0]
        pcn = span(tr, 'TXT_PCN_NOTE')
        if pcn:
            p['pcn'] = pcn
        la, lo = dms(span(tr, 'RWY_CLINE_POINT.GEO_LAT')), dms(span(tr, 'RWY_CLINE_POINT.GEO_LONG'))
        if la is not None and lo is not None:
            p['pos'] = [la, lo]
        vrai = re.search(r'[\d.]+', span(tr, 'VAL_TRUE_BRG'))
        if vrai:
            p['vrai'] = round(float(vrai.group(0)), 1)
        m = re.search(r'THR\s*:?\s*(?:<[^>]+>\s*)*(-?\d+)\s*ft', tr)
        if m:
            p['thr'] = int(m.group(1))
        out.append(p)
    dist = {}
    for tr in re.findall(r'<tr\b.*?</tr>', section(page, code, 13), re.S):
        c = [txt(x) for x in re.findall(r'<td\b.*?</td>', tr, re.S)]
        if len(c) >= 5 and c[0] in [p['q'] for p in out] and c[0] not in dist:
            dist[c[0]] = c[1:5]
    for p in out:
        if p['q'] in dist:
            p['tora'], p['toda'], p['asda'], p['lda'] = [int(v) if v.isdigit() else v for v in dist[p['q']]]
    return out


def altitude(page, code):
    m = re.search(r'Altitude de référence[^0-9-]*(-?\d+)\s*ft', txt(section(page, code, 2)))
    return int(m.group(1)) if m else None


def cartes_iac(page, code):
    """Cartes d'approche finale : on laisse de côté les approches initiales (INA), sans minimums."""
    vues, out = set(), []
    for h in re.findall(r'href="(Cartes/%s/AD_2_%s_IAC[^"]*\.pdf)"' % (code, code), page):
        h = html.unescape(h)
        if h in vues or re.search(r'_INA_', h):
            continue
        vues.add(h)
        out.append(h)
    return out


def nom_carte(h, code):
    n = os.path.basename(h)[:-4].replace('AD_2_%s_' % code, '')
    return n.replace('_', ' ')


def piste_carte(h):
    m = re.search(r'_RWY(\d{2}[LRC]?)', h)
    return m.group(1) if m else ''


def lire_carte(base, h, code):
    url = base + urllib.parse.quote(h)
    try:
        data = get(url)
        with tempfile.NamedTemporaryFile(suffix='.pdf') as f:
            f.write(data); f.flush()
            aps = minimas_iac.lire(f.name)
    except Exception as e:
        print('  %s : %s' % (h, e))
        aps = []
    nom = nom_carte(h, code)
    for a in aps:
        if a['type'] == '?':   # titre introuvable : on prend celui de la carte
            a['type'] = re.sub(r'^(FNA )?RWY\S+ ', '', nom).replace(' MINIMA', '')
    return {'carte': nom, 'rwy': piste_carte(h), 'pdf': h, 'app': aps}


def pistes_ourairports(codes):
    try:
        brut = get(OA_PISTES).decode('utf-8', 'replace')
    except Exception as e:
        print('OurAirports : téléchargement impossible (%s).' % e)
        return {}
    out = {}
    for r in csv.DictReader(io.StringIO(brut)):
        c = (r.get('airport_ident') or '').upper()
        if c not in codes or r.get('closed') == '1':
            continue
        def m(ft):
            try:
                return round(float(ft) * 0.3048)
            except Exception:
                return None
        for q, autre in (('le_ident', 'he_ident'), ('he_ident', 'le_ident')):
            if not r.get(q):
                continue
            p = {'q': r[q], 'L': m(r.get('length_ft')), 'l': m(r.get('width_ft')), 'rev': (r.get('surface') or '').lower()}
            pre = q[:2]
            try:
                p['pos'] = [round(float(r[pre + '_latitude_deg']), 5), round(float(r[pre + '_longitude_deg']), 5)]
            except Exception:
                pass
            try:
                p['vrai'] = round(float(r[pre + '_heading_degT']), 1)
            except Exception:
                pass
            out.setdefault(c, []).append(p)
    return out


def num(q):
    m = re.match(r'(\d{2})', q)
    return int(m.group(1)) if m else None


def croquis(ps):
    """Pistes deux par deux (10 et 28) : [QFU 1, QFU 2, lat 1, lon 1, lat 2, lon 2, largeur, cap vrai du QFU 1]."""
    out, pris = [], set()
    for i, p in enumerate(ps):
        if i in pris:
            continue
        n = num(p['q'])
        j = next((k for k in range(i + 1, len(ps)) if k not in pris and num(ps[k]['q']) is not None and n is not None
                  and abs(num(ps[k]['q']) - n) == 18 and ps[k]['q'][2:3].translate(str.maketrans('LR', 'RL')) == p['q'][2:3]), None)
        pris.add(i)
        o = ps[j] if j is not None else None
        if j is not None:
            pris.add(j)
        a, b = p.get('pos'), (o or {}).get('pos')
        vrai = p.get('vrai')
        if vrai is None and n is not None:
            vrai = n * 10
        if not (a and b) and vrai is None:
            continue
        out.append([p['q'], o['q'] if o else '', *(a or [None, None]), *(b or [None, None]), p.get('l') or 30, vrai])
    return out


def ecrire_croquis(ad):
    data = {c: croquis(e.get('pistes', [])) for c, e in ad.items()}
    data = {c: v for c, v in data.items() if v}
    with open(CROQUIS, 'w', encoding='utf-8') as f:
        json.dump(data, f, separators=(',', ':'), sort_keys=True)
    print('Croquis : %d terrains.' % len(data))


def codes_connus():
    try:
        t = open(os.path.join(ICI, 'adnames.js'), encoding='utf-8').read()
        return set(json.loads(re.search(r'window\.TRI_AD=(\{.*?\});', t, re.S).group(1)))
    except Exception:
        return set()


def main():
    force = '--force' in sys.argv
    nom, airac = dossier_airac()
    try:
        ancien = json.load(open(SORTIE, encoding='utf-8'))
    except Exception:
        ancien = {}
    if ancien.get('airac') == airac and not force:
        print('terrains.json déjà à jour (AIRAC %s).' % airac)
        return
    base = '%s/media/dvd/%s/FRANCE/AIRAC-%s/html/eAIP/' % (SITE, nom, airac)
    menu = get(base + 'FR-menu-fr-FR.html').decode('utf-8', 'replace')
    codes = sorted(set(re.findall(r'FR-AD-2\.([A-Z]{4})-fr-FR\.html', menu)))
    if len(codes) < 80:
        sys.exit('Résultat suspect (%d aérodromes AD 2) : terrains.json n\'est pas modifié.' % len(codes))
    print('%d aérodromes avec fiche AD 2 (AIRAC %s).' % (len(codes), airac))
    ad = {}

    def un(code):
        page = get(base + 'FR-AD-2.%s-fr-FR.html' % code).decode('utf-8', 'replace')
        cartes = [lire_carte(base, h, code) for h in cartes_iac(page, code)]
        e = {'src': 'AIP', 'pistes': pistes_aip(page, code), 'iac': cartes}
        alt = altitude(page, code)
        if alt is not None:
            e['alt'] = alt
        return code, e

    with ThreadPoolExecutor(4) as ex:
        for code, e in ex.map(un, codes):
            ad[code] = e
            lus = sum(1 for c in e['iac'] if c['app'])
            print('%s : %d pistes, %d/%d cartes IAC lues' % (code, len(e['pistes']), lus, len(e['iac'])))
    autres = codes_connus() - set(ad)
    for code, p in pistes_ourairports(autres).items():
        ad[code] = {'src': 'OurAirports', 'pistes': p}
    try:
        t = open(os.path.join(ICI, 'adnames.js'), encoding='utf-8').read()
        noms = json.loads(re.search(r'window\.TRI_AD=(\{.*?\});', t, re.S).group(1))
    except Exception:
        noms = {}
    for code, e in ad.items():
        if noms.get(code):
            e['nom'] = noms[code]
    n_iac = sum(len(e.get('iac', [])) for e in ad.values())
    n_lues = sum(1 for e in ad.values() for c in e.get('iac', []) if c['app'])
    if n_iac and n_lues < n_iac * 0.7:
        sys.exit('Trop de cartes illisibles (%d/%d) : terrains.json n\'est pas modifié.' % (n_lues, n_iac))
    with open(SORTIE, 'w', encoding='utf-8') as f:
        json.dump({'airac': airac, 'base': base, 'ad': dict(sorted(ad.items()))}, f, ensure_ascii=False, separators=(',', ':'))
    ecrire_croquis(ad)
    print('%d terrains, %d cartes IAC dont %d lues.' % (len(ad), n_iac, n_lues))


if __name__ == '__main__':
    main()
