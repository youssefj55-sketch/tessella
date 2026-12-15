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

| Variable | Rôle |
|---|---|
| `--bg` | fond des notes et des vues |
| `--bg-side` | fond des barres latérales |
| `--bg-raised` | boutons, menus, fenêtres, cartes |
| `--bg-hover` | survol d'une ligne ou d'un bouton (couleur transparente) |
| `--bg-code` | fond du code et des blocs de code |
| `--border` | traits et bordures |
| `--text` | texte |
| `--text-muted` | texte secondaire |
| `--mark` | surlignage `==texte==` et résultats de recherche |
| `--link` | liens |
| `--tag` | étiquettes `#tag` |
| `--danger` | erreurs, suppressions |
| `--success` | réussites |

### Accent

`--accent`, `--accent-bg` (fond des boutons principaux) et `--on-accent` (texte
posé sur `--accent-bg`) viennent du réglage Couleur d'accent ou de celle du bureau.
Tessella les écrit sur l'élément racine et choisit `--on-accent` pour garder un
contraste d'au moins 4,5:1. Pour les imposer quand même, il faut `!important` ;
mieux vaut alors vérifier le contraste soi-même.

### Texte et formes

| Variable | Rôle |
|---|---|
| `--font-ui` | police de l'interface |
| `--font-text` | police des notes |
| `--font-mono` | police du code |
| `--font-size` | taille du texte des notes (écrite par le réglage Taille du texte, comme l'accent) |
| `--radius` | arrondi des coins |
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
