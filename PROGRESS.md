# Avancement

Ce fichier est mis à jour à la fin de chaque jalon (voir ROADMAP.md). Les chiffres sont
mesurés, jamais estimés ; les résultats bruts sont dans `bench-results/`.

## Machine de mesure (jalon M1)

Conteneur Ubuntu 24.04.5, 4 cœurs Intel Xeon 2,1 GHz, 15 Go de RAM, disque virtuel.
Rust 1.97 (profil release, LTO thin). Vaults synthétiques produits par
`tessella-bench gen` (graine fixe), voir BENCHMARK_PROTOCOL.md.

## M0 — Phase 0 : terminé

FEATURES.md (F01–F116), PAIN_POINTS.md (P01–P30), BENCHMARK_PROTOCOL.md, CLEANROOM.md,
ARCHITECTURE.md, ROADMAP.md, ADR 0001–0008.

## M1 — Cœur Rust : terminé

Crate `tessella-core` (sans dépendance graphique, `#![forbid(unsafe_code)]`) :

- analyse Markdown (CommonMark + GFM via pulldown-cmark, plus wikilinks, intégrations,
  tags, identifiants de blocs, tâches, commentaires `%%`, frontmatter YAML typé) ;
- index : identifiants stables, chaînes internées, liens résolus avec les mêmes règles
  qu'un vault Obsidian (chemin absolu, relatif, nom le plus proche), rétroliens, liens non
  résolus, mentions non liées, tags hiérarchiques, propriétés, tâches ;
- recherche plein texte avec opérateurs (`tag:`, `path:`, `file:`, `line:`, `section:`,
  `task-todo:`, `[prop:valeur]`, comparaisons, regex, OR, négation, guillemets) ;
- cache d'index hors du vault (somme de contrôle, réouverture incrémentale) ;
- historique des versions hors du vault (dédupliqué, compressé, rétention configurable,
  diff, restauration) et fusion à trois voies ;
- surveillance du dossier (modifications externes, renommages, suppressions) qui ignore
  ses propres écritures ;
- écritures atomiques (fichier temporaire, fsync, renommage, fsync du dossier) ;
- renommage et déplacement de notes et de dossiers, renommage de titres et
  d'identifiants de blocs, avec réécriture minimale des liens (wikilinks, liens Markdown
  encodés ou entre chevrons, intégrations, alias, sous-chemins) ; aperçu avant
  application, refus si un fichier a changé entre-temps ;
- édition de propriétés (ajout, modification, suppression, renommage de clé, renommage
  dans tout le vault) qui ne touche que les lignes concernées et vérifie le résultat en
  le relisant.

### Tests

- 74 tests unitaires, 2 tests d'intégration de préservation octet par octet (vault avec
  CRLF, BOM, fichier Latin-1, binaires, `.obsidian/`, frontmatter invalide), 5 tests de
  fuzzing par propriétés (analyse Markdown, analyse Unicode arbitraire, requêtes,
  éditions de propriétés, renommages sur des vaults aléatoires).
- Fuzzing long : 20 000 cas par propriété, aucun échec après corrections (deux défauts
  trouvés et corrigés : guillemets YAML insuffisants pour `a:` et `,`).
- Couverture des lignes du cœur : **93,3 %** (cargo-llvm-cov), objectif ≥ 85 %.
- clippy sans avertissement, rustfmt.

### Mesures du cœur (médianes, sans interface)

| Vault | Indexation complète | RSS après indexation | Réouverture depuis le cache | RSS après réouverture | Requête la plus lente (18 requêtes) |
|---|---|---|---|---|---|
| 1 000 notes | 76 ms | 43 Mo | 12 ms | 8,5 Mo | 1,6 ms |
| 10 000 notes | 781 ms | 114 Mo | 132 ms | 38 Mo | 2,2 ms |
| 100 000 notes (378 Mo de texte) | 10,1 s | 403 Mo | 1,24 s | 313 Mo | 19,4 ms |

Objectif « recherche < 50 ms sur 100 000 notes » : atteint (19,4 ms pour la pire requête
mesurée, un mot de deux lettres qui correspond à presque tout le vault).

Ces chiffres ne comparent rien encore : la comparaison avec Obsidian (démarrage, RAM,
latence de frappe, graphe) se fait au niveau de l'application, aux jalons suivants, et
sera rapportée dans BENCHMARK_REPORT.md.

### Limites connues

