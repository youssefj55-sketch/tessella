# ROADMAP.md — jalons, dans l'ordre

| Jalon | Contenu | Critère de sortie |
|---|---|---|
| M0 | Recherche : FEATURES, PAIN_POINTS, BENCHMARK_PROTOCOL, ARCHITECTURE, ADR | documents relus, commités |
| M1 | Cœur Rust : parser, vault, index (liens, backlinks, tags, propriétés, tâches), recherche avec opérateurs, écritures atomiques, préservation octet par octet, générateur de vaults, benchmarks du cœur, fuzzing | tests verts, couverture ≥ 85 %, recherche < 50 ms sur 100 000 notes |
| M2 | Application Tauri 2 + UI : éditeur CM6 (source, aperçu en direct, lecture), explorateur, onglets, sélecteur rapide, palette, recherche, backlinks, plan, tags, propriétés | e2e verts sous Xvfb |
| M3 | Paquet .deb : .desktop, MIME, icônes, AppStream, man, lintian, test conteneur Ubuntu vierge (install/lancement/mise à jour/désinstallation), dépôt APT signé (scripts) | lintian sans erreur, test conteneur vert |
| M4 | Historique des versions, surveillance externe + fusion, Git natif, renommage avec mise à jour des liens (fichiers, titres, blocs) | tests d'intégration verts |
| M5 | TQL (tableaux, listes, tâches) **fait** ; notes quotidiennes/périodiques, calendrier, modèles **faits** ; kanban, vues tableau/cartes/liste/calendrier et lecture des `.base` **faits** ; fichiers joints collés/déposés, callouts et Mermaid en aperçu en direct **faits** — **M5 terminé** | tests verts |
| M6 | Graphe WebGL global/local **fait** (ADR 0015, docs/GRAPH.md) — mesuré sans GPU : 32–35 i/s en zoom à 10 000 nœuds, 11,6 i/s à 100 000 ; 60 i/s à vérifier sur un vrai GPU (voir PROGRESS) | 60 i/s à 10 000 nœuds mesurés |
| M7 | Export site statique **fait** (ADR 0016, docs/PUBLISH.md) — 10 000 notes exportées en 1,5 s, recherche du site 0,2 s ; 100 000 notes en 25,5 s (voir PROGRESS) | site généré testé |
| M8 | Sync E2E **fait** (ADR 0017, docs/SYNC.md) : serveur (.deb, Docker), client, P2P LAN, fusion sans perte — 10 000 notes : premier envoi 1,5 s, modification reçue par l'autre appareil en 85 ms (voir PROGRESS) | tests d'intégration verts |
| M9 | Plugins isolés + API typée **fait** (ADR 0018, docs/PLUGINS.md) — démarrage d'une extension mesuré à 7–9 ms (voir PROGRESS) | tests verts |
| M10 | **Fait** (ADR 0019) — axe-core à zéro violation grave, e2e 38/39 (enregistreur audio à vérifier sur un bureau réel, voir PROGRESS) : Canvas, Vim, i18n FR/EN, accessibilité, thème clair/sombre du système (accent fixe depuis décembre 2026), URI, panneaux divisés et fenêtres multiples, export PDF, diapositives, favoris, espaces de travail, raccourcis personnalisés, extraits CSS, rechercher/remplacer dans tout le vault, zoom des diagrammes Mermaid, commentaires `%%` multilignes masqués en aperçu en direct | tests verts |
| M11 | BENCHMARK_REPORT.md, README complet, captures | critères de fin |

## Après le 18 déc. 2026 : à vérifier ou à faire

| Sujet | Pourquoi | Critère |
|---|---|---|
| Notifications du bureau sur un vrai bureau GNOME | testées seulement contre un faux serveur D-Bus | notification vue sur Ubuntu 24.04 avec GNOME |
| Wayland | aucune session Wayland sur la machine de test | captures et e2e sous une session Wayland |
| Choix d'un dossier dans « Ouvrir un autre coffre » | non pilotable sous Xvfb sans gvfs | dossier choisi et ouvert sur un vrai bureau |
| Mesures sur un poste réel avec GPU | machine de mesure sans GPU, partagée | graphe à 60 i/s à 10 000 nœuds mesuré ou réfuté |
| Démarrage à froid < 1 s à 10 000 notes | 1,35 s mesurés | moins de 1 s, ou preuve que c'est impossible |
| p99 de la frappe | 52 ms dans une note de 10 000 lignes, contre 19 ms pour une page vide | p99 proche du plancher de WebKit |
| RAM < 250 Mo | impossible avec WebKitGTK (205 Mio pour une page vide) | demanderait une interface native : refonte, non prévue |
| Mesures de performance en arm64 | paquets testés en émulation seulement | mesures sur du vrai matériel arm64 |
