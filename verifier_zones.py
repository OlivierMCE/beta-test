#!/usr/bin/env python3
"""Contrôle du détourage des zones : zones.js (AIP) et supzones.js (SUP AIP).

    python verifier_zones.py            compare supzones.js aux PDF du dossier supaip/ et contrôle les contours
    python verifier_zones.py --aip      télécharge aussi l'eAIP en vigueur et vérifie que zones.js en est la lecture fidèle

Ne modifie aucun fichier. Écrit la liste des anomalies et sort en erreur s'il y en a.
Les contours des NOTAM se contrôlent avec verifier_notam.cjs."""
import json, math, os, re, sys
from concurrent.futures import ProcessPoolExecutor

import build_zones as B
import supzones as S
from aerodromes import en_vigueur

ICI = os.path.dirname(os.path.abspath(__file__))
RE_V = re.compile(B.NUM)


def lire(nom):
    with open(os.path.join(ICI, nom), encoding='utf-8') as f:
        return json.loads(f.read().split('=', 1)[1].rstrip().rstrip(';'))


def nm(a, b):
    return math.hypot((a[0] - b[0]) * 60, (a[1] - b[1]) * 60 * math.cos(math.radians(a[0])))


def forme(p):
    """Défaut visible d'un contour, ou ''."""
    if len(p) < 3:
        return 'moins de 3 sommets'
    if any(not (30 <= a <= 62 and -20 <= o <= 30) for a, o in p):
        return 'sommet hors de la carte'
    suite = [q for i, q in enumerate(p) if nm(q, p[i - 1]) > 0.02]        # sommets répétés : sans effet sur le dessin
    if len(suite) >= 3 and len(suite) < 400 and croisement(suite):
        return 'le contour se recoupe'
    return ''


def croisement(p):
    """Vrai si deux côtés se coupent franchement (plus de 0,3 NM de part et d'autre : une couture d'arc ou de frontière ne compte pas)."""
    k = 60 * math.cos(math.radians(p[0][0]))
    xy = [(o * k, a * 60) for a, o in p]
    n = len(xy)

    def cote(a, b, c):                     # distance signée de c à la droite ab
        d = math.hypot(b[0] - a[0], b[1] - a[1]) or 1e-9
        return ((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])) / d
    for i in range(n):
        a, b = xy[i], xy[(i + 1) % n]
        for j in range(i + 2, n):
            if i == 0 and j == n - 1:
                continue
            c, d = xy[j], xy[(j + 1) % n]
            u, v, w, x = cote(a, b, c), cote(a, b, d), cote(c, d, a), cote(c, d, b)
            if u * v < 0 and w * x < 0 and min(abs(u), abs(v), abs(w), abs(x)) > 0.3:
                return True
    return False


def arcs_faux(t):
    """Arcs dont les deux extrémités ne sont pas à la distance annoncée du centre (coordonnée ou rayon mal lu, ou faute du SIA)."""
    toks, out = list(B.RE_TOKEN.finditer(B.dms_texte(t))), []
    for i, x in enumerate(toks):
        if not x.group('arc'):
            continue
        c, r = B.vertex(x.group('ac')), B.rayon_nm(x.group('ar'), x.group('au'))
        e = [abs(nm(c, B.vertex(toks[j].group('v'))) - r) for j in (i - 1, i + 1) if 0 <= j < len(toks) and toks[j].group('v')]
        if e and max(e) > max(0.3, 0.05 * r):
            out.append('arc de %.1f NM : une extrémité à %.1f NM de sa place' % (r, max(e)))
    return out


def un_sup(args):
    """Anomalies d'un SUP AIP : (référence, [textes])."""
    chemin, cle, zones = args
    out = []
    m = S.manque(chemin, zones)
    if m:
        out.append('%d zone(s) lue(s) sur %d' % tuple(m))
    titres = S.zones_titres(chemin)
    tous = [q for o in zones for p in o['p'] for q in p]
    noms = [o['n'].strip() for o in zones]
    for n in sorted(set(noms)):
        if S.nom_faible(n):
            out.append('zone sans nom')
        elif noms.count(n) > 1 and len({o['n'] for o in titres if o['n']}) >= len(noms):
            out.append('nom répété %d fois : %s' % (noms.count(n), n))
    for o in zones:
        for p in o['p']:
            f = forme(p)
            if f:
                out.append('%s : %s' % (o['n'], f))
    # plancher et plafond : ceux de supzones.js doivent être la lecture actuelle du PDF
    relu = [{'n': o['n'], 'p': o['p']} for o in zones]
    S.poser_limites(chemin, relu)
    for o, r in zip(zones, relu):
        if o.get('v') != r.get('v'):
            out.append('%s : limites %s, %s dans le PDF' % (o['n'], o.get('v') or 'absentes', r.get('v') or 'illisibles'))
    # chaque sommet imprimé sous un intertitre « LIMITES LATÉRALES » doit se retrouver dans un contour
    # (intertitre sans nom de zone : exclusion ou zone tampon FBZ, pas dessinée)
    for o in titres:
        for p in o['p'] if o['n'] else []:
            perdus = [q for q in p if not any(abs(q[0] - r[0]) < 6e-4 and abs(q[1] - r[1]) < 6e-4 for r in tous)]
            if perdus:
                out.append('%s : %d sommet(s) sur %d absents du tracé' % (o['n'], len(perdus), len(p)))
    return cle, out


