# Relais météo (Cloudflare Worker)

EasyBrief lit les METAR et TAF sur **aviationweather.gov** (NOAA) : gratuit, sans clé, sans quota journalier
(limite : 100 demandes par minute), couverture mondiale, France comprise.
Ce site refuse les appels faits directement depuis une page web (pas de CORS). Le Worker `worker.js` fait donc
l'appel à la place du navigateur et renvoie la même forme que CheckWX : `{ "data": ["METAR LFBG …", …] }`.

- `GET /metar/LFBG,LFBL` : dernier METAR de chaque terrain
- `GET /taf/LFBG,LFBL` : TAF en vigueur de chaque terrain
- Réponses gardées 2 minutes dans le cache Cloudflare : plusieurs appareils sur les mêmes terrains = une seule demande à la NOAA.
- Offre gratuite Cloudflare : 100 000 demandes par jour.

## Mise en service (une fois, sans rien installer)

1. Créer un compte gratuit sur <https://dash.cloudflare.com/sign-up>.
2. Menu **Compute (Workers)** → **Workers & Pages** → **Create** → **Create Worker** (modèle « Hello World »).
   Nom : `easybrief-meteo`, puis **Deploy**.
3. **Edit code** : remplacer tout le contenu par celui de `worker.js`, puis **Deploy**.
4. Noter l'adresse affichée, du type `https://easybrief-meteo.<ton-sous-domaine>.workers.dev`.
   Test : ouvrir `…workers.dev/metar/LFBG` dans le navigateur, un METAR doit s'afficher.
5. Mettre cette adresse dans `index.html` : `const RELAIS_METEO = 'https://easybrief-meteo….workers.dev';`

Tant que `RELAIS_METEO` est vide, l'appli interroge CheckWX comme avant. Si le relais ne répond pas,
CheckWX prend le relais automatiquement jusqu'au chargement suivant.

Avec la ligne de commande, au choix : `npx wrangler deploy` depuis ce dossier (fichier `wrangler.toml`).
