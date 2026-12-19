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

- ~~Commentaires `%%…%%` sur plusieurs lignes masqués dans l'aperçu en direct~~ : fait en M10.
- ~~Couleur d'accent du système lue depuis GNOME~~ : fait en M10.
- ~~Canvas~~ : fait en M10.
- Mesures de l'application entière (démarrage à froid, RAM au repos, latence de frappe)
  et comparaison avec Obsidian : M11, dans BENCHMARK_REPORT.md.

## M3 — Paquet .deb et intégration Ubuntu : terminé

`packaging/build-deb.sh` produit `tessella_<version>_<arch>.deb` (amd64 natif, arm64 en
compilation croisée) :

- binaire strippé dans `/usr/bin`, fichier `.desktop` (FR/EN, `MimeType=text/markdown`,
  ouverture des `.md` depuis Fichiers), métadonnées AppStream, icônes 16 à 512 px et SVG,
  page de manuel `tessella(1)`, copyright DEP-5, changelog, `THIRD_PARTY.md` ;
- dépendances calculées par `dpkg-shlibdeps` (WebKitGTK 4.1, GTK 3…), `git` et
  `gstreamer1.0-plugins-good` recommandés ;
- ligne de commande : `--help`, `--version`, `tessella <dossier|fichier.md>`, options GTK
  ignorées, code 2 pour une option inconnue.

### Vérifications

- lintian `--fail-on error,warning` : aucune erreur ni avertissement (amd64 et arm64),
  une seule surcharge documentée (faux positif « libyaml embarquée » : yaml-rust2 reprend
  ses messages d'erreur). `desktop-file-validate` sans remarque ; `appstreamcli validate` :
  un seul avertissement, pas d'URL de site, car aucune adresse publique n'existe encore.
- Test en conteneur vierge (`packaging/test-deb-container.sh`) : installation, page de
  manuel, type MIME et icônes enregistrés, lancement sous écran virtuel avec une fenêtre
  « Tessella » sur un vault, vault inchangé à l'octet près, mise à jour 0.1.0 → 0.1.1,
  purge sans fichier restant :
  - amd64 : **réussi sur Ubuntu 24.04.5 LTS et 26.04.1 LTS** ;
  - arm64 (sous émulation qemu) : **réussi sur Ubuntu 24.04.5 LTS** ; **réussi sur Ubuntu 26.04.1 LTS** (installation, lancement sur un vault, mise à jour 0.1.0 → 0.1.1, désinstallation sans fichier restant ; sous qemu).
- Dépôt APT signé (`packaging/apt-repo.sh`, `test-apt-repo.sh`) : dépôt construit avec
  `apt-ftparchive`, signé avec une clé jetable créée pour le test, installé puis mis à jour
  par `apt` dans un conteneur ; une clé absente est bien refusée. La vraie clé et
  l'hébergement du dépôt restent à choisir par le propriétaire : rien n'a été signé avec
  une vraie clé ni publié.
- CI écrite (`.github/workflows/ci.yml`) : format, clippy, couverture ≥ 85 %, contrôle de
  performance, licences, interface, bout en bout, paquet, tests en conteneur amd64 et
  arm64. Aucun dépôt GitHub n'est relié : elle a été exécutée localement, étape par étape.

## M4 — Historique, fusion, Git natif, renommages : terminé

L'historique hors du vault, la surveillance externe et la fusion à trois voies étaient
faits en M1/M2. Ajouts de M4 :

- **Git natif** (ADR 0011) : panneau Git (branche suivie, en avance/en retard, liste des
  modifications cliquables, message, Commit, Synchroniser, commits récents), création de
  dépôt sur demande, commits Git d'une note dans son panneau Historique avec diff et
  restauration, commandes de palette, commit automatique optionnel (5 à 60 min) suivi ou
  non d'une synchronisation. Synchronisation sans perte : fusion ligne par ligne, sinon
  copie de conflit de la version distante, commitée. Vault en sous-dossier d'un dépôt :
  seul le vault est commité.
- **Renommer un titre** (F2 ou clic droit dans le plan, ou palette), **un identifiant de
  bloc** `^id` et **une propriété dans toutes les notes**, avec mise à jour de tous les
  liens et rapport des liens non modifiables.

### Tests

- Cœur : 88 tests unitaires (dont 6 pour Git sur de vrais dépôts : deux clones et un dépôt
  nu, même note modifiée des deux côtés, suppression contre modification, vault en
  sous-dossier) + 2 préservation d'octets + 7 fuzz. Couverture des lignes : **93,4 %**.
- Le fuzz a trouvé un faux positif dans son propre contrôle (texte échappé dans un
  attribut entre guillemets) : contrôle corrigé, cas ajouté en test de régression.
- Interface : 36 tests unitaires (5 nouveaux pour le panneau Git).
- Bout en bout : **19/19** sur le binaire release (deux exécutions de suite), dont
  renommage d'un titre et d'un bloc avec liens réécrits, et Git : création du dépôt depuis
  l'interface, commit, puis synchronisation réelle avec un autre clone (réception de sa
  modification dans la note ouverte, envoi de la modification locale).
- Capture : `docs/screenshots/git-panel.png`.

## M5 — Requêtes et organisation : terminé

### Fait : TQL, blocs de requête et tâches (ADR 0012, docs/TQL.md)

- Langage TQL écrit par le cœur Rust (`tql.rs`) : `TABLE [WITHOUT ID]`, `LIST`, `TASK`,
  `FROM` (tags, dossiers, `[[liens]]`, `outgoing([[…]])`, recherche, `and`/`or`/`-`),
  `WHERE` (comparaisons, `contains`, dates, durées, 26 fonctions), `SORT`, `GROUP BY`,
  `LIMIT`. Champs `file.*`, propriétés du frontmatter et champs en ligne, champs de tâche
  (`due`, `scheduled`, `start`, `done`, `priority`, `recurrence`, `tags`…). Messages
  d'erreur en clair avec la position. Pas d'exécution de JavaScript.
