# EasyNotam

## Briefing NOTAM du jour et du lendemain

Le workflow `.github/workflows/notam-quotidien.yml` lance `notam_quotidien.cjs`, qui télécharge sur
SOFIA-Briefing (sans compte), pour une journée UTC entière :

- le PIB FIR de chaque FIR métropolitaine : LFBB, LFEE, LFFF, LFMM, LFRR ;
- le PIB aérodromes de tous les aérodromes de `adnames.js`, par lots de 40 (le maximum de SOFIA).

Horaires (heure de Paris), lancés par **cron-job.org** via l'API GitHub. Les programmes GitHub, souvent retardés ou sautés, ne sont plus utilisés :

| Tâche cron-job.org | Passages | Briefing |
| --- | --- | --- |
| NOTAM du jour | 3 h, 3 h 30, 4 h, 4 h 30 | du jour même (chaque passage remplace le précédent) |
| NOTAM du lendemain | 15 h, 15 h 30, 16 h, 16 h 30 | du lendemain |
| NOTAM en journée | 7 h, 10 h, 13 h, 16 h, 19 h, 22 h | du jour même, et du lendemain s'il est déjà publié (`jour` = `journee`) |

Si aucun passage du matin n'aboutit, le briefing préparé la veille à 16 h reste celui du jour.

Les fichiers sont publiés sur la branche **`notam`**, remplacée à chaque passage (sans historique) :
elle ne contient que le jour même et le lendemain, dans `notam/AAAA-MM-JJ/` :