- Les fichiers qui ne sont pas en UTF-8 sont lus (de façon tolérante) et indexés, mais
  jamais réécrits ; un renommage signale leurs liens au lieu de les modifier.
- Les liens Markdown « par référence » (`[a][ref]`) sont signalés lors d'un renommage
  plutôt que modifiés.

## M2 — Application et éditeur : terminé

Crate `tessella-app` (Tauri 2) et interface `ui/` (TypeScript strict, CodeMirror 6, sans
framework, voir ADR 0009) :

- ouverture d'un vault (dossier, ou fichier `.md` passé en argument : le vault est
  trouvé en remontant jusqu'à `.tessella/` ou `.obsidian/`), vaults récents, état des
  onglets et des barres latérales gardé par vault ;
- éditeur avec aperçu en direct (balises masquées hors de la ligne du curseur, liens,
  cases à cocher cliquables, formules KaTeX, propriétés affichées en tableau), mode
  source, mode lecture (rendu du cœur, callouts, mermaid, coloration du code) ;
- complétion des liens `[[`, des titres `[[note#` et des tags ; raccourcis de mise en
  forme ;
- arbre de fichiers accessible au clavier avec glisser-déposer, onglets avec historique
  précédent/suivant, sélecteur rapide flou (alias compris), palette de commandes ;
- panneaux : recherche (avec durée affichée), tags, liens (rétroliens, sortants, mentions
  non liées avec bouton « Lier »), plan, propriétés typées, historique des versions avec
  diff et restauration ;
- renommage depuis le titre avec mise à jour des liens, suppression vers la corbeille du
  système, nouvelle note ;
- enregistrement automatique avec fusion à trois voies si un autre programme a modifié le
  fichier ; mise à jour de la note ouverte quand elle change sur le disque ;
- réglages : langue (français, anglais, système), thème clair/sombre/système, couleur
  d'accent avec contraste vérifié (WCAG 4,5:1), taille du texte, largeur de lecture,
  numéros de ligne, correcteur, médias distants désactivés par défaut ;
- sécurité : CSP stricte, protocole `asset:` limité au dossier du vault, aucun accès
  réseau sauf images distantes si l'utilisateur l'active.

### Tests

- Interface : 31 tests unitaires (vitest + jsdom) ; tsc et eslint strict sans erreur.
- Application : 7 tests Rust, clippy sans avertissement.
- Bout en bout (ADR 0010) : **17 scénarios sur le binaire release, 17 réussis** (trois
  exécutions de suite) : ouverture par argument, aperçu en direct, frappe enregistrée sur
  le disque, case cochée, sélecteur Ctrl+O, lien suivi et retour Alt+←, rétroliens et
  mentions, recherche Ctrl+Maj+F, renommage qui réécrit les liens, modification externe,
  fusion avec une modification externe, mode lecture Ctrl+E, fichier Latin-1 en lecture
  seule et intact, Ctrl+N puis suppression vers la corbeille, historique hors du vault,
  langue et thème, nom accessible de chaque contrôle.
- Défauts trouvés par ces tests et corrigés : nouvelle note créée sans point avant
  l'extension, panneau de liens dessiné deux fois lors de rafraîchissements rapprochés,
  cases à cocher sans nom accessible, langage d'un bloc de code coloré comme un tag.
- Couverture des lignes du cœur : **93,5 %**. Couverture des lignes de l'interface par
  les tests unitaires : 38 % (le reste, `app.ts` et les panneaux, est couvert par les
  tests de bout en bout).
- Licences : 693 dépendances (Rust et npm), toutes compatibles GPL-3.0
  (`scripts/third_party.py --check`).

### Captures

`docs/screenshots/` : aperçu en direct, sélecteur rapide, recherche, mode lecture,
thème sombre en français.

### Limites connues (traitées aux jalons indiqués)

- Coller ou déposer une image ou un fichier joint dans l'éditeur : M5.
- Callouts et commentaires sur plusieurs lignes rendus dans l'aperçu en direct (ils le
  sont en mode lecture) : M5.
- Couleur d'accent du système lue depuis GNOME : M3 (intégration Ubuntu).
- Canvas : M11.
- Mesures de l'application entière (démarrage à froid, RAM au repos, latence de frappe)
  et comparaison avec Obsidian : au jalon des mesures, dans BENCHMARK_REPORT.md.

## Prochain jalon

M3 : paquet .deb et intégration Ubuntu.