- Blocs ```` ```tql ````, ```` ```query ```` et ```` ```dataview ```` rendus en aperçu en
  direct et en mode lecture, avec liens cliquables (Ctrl+clic : nouvel onglet) ; résultats
  rafraîchis après chaque enregistrement ou modification externe.
- Cocher une tâche dans un résultat modifie la note source (même ouverte ailleurs), ajoute
  `✅ date` et vérifie d'abord que la ligne n'a pas changé ; aucun autre octet modifié.

### Fait : notes périodiques, calendrier et modèles (ADR 0013, docs/TEMPLATES.md)

- Notes du jour, de la semaine, du mois, du trimestre et de l'année : dossier, format de
  date et modèle propres à chaque période ; semaine commençant le lundi (ISO) ou le
  dimanche ; ouverture de la note du jour au démarrage en option.
- Formats de date écrits par le cœur (`periodic.rs`) : jetons usuels (`YYYY`, `MMMM`,
  `dddd`, `Do`, `gggg-[W]ww`, `Q`…), noms FR/EN, lecture stricte d'un nom de fichier
  (un fichier n'est reconnu que s'il redonne exactement le même nom).
- Panneau calendrier dans la barre latérale droite : un point par tranche de 250 mots,
  un cercle pour les tâches ouvertes, numéros de semaine cliquables, titre du mois
  cliquable, navigation complète au clavier, noms lus par Orca.
- Modèles (`template.rs`) : `{{title}}`, `{{date[±N][:format]}}`, `{{time}}`, `{{now}}`,
  `{{cursor}}`, `{{prompt:…}}`, `{{choice:…}}`, `{{previous}}`, `{{next}}` ; insertion au
  curseur (Alt+T) qui fusionne les propriétés ; nouvelle note depuis un modèle (Alt+N).
- Commandes : Alt+D (aujourd'hui), hier, demain, Alt+Maj+←/→ (note voisine existante),
  période précédente/suivante, semaine, mois, trimestre, année.
- Réglages rangés hors du vault (`$XDG_CONFIG_HOME/tessella/vaults/<id>.json`).

### Fait : vues tableau, cartes, liste, kanban, calendrier et fichiers `.base` (ADR 0014, docs/VIEWS.md)

- Une requête TQL précédée de lignes `// vue: kanban`, `// colonnes: …`, `// date: …`,
  `// image: …` devient une vue : tableau dont les cellules de propriétés se modifient
  sur place (Entrée ou double clic, Échap annule), cartes avec image de couverture tirée
  du vault (jamais d'Internet), liste, kanban regroupé par une propriété, calendrier du
  mois sur une propriété date.
- Kanban : déplacer une carte (glisser-déposer, ou Alt+←/→ au clavier avec annonce)
  change la propriété dans la note, sans toucher aux autres octets ; ordre des colonnes
  fixé par `// colonnes:`, colonnes vides gardées.
- Fichiers `.tql` : plusieurs vues séparées par `---`, onglets au clavier, source
  modifiable dans l'onglet (Ctrl+S). Commande « Nouvelle vue ».
- Fichiers `.base` d'Obsidian (format public décrit dans sa documentation) : lus et
  affichés en lecture seule, jamais réécrits. Filtres `and`/`or`/`not`, formules,
  noms d'affichage, colonnes, tri, regroupement, limite, vues tableau, cartes et liste.
  Ce qui ne se traduit pas est signalé dans la vue, sans échec silencieux. Bouton
  « Enregistrer comme vue Tessella » qui crée un `.tql` à côté.

### Fait : pièces jointes collées ou déposées (docs/ATTACHMENTS.md)

- Coller ou déposer un ou plusieurs fichiers dans une note les enregistre dans le vault
  (écriture atomique, jamais de remplacement : un numéro est ajouté) et insère le lien à
  l'endroit du curseur ou du dépôt. Les octets passent en corps brut entre l'interface
  et le cœur, sans encodage JSON.
- Réglage par vault, hors du vault : racine, dossier de la note, sous-dossier ou dossier
  fixe ; lien wiki ou Markdown relatif. Un dossier hors du vault est refusé.
- Une image de capture d'écran reçoit un nom daté ; un fichier déposé garde son nom ;
  les caractères qui casseraient un lien sont remplacés.

### Fait : encadrés et diagrammes en aperçu en direct

- Les encadrés (`> [!type]`) et les blocs Mermaid sont dessinés dans l'aperçu en direct
  comme en mode lecture ; la source réapparaît sous le curseur ou avec le bouton `</>`.
- Encadrés repliables (`+`/`-`) à la souris et au clavier, en lecture comme en direct ;
  dans un encadré, les cases à cocher modifient la ligne de la note et les liens
  s'ouvrent.
- Défauts trouvés par le test de bout en bout et corrigés : un clic sur un lien d'un
  bloc dessiné faisait quitter l'application à la vue web (le comportement par défaut
  du lien n'était pas annulé) ; les cases à cocher du mode lecture n'avaient pas de nom
  pour les lecteurs d'écran (elles portent maintenant le texte de la tâche).

### Tests et mesures

- Pièces jointes : 3 tests unitaires du cœur (dossiers, noms, liens), 1 test de
  l'application (nom libre, sous-dossier, lien Markdown, dossier hors du vault refusé
  sans rien écrire), 4 tests d'interface, 1 test de bout en bout (une image collée
  enregistrée à l'octet près et affichée, un PDF déposé). Couverture : attach.rs 94,6 %.
- Encadrés et diagrammes : 3 tests d'interface, 1 test de bout en bout (encadré replié
  puis ouvert, case cochée sans autre octet modifié, source affichée, diagramme dessiné,
  lien suivi sans quitter l'application).
- Vues : 3 tests unitaires du cœur (lecture des options, traduction des `.base` et
  exécution sur un vault réel), 2 fuzz (`.base` quelconques et expressions aléatoires,
  40 000 cas : le fuzz a trouvé deux traductions invalides, `!` devant une comparaison
  et `hasLink` dans une égalité, corrigées), 7 tests d'interface, 1 test de bout en bout
  (déplacement au clavier vérifié dans le fichier, cellule modifiée, `.base` affiché avec
  son nom de colonne, erreur claire pour une formule non traduite, enregistrement en
  `.tql`). Le test de bout en bout a aussi révélé un kanban écrasé à la largeur d'une
  colonne : corrigé et vérifié. Couverture : bases.rs 91,4 %, views.rs 99,0 %, cœur 92,7 %.
- Notes périodiques et modèles : 7 tests unitaires du cœur, 2 fuzz (formats et
  modèles quelconques, 40 000 cas sans panique, aller-retour format → lecture vérifié),
  1 test de l'application, 8 tests d'interface, 1 test de bout en bout (réglages, invite
  du modèle, note du jour, calendrier, note de la semaine, insertion d'un modèle).
  Couverture : periodic.rs 89,6 %, template.rs 96,1 %, cœur 92,7 %.
- Cœur : 110 tests unitaires (8 pour TQL), 13 fuzz dont 2 pour TQL qui génèrent des
  requêtes aléatoires (aucune panique sur 20 000 cas). Le fuzz a trouvé un découpage au
  milieu d'un caractère UTF-8 dans la lecture rapide des champs de tâche : corrigé.
  Couverture des lignes du cœur : **92,8 %** (tql.rs 89,4 %).
- Application : 12 tests ; interface : 69 tests (11 pour les blocs de requête, 8 pour le calendrier et les modèles, 7 pour les vues, 7 pour les pièces jointes et les encadrés).
- Bout en bout : **24/24** sur le binaire release (22/22 avant les pièces jointes et les encadrés, 21/21 avant les vues, 20/20 avant les notes périodiques), dont un bloc tableau et un bloc de
  tâches réels, une tâche cochée dans une autre note, et la navigation par lien.
- Sur 100 000 notes et 349 000 tâches (médianes, `tessella-bench tql`) : 43 à 78 ms pour
  les requêtes sur les propriétés, liens et groupes, 12 ms avec `FROM #tag … LIMIT 50`,
  56 ms pour `TASK WHERE !completed`, 112 ms pour `TASK WHERE due <= …` (lecture des dates
  de chaque tâche, 280 ms avant optimisation).
- Captures : `docs/screenshots/query-blocks.png`, `docs/screenshots/calendar.png`,
  `docs/screenshots/views-kanban.png`, `docs/screenshots/live-callouts.png`.

### Reste après M5

~~Zoom et déplacement des diagrammes Mermaid (F45, « meilleur »)~~ : fait en M10.

## M6 — Graphe global et local : terminé (ADR 0015, docs/GRAPH.md)

### Fait

- Cœur : `graph.rs` construit le graphe à partir de l'index (notes, pièces jointes, liens
  non résolus, étiquettes avec leurs niveaux), filtré avec la syntaxe de la recherche,
  avec groupes de couleur (le premier qui correspond) et graphe local par parcours en
  largeur (profondeur, liens entrants et sortants). Les erreurs de syntaxe d'un filtre ou
  d'un groupe sont affichées, jamais ignorées.
