# PAIN_POINTS.md — 30 frustrations des utilisateurs et réponse de Tessella

Sources : catégorie publique « Feature requests » du forum (forum.obsidian.md/c/feature-requests),
descriptions publiques des plugins communautaires les plus installés, articles publics.
Seules les descriptions publiques des plugins ont été lues, jamais leur code.

Décision : **natif** (fonction intégrée), **justifié** (non fait, avec raison).

| # | Frustration / besoin | Source publique | Décision Tessella |
|---|---|---|---|
| P01 | Requêtes sur les notes et métadonnées (tableaux, listes) — plugin Dataview | description du plugin, très installé | **natif** : langage TQL (`TABLE`, `LIST`, `TASK`, `WHERE`, `SORT`, `GROUP BY`, `LIMIT`) exécuté par le cœur Rust, dans des blocs ```` ```tql ````. Pas d'exécution de JavaScript (DataviewJS) : risque de sécurité. |
| P02 | Gestion des tâches vault entier (échéances, récurrence, filtres) — plugin Tasks | description du plugin | **natif** : index des tâches avec dates `📅`/`due::`, priorité, récurrence simple, requêtes `TASK`. |
| P03 | Calendrier des notes quotidiennes — plugin Calendar | description du plugin | **natif** : panneau calendrier, notes quotidiennes/hebdomadaires/mensuelles. |
| P04 | Kanban — plugin Kanban | description du plugin | **Résolu** — **natif** : vue kanban d'une requête TQL groupée par propriété (glisser = modifier la propriété). |
| P05 | Versionnage Git — plugin Git | description du plugin | **natif** : commit/journal/diff/pull/push via `git` du système (libgit2 évité : licence GPLv2 avec exception linking, compatible, mais le binaire système gère mieux les clés SSH). |
| P06 | Modèles avancés — plugin Templater | description du plugin | **natif partiel** : variables, formats de date, curseur, invites, inclusion de modèle. **Justifié** : pas d'exécution de JS arbitraire dans les modèles (sécurité). |
| P07 | Annotation de PDF | plugins d'annotation PDF | **natif** : surlignages et notes sur PDF (pdf.js, Apache-2.0) enregistrés dans une note Markdown compagnon, jamais dans le PDF. |
| P08 | Excalidraw / dessin | plugin Excalidraw | **justifié (après v1)** : Canvas couvre le schéma de notes ; le dessin libre est un produit à part. |
| P09 | Sync payante | plaintes récurrentes | **Résolu** (M8, docs/SYNC.md) : natif, gratuit, E2E, serveur auto-hébergeable (.deb, Docker), P2P sur le réseau local, fusion sans perte. |
| P10 | Publish payant | plaintes récurrentes | **natif, fait (M7)** : export site statique gratuit, hébergeable partout (docs/PUBLISH.md). |
| P11 | Accents ignorés dans suggestion de liens / sélecteur rapide (161 réponses) | forum | **natif** : normalisation Unicode NFD + suppression des diacritiques dans tous les index flous. |
| P12 | Mise à jour automatique des liens quand on renomme un titre ou un bloc (80 réponses) | forum | **natif**. |
| P13 | Lier/intégrer une plage de titres ou de blocs (73 réponses) | forum | **natif** : `![[Note#A..C]]`. |
| P14 | Export PDF sur mobile (111 réponses) | forum | **justifié** : Tessella cible le bureau Ubuntu ; pas d'app mobile en v1. |
| P15 | Taille/alignement/zoom des diagrammes Mermaid (51 + 19 réponses) | forum | **natif**. |
| P16 | Mises à jour automatiques des plugins | forum | **Résolu** (M9, docs/PLUGINS.md) : pas de mise à jour automatique ni de catalogue ; une mise à jour s'installe à la main, et une extension qui demande une permission de plus reste arrêtée jusqu'à ce que la nouvelle liste soit relue et acceptée. Un catalogue avec mises à jour en un clic n'est pas fait : il demanderait un serveur et une signature des extensions. |
| P17 | Comparer les instantanés de récupération | forum | **natif** : diff entre deux versions quelconques. |
| P18 | Désactiver la recherche floue / la ralentir (debounce) | forum | **natif** : réglage « correspondance exacte » ; recherche sans debounce nécessaire car < 50 ms. |
| P19 | Pas d'assistance Markdown dans les maths | forum | **natif**. |
| P20 | Gros vaults lents (démarrage, indexation) | articles, forum « performance » | **natif** : cœur Rust, cache d'index persistant, indexation parallèle. Mesuré dans BENCHMARK_REPORT.md. |
| P21 | Consommation mémoire d'Electron | articles | **natif** : Tauri + WebKitGTK système, pas de Chromium embarqué. |
| P22 | Plugins qui ont un accès total au disque et au réseau | articles sécurité | **Résolu** (M9, ADR 0018) : chaque extension tourne dans un Web Worker sans accès au réseau ni au stockage ; lecture, écriture, éditeur et chaque hôte réseau sont des permissions accordées coffre par coffre, vérifiées à chaque appel. |
| P23 | Licence propriétaire, code fermé | articles | **natif** : GPL-3.0. |
| P24 | Conflits de sync qui perdent des modifications | forum (sync) | **natif** : fusion à trois voies ; en cas de conflit non fusionnable, les deux versions sont gardées dans le fichier avec marqueurs lisibles et l'historique conserve tout. |
| P25 | Paquet Linux : AppImage/Snap/Flatpak, intégration système moyenne | forum Linux | **natif** : `.deb` + dépôt APT signé, suit thème/accent Ubuntu. |
| P26 | Outliner (gérer les listes comme Workflowy) | forum | **natif partiel** : déplacer/indenter/replier des éléments de liste au clavier. |
| P27 | Recherche/remplacement global | forum + plugins | **natif**. |
| P28 | Requêtes dans le graphe (filtrer par propriété) | forum | **natif** : filtres du graphe = TQL. |
| P29 | Pièces jointes orphelines à nettoyer | plugins de nettoyage | **natif** : commande « pièces jointes non utilisées » (déplacement vers la corbeille système). |
| P30 | Liens cassés introuvables | plugins | **natif** : panneau « liens non résolus » avec création en un clic. |
