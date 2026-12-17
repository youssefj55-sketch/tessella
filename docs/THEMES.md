# Thèmes

Un thème Tessella est un **extrait CSS** (Réglages › Extraits CSS) qui ne fait que
redéfinir les variables ci-dessous. Il n'y a pas de format à part : on copie un
fichier `.css` dans `~/.config/tessella/snippets/`, on l'active pour le coffre, et
le changement s'affiche aussitôt (le dossier est surveillé).

Comme tout extrait, un thème ne peut rien charger depuis Internet : les `@import`
et les `url()` vers l'extérieur sont retirés avant l'application, et Tessella dit
combien.

Les thèmes Obsidian ne sont pas compatibles : leur CSS vise une autre structure de
page et d'autres noms de variables.

## Exemple

```css
/* Sépia doux, en clair seulement */
:root:not([data-theme="dark"]) {
  --bg: #f4ecd8;
  --bg-side: #ebe1c8;
  --bg-raised: #fbf5e6;
  --bg-code: #e6dbc0;
  --border: #d3c6a6;
  --text: #3b3024;
  --text-muted: #75664f;
}

/* Valable dans les deux modes */
:root {
  --font-text: "Noto Serif", serif;
  --radius: 2px;
}
```

Le mode clair se règle sur `:root`, le mode sombre sur `:root[data-theme="dark"]`.
Le mode suit le réglage Thème (système, clair, sombre).

## Variables

### Couleurs de base

Chaque mode, clair et sombre, donne sa valeur à chaque couleur ; les tailles et
les espacements sont les mêmes dans les deux, seules les couleurs changent.