- Interface :
  - disposition par forces (Barnes–Hut) dans un Web Worker ;
  - rendu WebGL2 instancié, avec un repli Canvas 2D ;
  - noms sans chevauchement ;
  - graphe global dans un onglet (Ctrl+G) et graphe local dans la barre de droite
    (Ctrl+Maj+G) ;
  - réglages par vault hors du vault : filtre, affichages, groupes, taille, forces,
    profondeur.
- Clavier et lecteur d'écran : les flèches vont de nœud lié en nœud lié, Entrée ouvre,
  chaque déplacement est annoncé (nom, type, nombre de liens, voisins).
- Qualité adaptative : quand les images arrivent à moins d'environ 45 par seconde
  pendant un mouvement, le rendu s'allège automatiquement.
  - Les liens sont dessinés en résolution réduite.
  - Sur un très grand graphe, seul un échantillon régulier de 60 000 liens est dessiné.
  - Pendant un zoom ou un déplacement, l'image des liens est déplacée au lieu d'être
    redessinée.
  - Une image exacte est dessinée dès que la vue s'arrête.
- Défauts trouvés par les tests et corrigés :
  - Ctrl+Maj+G ouvrait aussi la recherche de l'éditeur, et Ctrl+G sa recherche suivante.
    Ces raccourcis de l'éditeur sont laissés aux commandes de l'application ; F3 reste
    disponible.
  - Le graphe gardait pour lui des raccourcis avec Ctrl (Ctrl+0, Ctrl+−).
  - Au changement de langue, un dialogue ouvert pendant la réouverture des onglets était
    refermé.
  - Le panneau du graphe local de l'ancienne disposition n'était pas libéré.

### Tests

- Cœur : 6 tests de `graph.rs` (filtres, options, groupes, profondeur et sens du graphe
  local, options JSON partielles). Couverture de `graph.rs` : 99,2 % ; cœur : 92,9 %.
- Interface : 20 tests du graphe.
  - Disposition : convergence, déterminisme, points confondus, nœud épinglé, erreur de
    Barnes–Hut contre le calcul exact (médiane < 5 %).
  - Moteur et worker, caméra, sélection au clavier, noms sans chevauchement.
  - Échantillon des liens, qualité adaptative.
  - Onglet du graphe et graphe local avec de fausses réponses du cœur.
  - Total : 89 tests d'interface.
- Bout en bout : **25/25** sur le binaire release.
  - Le graphe est rendu en WebGL2 et sa disposition tourne dans un worker.
  - Navigation au clavier annoncée et note ouverte avec Entrée.
  - Graphe local de la note ouverte.
  - Pas de recherche de l'éditeur ouverte par le raccourci.
  - Captures : `docs/screenshots/graph.png`, `docs/screenshots/local-graph.png`.

### Mesures

Conteneur sans GPU (pas de `/dev/dri`) : WebGL passe par le rasteriseur logiciel de Mesa,
sous Xvfb, fenêtre 1600×1000, 4 cœurs. C'est un cas défavorable ; aucune mesure sur un
vrai GPU n'a pu être faite ici. Résultats bruts : `bench-results/graph-*.json`
(`ui/e2e/graph-bench.mjs`).

Construction du graphe dans le cœur (`tessella-bench graph`, médianes) :

| Vault | Graphe global | Avec étiquettes et liens non résolus | Graphe local, profondeur 2 |
|---|---|---|---|
| 10 000 notes | 8,5 ms (10 000 nœuds, 59 197 liens) | 18 ms | 10,9 ms |
| 100 000 notes | 75 ms (100 000 nœuds, 596 746 liens) | 167 ms | 109 ms (73 024 nœuds) |

Dans l'application (rendu logiciel) :

| Vault | Graphe affiché | Pendant la disposition | Disposition stable après | Zoom sur graphe stable | Sélection au clavier |
|---|---|---|---|---|---|
| 10 000 notes | 0,7 à 1,5 s | 15 i/s | 6,9 s | 32 à 35 i/s, image 12 ms (p95 17 ms) | 93 à 112 ms |
| 100 000 notes | 3,9 s | 6,8 i/s | 122 s | 11,6 i/s, image 56 ms (p95 73 ms) | 0,5 s |

Avant les optimisations, le zoom sur 10 000 nœuds tournait à 8 i/s, avec 100 ms par
image. Le gain vient des étapes suivantes :

- sans anticrénelage matériel : 17 i/s ;
- liens en résolution réduite : 21 i/s ;
- image des liens déplacée pendant le zoom : 32 à 35 i/s.

À 100 000 nœuds, pendant la disposition, l'échantillon de liens fait passer le graphe
de 1,6 à 6,8 i/s.

### Ce qui reste

- **L'objectif de 60 i/s avec 10 000 nœuds n'est pas vérifié.** Sans GPU, le zoom
  atteint 32 à 35 i/s. Le temps de dessin (12 ms) est sous le budget de 16 ms d'une
  image ; l'écart vient de la présentation des images par la vue web sous Xvfb. Il faut
  une mesure sur une machine Ubuntu avec un vrai GPU.
- À 100 000 nœuds, le graphe reste utilisable (zoom à 11 i/s en rendu logiciel), mais la
  disposition met 2 minutes à se stabiliser, à 0,4 s par pas.
- Pistes, non faites :
  - disposition en Rust compilé en WebAssembly, ou en plusieurs workers ;
  - première position des nœuds par dossier ;
  - transfert binaire du graphe au lieu de JSON (10 Mo à 100 000 nœuds).

## M7 — Publication en site statique : terminé (ADR 0016, docs/PUBLISH.md)

### Fait

- Export d'un vault en site HTML statique par le cœur Rust (`publish.rs`), sans
  service payant ni compte : commande « Publier le site » dans l'application et
  `tessella publish` en ligne de commande (page de manuel mise à jour).
- Sélection : par défaut, seules les notes avec `publish: true` partent ; option
  « toutes les notes » avec filtre. Un lien vers une note non publiée devient du texte
  simple, sans nom de cible dans la page ; un lien mort aussi. Les requêtes TQL sont
  exécutées au moment de l'export.
- Contenu : liens résolus en chemins relatifs, encadrés repliables, KaTeX, coloration du
  code, Mermaid, backlinks, propriétés, pages de tags, graphe, recherche côté client.
  Le site marche ouvert depuis `file://` et sur tout hébergeur statique ; chaque page
  porte une politique de sécurité (CSP) et ne charge rien hors du dossier.
- Sortie atomique (dossier temporaire puis échange) et déterministe ; pages rendues en
  parallèle et écrites au fil de l'eau.
- Grands sites : au-delà de 40 Mo de texte, l'index de recherche garde le début de
  chaque note et un index de mots par préfixe, chargé à la demande, couvre le reste.
- Licences de toutes les bibliothèques embarquées (112 paquets) copiées dans
  `_site/LICENSES.txt`.
- Boîte de dialogue « Publier » : aperçu du nombre de notes, dossier de sortie, options,
  bouton pour ouvrir le site exporté.

### Tests

- Cœur : 6 tests d'export (confidentialité des liens, h1 unique, index de mots,
  coupe des textes aux limites de caractères). Couverture `publish.rs` 93,94 % des
  lignes ; cœur 92,97 %.
