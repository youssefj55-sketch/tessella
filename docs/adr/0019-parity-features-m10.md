# ADR 0019 — Fonctions de parité de M10 : où vivent les données, ce qui est permis

Statut : accepté.

## Contexte

M10 ajoute ce qui manquait pour la parité avec les fonctions publiques d'Obsidian :
remplacement dans tout le coffre, extraits CSS, canevas JSON Canvas, diapositives,
deuxième volet et fenêtres, raccourcis et dispositions enregistrées, liens
`tessella://`, enregistreur audio. Chacune touche soit au disque, soit à la vie privée,
soit à la sécurité ; cet ADR fixe ces points.

## Décisions

- **Rien de nouveau dans le coffre** (suite de l'ADR 0008). Les extraits CSS sont dans
  `$XDG_CONFIG_HOME/tessella/snippets/`, la liste de ceux qui sont actifs dans les réglages
  du coffre (hors du coffre), les raccourcis dans `settings.json`, les dispositions dans le
  stockage local de l'application, par coffre. Seuls les fichiers que l'utilisateur crée
  (notes, `.canvas`, enregistrements audio) sont écrits dans le coffre.
- **Extraits CSS** : `@import` et `url()` vers autre chose que `data:` ou `#` sont
  remplacés par `none` à la lecture : un extrait ne peut rien charger du réseau. Taille
  limitée à 512 Kio. Rechargement à chaud par empreinte BLAKE3 du dossier, vérifiée chaque
  seconde.
- **Canvas** : lu et écrit au format JSON Canvas 1.0 ; les clés inconnues et la mise en
  forme du fichier (tabulations, espaces, compact) sont conservées. Renommer ou déplacer
  une note met à jour la seule valeur `"file"` concernée, octet pour octet ailleurs. Les
  cartes « lien web » n'ouvrent aucune connexion : elles affichent l'adresse.
  Limite connue : les liens depuis un canevas ne comptent pas encore dans les rétroliens.
- **Remplacement dans tout le coffre** : toujours un aperçu d'abord, puis une écriture
  atomique par note, chaque note gardant sa version précédente dans l'historique ;
  « annuler » ne rétablit que les notes qui n'ont pas été modifiées depuis.
- **Fenêtres** : une deuxième fenêtre rejoint le coffre ouvert (même processus, même
  index) ; les écritures sont annoncées aux autres fenêtres, qui rechargent.
- **Liens `tessella://`** : voir docs/URI.md. Un lien ne peut viser qu'un coffre déjà
  ouvert dans Tessella ; il ne peut ni ouvrir un dossier quelconque ni écrire sans
  confirmation. Une seule instance : un second lancement (fichier ou lien) est transmis à
  la fenêtre ouverte par D-Bus (`tauri-plugin-single-instance`) ; sans bus de session,
  Tessella démarre normalement.
- **Micro** : la vue web refuse toute demande de caméra, d'écran ou de micro, sauf une
  demande audio seule dans les 10 secondes qui suivent un clic sur « Enregistrer », une
  seule fois. L'enregistrement (Opus en WebM ou Ogg, via GStreamer) est écrit dans le
  dossier des pièces jointes ; rien ne sort de l'ordinateur.

## Conséquences

- Les extraits et raccourcis suivent l'utilisateur d'un coffre à l'autre, pas le coffre
  d'un ordinateur à l'autre ; l'export/import des raccourcis en JSON compense.
- L'enregistreur dépend des greffons GStreamer recommandés par le paquet ; les tests
  automatiques utilisent le micro de test de WebKit (`TESSELLA_MOCK_MEDIA=1`), pas un vrai
  micro.
