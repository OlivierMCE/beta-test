#!/usr/bin/env python3
"""Construit terrains.json : pour chaque aérodrome, les pistes (dimensions, revêtement, distances déclarées)
et les minimums des approches aux instruments.

Sources :
- eAIP France du SIA, AD 2.12 et AD 2.13 de chaque aérodrome (pistes) et cartes IAC (minimums, lus dans
  le tableau « MNM AD » du PDF avec pdftotext, paquet poppler-utils) ;
- pour les terrains sans fiche AD 2 (terrains VFR), AD 1.3 (pistes, revêtement, seuils) et tableau de la carte VAC
  (TODA, ASDA, LDA), lus par aerodromes.py.

Toutes les données viennent du SIA. Les écarts entre AD 1.3, fiches AD 2 et cartes VAC sont listés dans terrains_rapport.txt.

Le fichier n'est refait que lorsque le cycle AIRAC change (ou avec --force)."""
import html, json, os, re, sys, tempfile, urllib.error, urllib.parse
from concurrent.futures import ThreadPoolExecutor

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from build_zones import SITE, dossier_airac, get
import minimas_iac
from aerodromes import completer, controler, en_vigueur, est_dur, telecharger_ad13, pistes_vac

ICI = os.path.dirname(os.path.abspath(__file__))
SORTIE = os.path.join(ICI, 'terrains.json')
CROQUIS = os.path.join(ICI, 'pistes.json')
RAPPORT = os.path.join(ICI, 'terrains_rapport.txt')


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
        m = re.search(r'THR\s*:?\s*(?:<[^>]+>\s*)*(-?\d+(?:\.\d+)?)\s*(?:<[^>]+>\s*)*ft', tr)
        if m:
            p['thr'] = round(float(m.group(1)))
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


def lire_vac(url):
    """Pistes du tableau de la VAC ; None si le SIA ne publie pas de VAC pour ce terrain (404)."""
    try:
        data = get(url)
    except urllib.error.HTTPError as e:
        if e.code == 404:
            return None
        raise
    if data[:4] != b'%PDF':
        return None
    with tempfile.NamedTemporaryFile(suffix='.pdf') as f:
        f.write(data); f.flush()
        return pistes_vac(f.name)


def pistes_vfr(rw, vac):
    """Pistes d'un terrain sans fiche AD 2 : AD 1.3, complété par les distances de la VAC, un élément par QFU."""
    out = []
    for r in rw:
        for i, q in enumerate(r['q'].split('/')):
            p = {'q': q, 'L': r['L'], 'l': r['l'], 'rev': r['rev']}
            if r.get('pos'):
                p['pos'] = r['pos'][i]
            if r.get('vrai') is not None:
                p['vrai'] = (r['vrai'] + 180 * i) % 360
            v = vac.get(q, {})
            p.update({k: v[k] for k in ('mag', 'toda', 'asda', 'lda') if v.get(k) is not None})
            out.append(p)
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
    menu = en_vigueur(get(base + 'FR-menu-fr-FR.html').decode('utf-8', 'replace'))
    codes = sorted(set(re.findall(r'FR-AD-2\.([A-Z]{4})-fr-FR\.html', menu)))
    if len(codes) < 80:
        sys.exit('Résultat suspect (%d aérodromes AD 2) : terrains.json n\'est pas modifié.' % len(codes))
    print('%d aérodromes avec fiche AD 2 (AIRAC %s).' % (len(codes), airac))
    ad13 = telecharger_ad13(get, base + 'FR-AD-1.3-fr-FR.html')
    if len(ad13) < 400:
        sys.exit('Résultat suspect (%d aérodromes en AD 1.3) : terrains.json n\'est pas modifié.' % len(ad13))
    ad = {}
    url_vac = '%s/media/dvd/%s/Atlas-VAC/PDF_AIPparSSection/VAC/AD/AD-2.%%s.pdf' % (SITE, nom)
    with ThreadPoolExecutor(6) as ex:
        tous = sorted(set(ad13) | set(codes))
        vacs = dict(zip(tous, ex.map(lambda c: lire_vac(url_vac % c), tous)))
    n_vac = sum(v is not None for v in vacs.values())
    if n_vac < 380:
        sys.exit('Trop peu de cartes VAC trouvées (%d) : terrains.json n\'est pas modifié.' % n_vac)

    def un(code):
        page = en_vigueur(get(base + 'FR-AD-2.%s-fr-FR.html' % code).decode('utf-8', 'replace'))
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
    ecarts = []
    for code, a in ad13.items():
        vac = vacs.get(code)
        if code in ad:
            e = ad[code]
            vus = {p['q'] for p in e['pistes']}     # piste illisible dans la fiche AD 2 (QFU en cours de changement…) : AD 1.3 et VAC
            manque = [p for p in pistes_vfr(a['rw'], vac or {}) if p['q'] not in vus]
            e['pistes'] += manque
            ecarts += ['%s %s : LDA vide ou en cours de changement dans la fiche AD 2, reprise de la VAC' % (code, q) for q in completer(e['pistes'], vac or {})]
            ecarts += ['%s %s : illisible dans la fiche AD 2, reprise de AD 1.3' % (code, p['q']) for p in manque]
        else:
            e = ad[code] = {'src': 'AD 1.3', 'pistes': pistes_vfr(a['rw'], vac or {})}
            if a['alt'] is not None:
                e['alt'] = a['alt']
        e['nom'] = a['nom']
        if a['pos'][0] is not None:
            e['pos'] = a['pos']
        e['vac'] = vac is not None
        ecarts += controler(code, a['rw'], vac or {}, e['pistes'] if e['src'] == 'AIP' else None)
        if vac == {}:
            ecarts.append('%s : tableau des pistes de la VAC non lu' % code)
        elif vac is None:
            ecarts.append('%s : pas de carte VAC publiée' % code)
    for code, e in ad.items():
        e.setdefault('vac', vacs.get(code) is not None)
        for p in e['pistes']:
            p['dur'] = est_dur(p.get('rev'))
    contraires = [x for x in ecarts if 'revêtement différent' in x]
    if len(contraires) > 10:
        sys.exit('Trop de revêtements contradictoires (%d) : terrains.json n\'est pas modifié.\n%s' % (len(contraires), '\n'.join(contraires)))
    n_iac = sum(len(e.get('iac', [])) for e in ad.values())
    n_lues = sum(1 for e in ad.values() for c in e.get('iac', []) if c['app'])
    if n_iac and n_lues < n_iac * 0.7:
        sys.exit('Trop de cartes illisibles (%d/%d) : terrains.json n\'est pas modifié.' % (n_lues, n_iac))
    with open(SORTIE, 'w', encoding='utf-8') as f:
        json.dump({'airac': airac, 'base': base, 'ad': dict(sorted(ad.items()))}, f, ensure_ascii=False, separators=(',', ':'))
    with open(RAPPORT, 'w', encoding='utf-8') as f:
        f.write('Contrôle des aérodromes, AIRAC %s : %d terrains, %d cartes VAC, %d écarts ou absences.\n\n%s\n'
                % (airac, len(ad), n_vac, len(ecarts), '\n'.join(sorted(ecarts))))
    ecrire_croquis(ad)
    print('%d terrains, %d cartes IAC dont %d lues.' % (len(ad), n_iac, n_lues))


if __name__ == '__main__':
    main()