- Application : test d'ouverture limité aux sites exportés.
- UI : tests vitest du dialogue et de la recherche du site.
- e2e application : export depuis le dialogue (26/26).
- e2e site (`ui/e2e/site.mjs`, MiniBrowser) : fichiers attendus, aucun texte privé,
  liens, encadrés, maths, code, Mermaid, backlinks, recherche, graphe, aucune requête
  hors du dossier.

### Mesures

Export par le cœur (`tessella-bench publish`, médiane) :

| Vault | Export | Taille | Mémoire max |
|---|---|---|---|
| 1 000 notes | 125 ms | 12 Mo | 51 Mo |
| 10 000 notes | 1,5 à 1,7 s | 130 Mo | 137 Mo |
| 100 000 notes | 25,5 s | 1,08 Go | 1 014 Mo |

Site ouvert dans MiniBrowser (rendu logiciel, `ui/e2e/site-bench.mjs`) :

| Mesure | 10 000 notes | 100 000 notes |
|---|---|---|
| Page de note prête (DOMContentLoaded) | 7 ms | 8 ms |
| Page de note chargée | 87 ms | 472 ms |
| Ouverture de la recherche | 1,1 s | 1,6 s |
| Requête (saisie comprise) | 191 à 216 ms | 344 à 410 ms |
| Page du graphe | 0,4 s | 4,0 s |

Les requêtes trouvent le bon nombre de notes (1, 10 et 100) aux deux tailles.

### Ce qui reste

- À 100 000 notes, l'export prend 25 s et 1 Go de mémoire ; les données de navigation
  pèsent 5,3 Mo et retardent l'événement `load` (472 ms).
- Au-delà de 40 Mo de texte, la recherche trouve les mots par leur début seulement,
  hors du début de chaque note.
- Un site minimal pèse 7,7 Mo à cause de KaTeX, Mermaid et des langages de code.
- Pas encore de thème personnalisable pour le site.

## M8 — Synchronisation chiffrée de bout en bout : terminé (ADR 0017, docs/SYNC.md)

### Fait

- Nouveau crate `tessella-sync` (Rust, `#![forbid(unsafe_code)]` pour la bibliothèque) :
  - entrées chiffrées (XChaCha20-Poly1305 après compression zstd), identifiants
    blake3 avec clé, clé maîtresse Argon2id puis sous-clés ;
  - requêtes signées Ed25519 ; le serveur ne garde que la clé publique ;
  - journal en ajout seul avec somme de contrôle par enregistrement, réparé au démarrage
    après une coupure ;
  - fusion à trois voies sans perte : copie de conflit quand les modifications se
    recouvrent, une modification l'emporte sur une suppression ;
  - garde contre les suppressions massives (plus de la moitié du coffre et au moins
    20 fichiers), vérifiée avant toute écriture ;
  - les dossiers cachés (`.git`, `.obsidian`…) ne sont jamais synchronisés.
- Serveur `tessella-sync-server` : options `--data`, `--listen`, `--workers`, `--ping`,
  code d'invitation (`TESSELLA_INVITE`), arrêt propre sur SIGINT/SIGTERM.
  - Image Docker non root (119 Mo) avec vérification de santé, `compose.yaml` avec
    Caddy pour HTTPS.
  - Paquet `tessella-sync-server` séparé de l'application : unité systemd durcie
    (utilisateur dynamique, système en lecture seule), page de manuel, lintian propre.
- Réseau local sans serveur : annonce et découverte mDNS (`_tessella._tcp`), étiquette
  tirée de la clé du coffre, chaque appareil sert son propre journal.
- Code pour rejoindre (`TSL1-…`) avec somme de contrôle ; il ne contient aucun secret.
- Application :
  - panneau Synchro (activer, rejoindre, état, conflits, réglages, code, désactiver) ;
  - indicateur dans la barre d'état et commande « Synchroniser maintenant » ;
  - synchro au démarrage, 3 s après une modification, à intervalle régulier et à la
    demande ;
  - chaque version écrite par la synchro, et la version locale qu'elle remplace, entrent
    dans l'historique de la note.
- Ligne de commande : `tessella sync join|now|status|code` ; pages de manuel
  `tessella(1)` et `tessella-sync-server(1)`.

### Tests

- `tessella-sync` : 21 tests unitaires, 2 du serveur, 16 d'intégration (fusions,
  conflits, suppressions, coupures, mauvaise phrase secrète, horloge décalée, garde
  contre les suppressions massives, premier envoi en plusieurs lots), 2 sur le réseau
  local réel (mDNS), 1 contre un serveur externe (passé contre l'image Docker, 200 notes).
  Couverture : 92,34 % des lignes.
- Application : 3 tests du service de synchro (deux coffres par un serveur, avec
  historique et index ; boucle au démarrage, après modification et à la demande ; échec
  rapporté sans plantage) et tests de la ligne de commande.
- UI : 6 tests vitest du panneau.
- e2e application (27/27) : synchro mise en place depuis l'interface, aucun texte clair
  dans les données du serveur, octets identiques sur un second appareil (y compris un
  fichier Latin-1), `.git` non synchronisé, modification distante reçue dans l'éditeur,
  modification locale envoyée seule.
- Paquet serveur : installé dans un conteneur Ubuntu 24.04 qui démarre systemd ; le
  service démarre sous un utilisateur dynamique, lit son code d'invitation, répond,
  s'arrête et se désinstalle proprement (`packaging/test-server-deb.sh`). Sur Ubuntu
  26.04, installé, lancé et arrêté à la main, unité validée par `systemd-analyze verify`.

### Mesures

`tessella-bench sync` : serveur et deux appareils dans le même processus, sur la même
machine (conteneur Linux, disque local). Premier envoi et premier téléchargement : un
essai ; cycle sans changement et modification : médianes de 5 essais (3 à 100 000 notes).

| Coffre | Premier envoi | Premier téléchargement | Cycle sans changement | Modification reçue par l'autre appareil | Journal | Mémoire |
|---|---|---|---|---|---|---|
| 1 000 notes | 0,12 s | 1,0 s | 6 ms | 59 ms | 2,2 Mo | 28 Mo |
| 10 000 notes | 1,5 s | 11,9 s | 40 ms | 85 ms | 22 Mo | 127 Mo |
| 100 000 notes | 11,8 s | 62,7 s | 312 ms | 620 ms | 223 Mo | 344 Mo |

- Avant les lots de 8 Mio dans l'analyse du disque, le premier envoi de 100 000 notes
  prenait 35 s et 942 Mo de mémoire.
- Le premier téléchargement est limité par le `fsync` de chaque note écrite (écriture
  atomique) ; c'est voulu, pour qu'une coupure ne laisse pas de note à moitié écrite.

### Ce qui reste

- Le journal ne se purge pas : il garde tout l'historique.
- À 100 000 notes, un cycle sans changement prend 0,3 s (parcours et `stat` de chaque
  fichier) ; on pourrait s'appuyer sur la surveillance du disque au lieu de tout
  parcourir.
- Un renommage est une suppression suivie d'une création.
- Le démarrage de systemd dans un conteneur Ubuntu 26.04 n'a pas pu être testé ici
  (limite du bac à sable : `RLIMIT_CORE`) ; la CI ne le lance que sur Ubuntu 24.04.

## M9 — Extensions isolées et API typée : terminé (ADR 0018, docs/PLUGINS.md)

### Fait

- Côté Rust (`tessella-app/src/plugins.rs`) : manifeste vérifié, installation copiée de
  façon atomique (fichiers ordinaires seulement, 16 Mio au plus), activation coffre par
  coffre hors du coffre avec la liste exacte des permissions acceptées, données propres à
  chaque extension (1 Mio), désactivation d'une mise à jour qui demande une permission de
  plus.
- Réseau des extensions (`plugin_fetch`) : `https://` vers un nom d'hôte de la liste,
  sans redirection, adresses IP publiques seulement (résolveur qui refuse réseau local,
  boucle locale et adresses réservées), en-têtes qui changent la cible refusés, réponse
  coupée à 10 Mio.
- Côté application : chaque extension dans son propre Web Worker (script d'amorçage qui
  retire réseau et stockage, API figée), politique de sécurité `worker-src 'self' blob:`,
  hôte qui vérifie chaque appel (permissions, chemins, types, limites), surveillance par
  « ping » qui arrête une extension bloquée.
- API 1 : commandes, barre d'état, notifications, blocs de code dessinés (dans l'aperçu
  en direct et la vue lecture), coffre (liste, lecture, recherche, écriture, corbeille),
  éditeur, événements (ouverture, enregistrement, changement du coffre), données, réseau.
  Types publiés dans `examples/plugins/tessella.d.ts`.
