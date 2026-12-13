# ADR 0010 : tests de bout en bout sur le binaire release via WebDriver

Statut : accepté.

## Contexte

Les tests unitaires en jsdom ne voient ni le vrai moteur WebKitGTK, ni les commandes
Rust, ni le système de fichiers, ni la surveillance des modifications externes.

## Décision

- `ui/e2e/run.mjs` lance `tauri-driver` avec `WebKitWebDriver` et pilote le binaire
  release par le protocole W3C WebDriver (simple `fetch`, aucune dépendance), sous un
  écran virtuel (`xvfb-run`).
- Chaque exécution crée un vault et des dossiers XDG temporaires, puis vérifie le
  résultat sur le disque (fichier enregistré, liens réécrits, fusion avec une
  modification externe, corbeille, fichier non UTF-8 intact, rien d'écrit dans le vault).
- Les captures d'écran de la documentation sont produites par ce même script
  (`docs/screenshots/`), donc elles montrent l'application réelle.

## Conséquences

- La CI doit installer `webkit2gtk-driver`, `xvfb` et `tauri-driver`.
- Les tests sont lents (environ 10 s) et restent séparés de `pnpm test`.
