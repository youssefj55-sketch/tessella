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
| `--bg` | fond de l'éditeur et des vues |
| `--bg-side` | fond des panneaux, de la rangée d'onglets, de la barre d'état et de la barre de titre |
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
| `--seg-active` | segment choisi |
| `--seg-shadow` | ombre du segment choisi (mode clair) |
| `--btn-strong-bg` | fond du bouton principal d'une fenêtre |
| `--btn-strong-text` | texte de ce bouton |
| `--check` | cases à cocher et curseurs |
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
| `--shadow-dialog` | ombre des fenêtres |
| `--shadow-card` | ombre des cartes du canvas et des pages PDF |

### Accent

`--accent` est réservé aux liens, au curseur et au focus clavier. Par défaut c'est
celui du thème (#A84B24 en clair, #E08A5B en sombre). Le réglage Couleur d'accent
peut prendre celle du bureau ou une couleur choisie, que Tessella écrit alors sur
l'élément racine à la place de celle du thème.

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
| `--font-size` | taille du texte des notes (écrite par le réglage Taille du texte) |
| `--radius` | arrondi des coins |
| `--ease` | durée et courbe des transitions (160 ms) |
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