- Réglages → Extensions : installer depuis un dossier, permissions affichées en clair
  avant l'activation, état (« démarrée en N ms », « a cessé de répondre »), revoir,
  désactiver, retirer.
- Trois exemples : barres de progression, temps de lecture, résumé Wikipédia ; leurs types
  sont vérifiés par `npm run typecheck` (donc en CI).
- Correction de vie privée trouvée en route : la vue lecture chargeait les images
  distantes même quand le réglage « médias distants » était coupé. Une image distante y
  devient maintenant un lien, et le nettoyage retire tout `src` distant ; le rendu d'une
  extension n'affiche jamais de média distant.

### Tests

- Rust : 8 tests des extensions (manifeste, permissions, installation, activation, mise à
  jour avec nouvelle permission, données, hôtes et adresses refusés, en-têtes) et 1 test
  du rendu sans médias distants.
- UI : 9 tests vitest (chemins et hôtes, langages de blocs, amorçage qui retire les
  globales, API conforme au fichier de types, appels accordés et refusés, événements,
  données, réseau, extension qui ne répond plus, rendu trop lent, erreur de syntaxe).
- e2e application (28/28) dans le vrai WebKit : installation avec consentement depuis les
  réglages, extension sonde qui vérifie que `fetch`, `XMLHttpRequest`, `WebSocket` et
  `importScripts` sont absents, qu'`eval` est bloqué, que le réseau et l'écriture sans
  permission sont refusés et que `.git/` est inaccessible ; commande lancée depuis la
  palette ; bloc dessiné en aperçu en direct et en vue lecture ; extension bloquée arrêtée
  pendant que l'application reste utilisable.

### Mesures

| Mesure | Résultat |
|---|---|
| Démarrage d'une extension (du chargement du script à « prête ») | 9 ms et 7 ms (e2e, build release sous Xvfb, `bench-results/plugins.json`) |

### Ce qui reste

- Pas de catalogue ni de mise à jour en un clic (voir PAIN_POINTS P16).
- Une extension ne peut pas ajouter de panneau ni de vue.
- Une extension qui consomme beaucoup de mémoire tout en répondant aux « pings » n'est
  pas arrêtée.

## M10 — Parité des fonctions courantes : terminé (ADR 0019, docs/URI.md)

### Fait

- Éditeur : mode Vim (F48, `@replit/codemirror-vim`), commandes slash `/` (F49), aperçu
  au survol des liens (F19), notes de bas de page avec leur vue (F47, F52), commentaires
  `%%…%%` masqués en aperçu en direct sauf sur la ligne du curseur.
- Notes : signets de notes, titres, recherches et dossiers (F66), note aléatoire (F68),
  note unique horodatée (F69), extraire une sélection vers une note, fusionner deux notes.
- Rechercher et remplacer dans tout le vault (F81) : aperçu par fichier avant d'écrire,
  casse, expressions régulières, limite à un dossier, annulation par l'historique.
- Canvas JSON Canvas 1.0 (F87) : cartes texte, notes et liens, flèches, déplacement et
  zoom, clés inconnues gardées, liens mis à jour au renommage.
- Diapositives depuis une note (F88) et export PDF par l'impression (F102).
- Snippets CSS hors du vault, rechargés à chaud (F97).
- Second volet à côté de la note et fenêtres multiples sur le même vault.
- Raccourcis personnalisables (F65) : capture d'une touche, conflits signalés avec choix
  de reprendre la touche, réinitialisation, export et import.
- Dispositions enregistrées (F67) : onglets, volet latéral et barres latérales par vault.
- Liens `tessella://` (F110) : application en un seul exemplaire, schéma déclaré dans le
  `.desktop` et vérifié dans le conteneur d'installation ; seuls les vaults récents sont
  joignables, et une note créée par un lien est montrée avant d'être écrite.
- Diagrammes Mermaid zoomables et déplaçables à la souris et au clavier (F45).
- Enregistreur audio (F89) : le micro n'est accordé que pendant 10 secondes après un clic
  sur « Enregistrer », audio seul ; tout autre accès caméra, micro ou écran est refusé.
- ~~Couleur d'accent du système (GNOME 47 et plus, ou thème Yaru d'Ubuntu 24.04)~~ :
  retirée en décembre 2026, l'accent est fixe.
- Accessibilité (F114) : test axe-core (WCAG 2.1 A et AA) sur cinq états de l'application.
  Corrigés en route : contrastes des tags, du code et des résultats de recherche, champs
  de réglages sans étiquette, bouton imbriqué dans les onglets (fermeture au clavier par
  Suppr), focus perdu dans l'éditeur de raccourcis, Échap qui ne fermait pas toujours les
  diapositives.

### Tests

- Rust : 19 nouveaux tests (liens `tessella://`, snippets, plans de fusion et de
  remplacement, canvas au renommage, micro accordé une seule fois, couleur d'accent).
- UI : 15 nouveaux fichiers vitest (56 tests) ; 176 tests au total.
- e2e application dans le vrai WebKit : 38 sur 39, 1 ignoré. Nouveaux : remplacement
  avec aperçu, snippet, canvas, diapositives, second volet, seconde fenêtre, raccourci
  changé puis réinitialisé, disposition restaurée, liens `tessella://` vers la fenêtre
  ouverte, axe-core.
- Ignoré : l'enregistreur audio. Le WebKitGTK 2.52 du conteneur de test ne déclare aucun
  format d'enregistrement (`MediaRecorder.isTypeSupported` faux pour WebM, Ogg et MP4,
  et un enregistrement sans format ne produit rien), alors que les greffons GStreamer sont
  installés et que le micro de test fonctionne. Le test vérifie que l'application le dit
  clairement ; l'enregistrement lui-même reste à vérifier sur un bureau Ubuntu réel.

### Mesures

| Mesure | Résultat |
|---|---|
| Violations axe-core graves ou critiques (5 états) | 0 (`bench-results/a11y.json`) |
| Remplacement dans 2 notes, aperçu puis écriture (e2e) | 617 ms, clics compris |

### Ce qui reste

- Enregistreur audio : à essayer sur un bureau réel (voir ci-dessus).
- Le test de synchronisation sur le réseau local a échoué une fois sous charge (tous les
  tests Rust en parallèle) puis est passé 4 fois de suite ; cause pas encore trouvée.
- M11 : BENCHMARK_REPORT.md, README complet, audit de FEATURES.md.
- Le test e2e Git (synchronisation avec un autre clone) a échoué une fois dans la suite
  complète, puis est passé seul deux fois et dans la suite complète suivante ; cause pas
  encore trouvée.

