# ADR 0011 : Git via le programme `git` du système, synchronisation sans perte

Statut : accepté.

## Contexte

Le plugin Git est l'un des plus installés (PAIN_POINTS P05). Les utilisateurs veulent
committer, voir l'historique d'une note et synchroniser avec un dépôt distant, sans
configuration à part. Ils ont déjà une identité Git, des clés SSH, des assistants
d'identification et parfois des hooks : tout cela doit marcher comme en ligne de commande.

## Décision

- `tessella-core::git` appelle le programme `git` du système (paquet recommandé par le
  .deb), jamais une réimplémentation : la configuration de l'utilisateur s'applique telle
  quelle.
- Chaque commande est non interactive : `GIT_TERMINAL_PROMPT=0`, `GIT_EDITOR=true`,
  `ssh -o BatchMode=yes` (sauf `GIT_SSH_COMMAND` déjà défini), entrée standard fermée.
  Une demande de mot de passe devient une erreur affichée, jamais une application figée.
- Les commandes sont limitées au dossier du vault (`-- <dossier>`), qui peut être un
  sous-dossier d'un dépôt plus grand : le code voisin n'est jamais commité.
- Tessella ne crée un dépôt (`git init`) que sur demande explicite, confirmée.
- Synchronisation : commit des changements du vault, `fetch`, `merge` de la branche suivie,
  puis `push`. Pour chaque fichier en conflit, les trois versions (base, locale, distante)
  sont lues dans l'index et fusionnées ligne par ligne par `merge::merge3`. Si les mêmes
  lignes ont changé des deux côtés, la note garde la version de cet ordinateur et la
  version distante est écrite à côté (`Note (conflict <date> remote).md`), puis commitée.
  Une note supprimée d'un côté et modifiée de l'autre est gardée modifiée. Aucun texte
  n'est perdu.
- Les opérations Git tournent hors du fil principal et sans tenir le verrou de l'index :
  l'éditeur reste utilisable pendant un `push` lent ; les fichiers changés par Git
  arrivent par la surveillance du disque, comme toute modification externe.
- Commit automatique optionnel (réglage, désactivé par défaut), suivi ou non d'une
  synchronisation.

## Conséquences

- Sans `git` installé, le panneau l'explique et rien d'autre ne change.
- Les tests unitaires du cœur créent de vrais dépôts (dont un dépôt nu et deux clones qui
  modifient la même note) ; le test de bout en bout crée un dépôt depuis l'interface,
  committe, puis synchronise avec un autre clone.
- libgit2 n'est pas utilisé : il ne gérerait pas aussi bien les clés SSH et les
  assistants de l'utilisateur, et ajouterait une grosse dépendance C.
