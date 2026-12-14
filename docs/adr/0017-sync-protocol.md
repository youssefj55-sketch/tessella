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
  serveur) sont dans `~/.local/share/tessella/sync/`, jamais dans le vault (ADR 0008).
  Les clés dérivées sont dans un fichier lisible par l'utilisateur seul (0600).

## Conséquences

- Un renommage est une suppression suivie d'une création. Un renommage sur un appareil
  pendant une modification sur un autre garde les deux fichiers.
- Le journal grandit avec l'historique ; aucune purge n'est faite pour l'instant.
- Le serveur voit le nombre d'entrées, leurs tailles et l'heure des envois.
- Une phrase secrète faible reste attaquable hors ligne par qui a le journal : l'interface
  impose 12 caractères au moins et propose une phrase générée.