## M11 — Rapport final : en cours (pauses à la demande de l'utilisateur les 14 déc. à 21 h 45 et 22 h 35 ; reprise le 15 déc. à 7 h 20)

### Fait

- `scripts/bench/app.mjs` : mesures de l'application entière selon BENCHMARK_PROTOCOL.md
  (démarrage à froid et à chaud jusqu'à la première note éditable, PSS de tous les
  processus au repos et en charge, latence de frappe touche → deuxième image, dans une
  note de 5 000 lignes). `TESSELLA_BENCH=1` fait écrire à l'application l'instant
  « note éditable » ; sans cette variable, rien n'est écrit. `BENCH_DIAG=1` affiche le
  détail du temps passé par touche.
- Premier essai sur le vault de 1 000 notes (2 lancements, pas un résultat publiable) :
  `bench-results/app-1000.json`.
- Barre d'état : le décompte des mots et caractères relisait toute la note à chaque touche ;
  il attend maintenant une pause de 300 ms.

### Latence de frappe : cause trouvée et corrigée (reprise du 14 déc., 22 h 05)

- La cause n'était pas d'abord dans Tessella : en chronométrant chaque champ d'état dans
  WebKit, 21 des 23 ms venaient de l'analyse Markdown. @lezer/markdown ne réutilise l'arbre
  d'avant une modification que jusqu'à la dernière ligne vide ; une note sans lignes vides
  (`texte` puis `## Titre`) était réanalysée depuis son début à chaque touche. Correctif
  de la dépendance par pnpm (`ui/patches/@lezer__markdown@1.8.3.patch`, ADR 0020) : un titre
  ATX en première colonne compte comme une ligne vide pour cette recherche. Vérifié par
  `ui/tests/mdreuse.test.ts` (arbre incrémental = analyse complète ; 300 × 8 modifications
  en CI, 6 000 × 8 à la main ; le test échoue si l'on réutilise sans limite).
- Encadrés, diagrammes, blocs de requête (`ui/src/editor/blockmap.ts`) et commentaires `%%`
  ne relisent plus la note quand la modification ne touche aucune ligne qui ouvre, ferme
  ou prolonge un bloc (ou aucun `%`). Vérifié par `ui/tests/blockmap.test.ts` (fuzz contre
  une relecture complète ; échoue si l'on saute la relecture à tort).
- Mesure dans l'application (vault de 1 000 notes, note de 5 000 lignes, 300 touches,
  `BENCH_DIAG=1`, un seul lancement, pas encore publiable) : calcul par touche 23 ms → 2 ms,
  travail total par touche environ 4 ms ; touche → image qui dessine le caractère
  13 ms (médiane), 21 ms (p95) ; touche → image suivante (borne haute) 28 ms (médiane),
  40 ms (p95), contre 45 à 51 ms avant. Le reste est l'attente des images à 60 par seconde,
  pas du calcul. Le rapport devra donner les deux mesures, pour Tessella comme pour Obsidian.
- Tests au moment de la pause : vitest 180 réussis, tsc et eslint propres, e2e 38/39
  (1 sauté : l'enregistreur audio, faute d'encodeur dans le conteneur), THIRD_PARTY à jour
  (751 dépendances compatibles). Rust inchangé depuis la pause précédente.

### Audit de FEATURES.md et PAIN_POINTS.md (15 déc. 2026, 8 h)

En relisant chaque ligne contre le code, plusieurs fonctions marquées « parité »,
« meilleur » ou « natif » n'étaient pas faites. Elles sont passées avant les mesures
finales, qui portent sur le code final. Toutes sont faites :

| Ligne | Manque relevé | État |
|---|---|---|
| F15, P13 | Intégration d'une plage de titres `![[Note#A..C]]` | fait (302ed3f), tests cœur + e2e |
| F17 | « Lier » toutes les mentions non liées d'un coup | fait (4ea2bb2), vitest + e2e |
| F33 | Vue des propriétés de tout le coffre (avec compteurs) | fait (db5eab0), cœur + e2e |
| F54, P19 | Pas de fermeture automatique ni de suggestion de liens dans `$…$` | fait (948c631), vitest |
| F80 | « Expliquer la requête » dans le panneau de recherche | fait (ab6cf88), vitest + e2e |
| F96 | Variables CSS des thèmes documentées | fait (9b68ef3), docs/THEMES.md vérifié par un test |
| F113 | Notifications du système | fait (4038da4), test D-Bus + vitest |
| P07 | Annotation de PDF (surlignages et notes dans une note compagnon) | fait (f5d427a), vitest + e2e |
| P17 | Comparer deux versions quelconques de l'historique | fait (95b65a6), vitest + e2e |
| P18 | Réglage « correspondance exacte » pour les recherches floues | fait (8038d7a), cœur + vitest |
| P29 | Commande « pièces jointes non utilisées » (vers la corbeille) | fait (6b2d274), cœur + vitest + e2e |
| P30 | Panneau des liens non résolus avec création en un clic | fait (5e42fd6), cœur + vitest + e2e |
| F63 | Sélecteur rapide < 5 ms sur 100 000 notes | fait (cbe96ac, 25b3afa) : médiane 0,9 à 3,9 ms ; un maximum isolé à 19,7 ms |

### Mesures finales (15 déc. 2026, 8 h 30 à 11 h)

- Cœur : `bench-results/core-{1000,10000,100000}.json` refaits sur le code final, avec le
  sélecteur rapide ; `scripts/bench_check.py` passe.
- Sélecteur rapide (F63) : 45 à 75 ms sur 100 000 notes à la première mesure, au-dessus
  de l'objectif de 5 ms. Chaque fichier garde maintenant son libellé replié, une recherche
  d'octets écarte la plupart des fichiers avant le calcul du score, et le score se calcule
  en parallèle : 0,9 à 3,6 ms en médiane.
- **Erreur trouvée dans le banc de l'application.** `scripts/bench/app.mjs` lançait
  l'application sur une note d'un sous-dossier ; sans dossier `.tessella` ni `.obsidian`,
  l'application ouvrait ce sous-dossier (50 notes) comme coffre. Démarrage et RAM au repos
  mesuraient donc 50 notes à toutes les tailles (1,2 s et 394 Mio partout). La frappe et
  la RAM en charge, lancées sur une note à la racine, n'étaient pas touchées. Ces premiers
  chiffres sont écartés et n'apparaissent pas dans le rapport.
- Deux défauts de l'application corrigés au passage :
  - une note ouverte depuis Fichiers dans un coffre sans dossier repère ouvrait son
    dossier seul ; un coffre déjà ouvert compte maintenant comme repère ;
  - l'index n'était écrit sur le disque qu'à la fermeture de la fenêtre ; une session
    tuée ou fermée par la déconnexion le reconstruisait au lancement suivant (13 s à
    100 000 notes). Il est maintenant écrit 3 s après l'ouverture quand la copie sur le
    disque manque ou est en retard.
- Le banc déclare le coffre comme déjà ouvert, laisse le premier lancement écrire l'index
  et vérifie qu'un seul index, celui du coffre entier, a été écrit.
- Recherche : Ctrl+Maj+F sélectionne la requête précédente, pour que la frappe la
  remplace (trouvé par un test e2e).
- Captures demandées par l'utilisateur : deux messages restaient en anglais dans
  l'interface française. Le refus d'un lien `tessella://` donne maintenant un code que
  la fenêtre traduit (`uri.why.*`) ; l'autre message était un avis affiché avant le
  passage au français dans le test.
- Réglages du coffre : la fenêtre gardait parfois l'ancienne version après plusieurs
  changements rapides, et Alt+D juste après la fermeture des réglages pouvait ignorer le
  modèle. Les enregistrements passent maintenant dans l'ordre, sur une copie, et les
  commandes des notes périodiques et des modèles attendent le dernier.
- Test e2e Git : attend que le panneau liste la modification locale avant de cliquer sur
  Synchroniser (le panneau se redessinait sous le clic).
- e2e complet deux fois de suite : 42 sur 43, l'enregistreur audio ignoré (pas de
  greffons GStreamer Opus dans la machine de test).
