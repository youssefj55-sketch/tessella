# FEATURES.md — inventaire des fonctionnalités

Inventaire établi uniquement à partir de la documentation publique d'Obsidian
(obsidian.md/help, liste des « core plugins », page « Search »), de son changelog
public et du forum public. Aucun code, CSS, icône ou texte d'interface d'Obsidian
n'a été consulté ni copié (voir CLEANROOM.md).

Statut cible :
- **parité** : Tessella fait la même chose, au moins aussi bien ;
- **meilleur** : Tessella le fait de façon mesurablement meilleure (vitesse, natif sans plugin, vie privée…) ;
- **hors périmètre** : décision justifiée de ne pas le faire.

L'état réel d'implémentation (fait / testé / restant) est tenu dans PROGRESS.md,
pas ici : ce fichier décrit la cible.

## 1. Vault et fichiers

| # | Fonction (d'après la doc publique) | Cible | Comment Tessella fait mieux |
|---|---|---|---|
| F01 | Vault = simple dossier local de fichiers `.md` | parité | Même modèle. Aucun fichier de config dans le vault : les réglages propres à un vault sont rangés hors du vault, dans `$XDG_CONFIG_HOME/tessella/vaults/` (ADR 0013). |
| F02 | Ouvrir un vault existant sans le modifier | meilleur | Garantie testée : un vault ouvert, indexé et parcouru reste identique octet par octet (test d'intégration qui compare les empreintes SHA-256 avant/après). Le dossier `.obsidian/` sert seulement à reconnaître la racine du vault : ses fichiers ne sont ni lus ni écrits (leurs clés ne sont pas documentées publiquement, ADR 0013) ; dossier, format et modèle des notes du jour se règlent une fois dans Tessella. |
| F03 | Explorateur de fichiers (créer, renommer, déplacer, supprimer, tri) | meilleur | Renommage/déplacement met à jour tous les liens entrants (wikilinks et liens Markdown) en une transaction ; suppression vers la corbeille du système (spécification freedesktop), jamais `rm` direct. |
| F04 | Pièces jointes (images, PDF, audio, vidéo) dans le vault | parité | **Fait** (docs/ATTACHMENTS.md). Coller ou déposer un ou plusieurs fichiers les enregistre dans le vault sous un nom libre et insère le lien là où ils sont tombés ; dossier réglable (racine, dossier de la note, sous-dossier, dossier fixe), lien wiki ou Markdown ; jamais d'écriture hors du vault. |
| F05 | Fichiers modifiés hors de l'app pendant l'édition | meilleur | Surveillance inotify (crate `notify`), fusion à trois voies si l'éditeur a des changements non enregistrés ; jamais d'écrasement silencieux. |
| F06 | Récupération de fichiers (instantanés réguliers) | meilleur | Historique des versions stocké en blobs compressés et dédupliqués (zstd + hash) hors du vault (`~/.local/share/tessella`), comparaison (diff) entre deux versions quelconques — demande du forum « comparer les instantanés ». |
| F07 | Écritures sûres | meilleur | Écriture atomique : fichier temporaire dans le même dossier + `fsync` + `rename` + `fsync` du dossier. Pas de fichier à moitié écrit après une coupure de courant. |

## 2. Liens

| # | Fonction | Cible | Comment faire mieux |
|---|---|---|---|
| F10 | Wikilinks `[[Note]]`, `[[Note\|texte]]` | parité | Résolution identique : chemin le plus court, insensible à la casse, extension `.md` facultative. |
| F11 | Liens Markdown `[texte](Note.md)` | parité | Les deux syntaxes sont indexées comme des liens. |
| F12 | Liens vers un titre `[[Note#Titre]]` | meilleur | Renommer un titre met à jour les liens qui le visent (demande forum, 80 réponses). |
| F13 | Liens vers un bloc `[[Note#^id]]` et identifiants `^id` | meilleur | Idem pour les blocs ; génération d'identifiant stable sans collision. |
| F14 | Alias (propriété `aliases`) | parité | Les alias participent à la résolution, au sélecteur rapide et aux mentions non liées. |
| F15 | Embeds `![[Note]]`, `![[Note#Titre]]`, `![[Note#^bloc]]` | meilleur | Embeds de plages : `![[Note#Titre A..Titre C]]` (demande forum, 73 réponses), en restant lisible par Obsidian comme lien normal. |
| F16 | Embeds d'images, PDF, audio, vidéo, avec taille `![[img.png\|300]]` | parité | |
| F17 | Backlinks (liens entrants) et mentions non liées | meilleur | Calcul incrémental dans le cœur Rust ; « lier » une mention non liée en un clic, ou toutes à la fois. |
| F18 | Liens sortants | parité | |
| F19 | Aperçu au survol d'un lien | parité | |
| F20 | Suggestion de liens à la frappe de `[[` | meilleur | Recherche floue insensible aux accents (demande forum la plus suivie de la page, 161 réponses). |

## 3. Graphe

| # | Fonction | Cible | Comment faire mieux |
|---|---|---|---|
| F25 | Graphe global | meilleur | **Fait** (docs/GRAPH.md). Rendu WebGL2 (instanced rendering) + simulation de forces Barnes-Hut dans un worker, qualité adaptative, navigation au clavier annoncée. Objectif 60 i/s avec 10 000 nœuds, utilisable à 100 000 : mesuré sans GPU 32–35 i/s et 11,6 i/s en zoom ; à vérifier sur un vrai GPU (PROGRESS, M6). |
| F26 | Graphe local (profondeur réglable) | parité | **Fait** : profondeur 1–6, liens entrants/sortants, étiquettes. |
| F27 | Filtres (tags, dossiers, orphelins, pièces jointes), groupes de couleur | parité | **Fait**. Filtres et groupes = la même syntaxe de requête que la recherche (propriétés comprises). |

## 4. Tags et propriétés

| # | Fonction | Cible | Comment faire mieux |
|---|---|---|---|
| F30 | Tags `#tag` et imbriqués `#a/b/c` | parité | |
| F31 | Vue des tags (avec compteurs) | parité | |
| F32 | Propriétés (frontmatter YAML) typées : texte, liste, nombre, case à cocher, date, date-heure | parité | Les valeurs inconnues sont préservées telles quelles ; l'éditeur de propriétés ne réécrit que la clé modifiée (le reste du frontmatter garde sa mise en forme octet par octet). |
| F33 | Vue des propriétés du vault | parité | |
| F34 | Bases : vues tableau/cartes filtrées et triées sur les propriétés, éditables | meilleur | **Fait** (docs/VIEWS.md). Moteur de requête unique (TQL) partagé avec la recherche, les blocs de requête et le graphe ; vues tableau, cartes, liste, kanban et calendrier natives. Fichiers `.base` d'Obsidian : lecture des filtres simples (voir §12). |

## 5. Éditeur

| # | Fonction | Cible | Comment faire mieux |
|---|---|---|---|
| F40 | Mode source | parité | CodeMirror 6. |
| F41 | Aperçu en direct (live preview) | parité | Décorations CodeMirror : la syntaxe se masque hors de la ligne active. |
| F42 | Mode lecture | parité | Rendu HTML depuis le cœur Rust (pulldown-cmark), le même que l'export et la publication. |
| F43 | Callouts `> [!note] Titre`, repliables `+/-` | parité | **Fait** : dessinés en mode lecture et en aperçu en direct (source affichée sous le curseur), repliables à la souris et au clavier, cases à cocher et liens actifs. |
| F44 | Maths LaTeX `$…$` et `$$…$$` | parité | KaTeX (MIT). |
| F45 | Diagrammes Mermaid | meilleur | Dessinés en mode lecture et en aperçu en direct, avec zoom (Ctrl+molette, boutons, clavier) et déplacement par glisser ou flèches, sans extension (demandes forum de 51 et 19 réponses). |
| F46 | Coloration syntaxique du code | parité | |
| F47 | Tableaux, listes de tâches, notes de bas de page, surlignage `==…==`, commentaires `%%…%%` | parité | |
| F48 | Mode Vim | parité | `@replit/codemirror-vim` (MIT). |
| F49 | Commandes slash `/` | parité | |
| F50 | Nombre de mots et de caractères | parité | |
| F51 | Plan (table des matières) de la note | parité | |
| F52 | Vue des notes de bas de page | parité | |
| F53 | Composeur de notes (fusionner, extraire une sélection vers une nouvelle note) | parité | |
| F54 | Ignorer l'auto-complétion Markdown dans les blocs de maths | meilleur | Demande forum : pas de fermeture automatique de `*`, `_` ou `[[` dans `$…$`. |

## 6. Navigation et interface

| # | Fonction | Cible | Comment faire mieux |
|---|---|---|---|
| F60 | Onglets | parité | |
| F61 | Panneaux divisés | parité | |
| F62 | Fenêtres multiples | parité | Fenêtres Tauri natives. |
| F63 | Sélecteur rapide (ouvrir/créer une note) | meilleur | Index flou côté Rust, insensible aux accents, < 5 ms sur 100 000 notes. |
| F64 | Palette de commandes | parité | |
| F65 | Raccourcis personnalisables | meilleur | Détection des conflits, export/import. |
| F66 | Signets (notes, titres, recherches, dossiers) | parité | |
| F67 | Espaces de travail (dispositions enregistrées) | parité | |
| F68 | Note aléatoire | parité | |
| F69 | Note unique horodatée (Zettelkasten) | parité | |
| F70 | Navigateur web intégré | hors périmètre | Ouvrir un navigateur dans l'app ajoute une grosse surface d'attaque ; les liens externes s'ouvrent dans le navigateur du système (portail xdg). |

## 7. Recherche

| # | Fonction | Cible | Comment faire mieux |
|---|---|---|---|
| F75 | Recherche plein texte, ET implicite, `OR`, `-`, guillemets, parenthèses | meilleur | Index inversé en Rust ; objectif < 50 ms sur 100 000 notes. |
| F76 | Opérateurs `file:`, `path:`, `content:`, `tag:`, `line:`, `block:`, `section:`, `task:`, `task-todo:`, `task-done:`, `match-case:`, `ignore-case:` | parité | |
| F77 | Propriétés `[prop]`, `[prop:valeur]`, `[prop:null]`, `[prop:<5]` | parité | |
| F78 | Expressions régulières `/…/` | parité | Moteur `regex` Rust (temps linéaire, pas de ReDoS). |
| F79 | Bloc de requête intégré dans une note | meilleur | Le même bloc accepte aussi des requêtes de type table (remplace Dataview, voir PAIN_POINTS). |
| F80 | Expliquer la requête | parité | |
| F81 | Recherche/remplacement dans tout le vault | meilleur | Natif, avec aperçu des remplacements et annulation via l'historique. |

## 8. Productivité

| # | Fonction | Cible | Comment faire mieux |
|---|---|---|---|
| F85 | Notes quotidiennes (format de date, dossier, modèle) | meilleur | **Fait.** Aussi hebdomadaires, mensuelles, trimestrielles et annuelles ; panneau calendrier natif (points selon la longueur, tâches ouvertes, numéros de semaine, clavier complet) ; formats de date FR/EN avec aperçu en direct ; note précédente/suivante existante (Alt+Maj+←/→). Voir docs/TEMPLATES.md. |
| F86 | Modèles avec `{{date}}`, `{{time}}`, `{{title}}` | meilleur | **Fait.** Variables avec format et décalage (`{{date+1w:dddd}}`), `{{cursor}}`, invites et choix, liens vers la note précédente/suivante ; propriétés du modèle fusionnées dans la note sans écraser les siennes ; nouvelle note depuis un modèle — sans exécuter de code. |
| F87 | Canvas (format ouvert JSON Canvas) | parité | Lecture/écriture JSON Canvas 1.0 en préservant les clés inconnues. |
| F88 | Diapositives depuis une note (`---` séparateur) | parité | |
| F89 | Enregistreur audio | parité | |
| F90 | Importeur (depuis d'autres apps) | hors périmètre (v1) | Tessella lit déjà nativement les vaults Obsidian ; l'import Notion/Evernote est prévu après la v1. |

## 9. Apparence et extensibilité

| # | Fonction | Cible | Comment faire mieux |
|---|---|---|---|
| F95 | Thèmes clair/sombre | meilleur | Suit le thème et la couleur d'accent d'Ubuntu (portail `org.freedesktop.appearance`) en direct. |
| F96 | Thèmes communautaires | parité (format propre) | Thèmes = un fichier CSS de variables documentées. Les thèmes Obsidian ne sont pas compatibles : leur CSS cible un DOM différent. |
| F97 | Snippets CSS | parité | Dossier `$XDG_CONFIG_HOME/tessella/snippets` (hors du vault, ADR 0013), activés un par un, rechargés à chaud ; règles qui chargent des ressources distantes retirées. |
| F98 | Plugins communautaires | meilleur | **Fait** (ADR 0018, docs/PLUGINS.md). Plugins isolés (Web Worker sans DOM, aucune API Node), permissions explicites (lecture/écriture fichiers, réseau par domaine) affichées avant activation, API TypeScript typée, extension arrêtée si elle cesse de répondre. Les plugins Obsidian ne sont pas compatibles (API différente). |

## 10. Synchronisation, publication, export

| # | Fonction | Cible | Comment faire mieux |
|---|---|---|---|
| F100 | Sync (payant chez Obsidian) | meilleur | **Fait** (ADR 0017, docs/SYNC.md) : gratuite, chiffrée de bout en bout (XChaCha20-Poly1305, clé dérivée Argon2id), serveur auto-hébergeable (binaire + image Docker) et P2P sur le réseau local. Conflits : les deux versions sont gardées et fusionnées, aucune perte ; garde contre les suppressions massives ; synchro en ligne de commande. |
| F101 | Publish (payant) | meilleur | **Fait** (docs/PUBLISH.md) : export gratuit en site statique, HTML, liens résolus, graphe et recherche côté client, depuis l'application ou `tessella publish`. |
| F102 | Export PDF | parité | Via l'impression de la WebView. |
| F103 | Historique de versions | meilleur | Voir F06 + intégration Git native (commit, journal, diff, push/pull) sans plugin. |

## 11. Système et accessibilité

| # | Fonction | Cible | Comment faire mieux |
|---|---|---|---|
| F110 | URI `obsidian://` | parité (schéma propre) | `tessella://open`, `tessella://new`, `tessella://search` (docs/URI.md) ; seulement vers un vault récent, et `new` montre la note avant de la créer. |
| F111 | Ouvrir un `.md` depuis le gestionnaire de fichiers | meilleur | Type MIME `text/markdown` déclaré dans le `.desktop`. |
| F112 | Wayland / X11 / HiDPI | meilleur | WebKitGTK natif, pas d'Electron. |
| F113 | Notifications natives | meilleur | Notification du bureau par D-Bus (org.freedesktop.Notifications) quand une synchronisation en arrière-plan échoue ou laisse des conflits, fenêtre non active ; désactivable dans les réglages. |
| F114 | Lecteur d'écran et clavier | meilleur | Rôles ARIA sur tous les composants, tous les panneaux accessibles au clavier, test automatisé axe-core (WCAG 2.1 A et AA) dans le vrai WebKit, à zéro violation grave. |
| F115 | Traduction | parité | Français et anglais complets ; fichiers de traduction JSON. |
| F116 | Télémétrie | meilleur | Aucune. Aucune requête réseau sauf sync/plugins explicitement autorisés. |

## 12. Compatibilité des formats

| Format | Lecture | Écriture |
|---|---|---|
| CommonMark + GFM | oui | oui |
| Frontmatter YAML | oui | oui, édition clé par clé sans reformater le reste |
| Wikilinks, embeds, blocs `^id`, callouts, `==surlignage==`, `%%commentaires%%` | oui | oui |
| JSON Canvas 1.0 (`.canvas`) | oui | oui, clés inconnues préservées |
| `.base` (Bases) | filtres, formules traduisibles, colonnes, groupes, tris ; vues tableau, cartes, liste | non (Tessella enregistre ses vues en `.tql`) |
| Dossier `.obsidian/` | non (sert seulement à reconnaître la racine du vault, ADR 0013) | jamais |
