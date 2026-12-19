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

## Après le 19 déc. 2026 : à vérifier ou à faire

| Sujet | Où on en est | Critère |
|---|---|---|
| Mesures sur un poste réel avec GPU | machine de mesure sans GPU, partagée ; `scripts/bench/user-machine.sh` prêt | graphe à 60 i/s à 10 000 nœuds mesuré ou réfuté ; frappe et démarrage mesurés à vide |
| Démarrage à froid < 1 s à 10 000 notes | 1 584 ms sur machine chargée, 1 345 ms à vide le 17 déc. ; WebKit seul prend 599 ms | moins de 1 s, ou preuve que c'est impossible avec WebKitGTK |
| Frappe p99 < 25 ms dans une note de 10 000 lignes | 34 ms sur machine chargée (réf. 0.1.2 : 76 ms) | mesure à vide, sur la VM puis sur un vrai poste |
| Graphe : retrouver les i/s perdus avec la nouvelle mise en page | coût par pixel sans GPU, deux essais sans effet | mesure avec GPU d'abord |
| Session GNOME réelle sous Wayland | testé dans mutter et weston sans écran | e2e dans une vraie session |
| arm64 sur du vrai matériel | paquets testés en émulation seulement | installation et mesures sur une machine arm64 |
| RAM à 100 000 notes | 772 Mio au repos ; l'index Rust et la liste des fichiers en tiennent l'essentiel | ne garder en mémoire que ce que l'interface affiche : demande un changement de structure de l'index |
| RAM < 250 Mo à 10 000 notes | impossible avec WebKitGTK (205 Mio pour une page vide) | demanderait une interface native : refonte, non prévue |
| Publication (GitHub, dépôt APT, vraie clé) | tout est préparé, rien n'est publié | décisions de l'utilisateur, docs/RELEASE.md |
| Raccourcis quand le focus est dans un PDF intégré | les touches restent dans le PDF (cadre d'une autre origine) | raccourcis actifs, ou PDF intégré affiché par la visionneuse de Tessella |
