# ADR 0006 — Plugins isolés (précisé par l'ADR 0018)
Statut : accepté. Un plugin = paquet JS exécuté dans un Web Worker dédié (pas de DOM, pas
d'API Tauri, pas de `fetch` direct : `fetch` est remplacé par un proxy qui vérifie la liste
de domaines autorisés). Toute action passe par des messages vers l'hôte, qui vérifie les
permissions déclarées dans `manifest.json` et acceptées par l'utilisateur.
Compatibilité avec les plugins Obsidian : non (API différente, choix assumé de sécurité).