- Mesures de l'application refaites sur le commit `9a0e00f`, sans autre programme en
  cours.

### Point de reprise (dans l'ordre)

1. ~~Mesures complètes sur 1 000, 10 000 et 100 000 notes.~~ Faites le 15 déc. sur
   `9a0e00f` ; voir BENCHMARK_REPORT.md.
2. ~~Mesurer Obsidian en boîte noire.~~ Abandonné le 15 déc. : les conditions d'utilisation
   d'Obsidian (obsidian.md/terms) interdisent d'y accéder pour développer un produit
   concurrent. Choix de l'utilisateur : comparer à des chiffres publiés par des tiers,
   sources citées et marqués « non mesuré par nous ».
3. ~~BENCHMARK_REPORT.md, README complet, audit de FEATURES.md et PAIN_POINTS.md.~~
   Faits le 15 déc.
5. Reste ouvert : RAM de la page à 100 000 notes (ne charger que les dossiers visibles) ;
   graphe à 60 i/s à vérifier sur une machine avec GPU ; enregistreur audio à essayer sur
   un vrai bureau ; un échec isolé du test réseau local de `tessella-sync`
   (`devices_sync_directly_over_the_local_network`), non reproduit en une vingtaine
   d'essais.
4. Proposer le correctif de @lezer/markdown en amont seulement avec l'accord de
   l'utilisateur (publication).

## Refonte « Apple Design Award » : en pause (2026-12-15 14:50, à la demande de l'utilisateur)

Fait : Inter intégrée (OFL-1.1, THIRD_PARTY.md, copyright) ; fenêtre sans barre de titre
(boutons dans la rangée du haut, zones de déplacement, double-clic pour agrandir) ; « + »
avant « … », outils de fichiers dans « … » ; panneau droit replié au premier lancement puis
mémorisé ; mode concentration (réglable) ; palette Ctrl+K unique (notes, création,
commandes ; insérer un lien passe à Ctrl+Alt+K) ; aperçu de lien sans Ctrl ; état vide en
mosaïque ; page posée sur le cadre (12 px, marge 8 px) ; couleurs des deux thèmes ; éditeur
17 px, 1,65, colonne 680 px, 72 px en haut ; listes, tâches, citations, code, tableaux de la
vue lecture ; variables d'espacement, rayons, ombres et durées (docs/THEMES.md) ; sélection
glissante de la liste et d'Aperçu / Source / Lecture ; entrée de la page à l'ouverture ;
tableaux dessinés en aperçu direct ; « > » des citations masqué hors de la ligne active.
Vitest 209/209, tsc et eslint propres, tests Rust de tessella-app passés, visite
(tour.mjs) sans problème sur le binaire précédent.

À reprendre :
1. CSS : liens de la carte d'aperçu en couleur de lien (`.hover-body a`), titre h1 plus
   petit dans la carte ; onglets : largeur minimale (≈ 64 px) pour ne pas disparaître dans
   une fenêtre étroite ; barres latérales plafonnées vers 220 px sous 1100 px de large.
2. Recompiler, puis e2e complet (`ui/e2e/run.mjs`) : la dernière série a échoué en cascade
   parce que le test Ctrl+K cherchait « toggle reading » (corrigé en « switch between ») et
   laissait la palette ouverte ; rendre ce test sûr (Échap dans un finally).
3. Visite des deux thèmes, critique visuelle, corrections ; captures clair, sombre, état
   vide, palette.
4. clippy, cargo test complet, third_party --check, bench_check ; paquets .deb amd64 et
   arm64 et tests en conteneur ; commit.
5. Signaler : Ctrl+K pris par « insérer un lien », déplacé sur Ctrl+Alt+K ; barre de titre
   fusionnée possible, mais sans ombre système autour de la fenêtre.

## Mission « battre Obsidian » (2026-12-16) : en cours, arrêt à l'étape 2

Fait :
- Audit de vérité sur le .deb ceffccc : REALITY_CHECK.md, captures, mesures de départ
  (docs/audit/baseline).
- Bugs trouvés pendant l'audit et corrigés : Restaurer dans l'historique reprenait la
  version actuelle (ordre inversé) ; le mode Vim avalait les raccourcis de l'app
  (Ctrl+P…) ; la complétion des liens laissait le curseur avant des « ]] » déjà là et
  attendait les alias en IPC ; la barre de zoom des diagrammes cachait le bouton
  « </> » ; la carte de survol pouvait s'afficher en haut à gauche après un clic sur un
  lien ; le pied des listes de choix annonçait un mauvais raccourci.
- Export PDF, coffre deviné au premier lancement, perte de frappe bornée
  (MAX_UNSAVED_MS), enregistrement WAV de secours.
- Suite complète au vert : e2e 57/57, vitest 215/215, cargo test, clippy, fmt, eslint,
  tsc, third_party, bench_check.

Point d'arrêt (2026-12-16 11 h) : passe de finition de l'interface demandée par
l'utilisateur, en commits séparés (voir DESIGN.md et la section suivante).

Reste de la mission, dans l'ordre :
1. Parcours automatisés (ui/e2e/journeys.mjs, 7 parcours) sur le binaire installé.
2. Vérifier export PDF, enregistreur WAV, coffre deviné, contraste des touches (D3) ;
   statuts et preuves dans REALITY_CHECK.md.
3. Fonctions régulières puis rares ; retirer de l'interface et du README ce qui reste
   partiel, avec une section « Retiré de l'interface » dans ROADMAP.md.
4. Performance : frappe p95 < 16 ms, RAM (modèle de cache WebKit à mesurer), index
   répété 10 fois, fps du graphe, BENCHMARK_REPORT.md.
5. Paquets amd64 et arm64, dépôt apt signé avec la clé de test, conteneurs 24.04 et
   26.04, lintian, Wayland, HiDPI, Fichiers, notifications ; nouvel audit complet.

## Passe de finition de l'interface (DESIGN.md) : terminée (2026-12-17)

Fait, en commits séparés : panneau droit sans syntaxe brute, rythme de l'éditeur (aperçu et
lecture identiques au pixel), mode sombre à trois niveaux, barre du haut (groupes 4/16 px,
modes discrets), barre latérale (compteur de tous les fichiers, badges sans extension,
infobulle des titres longs, icônes jamais coupées), détails (cases à 3:1, chiffres
tabulaires, rayons, 120/200 ms), contrôles du système remplacés (listes, nombres, sections,
croix de recherche), extraits de recherche lisibles, cartes Canvas en Markdown de l'app.

