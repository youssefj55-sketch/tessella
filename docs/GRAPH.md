# Graphe

Le graphe montre les notes et les liens entre elles.

- **Graphe global** : Ctrl+G, ou la commande « Ouvrir le graphe ». Il s'ouvre dans un
  onglet.
- **Graphe local** : Ctrl+Maj+G, ou l'onglet « Graphe local » de la barre de droite. Il
  suit la note ouverte.

## Utilisation

| Action | Souris | Clavier |
|---|---|---|
| Ouvrir une note | clic sur le nœud (Ctrl+clic : nouvel onglet) | Entrée (Ctrl+Entrée : nouvel onglet) |
| Passer à un nœud lié | — | flèches |
| Déplacer un nœud | glisser le nœud | — |
| Déplacer la vue | glisser le fond | Maj+flèches |
| Zoomer | molette | + et − |
| Tout afficher | double-clic sur le fond | 0 |
| Désélectionner | — | Échap |

Quand un nœud est sélectionné, ses liens et ses voisins sont mis en évidence et les
autres sont estompés. Avec un lecteur d'écran (Orca), chaque déplacement annonce le nom
du nœud, son type, son nombre de liens et ses premiers voisins.

Un clic sur une étiquette lance la recherche `tag:…`. Un clic sur un lien non résolu
crée la note, comme un clic sur ce lien dans l'éditeur.

## Réglages du graphe global

Le bouton « Réglages du graphe » ouvre le panneau de réglages.

- **Filtre** : la syntaxe de la recherche (`path:Projets`, `tag:idée`, `-path:Archives`,
  `[statut:fini]`, etc.). Une erreur de syntaxe est affichée sous le champ.
- **Afficher** :
  - étiquettes (un nœud par niveau : `#a/b` est relié à `#a`) ;
  - pièces jointes ;
  - liens non résolus ;
  - notes orphelines.
- **Groupes** : une couleur par requête. Le premier groupe qui correspond l'emporte.
- **Affichage** :
  - taille des nœuds ;
  - zoom à partir duquel tous les noms apparaissent (en dessous, seuls les nœuds
    importants gardent leur nom).
- **Forces** :
  - répulsion ;
  - longueur des liens ;
  - gravité.
- **Boutons** : « Tout afficher » et « Relancer la disposition ».

Le graphe local a ses propres réglages :

- profondeur, de 1 à 6 ;
- liens entrants et sortants ;
- étiquettes.

Les réglages sont enregistrés par vault dans `~/.config/tessella/vaults/`. Rien n'est
écrit dans le vault.

## Couleurs

Le thème fournit les variables CSS `--graph-note`, `--graph-attachment`,
`--graph-unresolved`, `--graph-tag` et `--graph-line`. La sélection utilise la couleur
d'accent. Un extrait CSS peut les redéfinir.

## Performances

Les détails sont dans [l'ADR 0015](adr/0015-graph.md). Les mesures sont dans
`bench-results/graph-*.json`. Pour les reproduire :

```
cargo run --release -p tessella-bench -- graph /chemin/du/vault
xvfb-run -a -s "-screen 0 1600x1000x24" node ui/e2e/graph-bench.mjs /chemin/du/vault
```
