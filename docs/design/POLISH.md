# Passe de finition : contrôle visuel

Chaque écran est noté sur 10 en alignement (A), rythme (R), hiérarchie (H),
lisibilité (L) et calme (C), d'après les captures réelles de `ui/e2e/polish.mjs`
(deux thèmes, 1280 × 800 et 1920 × 1080) et les mesures de `ui/e2e/measure.mjs`.
Sous 9, le défaut est cité. Les notes ne sont pas arrondies vers le haut.

Captures « avant » : `docs/design/before/` ; « après » : `docs/design/after/` (100 % et 200 %). Les captures intermédiaires de chaque passe restent hors du dépôt (`target/polish-pN`).

## Passe 1 (captures `before` + premières corrections)

| Écran | A | R | H | L | C | Défauts sous 9 |
|---|---|---|---|---|---|---|
| Note riche, panneau droit | 9 | 9 | 9 | 9 | 9 | — (mesuré : bord gauche unique, 24 px entre sections, 12 px entre entrées) |
| Note riche, rythme | 9 | 9 | 9 | 9 | 9 | — (rythme vertical identique au pixel ; l'écart horizontal des listes n'a été vu qu'à la passe 4) |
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

## Passe 2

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

## Passe 3 (100 % et 200 %, puis contrôle axe de chaque écran)

| Écran | A | R | H | L | C | Défauts sous 9 |
|---|---|---|---|---|---|---|
| Note riche, panneau droit | 9 | 9 | 9 | 9 | 9 | — |
| Note vide, titres longs, dossiers imbriqués | 9 | 9 | 9 | 9 | 9 | — |
| Barre latérale gauche (tête) | 9 | 9 | 9 | 9 | 9 | — (test de bout en bout : premier point de fenêtre à 1 px de l'axe des flèches de dossier) |
| Barre du haut, modes | 9 | 9 | 9 | 9 | 9 | — |
| Recherche | 9 | 9 | 9 | 9 | 9 | — (mesuré : aide, case et résultats sur le même bord à 4 px) |
| Réglages, palette, menus | 9 | 9 | 9 | 9 | 9 | — |
| Graphe | 8 | 9 | 9 | 8 | 9 | A/L : le nom d'un nœud se pose sur le point d'un autre (« 2026-12-14 » sur « Accueil ») |
| Canvas | 9 | 9 | 9 | 9 | 9 | — |
| Vue base | 9 | 9 | 9 | 9 | 9 | — (tableau sur toute la largeur : voulu pour une vue de données) |
| Historique | 9 | 9 | 9 | 9 | 9 | — (capturé pour la première fois) |
| Calendrier | 9 | 9 | 9 | 8 | 9 | L : jours hors du mois à 2,43:1 en clair, 3,6:1 en sombre (axe, sous AA) |
| Lecture | 9 | 9 | 9 | 8 | 9 | L : liens vers une note à créer à 3,11:1 en clair, 3,75:1 en sombre (axe) |

Contrôle axe (WCAG 2.1 A et AA, 17 écrans × 2 thèmes) : en plus des deux contrastes, cases des propriétés lues « false » par Orca (attribut ARIA interdit sur un élément sans rôle) et zone de texte d'une note sans élément focalisable signalée sur « Quarante liens ».

Corrections : un nom du graphe ne recouvre jamais le point d'un autre nœud (il passe au-dessus, ou se cache) ; jours hors du mois en texte secondaire sans transparence ; liens à créer à la couleur des liens, soulignés en tirets ; cases des propriétés nommées « Coché » / « Non coché » ; zone d'édition dans l'ordre de tabulation.

## Passe 4 (100 %, deux thèmes, deux tailles, axe sur chaque capture)

axe : aucune violation sur les 68 captures.

| Écran | A | R | H | L | C | Défauts sous 9 |
|---|---|---|---|---|---|---|
| Note riche, aperçu ↔ lecture | 8 | 9 | 9 | 8 | 9 | A : texte des listes à 467 px en aperçu, 478 px en lecture (mesuré), la page saute au changement de mode ; L : « Plan Atlas#Jalons » et « #^decision » bruts en lecture ; « <https://example.org> » brut et gris en aperçu |
| Graphe | 9 | 9 | 9 | 9 | 9 | — (plus aucun nom sur un autre nœud) |
| Calendrier, Lecture | 9 | 9 | 9 | 9 | 9 | — |
| Autres écrans | 9 | 9 | 9 | 9 | 9 | — |

Corrections : en lecture, un lien vers un titre ou un bloc se lit « Plan Atlas › Jalons », comme dans l'éditeur ; en aperçu, une adresse entre chevrons devient un lien (chevrons au curseur seulement) ; la lecture prend la géométrie de liste mesurée dans la police de l'éditeur (puce, retrait, retrait numéroté) : texte des listes à 467 px dans les deux modes.

## Passe 5 (100 % avec axe, puis 200 %, deux thèmes, deux tailles ; mesures dans l'app)

axe : aucune violation sur les 68 captures à 100 %. Orca (arbre AT-SPI, français et anglais) :
fenêtre principale 56 contrôles, palette 15, réglages 20, aucun sans nom.

| Écran | A | R | H | L | C | Défauts sous 9 |
|---|---|---|---|---|---|---|
| Note riche, panneau droit | 9 | 8 | 9 | 9 | 9 | R : extraits des mentions espacés de 28, 28 puis 25 px (mesuré : chaque bouton prenait la hauteur d'un contrôle, 28 px, et y centrait sa ligne) |
| Note riche, aperçu | 9 | 9 | 9 | 8 | 9 | L : identifiant de bloc « ^decision » affiché brut hors de la ligne du curseur |
| Plan (quarante liens) | – | – | – | – | – | Jamais capturé aux passes 1 à 4 : la commande « plan » ouvrait la note « Plan Atlas ». Script corrigé, écran noté 9 partout |
| Graphe à 200 % | 9 | 9 | 9 | 9 | 8 | C : anneau de focus orange sur le graphe (la capture partait avant la perte du focus ; attente portée à 900 ms à 200 %) |
| Autres écrans | 9 | 9 | 9 | 9 | 9 | — |

Corrections : boutons du panneau des liens sans hauteur de contrôle (extraits à 21 px
réguliers, mesuré sur la capture) ; identifiant de bloc masqué hors de la ligne du
curseur ; aide d'un réglage lue comme sa description par Orca.

Frappe et défilement (contrôle 5) : la note de 10 000 lignes tapait plus lentement
qu'avant la finition (première image 17 ms contre 11 ms, médiane). Cause mesurée par
dichotomie : le panneau des liens dessinait ses 9 600 entrées, que le navigateur remettait
en page à chaque touche ; le rythme de l'éditeur parcourait aussi toute la note. Corrigé :
100 entrées à la fois avec un bouton pour la suite, rythme calculé sur les lignes à l'écran.
Après correction, même session : frappe 26 ms (médiane) contre 25, première image 10 contre
11, défilement 17 contre 16 ms par image (bench-results/polish-typing-scroll-10000.json).
Le 99e centile reste plus haut (68 contre 47 ms) : la note s'enregistre au moins une fois
par seconde pendant la frappe, et la touche qui tombe sur cet enregistrement l'attend.

Défauts restants (fonctions, notés et non corrigés ici) : statut de tâche « [/] » brut en
aperçu ; un alias ([[Home]]) se lit « À créer » dans le panneau et en lecture, car le cœur ne
résout pas encore les liens par alias ; intégration d'un titre en aperçu montrée comme un
lien « ↳ », en lecture comme la section intégrée ; extension « .base » dans la palette ;
ligne d'une liste plus haute quand elle contient une image en ligne ; graphe sans ses nœuds
si la composition WebKit est coupée. Captures à 200 % en 1920 × 1080 : bande noire en bas à
droite, due au dimensionnement de la fenêtre de capture (GDK_SCALE), pas à l'app.
