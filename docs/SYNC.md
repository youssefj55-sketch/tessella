# Synchroniser un coffre

La synchronisation garde un coffre (vault) identique sur plusieurs appareils. Elle est gratuite,
chiffrée de bout en bout et ne demande aucun compte :

- **par un serveur** que vous hébergez vous-même (binaire, paquet .deb ou image Docker) ;
- **directement sur le réseau local**, d'appareil à appareil, sans aucun serveur ;
- ou les deux à la fois.

Le détail du protocole est dans l'ADR 0017.

## Ce que voit qui que ce soit d'autre que vous

Chaque appareil chiffre tout avant d'envoyer quoi que ce soit, avec une clé tirée d'une
phrase secrète qui ne quitte jamais l'appareil (Argon2id, puis XChaCha20-Poly1305).

| | Le serveur | Un pair du réseau local sans la phrase | Un appareil du coffre |
|---|---|---|---|
| Contenu des notes | non | non | oui |
| Noms et dossiers des fichiers | non | non | oui |
| Phrase secrète | non | non | non (seulement la clé dérivée) |
| Nombre d'entrées, leur taille, l'heure des envois | oui | oui, s'il interroge l'appareil | oui |

Le serveur ne garde que la clé publique qui vérifie les requêtes : il n'a aucun secret à
perdre. Un pair qui ne connaît pas la phrase secrète ne peut ni lire ni écrire. Les
dossiers cachés du coffre (`.git`, `.obsidian`, `.trash`…) ne sont jamais synchronisés.

**Si la phrase secrète est perdue, les notes restent sur vos appareils, mais personne ne
peut plus en ajouter un nouveau.** Gardez-la dans un gestionnaire de mots de passe.

## Mettre en place

### Premier appareil

Panneau **Synchro** (barre latérale gauche, ou l'indicateur de la barre d'état) →
**Activer la synchro pour ce coffre** :

- **Nom de cet appareil** : il apparaît dans les copies de conflit et l'historique.
- **Phrase secrète** : une phrase de 24 caractères aléatoires est proposée (environ
  119 bits). Vous pouvez la remplacer ; 12 caractères au minimum.
- **Adresse du serveur** (facultatif) : son adresse, par exemple `notes.exemple.org`. Sans serveur,
  la synchronisation passe seulement par le réseau local.
- **Code d'invitation du serveur** : demandé si le serveur l'exige (`TESSELLA_INVITE`).
- **Réseau local** : coché par défaut.

### Appareils suivants

Sur le premier appareil, le panneau affiche un **code pour rejoindre** (`TSL1-…`) avec un
bouton Copier. Il contient l'identifiant du coffre, les paramètres de dérivation de clé,
la clé publique et l'adresse du serveur, **mais pas la phrase secrète** : il peut passer
par un canal non chiffré.

Sur le nouvel appareil, ouvrez le dossier qui recevra le coffre (vide ou déjà rempli),
puis **Rejoindre un coffre depuis un autre appareil** : collez le code et tapez la phrase secrète. Une mauvaise
phrase est refusée avant tout échange de notes.

En ligne de commande (machine sans écran, script) :

```sh
tessella sync code ~/Notes                       # sur un appareil déjà synchronisé
TESSELLA_PASSPHRASE='…' tessella sync join ~/Notes --code TSL1-…
tessella sync now ~/Notes                        # un cycle, avec son compte rendu
tessella sync now ~/Notes --lan 5                # en cherchant aussi des pairs 5 s
tessella sync status ~/Notes
```

## Quand la synchronisation tourne

Quand un coffre synchronisé est ouvert : au démarrage, 3 secondes après chaque
modification, à intervalle régulier (toutes les minutes par défaut ; 5, 15 ou 60 min au choix) et à la
demande (**Synchroniser maintenant**, ou la commande du même nom). L'indicateur de la
barre d'état montre l'état : à jour, en cours, erreur.

## Conflits et pertes de données

La synchronisation ne perd jamais de texte :

