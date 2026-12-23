#!/usr/bin/env python3
"""Construit adinfo.json : pour chaque aérodrome de l'AIP France, ce qu'il faut sur une data card de déroutement.

- AD 1.3 (liste des aérodromes) : nom, position de l'ARP, altitude, statut (civil, militaire, mixte ; ouvert à la CAP,
  restreint, réservé…), pistes (QFU, dimensions, revêtement) ;
- terrains.json : LDA (AD 2.13 des fiches AD 2, sinon tableau de la carte VAC) ;
- fréquences : AD 2.18 de la fiche AD 2, sinon le cadre des fréquences de la VAC (1re page, lue avec pdftotext) ;
- moyens radio des approches : AD 2.19 de la fiche AD 2 (localizers par piste, VOR) avec leur fréquence et leur indicatif.

Le fichier n'est refait que lorsque le cycle AIRAC change, s'il ne contient pas encore les moyens radio, ou avec --force."""
import json, os, re, subprocess, sys, tempfile
from concurrent.futures import ThreadPoolExecutor

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from build_zones import SITE, dossier_airac, get
from aerodromes import telecharger_ad13, txt

ICI = os.path.dirname(os.path.abspath(__file__))
SORTIE = os.path.join(ICI, 'adinfo.json')
# pistes laissées hors de la data card : Limoges 03R/21L, en herbe, réservée aux planeurs et remorqueurs basés (VAC)
HORS_CARTE = {'LFBL': {'03R/21L'}}
SERVICES = ('APP', 'TWR', 'AFIS', 'A/A', 'ATIS')


def mhz(f):
    try:
        return float(f)
    except ValueError:
        return 0


def garder(f):
    v = mhz(f)
    return (118 <= v <= 136.975 and abs(v - 121.5) > .001) or (225 <= v <= 400 and abs(v - 243) > .001)


def norm(f):
    a, _, b = f.partition('.')
    return a + '.' + (b + '000')[:3]


def frequences_ad2(page, code):
    """AD 2.18 : service, indicatif, fréquence(s)."""
    i, j = page.find('id="%s-AD-2.18"' % code), page.find('id="%s-AD-2.19"' % code)
    if i < 0:
        return []
    out = {}
    for tr in re.findall(r'<tr\b.*?</tr>', page[i:j], re.S):
        c = [txt(x) for x in re.findall(r'<td\b.*?</td>', tr, re.S)]
        if len(c) < 3:
            continue
        svc = c[0].upper().replace(' ', '')
        svc = 'A/A' if svc.startswith('A/A') else svc
        if svc not in SERVICES:
            continue
        nom = re.sub(r'\s*\((FR|EN)\).*', '', c[1]).strip()
        for f in re.findall(r'(\d{3}\.\d{1,3})\s*MHz', c[2]):
            f = norm(f)
            if garder(f):
                e = out.setdefault(svc, [nom, []])
                if f not in e[1]:
                    e[1].append(f)
    return [[s, out[s][0], out[s][1]] for s in SERVICES if s in out]


def moyens_ad2(page, code):
    """AD 2.19 : {'loc': {'23': ['BD', '110.30']}, 'vor': [['BMC', '113.75']]}. Les valeurs barrées (amendées) sont ignorées."""
    i, j = page.find('id="%s-AD-2.19"' % code), page.find('id="%s-AD-2.20"' % code)
    if i < 0:
        return {}
    zone = re.sub(r'<(del|strike|s)\b[^>]*>.*?</\1>', '', page[i:j] if j > 0 else page[i:], flags=re.S)
    loc, vor = {}, []
    for tr in re.findall(r'<tr\b.*?</tr>', zone, re.S):
        c = [txt(x) for x in re.findall(r'<td\b.*?</td>', tr, re.S)]
        if len(c) < 3:
            continue
        m = re.match(r'(?:ILS\s*/?\s*)?LOC\s*(\d{2}\s?[LRC]?)\b|(?:D?VOR)\b', c[0])
        ident = re.match(r'[A-Z]{2,3}\b', c[1])
        f = re.search(r'\b(1(?:0[89]|1[0-7])\.\d{1,3})\s*MHz', c[2])
        if not (m and ident and f):
            continue
        e = [ident.group(0), '%.2f' % float(f.group(1))]
        if m.group(1):
            loc.setdefault(m.group(1).replace(' ', ''), e)
        elif e not in vor:
            vor.append(e)
    return {k: v for k, v in (('loc', loc), ('vor', vor)) if v}


LAB = re.compile(r'(TWR/AFIS|ATIS(?:/S)?|APP|TWR|AFIS|Absence (?:ATS|AFIS)[^:]{0,25}?:\s*A/A\s*:?|Absence (?:ATS|AFIS)\s+A/A\s*:?|A/A|FIS|GND\s*\(\s*SOL\s*\)|GND|DELIVERY|STAP|ILS|LOC|VDF|RAI)')
FREQ = re.compile(r'(?<![\d.])(1[1-3]\d\.\d{1,3}|[23]\d\d\.\d{1,3})(?![\d])(\s*\(s\))?')
NOM = re.compile(r"([A-Z][A-Z' \-]+?)\s*(?:Approche|Tour|Information|Info\b|INFO\b|Contr[ôo]le|Départs)")


