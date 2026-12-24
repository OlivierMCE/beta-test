#!/usr/bin/env python3
"""Contrôle terrains.json, adinfo.json et pistes.json avant leur envoi. Sort en erreur au premier fichier douteux."""
import json, os, sys

from aerodromes import en_vigueur, est_dur

ICI = os.path.dirname(os.path.abspath(__file__))


def lire(n):
    with open(os.path.join(ICI, n), encoding='utf-8') as f:
        return json.load(f)


def main():
    T, A, P = lire('terrains.json'), lire('adinfo.json'), lire('pistes.json')
    ter, adi, er = T['ad'], A['ad'], []
    if T['airac'] != A['airac']:
        er.append('cycles AIRAC différents : terrains %s, data card %s' % (T['airac'], A['airac']))
    if len(adi) < 400:
        er.append('%d aérodromes seulement' % len(adi))
    if set(ter) != set(adi):
        er.append('terrains absents d\'un des deux fichiers : %s' % sorted(set(ter) ^ set(adi)))
    vac = sum(bool(e.get('vac')) for e in ter.values())
    if vac < 380:
        er.append('%d cartes VAC seulement' % vac)
    if len(P) < 400:
        er.append('%d croquis de pistes seulement' % len(P))
    inconnus = 0
    for c, e in ter.items():
        if not e.get('pos'):
            er.append('%s : position manquante' % c)
        if not e.get('pistes'):
            er.append('%s : aucune piste' % c)
        dur = {p['q']: p['dur'] for p in e.get('pistes', [])}
        for r in adi.get(c, {}).get('rw', []):
            if r['dur'] != est_dur(r['rev']):
                er.append('%s %s : « %s » mal classé' % (c, r['q'], r['rev']))
            inconnus += r['dur'] is None
            for q in r['q'].split('/'):
                if q not in dur:
                    er.append('%s %s : dans la data card, absente de la carte' % (c, q))
                if dur.get(q) is not None and r['dur'] is not None and dur[q] != r['dur']:
                    er.append('%s %s : revêtement différent entre la carte et la data card' % (c, q))
        if len({r['q'] for r in adi.get(c, {}).get('rw', [])}) != len(adi.get(c, {}).get('rw', [])):
            er.append('%s : piste en double' % c)
    if inconnus > 10:
        er.append('%d pistes sans revêtement connu' % inconnus)
    # témoins : « non revêtue » a déjà été pris pour du dur
    for texte, attendu in (('non revêtue', False), ('revêtue', True), ('gazon', False), ('béton bitumineux', True), ('Non  Revêtue', False), ('', None)):
        if est_dur(texte) is not attendu:
            er.append('est_dur(%r) devrait donner %s' % (texte, attendu))
    # témoins : les valeurs barrées par un amendement ne doivent pas être lues avec les nouvelles
    for page, attendu in (('<td><del class="a">02</del> <ins>01</ins></td>', '<td> <ins>01</ins></td>'),
                          ('<del>a<del>b</del>c</del>d', 'd'),
                          ('<tr class="AmdtDeletedAIRAC"><td>x</td></tr><tr><td>y<br class="AmdtDeletedAIRAC"/></td></tr>', '<tr><td>y</td></tr>')):
        if en_vigueur(page) != attendu:
            er.append('en_vigueur(%r) devrait donner %r' % (page, attendu))
    print('\n'.join(er) or '%d aérodromes, %d cartes VAC : base cohérente.' % (len(ter), vac))
    sys.exit(1 if er else 0)


if __name__ == '__main__':
    main()
