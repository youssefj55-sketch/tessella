# ADR 0020 — Analyse Markdown incrémentale dans les notes sans lignes vides

Statut : accepté.

## Contexte

La mesure de M11 (scripts/bench/app.mjs) donnait environ 45 ms entre une touche et
l'image qui la montre dans une note de 5 000 lignes, pour un objectif de 16 ms. En
découpant le temps dans WebKit, 21 des 23 ms de calcul d'état venaient de l'analyse
Markdown (le champ d'état du langage de CodeMirror), et non des extensions de Tessella.

L'analyseur (@lezer/markdown 1.8.3) ne réutilise l'arbre situé avant une modification que
jusqu'à la dernière ligne vide avant elle : seule une ligne vide prouve qu'aucun bloc ne
continue. Une note écrite sans lignes vides (`texte` puis `## Titre`, courant dans les
notes) était donc réanalysée depuis son début à chaque touche. Dans l'application, le
calcul atteignait le budget de 20 ms de CodeMirror et s'y arrêtait, à chaque touche.

## Décision

Un correctif de la dépendance, appliqué par pnpm (`ui/patches/@lezer__markdown@1.8.3.patch`) :
une ligne qui commence, en première colonne, par un marqueur de titre ATX (1 à 6 `#`
suivis d'une espace, d'une tabulation ou d'une fin de ligne) compte comme une ligne vide
pour cette recherche. Un tel titre termine tout bloc qui le précède (paragraphe, liste,
citation) et n'en continue aucun ; dans un bloc de code ou de maths, le bloc englobant
dépasse la limite et n'est pas réutilisé, ce qui reste juste. Le marqueur doit être dans la
partie non modifiée.

## Vérification

- `ui/tests/mdreuse.test.ts` compare, après chaque modification aléatoire, l'arbre
  incrémental à une analyse complète : 300 documents × 8 modifications en CI, 6 000 × 8
  à la main (`MD_FUZZ_ROUNDS=6000`), avec des `#` dans le code, les citations, les listes,
  les maths, les titres Setext. Le test échoue bien si l'on réutilise sans limite.
- Hors application, une touche au milieu d'une note de 5 000 lignes sans ligne vide passe
  de 21 ms à 0,4 ms.

## Conséquences

À chaque mise à jour de @lezer/markdown, pnpm refuse d'installer si le correctif ne
s'applique plus : il faut le reporter ou le retirer si l'amont corrige le cas. Proposer le
correctif en amont est une publication : elle attend l'accord du propriétaire du projet.