def frequences_vac(pdf):
    """Cadre des fréquences de la VAC (lignes ATIS, APP, TWR, AFIS, A/A de la 1re page)."""
    t = subprocess.run(['pdftotext', '-l', '1', '-layout', pdf, '-'], capture_output=True, text=True).stdout
    lignes = [re.sub(r'\s{3,}', ' | ', l.strip()) for l in t.split('\n')[:60] if re.match(r'\s*(ATIS|APP|TWR|AFIS|A/A|Absence|FIS|GND)', l)]
    s = ' ; '.join(lignes)
    ms = list(LAB.finditer(s))
    out = {}
    for k, m in enumerate(ms):
        seg = s[m.end(): ms[k + 1].start() if k + 1 < len(ms) else len(s)]
        lab = m.group(1)
        lab = 'A/A' if lab.startswith('Absence') else 'ATIS' if lab.startswith('ATIS') else lab
        cles = ['TWR', 'AFIS'] if lab == 'TWR/AFIS' else [lab] if lab in SERVICES else []
        fs = [norm(f) for f, sec in FREQ.findall(seg) if not sec]
        fs = [f for f in dict.fromkeys(fs) if garder(f)]
        nm = NOM.search(seg)
        nom = nm.group(1).strip(" -'") if nm else ''
        for c in cles:
            if fs:
                e = out.setdefault(c, [nom, []])
                e[1] += [f for f in fs if f not in e[1]]
                if nom and not e[0]:
                    e[0] = nom
    return [[s_, out[s_][0], out[s_][1][:3]] for s_ in SERVICES if s_ in out]


def main():
    force = '--force' in sys.argv
    nom, airac = dossier_airac()
    try:
        ancien = json.load(open(SORTIE, encoding='utf-8'))
    except Exception:
        ancien = {}
    moyens = any(e.get('nav') for e in ancien.get('ad', {}).values())
    if ancien.get('airac') == airac and moyens and not force:
        print('adinfo.json déjà à jour (AIRAC %s).' % airac)
        return
    base = '%s/media/dvd/%s/FRANCE/AIRAC-%s/html/eAIP/' % (SITE, nom, airac)
    vac = '%s/media/dvd/%s/Atlas-VAC/PDF_AIPparSSection/VAC/AD/AD-2.%%s.pdf' % (SITE, nom)
    ads = telecharger_ad13(get, base + 'FR-AD-1.3-fr-FR.html')
    if len(ads) < 400:
        sys.exit('Résultat suspect (%d aérodromes en AD 1.3) : adinfo.json n\'est pas modifié.' % len(ads))
    menu = get(base + 'FR-menu-fr-FR.html').decode('utf-8', 'replace')
    ad2 = set(re.findall(r'FR-AD-2\.([A-Z]{4})-fr-FR\.html', menu))
    try:
        terr = json.load(open(os.path.join(ICI, 'terrains.json'), encoding='utf-8')).get('ad', {})
    except Exception:
        terr = {}

    def un(code):
        e = ads[code]
        try:
            if code in ad2:
                page = get(base + 'FR-AD-2.%s-fr-FR.html' % code).decode('utf-8', 'replace')
                e['fq'] = frequences_ad2(page, code)
                nav = moyens_ad2(page, code)
                if nav:
                    e['nav'] = nav
            if not e.get('fq'):
                with tempfile.NamedTemporaryFile(suffix='.pdf') as f:
                    f.write(get(vac % code)); f.flush()
                    e['fq'] = frequences_vac(f.name)
        except Exception as x:
            print('  %s : %s' % (code, x))
            e.setdefault('fq', [])
        lda = {p['q']: p['lda'] for p in terr.get(code, {}).get('pistes', []) if isinstance(p.get('lda'), int)}
        e['rw'] = [r for r in e['rw'] if r['q'] not in HORS_CARTE.get(code, ())]
        for r in e['rw']:
            v = [lda.get(q) for q in r['q'].split('/')]
            if any(v):
                r['lda'] = v
            r.pop('pos', None); r.pop('vrai', None)      # déjà dans terrains.json
        return code, e

    with ThreadPoolExecutor(6) as ex:
        res = dict(ex.map(un, sorted(ads)))
    n = sum(1 for e in res.values() if e.get('fq'))
    if n < len(res) * 0.6:
        sys.exit('Trop peu de fréquences lues (%d/%d) : adinfo.json n\'est pas modifié.' % (n, len(res)))
    with open(SORTIE, 'w', encoding='utf-8') as f:
        json.dump({'airac': airac, 'ad': res}, f, ensure_ascii=False, separators=(',', ':'))
    print('%d aérodromes, %d avec fréquences.' % (len(res), n))


if __name__ == '__main__':
    main()
