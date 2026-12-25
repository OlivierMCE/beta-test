#!/usr/bin/env python3
"""Construit villes.json (communes de France métropolitaine) pour la recherche de la page Navigation, utilisable hors connexion.
À relancer une fois par an environ : les communes changent au 1er janvier. Aucune bibliothèque externe n'est nécessaire.

- noms, départements, populations : découpage administratif (INSEE), paquet npm @etalab/decoupage-administratif ;
- position du bourg des communes de plus de 1000 habitants : GeoNames (CC BY 4.0), paquet npm all-the-cities ;
- autres communes : centre du contour (IGN, dépôt gregoiredavid/france-geojson)."""
import io, json, os, tarfile, unicodedata, urllib.request

SORTIE = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'villes.json')
NPM = 'https://registry.npmjs.org/'
CONTOURS = 'https://raw.githubusercontent.com/gregoiredavid/france-geojson/master/communes.geojson'


def get(url):
    with urllib.request.urlopen(url, timeout=300) as r:
        return r.read()


def fichier_npm(paquet, chemin):
    url = json.loads(get(NPM + paquet + '/latest'))['dist']['tarball']
    with tarfile.open(fileobj=io.BytesIO(get(url))) as t:
        return t.extractfile('package/' + chemin).read()


def varint(b, i):
    v = d = 0
    while True:
        o = b[i]; i += 1
        v |= (o & 127) << d; d += 7
        if o < 128:
            return v, i


def signe(v):
    return (v >> 1) ^ -(v & 1)


def geonames(b):
    """cities.pbf → {code INSEE : [(nom, population, lat, lon)]} pour la France. Les coordonnées sont des écarts avec la ville d'avant."""
    out, i, lat, lon = {}, 0, 0, 0
    while i < len(b):
        n, i = varint(b, i)
        fin, c = i + n, {}
        while i < fin:
            cle, i = varint(b, i)
            v, i = varint(b, i)
            if cle & 7 == 2:
                v, i = b[i:i + v].decode('utf-8'), i + v
            c[cle >> 3] = v
        lon += signe(c.get(10, 0)); lat += signe(c.get(11, 0))
        if c.get(3) == 'FR' and c.get(7):
            out.setdefault(c.get(6), []).append((c[2], c.get(9, 0), lat / 1e5, lon / 1e5))
    return out


def norme(s):
    return ''.join(x for x in unicodedata.normalize('NFD', s).upper() if x.isalnum())


def centre(geom):
    """Centre de gravité du plus grand polygone de la commune."""
    polys = geom['coordinates'] if geom['type'] == 'MultiPolygon' else [geom['coordinates']]
    best = (0, None)
    for p in polys:
        r, a, x, y = p[0], 0, 0, 0
        x0, y0 = r[0]                                     # origine locale : précision des petits polygones
        for (x1, y1), (x2, y2) in zip(r, r[1:]):
            k = (x1 - x0) * (y2 - y0) - (x2 - x0) * (y1 - y0)
            a += k; x += k * (x1 + x2 - 2 * x0); y += k * (y1 + y2 - 2 * y0)
        if abs(a) > best[0]:
            best = (abs(a), (y0 + y / (3 * a), x0 + x / (3 * a)))
    return best[1]


def main():
    tout = json.loads(fichier_npm('@etalab/decoupage-administratif', 'data/communes.json'))
    communes = [c for c in tout if c['type'] == 'commune-actuelle' and c.get('zone') == 'metro']
    deleguees = {}
    for c in tout:
        if c.get('chefLieu'):
            deleguees.setdefault(c['chefLieu'], []).append(c)
    gn = geonames(fichier_npm('all-the-cities', 'cities.pbf'))
    contours = {f['properties']['code']: f['geometry'] for f in json.loads(get(CONTOURS))['features']}
    lignes, sans, bourgs = [], [], 0
    for c in communes:
        l = gn.get(c['code'], [])
        # le bourg porte le nom de la commune ; un autre lieu de la commune (station, hameau) ne la remplace pas
        l = [x for x in l if norme(x[0]) == norme(c['nom'])]
        pos = max(l, key=lambda x: x[1])[2:] if l else None
        bourgs += bool(pos)
        pos = pos or (c['code'] in contours and centre(contours[c['code']]))
        if not pos:                                        # commune fusionnée ou séparée depuis le relevé des contours
            l = l or [x for k, v in gn.items() if k and k.startswith(c['departement']) for x in v if norme(x[0]) == norme(c['nom'])] or gn.get(c['code']) \
                or [x for d in deleguees.get(c['code'], []) for x in gn.get(c['code'], []) + gn.get(d['code'], [])]
            pos = l and max(l, key=lambda x: x[1])[2:] \
                or next((centre(contours[d['code']]) for d in deleguees.get(c['code'], []) if d['code'] in contours), None)
        if not pos:
            sans.append(c['nom']); continue
        lignes.append((-(c.get('population') or 0), c['nom'], c['departement'], round(pos[0], 3), round(pos[1], 3)))
    if len(lignes) < 34000:
        raise SystemExit('Résultat suspect (%d communes seulement) : villes.json n\'est pas modifié.' % len(lignes))
    lignes.sort()                                          # de la plus peuplée à la moins peuplée : ordre des résultats
    with open(SORTIE, 'w', encoding='utf-8') as f:
        json.dump({'src': 'INSEE, IGN, GeoNames (CC BY 4.0)', 'v': [list(x[1:]) for x in lignes]}, f, ensure_ascii=False, separators=(',', ':'))
    print('%d communes, dont %d placées sur le bourg ; sans position : %s' % (len(lignes), bourgs, ', '.join(sans) or 'aucune'))


if __name__ == '__main__':
    main()