- deux appareils modifient la même note : les deux modifications sont **fusionnées** ligne
  à ligne quand elles ne se recouvrent pas ;
- elles se recouvrent : la version de l'autre appareil est gardée à côté, sous
  `Note (conflict appareil a1b2c3).md`, et le panneau liste ces copies ;
- un appareil supprime une note que l'autre modifie : **la modification l'emporte**, la
  note revient ;
- chaque version écrite par la synchronisation entre dans l'historique de la note, ainsi
  que la version locale qu'elle remplace (« avant synchro »), et se restaure en un clic ;
- **garde contre les suppressions massives** : un cycle qui supprimerait plus de la moitié
  du coffre (20 fichiers ou plus) s'arrête sans rien changer et le panneau demande
  confirmation (`--allow-mass-delete` en ligne de commande). Un disque démonté ou un
  dossier vidé par erreur ne se propage donc pas.

Un renommage est une suppression suivie d'une création.

## Réseau local

Chaque appareil qui l'active sert son propre journal chiffré et s'annonce en mDNS
(`_tessella._tcp`) avec une étiquette tirée de la clé du coffre : les appareils d'autres
coffres l'ignorent. Le trafic est en HTTP simple, ce qui suffit, puisque tout est chiffré
et chaque requête signée. Le pare-feu doit laisser passer le mDNS (UDP 5353) et un port
TCP choisi au hasard par l'application.

## Héberger un serveur

Le serveur ne déchiffre rien et n'a besoin que de place disque : environ la taille du
coffre une fois compressé, plus l'historique (le journal ne se purge pas pour l'instant).

### Paquet Ubuntu

```sh
sudo apt install ./tessella-sync-server_0.1.0_amd64.deb
sudo install -d -m 0750 /etc/tessella-sync
echo 'TESSELLA_INVITE=un-code-que-vous-choisissez' | sudo tee /etc/tessella-sync/env >/dev/null
sudo systemctl enable --now tessella-sync-server
```

Le service écoute sur `127.0.0.1:8080`, tourne sous un utilisateur dynamique sans
privilèges, et garde ses données dans `/var/lib/tessella-sync`. Mettez devant un proxy
HTTPS (Caddy, nginx). `man tessella-sync-server` détaille les options.

### Docker

`packaging/sync-server/` contient un `Dockerfile` (image d'environ 120 Mo, utilisateur
non root, vérification de santé) et un `compose.yaml` avec Caddy, qui obtient seul un
certificat HTTPS :

```sh
cd packaging/sync-server
echo 'TESSELLA_INVITE=un-code-que-vous-choisissez' > .env
# remplacez notes.example.org par votre domaine dans Caddyfile
docker compose up -d
```

### Sans invitation

Sans `TESSELLA_INVITE`, toute personne qui joint le serveur peut y créer un coffre (sans
pouvoir lire les autres). Le serveur l'écrit au démarrage. Sur Internet, mettez une
invitation.

## Performances mesurées

`tessella-bench sync VAULT` : un serveur et deux appareils dans le même processus, sur
la même machine (conteneur Linux, disque local). Chiffres de `bench-results/sync-*.json`.

| Notes | Premier envoi | Premier téléchargement | Cycle sans changement | Une modification jusqu'à l'autre appareil | Journal | Mémoire (serveur + 2 appareils) |
|---|---|---|---|---|---|---|
| 1 000 | 0,12 s | 1,0 s | 6 ms | 59 ms | 2,2 Mo | 28 Mo |
| 10 000 | 1,5 s | 11,9 s | 40 ms | 85 ms | 22 Mo | 127 Mo |
| 100 000 | 11,8 s | 62,7 s | 312 ms | 620 ms | 223 Mo | 344 Mo |

Le premier téléchargement est le plus lent : chaque note est écrite de façon atomique et
forcée sur le disque (`fsync`), pour qu'une coupure de courant ne laisse jamais une note
à moitié écrite. Le temps de la dérivation de clé (Argon2id, environ 0,15 s) n'est payé
qu'une fois par appareil.