| Fichier | Contenu |
| --- | --- |
| `FIR_LFBB.pdf` … | PIB FIR imprimé, tel que SOFIA le produit |
| `AD_01.pdf` … | PIB aérodromes, 40 terrains par fichier |
| `FIR_LFBB.txt` … | texte de chaque PDF, déjà lu par le job (même lecteur que l'appli, `notam-core.js`) |
| `index.json` | FIR, lots, pour chaque aérodrome le fichier qui le contient, `texte` (PDF → .txt) et `ajouts` (NOTAM apparus depuis la préparation du matin) |
| `matin.json` | numéros des NOTAM de la préparation du matin, pour repérer ceux apparus en journée |

`notam/dernier.json` désigne le briefing du jour avant 14 h (heure de Paris en hiver), puis celui du lendemain dès qu'il est prêt (vers 16 h).
Adresse : `https://raw.githubusercontent.com/OlivierMCE/EasyNotam/notam/notam/dernier.json`.

Pour aller vite, l'appli télécharge les `.txt` au lieu des PDF : le téléphone n'a plus à lancer le lecteur PDF (1,8 Mo) ni à lire
chaque page. S'il manque un `.txt`, elle lit le PDF comme avant. L'import manuel d'un PDF utilise toujours le lecteur PDF.

Dans l'appli, la page NOTAM charge toute seule le briefing selon les **Réglages** (roue dentée en haut
à gauche) : FIR affichées, modèle d'aérodromes, aérodromes ajoutés, **créneau de vol** (aujourd'hui ou
demain, décollage et atterrissage en UTC) et option météo du modèle. Avec un créneau, seuls les NOTAM
actifs pendant le créneau (d'après leurs dates de début et de fin) et les périodes de TAF qui le
recouvrent sont affichés ; sans heures, toute la journée.

En haut de la page NOTAM, la carte du briefing indique la source (automatique, manuel ou PDF importé), le
**contrôle** (chaque NOTAM annoncé par SOFIA a bien été lu et affiché), la date de **création** et la période de
**validité**. Pendant le chargement, une barre de progression remplace le compteur de fichiers.

La mention **Nouveau** signale un NOTAM dont la date de début est le jour du briefing (UTC), ou apparu dans la journée. La mention **Apparu dans la journée** signale un NOTAM apparu
dans une mise à jour de la journée et absent de la préparation du matin (la dernière avant 6 h, heure de Paris) : le job le calcule
(`en-journee.cjs`, clé `ajouts` de `index.json`), elle est donc la même sur tous les appareils. `matin.json` retient les numéros du matin.
Une FIR ou un terrain qui manquait le matin complète cette référence sans être signalé.
Dans la barre de recherche, une icône ouvre un menu qui trie la liste (choix retenu sur l'appareil) ou n'affiche que les nouveaux, ceux apparus
dans la journée, ou ceux des 7 derniers jours (date de début). Un seul filtre à la fois, sur la liste et la carte, levé à chaque ouverture
pour ne rien cacher par oubli.

L'heure de la dernière mise à jour est affichée dans la carte du briefing et au-dessus de la liste. Au retour sur l'appli, et toutes les 10 min si
elle reste ouverte, une version plus récente se charge toute seule.

Dans les Réglages, la rubrique **Briefing NOTAM** regroupe l'import manuel : le switch **Mode manuel** coupe le
chargement automatique (on importe soi-même le PDF SOFIA), et le bouton « Choisir un PDF » reste disponible en mode
automatique. Un PDF importé à la main n'est pas remplacé par le briefing automatique, sauf en appuyant sur
« Appliquer » ou sur le bouton de rechargement. L'import et l'export des non facteurs y sont aussi.
Seul SOFIA-Briefing fait foi.

Si SOFIA change son site, c'est `notam_quotidien.cjs` qu'il faut adapter (opérations
`postAreaPibRequest` / `AreaPibPdf` pour les FIR, `postAeroPibRequest` / `AeroPibPdf` pour les aérodromes).

### Modèles d'aérodromes et compte

Chaque personne a ses propres modèles. Ils sont gardés sur l'appareil et synchronisés avec son compte
dans Firestore, document `modeles/{uid}`. Règle à ajouter dans la console Firebase
(Firestore › Règles), à côté des règles existantes :

```
match /modeles/{uid} {
  allow read, write: if request.auth != null && request.auth.uid == uid;
}
```

Sans cette règle, les modèles restent sur l'appareil et les Réglages le signalent.

### Déconnexion et appareils

« Se déconnecter » est en haut des Réglages (roue dentée), depuis Météo, NOTAM et Navigation (`compte.js`). La déconnexion retire
d'abord l'appareil de `users/{uid}.devices`, ce qui libère sa place, puis ferme la session (`sortir` dans `auth.js`). Si la place n'a pas
pu être libérée (hors connexion, ou règle Firestore qui refuse), l'appli le dit et propose de se déconnecter quand même.
La règle Firestore de `users/{uid}` doit donc laisser chacun retirer un appareil de son champ `devices`, pas seulement en ajouter. Dans la règle
`allow update` de `match /users/{uid}` (console Firebase, Firestore › Règles), les deux conditions sur `devices.keys()` deviennent :

```
&& (
  (request.resource.data.devices.keys().hasAll(resource.data.devices.keys())
    && request.resource.data.devices.keys().size() <= 2)
  || resource.data.devices.keys().hasAll(request.resource.data.devices.keys())
)
```

### Copie dans iCloud (Raccourcis iOS)

iCloud Drive n'a pas d'API utilisable depuis un serveur. La copie se fait par une automatisation
personnelle de l'app Raccourcis sur l'iPhone :

1. Raccourcis › Automatisation › Nouvelle automatisation › **Heure de la journée** : 6 h 30 (et une 2e à 17 h 00 pour le lendemain), Tous les jours,
   **Exécuter immédiatement** (sans demander).
2. Actions :
   1. **Obtenir le contenu de l'URL** :
      `https://raw.githubusercontent.com/OlivierMCE/EasyNotam/notam/notam/dernier.json`
   2. **Obtenir la valeur du dictionnaire** pour la clé `date`, puis **Définir la variable** `Jour`.
   3. **Obtenir la valeur du dictionnaire** pour la clé `fichiers` (à partir du résultat de l'étape 1).
   4. **Répéter avec chaque élément** :
      - **Obtenir le contenu de l'URL** :
        `https://raw.githubusercontent.com/OlivierMCE/EasyNotam/notam/notam/` + `Jour` + `/` + `Élément répété`
      - **Enregistrer le fichier** : décocher « Demander où enregistrer », dossier iCloud Drive › EasyBrief,
        sous-chemin `Jour/Élément répété`, « Remplacer » activé.
   5. (Facultatif) même chose pour `index.json`.

Chaque jour a ainsi son dossier `iCloud Drive/EasyBrief/AAAA-MM-JJ/`. L'iPhone doit être allumé et en ligne à l'heure choisie.

## Cartes météo

Le workflow `.github/workflows/cartes-meteo.yml` (lancé toutes les 30 minutes par cron-job.org) publie :

| Fichiers | Où | Pourquoi |
| --- | --- | --- |
| TEMSI et WINTEM (PDF), `cartes/index.json` | branche `main`, dossier `cartes/` | servis par le site : le PDF s'ouvre directement dans le navigateur |
| METAR/TAF (`meteo.json`), cartes des fronts (PNG allégées à 16 couleurs) | branche **`cartes`**, remplacée à chaque passage (sans historique) | ce sont eux qui changent le plus souvent et pèsent le plus ; sur `main`, chaque version restait à vie dans l'historique du dépôt |

Adresse de la météo : `https://raw.githubusercontent.com/OlivierMCE/EasyNotam/cartes/cartes/meteo.json`.

## Pistes et minimas IFR

`build_terrains.py` construit `terrains.json`, lancé chaque matin par le workflow « Mise à jour des SUP AIP et des zones »,
mais refait seulement quand le cycle AIRAC change (`python build_terrains.py --force` pour le refaire quand même) :

- **pistes** des aérodromes qui ont une fiche AD 2 dans l'eAIP : QFU, longueur × largeur, revêtement, résistance (AD 2.12)
  et distances déclarées TORA / TODA / ASDA / LDA (AD 2.13) ;
- **minimas** de chaque carte IAC d'approche finale : DA ou MDA (H), RVR ou VIS et OCH par catégorie A à D,
  pour chaque type d'approche de la carte (ILS, LOC, LPV, LNAV/VNAV, LNAV, VOR, NDB, MVL…). Le tableau « MNM AD » du PDF est
  lu avec `pdftotext -bbox` (`minimas_iac.py`) ; les cases fusionnées valent pour toutes les catégories qu'elles couvrent ;
- pour les terrains VFR sans fiche AD 2, pistes, revêtement et seuils d'après la liste AD 1.3 du SIA, distances (TODA, ASDA, LDA)
  d'après le tableau de la carte VAC. Une distance qui n'a pas pu être lue avec certitude reste vide.

La data card (page Navigation) reprend ces minimas pour la catégorie choisie (la même que dans la page Météo) : par sens de piste, la meilleure
approche de chaque famille (ILS sinon LOC ; LPV sinon LNAV/VNAV sinon LNAV ; VOR). Les fréquences des ILS et des VOR viennent de l'AD 2.19,
lues par `build_adinfo.py` (champ `nav` de `adinfo.json`). NDB, RNP AR, VPT et manœuvres à vue ne sont pas repris.

`aerodromes.py` lit ces deux sources, pour `terrains.json` comme pour `adinfo.json` (data card), et décide seul si une piste est en dur
(champ `dur`). `terrains_rapport.txt` liste les écarts entre les sources et les terrains sans carte VAC. `verifier_base.py` contrôle les
fichiers avant leur envoi : s'il trouve une erreur, la version précédente est gardée et le passage est marqué en rouge.

Dans l'appli, un bouton ⓘ à côté du code OACI de chaque fiche de la page Météo ouvre les pistes et les minimas du terrain,
avec un choix de catégorie d'avion (A à D, mémorisé) et le lien vers le PDF officiel de chaque carte.
Chaque approche est comparée à la météo : le METAR en cours, ou le TAF sur le créneau de vol s'il est réglé dans les Réglages
(toutes les périodes du créneau, TEMPO et PROB compris, pire cas). On prend la plus basse couche SCT, BKN, OVC ou VV et la
visibilité, face à la hauteur (H) et à la RVR ou VIS de l'approche :

- **rouge** : couche sous la hauteur de décision, ou visibilité sous le minimum ;
- **jaune** : moins de 200 ft de marge sur la couche, ou visibilité à moins de 1,5 fois le minimum ;
- rien : au-dessus.

Seule la carte du SIA fait foi.

En haut à droite de chaque case METAR, un petit croquis des pistes (nord en haut, d'après la position des seuils, fichier léger
`pistes.json` écrit par le même script) montre les numéros de piste (sans L, R ou C : un seul « 18 » pour 18L et 18R) et un petit triangle, pointe sur le cercle, du côté d'où vient le vent. Pas de flèche
si le vent est variable (VRB) ou calme ; deux flèches pour un vent variable entre deux directions (`220V280`).

## Navigation (carte et route)

Troisième onglet de l'appli (`nav.html`, chargé dans un cadre comme la page NOTAM). Carte MapLibre GL JS 5 (`lib/maplibre/`), dessinée en WebGL par la puce graphique : zoom continu et fluide. Les noms des aérodromes utilisent la police Open Sans Bold (`lib/fonts/`, licence Apache 2.0) :

- **Fonds** : la carte 1:500 000 et la carte 1:100 000 sont des fichiers **MBTiles** que l'on importe dans les réglages de la carte
  (roue dentée, dans l'onglet Navigation). Ils sont copiés sur l'appareil, par morceaux de 2 Mo dans un worker (`lib/opfs-ecrire.js`,
  stockage privé du navigateur, OPFS, sinon IndexedDB), et
  ne sont jamais envoyés en ligne. `lib/mbtiles.js` lit la base SQLite page par page, sans la charger en mémoire, d'où des fichiers de plusieurs Go possibles.
  Choix automatique : la 500k jusqu'à son zoom maximal, la 100k ensuite jusqu'au sien, puis la photo satellite (ortho IGN, en ligne, `data.geopf.fr`).
  Les boutons sur le côté retirent ou remettent chaque fond. Une carte non importée est remplacée par le plan IGN (en ligne).
- **Couches** (menu en haut à gauche) : aérodromes (`terrains.json`), TMA, zones R/D/P, TRA/CBA (`zones.js`), zones des SUP AIP (`supzones.js`), frontière.
- **Gestes** : appui simple (ou clic) → zones à cet endroit, la zone choisie en surbrillance, avec classe, plafond, plancher, contact,
  fréquences et horaires (`zinfo.json`) ; appui long (ou clic droit) → nouveau point, posé sur l'aérodrome le plus proche s'il y en a un ;
  sans lever le doigt, le point se déplace aussitôt. Deux doigts posés longtemps → règle entre les deux (distance, routes magnétiques aller
  et retour), qui suit les doigts, ses bouts un peu au-dessus d'eux, puis reste sur la carte ; un appui l'enlève.
- **Annuler / rétablir** (flèches en haut, ou Ctrl+Z et Ctrl+Y) : toutes les modifications de la route, y compris « Effacer la route »,
  jusqu'à la fermeture de la page.
- **Route** : chaque branche affiche le cap magnétique, la distance et le temps à la seconde. Un appui sur un point ouvre sa fiche :
  nom affiché sur la carte, altitude (à l'arrivée ou au départ), vitesse à partir du point, attente sur zone, consignes.
- **Route GPX** (panneau Route) : « Exporter » enregistre ou partage la route (ForeFlight), « Importer » ouvre un fichier GPX et remplace la
  route en cours (Annuler la rend). Route `rte` d'abord, sinon trace `trk` allégée à 40 points au plus, sinon points `wpt`. Le GPX garde les
  positions, les noms, les notes et l'attaque pop-up ; pas les altitudes, vitesses et attentes.
- **Data card** : log de nav et terrains le long de la route. En chaque point de la route (tous les NM au plus), l'appli garde le terrain de
  secours le plus proche et le terrain de déroutement le plus proche, sans limite de distance. Chaque catégorie a sa LDA minimale (sens le plus
  favorable), sa largeur et l'option « En dur » ; un déroutement remplit aussi les conditions du secours. Un terrain des deux listes est noté déroutement.
- **Avions** : vitesse palier, montée et descente (vitesse, vario, conso), conso en palier selon l'altitude. Les temps et le carburant
  de la route en tiennent compte (sans vent). Les avions sont enregistrés sur le compte, dans le document `modeles/{uid}` (champ `avions`),
  donc la règle Firestore existante suffit.

`zinfo.json` est produit par `build_zones.py` (eAIP : ENR 2.1, ENR 5.1, ENR 5.2, et AD 2.18 du terrain de chaque organisme pour les
fréquences des espaces contrôlés), à chaque cycle AIRAC avec `zones.js`. La déclinaison magnétique est une approximation pour la France métropolitaine.
