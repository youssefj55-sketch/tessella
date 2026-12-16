# Passe de finition : contrôle visuel

Chaque écran est noté sur 10 en alignement (A), rythme (R), hiérarchie (H),
lisibilité (L) et calme (C), d'après les captures réelles de `ui/e2e/polish.mjs`
(deux thèmes, 1280 × 800 et 1920 × 1080) et les mesures de `ui/e2e/measure.mjs`.
Sous 9, le défaut est cité. Les notes ne sont pas arrondies vers le haut.

Captures « avant » : `docs/design/before/`. Captures de chaque passe : `docs/design/pass-N/`.

## Passe 1 (captures `before` + premières corrections)

| Écran | A | R | H | L | C | Défauts sous 9 |
|---|---|---|---|---|---|---|
| Note riche, panneau droit | 9 | 9 | 9 | 9 | 9 | — (mesuré : bord gauche unique, 24 px entre sections, 12 px entre entrées) |
| Note riche, rythme | 9 | 9 | 9 | 9 | 9 | — (aperçu et lecture identiques au pixel) |
| Note vide | 9 | 9 | 9 | 9 | 9 | — |
| Titres longs, dossiers imbriqués | 9 | 9 | 9 | 9 | 9 | — |
| Barre latérale gauche (tête) | 6 | 8 | 8 | 8 | 7 | A : icônes d'onglets coupées (boîte 124 px dans 102 px) ; C : groupes collés |
| Barre du haut, modes | 8 | 8 | 8 | 9 | 7 | C : contrôle Aperçu / Source / Lecture trop visible au repos |
| Recherche | 8 | 8 | 7 | 6 | 6 | L : extraits en Markdown brut (« [[…|…]] », « #^ ») ; A : liste de tri système ; C : marqueur ▶ du système |
| Réglages | 8 | 9 | 9 | 8 | 7 | L : listes déroulantes et flèches de nombres du système ; C : menu resté ouvert dans la capture |
| Palette | 9 | 9 | 9 | 9 | 9 | — |
| Menu « ⋯ » | 9 | 9 | 9 | 9 | 9 | — |
| Graphe | 8 | 8 | 8 | 8 | 7 | A : étiquettes sans leurs nœuds quand la composition est coupée (`WEBKIT_DISABLE_COMPOSITING_MODE=1`) |
| Canvas | 9 | 9 | 9 | 9 | 8 | C : liste de zoom système dans la barre |
| Vue base | 9 | 9 | 9 | 9 | 9 | — |
| Historique, calendrier | 9 | 9 | 9 | 9 | 9 | — |

Corrections : tête de barre latérale (largeur par défaut 288 px, contrôles de fenêtre sans marge, gaps 16 px réduits à 8 px et boutons de 24 px quand la barre est étroite) ; contrôle des modes à fond presque invisible ; listes, nombres et sections repliables redessinés ; extraits de recherche lisibles avec surlignage conservé ; script de capture qui referme les menus.

## Passe 2 (`docs/design/pass-2/`)

| Écran | A | R | H | L | C | Défauts sous 9 |
|---|---|---|---|---|---|---|
| Note riche, panneau droit | 9 | 9 | 9 | 9 | 9 | — |
| Note vide, titres longs, dossiers imbriqués | 9 | 9 | 9 | 9 | 9 | — |
| Barre latérale gauche (tête) | 9 | 9 | 9 | 9 | 9 | — (mesuré à 1280 : boîte 124 px pour 124 px, aucune icône coupée) |
| Barre du haut, modes | 9 | 9 | 9 | 9 | 9 | — (mesuré : 4 px dans un groupe, 16 px entre groupes) |
| Recherche | 8 | 9 | 9 | 9 | 8 | A : aide, case « Expliquer » et compteur à 0–2 px du bord, résultats à 4 px ; C : croix d'effacement du système dans le champ |
| Réglages | 9 | 9 | 9 | 9 | 9 | — |
| Palette, menus | 9 | 9 | 9 | 9 | 9 | — |
| Graphe | 9 | 9 | 9 | 9 | 9 | — (composition active) |
| Canvas | 8 | 8 | 9 | 8 | 9 | L : liens des cartes en bleu du système (couleur hors palette) ; A/R : note intégrée décalée de la marge d'une page (48 px en haut) |
| Vue base | 9 | 9 | 9 | 9 | 9 | — |
| Calendrier | 9 | 9 | 9 | 9 | 9 | — |
| Historique | – | – | – | – | – | Non noté : la capture montrait encore la note précédente (le clavier restait dans l'arborescence). Script corrigé. |

Corrections : bord gauche commun dans la recherche (4 px) ; croix d'effacement dessinée par l'app ; cartes Canvas en Markdown de l'app (liens à l'accent, rythme de lecture, sans marge de page) ; script qui rend le clavier à la page avant d'ouvrir une note.
