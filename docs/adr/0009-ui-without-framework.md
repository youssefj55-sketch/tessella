# ADR 0009 : interface en TypeScript sans framework

Statut : accepté.

## Contexte

L'interface tourne dans WebKitGTK (Tauri 2). Le démarrage à froid et la RAM au repos
sont des objectifs chiffrés (≤ 50 % d'Obsidian). L'essentiel de l'écran est l'éditeur
CodeMirror 6, qui gère lui-même son DOM. Le reste (arbre de fichiers, onglets, panneaux,
boîtes de dialogue) est petit et change peu à la fois.

## Décision

- TypeScript strict (`strict`, `noUncheckedIndexedAccess`), aucun framework d'interface :
  un assistant `h()` crée les éléments, chaque composant possède son élément racine et le
  met à jour lui-même.
- Les panneaux qui attendent le cœur numérotent leurs rafraîchissements : seul le plus
  récent dessine (un test unitaire et un test de bout en bout le vérifient).
- KaTeX, mermaid et les grammaires de coloration sont chargés à la demande.
- Accessibilité intégrée aux composants : rôles ARIA (tree, tablist, listbox, menu,
  dialog), focus piégé dans les boîtes de dialogue, région `aria-live` pour les
  notifications, chaque contrôle porte un nom (vérifié par un test de bout en bout).

## Conséquences

- Paquet JavaScript plus léger et aucune couche de rendu supplémentaire au démarrage.
- Plus de code d'interface écrit à la main ; compensé par les tests unitaires (jsdom) et
  les tests de bout en bout sur le binaire réel.
