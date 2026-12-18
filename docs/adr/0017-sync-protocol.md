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
- Une version écrasée sur le disque passe aussi par l'historique local (ADR 0005). Le
  journal ne perd que des versions remplacées et plus anciennes que le réglage (addendum
  « Compactage »).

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

- ~~Un renommage est une suppression suivie d'une création.~~ Remplacé en décembre 2026 :
  voir l'addendum « Renommages ».
- ~~Le journal grandit avec l'historique ; aucune purge n'est faite pour l'instant.~~
  Remplacé en décembre 2026 : voir l'addendum « Compactage ».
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

## Addendum (décembre 2026) : renommages, compactage, horloges, réseau local

### Renommages

- Un renommage ou un déplacement est **une seule entrée** : la suppression de l'ancien
  chemin porte le champ `moved` (le nouveau chemin), et le nouveau fichier descend de la
  dernière version de l'ancien. L'identifiant d'une entrée n'inclut `moved` que s'il est
  présent : les identifiants des autres entrées ne changent pas.
- Détection : d'abord les déplacements signalés par l'application (fichier ou dossier,
  même s'il a été modifié ensuite), puis, pour ceux faits hors de l'application, par
  contenu identique (seuls les fichiers dont la taille manque sont lus ; une paire n'est
  retenue que si elle est unique des deux côtés). Un dossier déplacé n'est plus compté
  comme une suppression massive.
- Application : l'autre appareil fait un vrai `rename` (le fichier garde son inode) quand
  l'ancien fichier est intact et le nouveau chemin libre ; sinon il écrit le nouveau
  fichier et supprime l'ancien comme avant.
- Renommage contre modification simultanée : la modification faite à l'ancien chemin
  suit le fichier (fusion à trois voies au nouveau chemin) ; si la fusion est en
  conflit, l'autre texte est gardé dans une copie de conflit à côté du nouveau chemin.
  Tests : `a_rename_travels_as_a_rename`, `an_edit_at_the_old_path_follows_a_rename_made_elsewhere`,
  `a_rename_against_a_clashing_edit_keeps_both_texts_at_the_new_path`,
  `moving_a_large_folder_is_not_a_mass_deletion`.
- **Compatibilité** : un appareil 0.1.x ne sait pas lire ces entrées (son calcul
  d'identifiant diffère) ; il les compte comme illisibles et les ignore. Il voit le
  nouveau fichier, mais garde l'ancien. Une fois mis à jour, l'état d'un appareil passe au
  format 2 et relit une fois tout le journal de chaque remote (curseurs de lecture remis
  à zéro ; ce qu'il a déjà ne change rien). Il faut donc mettre à jour tous les appareils.

### Compactage

- Le journal garde des **numéros d'ordre stables** : un fichier `entries.seq` à côté du
  journal donne le numéro de chaque enregistrement gardé par le dernier compactage ; les
  curseurs des autres appareils restent valides. Écriture : nouveau journal et nouveau
  fichier de numéros à côté, `fsync`, renommage du fichier de numéros puis du journal,
  `fsync` du dossier. Un fichier de numéros qui ne correspond pas au journal (panne entre
  les deux renommages) est ignoré.
- Un appareil retire une version seulement si : elle a une version plus récente, ce
  n'est pas la version écrite sur son disque, son chemin n'a pas de versions concurrentes
  à fusionner, elle est plus ancienne que le réglage, et toutes les versions dont elle
  descend partent aussi. **La dernière version de chaque fichier reste toujours.**
- Réglage « Garder les versions remplacées » : 30, 90 (défaut), 365 jours ou toujours.
  Compactage au plus une fois par jour, après un cycle réussi. L'historique local des
  fichiers (ADR 0005) n'est pas touché : c'est lui, et non le journal de synchro, qui sert
  à restaurer une ancienne version.
- Serveur : `POST /v1/vaults/{id}/forget` (signé), corps = identifiants de 16 octets ;
  le serveur retire ces entrées en gardant les numéros. Un appareil sur le réseau local
  refuse cette requête (il compacte lui-même son journal). Les identifiants à envoyer
  attendent dans `forget.pending` jusqu'à ce que le serveur réponde ; un serveur 0.1.x
  répond 404 et garde tout.
- Limites : une modification faite sur un appareil resté hors ligne plus longtemps que
  le réglage, sur une version déjà retirée ailleurs, n'a plus d'ancêtre commun : elle
  donne une copie de conflit au lieu d'une fusion (rien n'est perdu). Un nouvel appareil
  du réseau local qui n'a jamais compacté peut renvoyer des versions retirées ; le
  compactage suivant les retire de nouveau.

### Horloges et réseau local

- Le serveur envoie son heure (`X-Tessella-Time`) dans chaque réponse. Quand il refuse
  une requête parce que l'horloge de l'appareil a plus de 5 minutes d'écart, l'appareil
  signe de nouveau une fois avec l'heure du serveur, et garde ce décalage pour ce
  serveur. Une horloge fausse de plusieurs heures n'empêche plus la synchro
  (`a_clock_hours_off_still_syncs`).
- Les pairs du réseau local sont joints **sans le proxy du système**. Avant, un proxy
  défini par `HTTPS_PROXY` recevait aussi ces requêtes ; c'était la cause des échecs
  intermittents du test `devices_sync_directly_over_the_local_network` (le proxy de la
  machine de test refusait l'adresse), corrigée et vérifiée par 100 passages consécutifs.

