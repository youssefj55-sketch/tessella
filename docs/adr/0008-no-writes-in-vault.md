# ADR 0008 : rien n'est écrit dans le vault sans action de l'utilisateur

Statut : accepté (remplace la mention de `.tessella/history` dans ARCHITECTURE.md). La phrase sur `.tessella/` est remplacée par l'ADR 0013 : les réglages d'un vault sont rangés hors du vault.

## Contexte

Les vaults sont souvent synchronisés (Git, Syncthing, Nextcloud, Dropbox). Un historique
ou un cache stocké dans le vault grossit, crée des conflits de synchronisation et pollue
les dépôts Git. L'ouverture d'un vault Obsidian existant doit en plus le laisser
strictement identique à l'octet près (ADR 0003).

## Décision

- Cache d'index dans `$XDG_CACHE_HOME`, historique dans `$XDG_DATA_HOME`, indexés par un
  identifiant dérivé du chemin du vault.
- Le dossier `.tessella/` n'est créé dans le vault que lorsqu'un réglage propre au vault
  est modifié.
- Les seules écritures dans les notes sont celles demandées par l'utilisateur (édition,
  renommage avec mise à jour des liens, édition de propriété), toujours atomiques et
  limitées aux octets concernés ; les fichiers non UTF-8 ne sont jamais réécrits.

## Conséquences

- Déplacer un vault sur le disque fait repartir le cache de zéro (reconstruction rapide)
  et l'historique est retrouvé par l'utilisateur via « importer l'historique ».
- Le test d'intégration `byte_preservation` vérifie qu'ouvrir, indexer, chercher, mettre en
  cache et planifier un renommage ne modifie aucun fichier du vault.
