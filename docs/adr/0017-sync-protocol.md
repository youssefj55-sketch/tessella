# ADR 0017 — Protocole de synchronisation : ensemble d'entrées chiffrées

Statut : accepté (précise l'ADR 0007).

## Contexte

La synchronisation doit être gratuite, chiffrée de bout en bout, auto-hébergeable et
utilisable aussi entre appareils d'un même réseau local, sans serveur. Elle ne doit
jamais perdre une modification, même quand deux appareils modifient la même note hors
ligne. Le serveur ne doit pouvoir ni lire, ni fusionner, ni falsifier.

## Décision

### Données

- Une **entrée** est une version d'un fichier du vault : chemin, versions parentes,
  génération, empreinte du contenu, suppression oui/non, appareil, heure, puis le
  contenu compressé (zstd).
- Chaque entrée est chiffrée par XChaCha20-Poly1305 (nonce aléatoire de 24 octets),
  avec son identifiant comme donnée associée.
- L'**identifiant** d'une entrée (16 octets) est un hachage blake3 à clé du chemin, des
  parents triés, de l'empreinte du contenu et de l'indicateur de suppression. Deux
  appareils qui produisent la même version, par exemple la même fusion, produisent le
  même identifiant : les fusions convergent au lieu de se répondre sans fin.
- Le serveur ne voit que des identifiants opaques et des tailles. Les chemins, noms et
  contenus sont chiffrés.

### Ensemble croissant, sans verrou

- Un serveur, comme un appareil, garde un **journal en ajout seul** d'entrées. Une
  synchronisation est l'union de deux ensembles : chacun récupère les entrées qui lui
  manquent. Pas de verrou ni de « compare-and-swap » : deux appareils ne se bloquent
  jamais, et le même protocole sert au serveur et au pair du réseau local.
- Pour un chemin, les **têtes** sont les versions dont aucune autre ne descend. Une
  seule tête : c'est le contenu du fichier. Plusieurs têtes : l'appareil les fusionne.
  - Texte : fusion à trois voies (ancêtre commun le plus profond). Les têtes sont
    ordonnées par identifiant, pour que tous les appareils calculent la même fusion.
  - Fusion en conflit, ou fichier binaire : la version qui gagne (plus grand
    identifiant) garde le chemin ; l'autre est gardée dans une **copie de conflit**,
    dont le nom est dérivé des identifiants, donc identique sur chaque appareil.
  - Suppression contre modification : la modification gagne.
- Rien n'est jamais effacé du journal ; une version écrasée sur le disque passe aussi
  par l'historique local (ADR 0005).

### Clés et authentification

- Clé maîtresse = Argon2id(phrase secrète, sel de 16 octets ; 64 Mio, 3 passes). Sous-clés
  par blake3 `derive_key` : chiffrement, identifiants, signature, étiquette réseau local.
- Une clé Ed25519 dérivée signe chaque requête (méthode, chemin, heure à ±5 min,
  empreinte du corps). Le serveur ne garde que la clé publique : il n'a aucun secret à
  perdre. Rejouer une requête n'apporte rien (ajouts idempotents, lectures chiffrées).
- Une mauvaise phrase secrète est détectée : la clé publique dérivée ne correspond pas
  à celle du vault.
- La création d'un vault sur un serveur peut exiger un jeton d'invitation.

### Transport

- HTTP simple (`tiny_http` côté serveur, `ureq` + rustls/ring côté client, autorités de
  certification du système). Sur Internet, le serveur se place derrière un proxy HTTPS
  (exemple Caddy fourni). Le contenu reste chiffré même en HTTP.
- Réseau local : chaque appareil qui l'active sert son propre journal avec le même
  protocole et s'annonce en mDNS (`_tessella._tcp`) avec une étiquette dérivée de
  l'identifiant du vault. Les autres vaults l'ignorent ; un pair qui ne connaît pas la
  clé ne peut ni lire ni écrire.

### Stockage

- Serveur : un dossier par vault, `vault.json` et `entries.log`. Chaque enregistrement
  porte une somme de contrôle ; une fin d'enregistrement coupée par une panne est
  retirée au démarrage. `fsync` avant de répondre.
- Appareil : le journal local et l'état (version appliquée par chemin, curseurs par
  serveur) sont dans `~/.local/share/tessella/vaults/<id>/sync/`, jamais dans le vault (ADR 0008).
  Les clés dérivées sont dans un fichier lisible par l'utilisateur seul (0600).

## Conséquences

- Un renommage est une suppression suivie d'une création. Un renommage sur un appareil
  pendant une modification sur un autre garde les deux fichiers.
- Le journal grandit avec l'historique ; aucune purge n'est faite pour l'instant.
- Le serveur voit le nombre d'entrées, leurs tailles et l'heure des envois.
- Une phrase secrète faible reste attaquable hors ligne par qui a le journal : l'interface
  impose 12 caractères au moins et propose une phrase générée.

## Addendum (M8, décembre 2026)

- **Code pour rejoindre** : `TSL1-` suivi, en base64url sans remplissage, de
  l'identifiant du coffre (16 octets), du sel (16), des coûts Argon2id (3 × u32 LE), de
  la clé publique (32), de l'adresse du serveur (UTF-8) et d'une somme blake3 de
  4 octets. Il ne contient aucun secret ; le décodage refuse une somme fausse, des coûts
  hors limites et des caractères de contrôle.
- **Appareils sur le réseau local** : chaque appareil a un identifiant aléatoire de
  8 octets, gardé dans son état. Il sert son journal sur un port choisi par le système et
  s'annonce en mDNS (instance = identifiant, TXT `v=1` et l'étiquette du coffre). Chaque
  pair trouvé devient un remote `lan:<id>` avec son propre curseur.
- **Suppressions massives** : une erreur dédiée (`mass_delete`, avec le nombre de
  fichiers manquants et le total) ; elle est vérifiée avant que la moindre entrée soit
  écrite. L'interface la présente comme une confirmation.
- **Mémoire** : l'analyse du disque scelle et stocke les nouvelles entrées par lots de
  8 Mio de texte clair au lieu de tout garder ; sur 100 000 notes, la mémoire du premier
  envoi passe de 942 Mo à 344 Mo (serveur et deux appareils dans un même processus) et
  sa durée de 35 s à 12 s.
- **Emplacement réel de l'état d'un appareil** :
  `$XDG_DATA_HOME/tessella/vaults/<id du coffre>/sync/` (et non `…/tessella/sync/`).
- **Serveur** : options `--data`, `--listen`, `--workers`, `--ping` (vérification de
  santé), arrêt propre sur SIGINT/SIGTERM, image Docker non root, unité systemd durcie
  avec utilisateur dynamique, paquet `tessella-sync-server` séparé de l'application.
