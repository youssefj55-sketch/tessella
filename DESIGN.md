# Règles de finition de l'interface

Le look de Tessella est validé : structure familière à trois colonnes, Inter, accent fixe
(#E08A5B en sombre, #A84B24 en clair), caractère actuel. Ce document fixe le niveau de
finition. **Chaque écran, présent ou à venir, respecte ces règles et passe le contrôle
visuel ci-dessous avant d'être déclaré fini.** Les valeurs vivent dans les variables de
`ui/src/styles.css` (documentées dans `docs/THEMES.md`) ; aucune valeur de design n'est
écrite en dur dans un composant.

Interdits : nouvelle identité, nouveau motif, dégradé, ornement, couleur supplémentaire,
valeur écrite en dur, copie des icônes, du CSS ou des textes d'Obsidian. La finition ne
change aucune fonction ni aucun raccourci, et n'habille jamais un écran qui ne marche pas.

## 1. Panneau droit

- Aucune syntaxe brute : ni « ! », ni « #^ », ni « [[ ]] », ni extension `.md`.
- Liens sortants : une seule entrée par fichier lié. Titre en 14 px, texte principal ;
  dossier en 12 px, texte secondaire, sur la ligne du dessous.
- Titres et blocs ciblés : sous-lignes indentées sous leur note (« Jalons »).
- Images et PDF : icône de type et nom du fichier. Notes inexistantes : texte secondaire
  et mention « À créer ».
- Mentions liées : titre, puis extrait de 2 lignes au plus, le nom cité en graisse 600.
  Un extrait qui ne contient que le lien est masqué.
- Même bord gauche pour les titres, sections et messages vides. 24 px entre les
  sections, 12 px entre les entrées. Le fond de survol couvre toute l'entrée.
- Listes longues : 100 entrées dessinées à la fois, puis une ligne discrète « Afficher
  100 de plus (N restants) » sur le même bord. Le compteur de la section reste le total.
  Une liste de milliers d'entrées ralentit la frappe : elle n'est jamais dessinée en entier.

## 2. Rythme de l'éditeur

- Images : 24 px au-dessus et en dessous.
- Titre de niveau 2 : 40 px avant, 12 px après. Paragraphes : 16 px entre eux. Même
  rythme pour les listes, tableaux, encadrés et blocs de code.
- En aperçu en direct, une ligne vide du fichier ne double pas ces espaces et ne gêne pas
  le curseur. Le texte du fichier n'est jamais modifié pour obtenir ce rendu.
- Une date ou un nom court n'est pas coupé au milieu d'un lien s'il tient sur la ligne
  suivante.
- Aperçu en direct et Lecture ont le même rythme : aucun saut en passant de l'un à
  l'autre.

## 3. Mode sombre

- Trois niveaux : cadre #131416, éditeur #1E1F22, surfaces flottantes #2A2B30.
- Bord de la page : blanc à 5 %. Surfaces flottantes : ombre douce et bord blanc à 8 %.
- Texte principal #E1E2E4, texte secondaire #A8AAAF.

## 4. Barre du haut

- Groupes nets : 4 px entre les icônes d'un groupe, 16 px entre les groupes.
- Icônes au repos en texte secondaire, icône active en texte principal ; nom et
  raccourci en infobulle.
- Aperçu / Source / Lecture discret : fond presque invisible, seul le mode actif
  ressort. Fenêtre étroite : un seul bouton avec menu.
- Les onglets gardent toujours la priorité sur l'espace disponible.

## 5. Barre latérale

- Le compteur d'un dossier compte tous les fichiers visibles du dossier et de ses
  sous-dossiers ; il est masqué s'il vaut 0.
- Quand un badge indique le type, l'extension est masquée (« Suivi » + BASE).
- Titres longs : « … » à la fin, titre complet en infobulle.

## 6. Détails

- Cases à cocher : contour à 3:1 au moins (#6F7177 en sombre, #8C8982 en clair).
- Chiffres tabulaires dans les dates, compteurs et propriétés.
- Icônes alignées optiquement, rayons imbriqués cohérents (rayon intérieur = rayon
  extérieur − marge), barres de défilement fines et discrètes.
- Survol en 120 ms, panneaux et menus en 200 ms, sans jamais retarder une action.
  « Réduire les animations » est respecté.

## 7. Même niveau partout

Recherche, palette, menus, réglages, graphe, Canvas, vues base de données, historique,
calendrier, notifications, états vides et erreurs utilisent les mêmes composants,
variables et espacements que l'écran principal. Aucun contrôle système brut (case,
liste déroulante, curseur, barre de défilement par défaut) n'apparaît.

## Contrôle visuel

Un écran est fini quand il passe ce contrôle :

1. Captures dans les deux thèmes, en 1280 × 800 et 1920 × 1080, à 100 % et 200 %
   (`ui/e2e/polish.mjs`, `SHOT_SCALE=1|2`).
2. Cas testés : note riche, note vide, note de 40 liens, titres très longs, dossiers
   imbriqués, panneaux ouverts et fermés (`scripts/rich-vault.mjs`).
3. Alignements et espacements mesurés dans l'app (`ui/e2e/measure.mjs`), pas estimés.
4. Note sur 10 en alignement, rythme, hiérarchie, lisibilité et calme. Sous 9, le défaut
   précis est cité, corrigé, et l'écran recapturé. Quatre passes au moins, sans gonfler
   les notes. Les notes et défauts sont tenus dans `docs/design/POLISH.md`.
5. Contraste WCAG AA, navigation clavier, Orca, français et anglais, aucun ralentissement
   à la frappe et au défilement.
6. Toute la suite de tests passe : aucune régression.