def sup(zs):
    lot = []
    for f in sorted(os.listdir(os.path.join(ICI, 'supaip'))):
        m = S.RE_FICHIER.search(f)
        if m:
            cle = '%s/%s' % (m.group(1).zfill(3), m.group(2))
            lot.append((os.path.join(ICI, 'supaip', f), cle, zs.get(cle)))
    out = [(l[1], ['PDF jamais lu']) for l in lot if l[2] is None]
    with ProcessPoolExecutor() as ex:
        out += [r for r in ex.map(un_sup, [l for l in lot if l[2] is not None]) if r[1]]
    return out, len(lot)


def aip(zones):
    """Relit l'eAIP en vigueur : zones manquantes, en trop ou de contour différent, lignes avec coordonnées non lues, arcs faux."""
    out = []
    nom, airac = B.dossier_airac()
    if zones['airac'] != airac:
        out.append(('zones.js', ['cycle %s, alors que l\'eAIP en vigueur est au %s' % (zones['airac'], airac)]))
    lues = {}
    for f in B.SECTIONS:
        page = B.get('%s/media/dvd/%s/FRANCE/AIRAC-%s/html/eAIP/%s' % (B.SITE, nom, airac, f)).decode('utf-8', 'replace')
        page = en_vigueur(page)
        B.SECTION_EN_COURS[0] = f
        B.lire_section(page, lues)
        for tr in re.findall(r'<tr\b[^>]*>(.*?)</tr>', page, re.S | re.I):
            c = [B.texte(x) for x in re.findall(r'<td\b[^>]*>(.*?)</td>', tr, re.S | re.I)]
            if not c or re.match(r'(?:FIR|UIR)\b', c[0]):
                continue
            t, g = c[0], B.dms_texte(c[0])
            n = len(RE_V.findall(g))
            if n and not B.polygones(t) and re.match(r'(?:LF|EU|TMA|CTA|LTA|UTA|CTR)', t):
                out.append((t[:40], ['%d coordonnées, aucun contour' % n]))
            a = arcs_faux(t)
            if a:
                out.append((re.split(r'\s\d+\s*°', t)[0][:40], a))
    B.lire_ctr(B.pages_ad('%s/media/dvd/%s/FRANCE/AIRAC-%s/html/eAIP/' % (B.SITE, nom, airac)), lues)
    lues = B.regrouper(lues)
    ici = {z['k']: z for z in zones['z']}
    for k in sorted(set(lues) - set(ici)):
        out.append((lues[k]['n'], ['absente de zones.js']))
    for k in sorted(set(ici) - set(lues)):
        out.append((ici[k]['n'], ['dans zones.js mais plus dans l\'AIP']))
    for k in sorted(set(ici) & set(lues)):
        if json.dumps(ici[k]['p']) != json.dumps(lues[k]['p']):
            out.append((ici[k]['n'], ['contour différent de l\'AIP']))
        if ici[k]['v'] != lues[k]['v']:
            out.append((ici[k]['n'], ['limites verticales différentes de l\'AIP']))
    with open(os.path.join(ICI, 'zinfo.json'), encoding='utf-8') as f:
        infos = json.load(f)
    for k, z in sorted(ici.items()):
        i = infos.get(k)
        if not i or not i['sup'] or not i['inf']:
            out.append((z['n'], ['plafond ou plancher absent de zinfo.json']))
        elif '%s / %s' % (i['sup'], i['inf']) != z['v'] and z['t'] not in ('TMA', 'CTA', 'LTA', 'UTA', 'CTR'):
            out.append((z['n'], ['limites différentes entre zones.js et zinfo.json']))
    return out


def montrer(titre, l):
    print('\n%s : %s' % (titre, 'rien à signaler' if not l else '%d à vérifier' % len(l)))
    for k, v in l:
        print('  %s : %s' % (k, ' ; '.join(v)))


def main():
    zones, zs = lire('zones.js'), lire('supzones.js')
    print('zones.js : %d zones, AIRAC %s' % (len(zones['z']), zones['airac']))
    a = [(z['n'], sorted({f for f in map(forme, z['p']) if f})) for z in zones['z']]
    a = [x for x in a if x[1]]
    montrer('Forme des zones de l\'AIP', a)
    b, n = sup(zs)
    montrer('%d SUP AIP comparés à leur PDF' % n, b)
    c = aip(zones) if '--aip' in sys.argv else []
    if '--aip' in sys.argv:
        montrer('Zones comparées à l\'eAIP en ligne', c)
    sys.exit(1 if a or b or c else 0)


if __name__ == '__main__':
    main()