| Variable | Rôle |
|---|---|
| `--bg` | fond de la page : l'éditeur et les vues, posés sur le cadre |
| `--bg-side` | le cadre : panneaux, rangée d'onglets et de boutons de fenêtre, barre d'état |
| `--bg-raised` | menus, fenêtres, infobulles, notifications |
| `--bg-hover` | survol d'une ligne ou d'un bouton (couleur transparente) |
| `--bg-select` | ligne ou onglet sélectionné (gris neutre transparent) |
| `--text-select` | texte sélectionné dans une note |
| `--bg-code` | fond du code et des blocs de code |
| `--sep` | séparateur, là où il est indispensable |
| `--sep-strong` | trait plus net : bord d'un panneau qu'on fait glisser, citations, encadrés |
| `--border` | ancien nom de `--sep`, gardé pour les thèmes existants |
| `--field` | fond des champs, des boutons et des cartes |
| `--field-line` | contour d'un champ survolé, d'une étiquette |
| `--seg-bg` | fond du contrôle segmenté (Aperçu en direct, Source, Lecture) |
| `--pill-bg` | fond des valeurs de propriétés affichées en pastilles |
| `--seg-active` | segment choisi |
| `--seg-shadow` | ombre du segment choisi (mode clair) |
| `--btn-strong-bg` | fond du bouton principal d'une fenêtre |
| `--btn-strong-text` | texte de ce bouton |
| `--check` | cases à cocher et curseurs |
| `--check-border` | contour d'une case non cochée, 3:1 au moins (#8C8982 clair, #6F7177 sombre) |
| `--text` | texte |
| `--text-muted` | texte secondaire |
| `--mark` | surlignage `==texte==` et résultats de recherche |
| `--link` | liens (l'accent par défaut) |
| `--tag` | étiquettes `#tag` |
| `--danger` | erreurs, suppressions |
| `--on-danger` | texte posé sur `--danger` |
| `--success` | réussites |
| `--warning` | avertissements |
| `--overlay` | voile derrière une fenêtre |
| `--shadow-pop` | ombre des menus, infobulles et notifications |
| `--shadow-dialog` | ombre des fenêtres et de la palette |
| `--shadow-page` | ombre à peine visible de la page posée sur le cadre |
| `--wc` | les trois boutons de fenêtre (fermer, réduire, agrandir) |
| `--shadow-card` | ombre des cartes du canvas et des pages PDF |

### Accent

`--accent` est réservé aux liens, au curseur et au focus clavier. Par défaut c'est
fixe : #A84B24 en clair, #E08A5B en sombre. Un extrait CSS peut le redéfinir.

### Code et formats

| Variable | Rôle |
|---|---|
| `--code-keyword` | mots-clés dans un bloc de code |
| `--code-string` | chaînes |
| `--code-number` | nombres |
| `--code-def` | définitions |
| `--callout-warning` | encadrés d'avertissement |
| `--callout-success` | encadrés de réussite et d'astuce |
| `--paper` | fond d'une page PDF et de l'impression |
| `--pdf-mark` | passages surlignés dans un PDF |
| `--print-text` | texte à l'impression |

### Texte et formes

| Variable | Rôle |
|---|---|
| `--font-ui` | police de l'interface |
| `--font-text` | police des notes |
| `--font-mono` | police du code |
| `--font-size` | taille du texte des notes (écrite par le réglage Taille du texte, 17 px par défaut) |
| `--ui-size`, `--ui-small` | taille du texte de l'interface (13 px) et des petites légendes (12 px) |
| `--leading` | interligne des notes (1,65) |
| `--list-dot` | largeur de la puce d'une liste dans la police des notes, mesurée par l'app (0,4 em avant la mesure) |
| `--list-hang` | retrait d'une liste à puces : largeur de « - » suivi d'une espace, mesurée par l'app (0,7 em avant la mesure) |
| `--list-number-hang` | retrait d'une liste numérotée : largeur de « 1. », mesurée par l'app (1,2 em avant la mesure) |
| `--heading-weight`, `--heading-tracking` | graisse (600) et interlettrage (-0,02 em) des titres |
| `--ui-micro`, `--ui-tiny`, `--ui-large` | très petites légendes (10 et 11 px) et texte d'interface agrandi (15 px) |
| `--title-size` | titre d'une page d'accueil ou d'une vue (28 px) |
| `--panel-title-size`, `--panel-text-size`, `--panel-leading` | panneau de droite : titres (14 px), extraits (13 px) et interligne (1,5) |
| `--weight-regular`, `--weight-medium`, `--weight-strong`, `--weight-bold` | graisses 400, 500, 600 et 700 |

### Espacements, tailles et rayons

Tout est réglé sur une grille de 4 px.

| Variable | Rôle |
|---|---|
| `--space-1`, `--space-2`, `--space-3`, `--space-4`, `--space-5`, `--space-6`, `--space-8` | espacements de 4, 8, 12, 16, 20, 24 et 32 px |
| `--space-0-5`, `--space-1-5`, `--space-2-5`, `--space-3-5` | demi-pas de la grille : 2, 6, 10 et 14 px |
| `--hairline-thin`, `--hairline`, `--hairline-strong` | traits fins : 0,5, 1 et 1,5 px |
| `--rule`, `--rule-strong` | traits marqués (2 et 3 px) : citations, onglet actif |
| `--focus-offset`, `--focus-offset-far` | écart entre un élément et son contour de focus (2 et 3 px) |
| `--line-pad-left`, `--line-pad-right` | marge intérieure d'une ligne de l'éditeur, sur laquelle s'alignent propriétés, encadrés et blocs de code |
| `--tree-indent` | retrait du contenu d'un dossier dans la liste des fichiers (16 px) |
| `--control-sm`, `--control-lg` | petits et grands boutons (24 et 32 px) |
| `--icon-xs`, `--icon-sm`, `--icon`, `--icon-lg`, `--icon-glyph`, `--hero-icon` | icônes de 12, 14, 16 et 20 px, glyphe de 16 px, grande icône d'un écran vide (96 px) |
| `--sidebar-width`, `--sidebar-min`, `--sidebar-min-narrow`, `--sidebar-max-narrow` | largeur des panneaux latéraux et ses bornes, en fenêtre large et étroite |
| `--tab-min`, `--tab-max` | largeurs minimale et maximale d'un onglet |
| `--welcome-width`, `--modal-width`, `--modal-wide`, `--palette-width`, `--menu-min`, `--notice-max`, `--tip-max`, `--panel-min`, `--settings-nav` | largeurs de l'accueil, des fenêtres, de la palette, des menus, des notifications, des infobulles, d'un panneau et de la liste des réglages |
| `--prop-key-min`, `--prop-key-col`, `--prop-key-max` | colonne des noms de propriétés |
| `--card-min`, `--kanban-column`, `--calendar-cell`, `--floating-panel`, `--view-min` | cartes, colonnes de kanban, cases de calendrier, panneaux flottants et largeur minimale des vues |
| `--canvas-min`, `--canvas-notice` | largeur minimale d'une carte du Canvas et de son message |
| `--slide-width`, `--slide-text-min`, `--slide-text-max` | largeur d'une diapositive et bornes de la taille du texte |
| `--bar` | hauteur de la rangée d'onglets et des en-têtes de panneau (40 px) |
| `--row` | hauteur d'une ligne de liste ou de menu (28 px) |
| `--control` | hauteur d'un bouton ou d'un onglet (28 px) |
| `--column` | largeur de la colonne de texte (680 px) |
| `--page-top`, `--page-side` | espace au-dessus du texte (48 px) et sur ses côtés |
| `--rhythm-para`, `--rhythm-after-heading`, `--rhythm-image`, `--rhythm-h3`, `--rhythm-h2`, `--rhythm-extra` | rythme vertical des notes (DESIGN.md §2) : 16 px entre paragraphes, 12 px après un titre, 24 px autour d'une image et avant un titre 4 à 6, 32 px avant un titre 3, 40 px avant un titre 1 ou 2, 8 px par ligne vide en plus |
| `--page-margin` | marge entre la page et le cadre (8 px) |
| `--radius` | arrondi par défaut |
| `--radius-xs`, `--radius-sm`, `--radius-md`, `--radius-menu`, `--radius-lg` | rayons imbriqués : 4, 6, 8, 10 et 12 px (la page et les fenêtres prennent le plus grand) |
| `--radius-xxs`, `--radius-pill` | très petit arrondi (2 px) et pastille entièrement arrondie |
| `--chevron` | taille des petits signes dessinés par l'app : chevron des listes et des sections, croix du champ de recherche (10 px) |
| `--glyph-chevron-down`, `--glyph-image`, `--glyph-embed` | icônes dessinées en CSS (masques) : chevron d'un encadré repliable, image distante non chargée, intégration montrée comme un lien ; mêmes tracés que le jeu d'icônes de l'app |

Les requêtes de taille de fenêtre (`@media`, `@container` à 1 100 et 600 px) gardent des
valeurs écrites en dur : CSS n'accepte pas de variable à cet endroit.

### Mouvement

| Variable | Rôle |
|---|---|
| `--curve` | courbe de toutes les animations, cubic-bezier(0.2, 0, 0, 1) |
| `--dur-hover` | survols, infobulles (120 ms) |
| `--dur-panel` | panneaux, menus, palette, fenêtres (200 ms) |
| `--ease`, `--ease-panel` | durée et courbe ensemble, pour un survol et pour un panneau |
| `--stagger`, `--stagger-start` | décalage entre éléments qui apparaissent l'un après l'autre (40 ms, départ à 60 ms) |
| `--dur-pulse` | battement d'un indicateur d'enregistrement (1,2 s) |
| `--dur-none` | durée quasi nulle utilisée quand les animations sont réduites |

Quand le système demande de réduire les animations, Tessella les coupe toutes.
| `--focus` | contour du focus clavier (laisser bien visible : il sert à la navigation au clavier et à Orca) |

### Graphe

| Variable | Rôle |
|---|---|
| `--graph-note` | nœuds des notes |
| `--graph-attachment` | nœuds des pièces jointes |
| `--graph-unresolved` | nœuds des liens non résolus |
| `--graph-tag` | nœuds des étiquettes |
| `--graph-line` | liens entre nœuds |

Le graphe relit ces couleurs quand le thème change.

### Canvas

`--canvas-color-1` à `--canvas-color-6` : les six couleurs prédéfinies de JSON Canvas
(rouge, orange, jaune, vert, cyan, violet), pour les cartes et les flèches.

## Aller plus loin

Un extrait peut aussi viser des éléments précis (`.note-view`, `.sidebar`…), mais
ces classes ne sont pas une interface stable : elles peuvent changer d'une version à
l'autre. Les variables ci-dessus, elles, sont garanties et vérifiées par les tests
(`ui/tests/themes.test.ts`).