Contrôle : 5 passes notées dans docs/design/POLISH.md ; captures « avant »
(docs/design/before), « après » à 100 % (docs/design/after) et à 200 % (after/x2),
comparaisons dans docs/design/compare. axe : aucune violation sur 68 captures. Orca
(AT-SPI, fr et en) : aucun contrôle sans nom. Frappe dans une note de 10 000 lignes revenue
au niveau d'avant la finition (panneau des liens par pages de 100, rythme limité à l'écran ;
bench-results/polish-typing-scroll-10000.json). Suite complète au vert : e2e 57/57,
vitest 236/236, cargo test, clippy, fmt, eslint, tsc, third_party, bench_check.

Défauts restants (fonctions, à traiter avec la mission principale) : statut de tâche « [/] »
brut en aperçu ; liens par alias non résolus par le cœur ([[Home]] lu « À créer ») ;
intégration d'un titre montrée comme lien en aperçu ; extension « .base » dans la palette ;
ligne de liste plus haute avec une image en ligne ; graphe sans ses nœuds si la composition
WebKit est coupée ; 99e centile de la frappe plus haut (enregistrement chaque seconde).

Suite : reprendre la mission principale à la liste « Reste de la mission » ci-dessus.

Écrans à traiter plus tard, quand leur fonction sera réelle : ceux marqués PARTIELLE ou
NON VÉRIFIÉE dans REALITY_CHECK.md (enregistreur audio, export PDF à vérifier).

## Pause du 17 déc. 2026, 16 h (à la demande de l'utilisateur)

Liste du 17 déc. 13:56 : points 1 à 7 faits et prouvés (commits aa079bc à 573d7ff).
Le .deb installé dans `/usr/bin/tessella` est celui du commit 573d7ff : 50/50
démarrages à froid, 7/7 parcours, e2e 58/58 (docs/audit/final/).

Point 8, mesures faites sur le .deb installé (machine : Xeon 2,30 GHz, 4 cœurs, 16 Gio,
Xvfb, sans GPU) :

- `bench-results/app-10000.json` (10 000 notes, 10 essais) : démarrage à froid médiane
  1 345 ms (1 279 à 1 464) ; à chaud 1 243 ms ; RAM au repos 465 Mio PSS tous processus
  (tessella 128, processus web WebKit 316, réseau WebKit 20) ; frappe dans une note de
  10 000 lignes, touche → image qui dessine le caractère : médiane 10 ms, p95 18 ms ;
  touche → image suivante : médiane 25 ms, p95 34 ms ; défilement p95 20 ms.
  Objectifs < 1 s, < 250 Mo, < 16 ms au p95 : **non atteints**.
- `bench-results/webkit-floor.jsonl` (`scripts/bench/webkit_floor.py --idle 60`,
  5 lancements à froid) : une fenêtre GTK avec une page d'une ligne coûte déjà
  295 Mio PSS au total, dont 204 à 205 Mio pour les seuls processus WebKit (web
  184 Mio, réseau 20 Mio) ; première image à 296 à 340 ms. Il reste donc environ
  45 Mio sous 250 Mo pour toute l'interface et l'index : preuve que l'objectif RAM
  est irréaliste avec WebKitGTK.

Point de reprise (dans cet ordre) :

1. Point 8 : recherche cœur sur 100 000 notes (`tessella-bench all /tmp/vault-100000
   --runs 10`), graphe à 10 000 et 100 000 (`ui/e2e/graph-bench.mjs`), puis
   BENCHMARK_REPORT.md (nouveaux chiffres, plancher WebKit) et README réécrit avec des
   faits vérifiables seulement.
2. Point 9 : télémétrie (strace connect), ouverture d'un `.md` depuis Fichiers
   (xdg-mime, gio launch), section 9.1 de REALITY_CHECK.md (section 9 déjà écrite,
   non commitée avant cette pause), ROADMAP.md, paquets amd64 et arm64 sur conteneurs
   24.04 et 26.04 vierges (installation, mise à jour, purge), lintian.
3. Captures finales sombre et clair (`ui/e2e/polish.mjs`, plans hover, focus et
   nothing-open ajoutés, pas encore lancés), PROGRESS.md, rapport final.

## Liste du 17 déc. : terminée (18 déc. 2026)

Reprise le 18 déc. à 10 h 44 sur le mot de l'utilisateur. Les neuf points sont faits ;
le détail et les preuves sont dans REALITY_CHECK.md (section 9) et BENCHMARK_REPORT.md.

- Point 8 : recherche sur 100 000 notes, pire médiane 28 ms (objectif < 50 ms atteint) ;
  graphe mesuré à 10 000 et 100 000 nœuds (60 i/s non atteint sans GPU) ; démarrage,
  RAM et frappe non atteints, avec les planchers de WebKitGTK mesurés. README réduit aux
  faits vérifiés.
- Point 9 : télémétrie (aucune connexion réseau), ouverture depuis Fichiers par
  `gio open`, thème GTK, ROADMAP.md. Défaut trouvé pendant les captures et corrigé
  (`f823084`) : les alias passaient sous les notes mal assorties dans les suggestions de
  lien, et la liste était en police à chasse fixe. Paquet 0.1.2 construit et installé :
  58/58 e2e, 7/7 parcours, 50/50 démarrages à froid, 22 écrans × 2 thèmes. Paquets
  amd64 et arm64 0.1.2 réussis sur Ubuntu 24.04 et 26.04 vierges (arm64 en émulation
  seulement).

Reste ouvert (ROADMAP.md, « Après le 18 déc. 2026 ») : objectifs de démarrage, RAM,
frappe et graphe ; Wayland ; notifications sur un vrai bureau ; choix d'un dossier dans
la boîte « Ouvrir un autre coffre » ; mesures sur vrai matériel arm64.

## Mission « prête pour de vrais utilisateurs » (18 et 19 déc. 2026)

Reçue le 18 déc. à 13 h 52 ; pause le 18 déc. à 18 h 04 ; reprise le 19 déc. à 10 h 47.
Statut point par point et preuves : REALITY_CHECK.md, section 10. Mesures :
BENCHMARK_REPORT.md, section 0.

- **Intégrité** : erreurs d'écriture (disque plein, lecture seule, permission refusée,
  note supprimée) traitées sans perte ; enregistrement et analyse hors du chemin de la
  frappe ; test d'endurance avec bilan d'intégrité chaque heure (2 h réussies sur 0.2.1,
  puis la longue série de 10.8).
- **Quotidien** : réglages `.obsidian/` lus, jamais écrits ; note vide, onglets du même
  nom, intégrations de titres, suggestions de liens, extrait unique, export PDF direct,
  boîte « Ouvrir un autre coffre » prouvée sous mutter avec gvfs.
- **Synchro** : renommages, compactage, coupures, horloges décalées, serveur redémarré ;
  test réseau local 100/100 ; test Git : trois causes trouvées (une dans l'app, deux dans
  l'outil de test), toutes corrigées.
- **Performance** : répartition du démarrage ; Vim chargé à la demande ; index lu pendant
  le démarrage de WebKit ; mémoire rendue au système ; chaque série mesurée avec une
  référence. Non atteints : démarrage < 1 s, frappe p99 < 25 ms, graphe à 32 i/s.
- **Ubuntu** : Wayland sans écran (mutter, weston), vrai démon de notifications, Nautilus.
- **Accessibilité** : 19 écrans, 4 passes (clair, sombre, animations réduites, texte à
  200 %).
- **Design** : couleurs de CodeMirror remplacées, bord de page, images dans les listes,
  passe sur tous les écrans.
- **Paquets** : 0.3.0 amd64 et arm64 (arm64 émulé), lintian propre ; dépôt APT,
  rotation de clé testée avec une clé jetable, workflow de publication prêt, rien publié.
