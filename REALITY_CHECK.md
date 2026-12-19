# REALITY_CHECK.md — audit de vérité

Ce fichier dit ce qui marche vraiment dans Tessella, preuve à l'appui. Il ne reprend
aucune affirmation de PROGRESS.md ni des rapports précédents : chaque statut vient d'un
test ou d'une capture faits sur **l'application installée depuis le .deb**.

Statuts :

- **RÉELLE** : marche de bout en bout dans l'app installée, résultat écrit sur le disque
  ou relu après redémarrage quand la fonction garde un état.
- **PARTIELLE** : marche en partie ; la colonne « Manque » dit quoi.
- **FACTICE** : bouton sans effet, donnée simulée ou résultat écrit en dur.
- **NON VÉRIFIÉE** : pas encore vue marcher dans l'app installée ; la colonne dit ce qui
  empêche le test. Un test unitaire (jsdom ou Rust) ne suffit pas pour RÉELLE.

## 1. Audit de départ (16 déc. 2026, avant toute modification)

### Ce qui a été testé

- Paquet : `tessella_0.1.0_amd64.deb` construit depuis le commit `ceffccc`
  (SHA-256 `e1eba51a60b96adeaa3abc785e7172e7e88c30127e4bedf474f06801cd8ec433`), installé
  par `apt install` sur Ubuntu 24.04.5 (machine virtuelle, 4 cœurs, 15 Gio, sans GPU,
  X11 virtuel Xvfb 1280 × 800).
- Tests de bout en bout sur `/usr/bin/tessella` : `node ui/e2e/run.mjs /usr/bin/tessella`.
  Journal : [docs/audit/baseline/e2e.log](docs/audit/baseline/e2e.log), relance des
  tests touchés par un défaut d'ordre du script :
  [docs/audit/baseline/e2e-rerun.log](docs/audit/baseline/e2e-rerun.log).
- Balayage des 75 commandes de la palette, lancées comme un utilisateur (Ctrl+K, nom,
  Entrée) dans un coffre riche au format Obsidian (`scripts/rich-vault.mjs`) :
  `node ui/e2e/audit.mjs /usr/bin/tessella`. Relevé :
  [docs/audit/baseline/commands.json](docs/audit/baseline/commands.json), une capture
  par commande.
- Mesures de référence : `tessella-bench all` (cœur) et `scripts/bench/app.mjs` (app
  entière, 10 essais, note de 10 000 lignes pour la frappe) sur 1 000, 10 000 et
  100 000 notes. Résultats : [docs/audit/baseline/perf/](docs/audit/baseline/perf/).

### Résultat des tests de bout en bout

40 tests sur 47 passent, 1 est sauté.

- 4 échecs venaient du script, pas de l'app : un nouveau test laissait la note « Idées »
  ouverte, et les tests suivants, qui écrivent dans « Bienvenue », lisaient le mauvais
  fichier. Une fois l'ordre corrigé, les 4 passent (journal de relance).
- 3 échecs sont de vrais défauts de l'app :
  1. **Ctrl+Alt+K après une note créée depuis la palette** : le lien n'est pas inséré,
     parce que le curseur n'est pas dans la nouvelle note.
  2. **Encadrés et diagrammes en aperçu en direct** : le bouton d'édition du diagramme
     Mermaid ne reçoit pas le clic (« click intercepted »).
  3. **Accessibilité (axe-core)** : contraste insuffisant des touches (`kbd`) dans
     l'éditeur de raccourcis, depuis la nouvelle palette de couleurs.
- Sauté : l'enregistreur audio. Le WebKit de cette machine n'a pas d'encodeur Opus ;
  l'app le dit à l'utilisateur, mais l'enregistrement lui-même n'est pas exercé.

## 2. Fonctions : statut de départ

Preuves : « e2e : *nom* » renvoie au test de `ui/e2e/run.mjs` du même nom, « palette »
à la ligne du balayage, « capture » aux captures du balayage.

### Quotidien

| Fonction | Statut | Preuve | Manque |
|---|---|---|---|
| Écrire, enregistrer sur le disque | RÉELLE | e2e : typing is saved to disk | Perte maximale en cas de coupure brutale non mesurée (parcours 3) |
| Ouvrir une note (sélecteur Ctrl+O, palette, liste) | RÉELLE | e2e : quick switcher…, Ctrl+K… | — |
| Nouvelle note (Ctrl+N, palette) | PARTIELLE | e2e : new note (Ctrl+N)… ; palette | Après création depuis la palette, le curseur n'est pas dans la note (défaut 1) |
| Chercher (plein texte, opérateurs, expliquée) | RÉELLE | e2e : search finds text… | — |
| Lier : suivre un lien, revenir | RÉELLE | e2e : clicking a wikilink… | — |
| Suggestion de liens à la frappe de `[[` | NON VÉRIFIÉE | aucun test dans l'app | Pas encore de test |
| Alias | PARTIELLE | capture 066 | `[[Home]]` vers une note qui a l'alias « Home » s'affiche comme lien cassé en mode lecture |
| Rétroliens, mentions non liées | RÉELLE | e2e : backlinks and unlinked mentions… | — |
| Renommer une note sans casser les liens | RÉELLE | e2e : renaming a note (F2)… | — |
| Renommer un titre ou un bloc | RÉELLE | e2e : renaming a heading or a block id… | — |
| Déplacer une note | PARTIELLE | palette : dialogue « Move to folder… » | Déplacement et mise à jour des liens non testés dans l'app |
| Coller ou déposer une image | RÉELLE | e2e : pasted and dropped files… | — |
| Tags (`#tag`, imbriqués), vue des tags | PARTIELLE | palette : « Show tags » ouvre le panneau | Tags imbriqués et recherche par tag non testés dans l'app |
| Tâches : cocher en aperçu, requêtes de tâches | RÉELLE | e2e : ticking a task…, query blocks… | — |
| Notes quotidiennes, précédente / suivante, calendrier | RÉELLE | e2e : daily notes, calendar and templates | Dans un coffre Obsidian, la note du jour va à la racine tant que le dossier n'est pas réglé (les réglages `.obsidian/` ne sont pas lus) |
| Modèles (insérer, nouvelle note depuis un modèle) | RÉELLE | e2e : daily notes, calendar and templates | Même remarque : le dossier « Modèles » d'un coffre Obsidian n'est pas trouvé seul (palette : « No template found in the folder “Templates” ») |
| Récupération de fichiers (historique hors du coffre) | PARTIELLE | e2e : history keeps versions… | Restaurer une version n'est pas testé dans l'app |
| Modifications faites par un autre programme | RÉELLE | e2e : changes made by another program…, an edit made while… | — |
| Fichier non UTF-8 ouvert en lecture seule | RÉELLE | e2e : a file that is not UTF-8… | — |

### Régulier

| Fonction | Statut | Preuve | Manque |
|---|---|---|---|
| Propriétés (frontmatter) en aperçu | PARTIELLE | e2e : live preview draws … properties | Modifier une propriété depuis l'interface non testé ; liste affichée en texte brut « [demo, accueil] » |
| Propriétés de tout le coffre, renommer une propriété partout | PARTIELLE | e2e : the properties of the whole vault… ; palette : dialogue | Renommer partout non testé dans l'app |
| Vues base de données (tableau, cartes, kanban, calendrier, `.base`) | RÉELLE | e2e : views: kanban moves, table edits and Bases files | — |
| Blocs de requête TQL | RÉELLE | e2e : query blocks… | — |
| Graphe global et local | PARTIELLE | e2e : graph: WebGL view… | Fonctionne ; 60 i/s à 10 000 nœuds non atteint sans GPU (mesures précédentes : 32 à 35 i/s), filtres et groupes non testés dans l'app |
| Canvas (JSON Canvas) | RÉELLE | e2e : a new canvas takes a text card… | — |
| Export PDF | PARTIELLE | palette : message « In the print dialog, choose “Print to File” » | Passe par la boîte d'impression du système : plus d'étapes qu'un export direct, résultat (images, liens, maths) non vérifié |
| Synchronisation chiffrée (serveur) | RÉELLE | e2e : sync: end-to-end encrypted sync… | Conflit hors ligne entre deux instances non testé dans l'app (parcours 5) |
| Git (dépôt, commit, synchro) | RÉELLE | e2e : git: create a repository… | — |
| Publication en site statique | RÉELLE | e2e : publishing exports only… | Maths et images du site non vérifiées (parcours 7) |
| Rechercher-remplacer dans tout le coffre | RÉELLE | e2e : find and replace in all notes… | — |

### Rare

| Fonction | Statut | Preuve | Manque |
|---|---|---|---|
| Encadrés repliables en aperçu en direct | PARTIELLE | e2e : callouts and diagrams… (échec) | Bouton d'édition du diagramme inaccessible au clic (défaut 2) |
| Maths, code coloré, Mermaid en lecture | RÉELLE | e2e : reading view renders math, callouts and code | Zoom des diagrammes non testé dans l'app |
| Tableaux, notes de bas de page, surlignage, commentaires | PARTIELLE | capture 066 (tableau, note de bas de page) | Pas de test qui vérifie chaque élément |
| Mode Vim | NON VÉRIFIÉE | test unitaire `vim.test.ts` seulement | Pas de test dans l'app |
| Commandes `/` | NON VÉRIFIÉE | test unitaire `slash.test.ts` seulement | Pas de test dans l'app |
| Nombre de mots | RÉELLE | capture 066 (barre d'état « 162 words ») | — |
| Plan, vue des notes de bas de page | RÉELLE | e2e : renaming a heading… (plan) ; capture 066 | — |
| Composeur : extraire, fusionner | PARTIELLE | palette : dialogues | Fusion et extraction non testées de bout en bout |
| Onglets, volets divisés | PARTIELLE | e2e : the side pane mirrors… | Volet étroit : le contrôle Aperçu / Source / Lecture recouvre le titre de l'onglet, et le texte de l'état vide apparaît derrière la note (capture 066) |
| Fenêtres multiples | RÉELLE | e2e : a second window opens… | — |
| Palette de commandes | PARTIELLE | e2e : Ctrl+K… (échec), palette | Défaut 1 |
| Raccourcis personnalisables | RÉELLE | e2e : a shortcut can be rebound, and reset | Export et import des raccourcis non testés |
| Signets | PARTIELLE | palette | « Bookmark this note » ne montre rien à l'écran (annonce au lecteur d'écran seulement) |
| Dispositions enregistrées | RÉELLE | e2e : a named layout brings tabs back | — |
| Note aléatoire, note horodatée | RÉELLE | palette (onglet ouvert, `202612160911.md` créé) | — |
| Diapositives | RÉELLE | e2e : a note is presented as slides | — |
| Enregistreur audio | NON VÉRIFIÉE | e2e sauté | Pas d'encodeur Opus dans le WebKit de cette machine |
| PDF : lecture et surlignage dans une note compagnon | RÉELLE | e2e : a PDF shows its text… | — |
| Pièces jointes inutilisées vers la corbeille | RÉELLE | e2e : unused attachments go to the system trash | — |
| Extraits CSS | RÉELLE | e2e : a CSS snippet applies… | — |
| Extensions isolées | RÉELLE | e2e : extensions: install with consent… | — |
| Liens `tessella://` | RÉELLE | e2e : tessella:// links reach the running window | — |
| Thème clair / sombre | RÉELLE | e2e : settings switch the language and the theme | — |
| Couleur d'accent du système | RETIRÉE | grep sur le code, les réglages, README et FEATURES.md (18 déc.) | L'accent est fixe |
| Français et anglais | RÉELLE | e2e : settings switch the language… | Complétude des traductions vérifiée par un test unitaire seulement |
| Navigation au clavier, noms accessibles | RÉELLE (2026-12-17) | e2e : every control can be reached… ; axe-core sans violation sur 68 captures (bench-results/a11y-screens.json) ; arbre AT-SPI lu comme Orca, fr et en (bench-results/orca-names*.json) | Au départ : contraste (défaut 3), noms Orca non vérifiés. Orca lui-même (synthèse vocale) non lancé : l'arbre AT-SPI est ce qu'il lit |
| Ouvrir un `.md` depuis Fichiers | NON VÉRIFIÉE | type MIME déclaré dans le `.desktop` | Pas de test sur un bureau réel |
| Wayland, HiDPI | NON VÉRIFIÉE | — | Seul X11 (Xvfb) est testé |
| Notifications du bureau | NON VÉRIFIÉE | test Rust avec un faux serveur D-Bus | Pas de test dans une session de bureau |
| Aucune télémétrie | NON VÉRIFIÉE | — | Pas encore de relevé des connexions réseau de l'app |
| Ouvrir un autre coffre | NON VÉRIFIÉE | palette : aucun effet visible par WebDriver | Ouvre la boîte de dialogue GTK, que WebDriver ne voit pas |

Aucune fonction **FACTICE** n'a été trouvée : chaque commande lancée a soit agi, soit
affiché pourquoi elle ne pouvait pas agir (par exemple « Git: this vault is not in a Git
repository »), et aucune erreur de script n'a été relevée dans la page pendant le
balayage.

## 3. Commandes de la palette (balayage de départ)

« Aucun » veut dire que rien n'a changé à l'écran ni sur le disque. Les cas expliqués :
« Default text size » (la taille était déjà celle par défaut), « Save now » (la note était
déjà enregistrée), « Go back / Go forward » (pas d'historique à ce moment),
« Open another vault » (boîte de dialogue GTK, invisible pour WebDriver),
« Bookmark this note » (signet ajouté mais aucun retour visible, voir plus haut),
« Switch between editing and reading / live preview and source » (le relevé ne lit pas
le mode d'affichage ; ces deux bascules sont prouvées par le test e2e Ctrl+E). Les
commandes affichées en anglais le sont parce que le balayage tourne avec `LANG=C`.

| Commande | Effet observé | Message affiché | Erreurs |
|---|---|---|---|
| About Tessella | texte affiché, dialogue, « About Tessella » |  | 0 |
| Bookmark the current search | panneau | Type a search first, then bookmark it. | 0 |
| Bookmark the heading at the cursor | **aucun** |  | 0 |
| Bookmark this note (or remove its bookmark) | **aucun** |  | 0 |
| Close the tab | onglet actif, texte affiché, onglets |  | 0 |
| Customize keyboard shortcuts | texte affiché, dialogue, « Keyboard shortcuts » |  | 0 |
| Default text size | **aucun** |  | 0 |
| Export the note to PDF… | **aucun** | In the print dialog, choose “Print to File” and the PDF format. | 0 |
| Find and replace in all notes… | texte affiché, dialogue, « Find and replace in all notes » |  | 0 |
| Focus the file list | texte affiché, panneau |  | 0 |
| Git: commit all changes | panneau | Git: this vault is not in a Git repository | 0 |
| Git: synchronise | **aucun** | Git: this vault is not in a Git repository | 0 |
| Go back | **aucun** |  | 0 |
| Go forward | **aucun** |  | 0 |
| Insert a template | **aucun** | No template found in the folder “Templates”. Choose the templates folder in Sett | 0 |
| Keyboard shortcuts | dialogue, « Keyboard shortcuts » | No template found in the folder “Templates”. Choose the templates folder in Sett | 0 |
| Larger text | apparence |  | 0 |
| Merge this note into another… | dialogue, « Merge Accueil into… » |  | 0 |
| Move the note to a folder | dialogue, « Move to folder… » |  | 0 |
| Move the selection to a new note | **aucun** | Select the text to move first. | 0 |
| New canvas | onglet actif, onglets, `Untitled canvas.canvas` créé |  | 0 |
| New folder | texte affiché, dialogue, « New folder » |  | 0 |
| New note | onglet actif, texte affiché, dialogue, onglets, `Untitled.md` créé, « Rename… » |  | 0 |
| New note from a template | **aucun** | No template found in the folder “Templates”. Choose the templates folder in Sett | 0 |
| New note named after the current time | onglet actif, texte affiché, onglets, `202612160911.md` créé |  | 0 |
| New view (table, cards, kanban, calendar) | onglet actif, texte affiché, onglets, `View.tql` créé |  | 0 |
| Next tab | onglet actif |  | 0 |
| Open a note | dialogue, « Open a note » |  | 0 |
| Open a random note | onglet actif |  | 0 |
| Open a saved layout | **aucun** | No saved layouts in this vault yet. | 0 |
| Open another vault | **aucun** |  | 0 |
| Open note to the side | dialogue |  | 0 |
| Open the graph | onglet actif, onglets |  | 0 |
| Open the next existing daily note | dialogue | No later note | 0 |
| Open the note of the next day, week or month | onglet actif, onglets, `2026-12-17.md` créé |  | 0 |
| Open the note of the previous day, week or month | onglet actif, onglets, `2026-12-15.md` créé |  | 0 |
| Open the previous existing daily note | onglet actif, onglets |  | 0 |
| Open today's daily note | onglet actif, dialogue, onglets, `2026-12-16.md` créé |  | 0 |
| Open tomorrow's daily note | onglet actif, onglets |  | 0 |
| Open yesterday's daily note | onglet actif, dialogue, onglets |  | 0 |
| Present the note as slides | dialogue, « Presentation of Accueil » |  | 0 |
| Preview the link at the cursor | dialogue | Put the cursor on a link to a note first. | 0 |
| Previous tab | onglet actif |  | 0 |
| Publish as a static site… | dialogue, « Publish as a static site » |  | 0 |
| Record audio into this note | dialogue | This system cannot record audio here: GStreamer's Opus and WebM or Ogg plugins a | 0 |
| Rename a property in every note | dialogue, « Rename property in every note » |  | 0 |
| Rename block id and update links | dialogue | The cursor is not on a line with a block id (^id). | 0 |
| Rename heading and update links | dialogue, « Rename heading » |  | 0 |
| Rename the note | dialogue, « Rename… » |  | 0 |
| Save layout as… | dialogue, « Layout name » |  | 0 |
| Save now | dialogue |  | 0 |
| Search the vault | dialogue, panneau |  | 0 |
| Settings | dialogue, « Settings » |  | 0 |
| Show bookmarks | dialogue, panneau |  | 0 |
| Show links to this note | panneau, barre latérale |  | 0 |
| Show or hide the left sidebar | panneau, barre latérale |  | 0 |
| Show or hide the right sidebar | panneau, barre latérale |  | 0 |
| Show properties | panneau, barre latérale |  | 0 |
| Show tags | panneau, barre latérale |  | 0 |
| Show the calendar | panneau |  | 0 |
| Show the local graph | panneau |  | 0 |
| Show the note in the file list | panneau |  | 0 |
| Show the note's history | panneau |  | 0 |
| Show the outline | panneau |  | 0 |
| Smaller text | apparence |  | 0 |
| Switch between editing and reading | **aucun** |  | 0 |
| Switch between light and dark | apparence |  | 0 |
| Switch between live preview and source | **aucun** |  | 0 |
| Sync: sync now | panneau |  | 0 |
| Undo the last replace in all notes | **aucun** | there is no replace to undo | 0 |
| Unused attachments… | dialogue, « Unused attachments » |  | 0 |
| Open a new window | **aucun** |  | 0 |
| Delete a saved layout | **aucun** | No saved layouts in this vault yet. | 0 |
| Delete the note | texte affiché, dialogue, « Delete » |  | 0 |
| Close the vault | onglet actif, texte affiché, panneau, barre latérale, onglets |  | 0 |

## 4. Raccourcis (départ)

Vérifiés dans l'app installée par un test e2e : Ctrl+K, Ctrl+P (palette), Ctrl+O
(sélecteur), Ctrl+N (nouvelle note), Ctrl+W (fermer l'onglet), Ctrl+E (lecture),
Ctrl+G (graphe), Ctrl+, (réglages), Alt+D (note du jour), Alt+← (retour), F2 (renommer),
Ctrl+Z (annuler).

NON VÉRIFIÉS dans l'app (aucun test ne les presse encore) : Ctrl+Shift+F, F1, Ctrl+Shift+N,
Ctrl+\\, F6, Ctrl+Shift+E, Ctrl+S, Ctrl+Tab / Ctrl+Shift+Tab, Ctrl+PageUp / PageDown,
Alt+→, F9, Shift+F9, Ctrl+Shift+L, Ctrl+Shift+D, Ctrl+= / Ctrl+- / Ctrl+0, Alt+T, Alt+N,
Ctrl+Shift+G, Alt+Maj+← / →, et ceux de l'éditeur (Ctrl+B, Ctrl+I, Ctrl+Shift+X,
Ctrl+Shift+H, Ctrl+`, Ctrl+L, Ctrl+Alt+K, Ctrl+Alt+0 à 6). Défaut connu : Ctrl+Alt+K
après une note créée depuis la palette (défaut 1).

## 5. Réglages (départ)

| Réglage | Statut | Preuve ou manque |
|---|---|---|
| Langue | RÉELLE | e2e : settings switch the language and the theme |
| Thème clair / sombre / système | RÉELLE | même test |
| Couleur d'accent (thème, bureau, personnalisée) | À RETIRER | L'accent devient fixe (#E08A5B en sombre, #A84B24 en clair) |
| Taille du texte | NON VÉRIFIÉE | Le zoom (Ctrl+= / Ctrl+-) agit (palette) ; le réglage lui-même n'est pas testé |
| Largeur de lecture | NON VÉRIFIÉE | Pas de test |
| Correcteur orthographique | NON VÉRIFIÉE | Pas de test |
| Mode Vim | NON VÉRIFIÉE | Test unitaire seulement |
| Numéros de ligne | NON VÉRIFIÉE | Pas de test |
| Mode concentration | RÉELLE | e2e : typing fades the frame away… |
| Enregistrement automatique (délai) | NON VÉRIFIÉE | Pas de test du délai |
| Médias distants | NON VÉRIFIÉE | Pas de test |
| Correspondance exacte (recherche) | NON VÉRIFIÉE | Test unitaire `exact.test.ts` seulement |
| Notifications du bureau | NON VÉRIFIÉE | Test Rust avec un faux serveur D-Bus seulement |
| Git : commit automatique, synchro automatique | NON VÉRIFIÉE | Pas de test du minuteur |
| Pièces jointes : dossier, style de lien | PARTIELLE | e2e : pasted and dropped files… (réglage par défaut seulement) |
| Notes périodiques : dossier, format, modèle, début de semaine | PARTIELLE | e2e : daily notes… (une partie des réglages) |
| Modèles : dossier, format de date et d'heure | PARTIELLE | e2e : daily notes… |

## 6. Informations affichées (README, FEATURES.md)

| Affirmation | Statut | Remarque |
|---|---|---|
| « suit […] la couleur d'accent du système » (README, F95) | RETIRÉ | README et F95 disent « accent fixe » |
| Tableau « Performances » du README | À REMPLACER | Mesuré avec une note de 5 000 lignes pour la frappe ; les nouvelles mesures utilisent 10 000 lignes et donnent le 95e centile |
| « Graphe : objectif 60 i/s avec 10 000 nœuds » (F25) | PARTIELLE | Non atteint sans GPU ; à mesurer et à expliquer |
| « testée avec axe-core […] à zéro violation grave » (F114) | FAUX au départ | Une violation de contraste depuis la nouvelle palette (défaut 3) |
| « ouvre les `.md` depuis Fichiers » | NON VÉRIFIÉE | Voir plus haut |
| « Wayland / X11 / HiDPI » (F112) | NON VÉRIFIÉE pour Wayland et HiDPI | Voir plus haut |
| « Aucune requête réseau » (F116) | NON VÉRIFIÉE | Voir plus haut |
| « Export PDF » (F102) | PARTIELLE | Voir plus haut |
| « Il n'y a pas encore de dépôt APT public » | Exact | Le dépôt signé reste local |

## 7. Classement d'usage

Le classement demandé (quotidien, régulier, rare) a été confronté aux sources publiques
suivantes, lues le 16 déc. 2026 :

- Les 28 « core plugins » de la documentation d'Obsidian
  (<https://obsidian.md/help/plugins>) : la liste des fonctions que l'éditeur juge assez
  utiles pour les livrer lui-même.
- Les téléchargements des extensions communautaires
  (<https://www.obsidianstats.com/most-downloaded>), qui montrent les besoins que les
  fonctions de base ne couvrent pas : Excalidraw 9,4 M (dessin), Templater 6,4 M
  (modèles), Dataview 5,5 M (requêtes et tableaux de propriétés), Tasks 4,8 M (tâches
  avec échéances), Git 3,6 M, Advanced Tables 3,5 M (édition des tableaux Markdown),
  Calendar 3,4 M (notes quotidiennes), Kanban 2,9 M, Remotely Save 2,4 M (synchro),
  Omnisearch 2,2 M (recherche), Outliner 1,6 M (listes), Recent Files 1,3 M.
- Les demandes du forum (<https://forum.obsidian.md/c/feature-requests/8>) : éditeur
  entièrement visuel (189 réponses, 39 495 vues), modifier une note intégrée sur place
  (208 réponses, 33 225 vues), tâches dans les Bases (33 réponses, 11 288 vues), vue
  calendrier des Bases (22 réponses, 9 853 vues).

Ajustements retenus :

- **Quotidien** : la liste demandée, plus deux besoins que les téléchargements placent
  très haut : l'édition des **tableaux** Markdown (Advanced Tables) et l'accès aux
  **notes récentes** (Recent Files). Les **tâches** gagnent les échéances (Tasks).
- **Régulier** : la liste demandée, plus le **kanban** (2,9 M), qui fait partie des vues
  base de données de Tessella.
- **Rare** : tout le reste. Le **dessin à main levée** (Excalidraw) est le besoin le plus
  téléchargé mais n'existe pas dans Tessella : il va dans ROADMAP.md, pas dans
  l'interface.

## 8. Performances de départ (16 déc. 2026, avant toute modification)

Mesurées sur le .deb du commit `ceffccc`, installé dans `/usr/bin/tessella`, sur la
machine de travail : Ubuntu 24.04.5, 4 cœurs, 15 Gio de RAM, sans GPU (Xvfb, rendu
logiciel). Coffres synthétiques de 1 000, 10 000 et 100 000 notes
(`tessella-bench gen --seed 42`, comme dans BENCHMARK_PROTOCOL.md). Données brutes :
`docs/audit/baseline/perf/*.json` ; script de lancement : `docs/audit/baseline/perf/perf-app.sh`.
Tableaux produits par `python3 scripts/bench/report_tables.py --dir docs/audit/baseline/perf`.

Limites de ces mesures de départ, corrigées pour les mesures suivantes :

- Le banc du cœur prenait encore la valeur haute du milieu comme médiane pour un nombre
  pair d'essais ; il fait maintenant la moyenne des deux valeurs du milieu.
- L'indexation du cœur n'a été mesurée qu'une fois par taille ; l'option
  `--index-runs 10` est ajoutée pour la suite.
- Avec 10 essais, le p95 au rang le plus proche est le maximum.

| Mesure | 1 000 notes | 10 000 notes | 100 000 notes |
|---|---|---|---|
| Première ouverture (index construit) | 2 673 ms | 3 824 ms | 14 602 ms |
| Démarrage à chaud, médiane (p95), 10 essais | 1 342 ms (p95 1 584) | 1 466 ms (p95 1 644) | 3 548 ms (p95 3 904) |
| Démarrage à froid, caches vidés, médiane (p95), 10 essais | 1 372 ms (p95 1 490) | 1 682 ms (p95 1 772) | 4 472 ms (p95 4 984) |
| RAM au repos (PSS, tous processus, 60 s), médiane (p95) | 417,1 Mio (p95 425,3) | 458,7 Mio (p95 460,1) | 852,8 Mio (p95 881,0) |
| RAM en charge (21 onglets, recherche, graphe) | 768,6 Mio | 809,3 Mio | 1 394,4 Mio |
| Frappe, touche → image qui dessine le caractère | 16 ms (p95 23) | 16 ms (p95 22) | 16 ms (p95 22) |
| Frappe, touche → image suivante (borne haute) | 34 ms (p95 45) | 34 ms (p95 44) | 33 ms (p95 45) |
| Commit mesuré | `ceffccc` | `ceffccc` | `ceffccc` |

| Mesure (cœur seul) | 1 000 notes | 10 000 notes | 100 000 notes |
|---|---|---|---|
| Indexation complète | 862 ms (1 essai) | 2 960 ms (1 essai) | 31 190 ms (1 essai) |
| Mémoire du processus après indexation (RSS) | 45 Mo | 118 Mo | 410 Mo |
| Recherche, pire médiane sur 18 requêtes | 1,78 ms | 5,53 ms | 21,70 ms |
| Recherche, pire p95 sur 18 requêtes | 2,92 ms | 13,11 ms | 33,19 ms |
| Sélecteur rapide, pire médiane (8 requêtes) | 0,18 ms | 1,09 ms | 5,13 ms |
| Sélecteur rapide, pire p95 | 2,33 ms | 7,51 ms | 6,63 ms |
| Requêtes TQL, pire médiane (5 requêtes) | 0,79 ms | 18,01 ms | 165,30 ms |

Détail de la recherche sur 100 000 notes (médiane et p95 sur 10 essais) :

| Requête | Résultats | Médiane | p95 |
|---|---|---|---|
| `zxqrareone` | 1 | 4,03 ms | 11,88 ms |
| `zxqrareten` | 10 | 3,91 ms | 4,05 ms |
| `zxqrarehundred` | 100 | 4,90 ms | 5,88 ms |
| `kalo` | 73 258 | 13,76 ms | 16,78 ms |
| `ka` | 100 000 | 21,70 ms | 33,19 ms |
| `"rare marker"` | 100 | 8,37 ms | 9,07 ms |
| `tag:#t3` | 12 124 | 2,54 ms | 2,81 ms |
| `tag:area` | 66 920 | 13,29 ms | 18,47 ms |
| `[status:done]` | 24 794 | 2,89 ms | 5,60 ms |
| `[score:<10]` | 10 015 | 2,01 ms | 2,63 ms |
| `file:000123` | 1 | 4,63 ms | 7,98 ms |
| `path:d1/d2` | 2 000 | 3,50 ms | 3,98 ms |
| `zxqrarehundred OR zxqrareten` | 100 | 7,32 ms | 8,27 ms |
| `kalo -mine` | 29 681 | 13,50 ms | 18,49 ms |
| `task-todo:kalo` | 3 708 | 11,96 ms | 13,33 ms |
| `line:(rare marker)` | 100 | 3,47 ms | 4,23 ms |
| `/zxqrare(one\|ten)/` | 10 | 16,48 ms | 19,40 ms |
| `section:(zxqrareten marker)` | 10 | 1,80 ms | 2,08 ms |


Écarts aux objectifs à ce stade :

- **Frappe < 16 ms au p95** : manqué (22 à 23 ms pour l'image qui dessine le caractère).
- **Recherche < 50 ms sur 100 000 notes** : atteint pour le cœur (pire p95 33 ms) ; à
  vérifier dans l'app.
- **≤ 50 % d'Obsidian** : non mesurable ici (voir BENCHMARK_REPORT.md, section 6).
- **Graphe à 60 i/s** : non mesurable sans GPU.

## 9. Statut final (17 déc. 2026)

Les sections 1 à 8 sont l'audit de départ, gardé tel quel. Cette section donne le statut
de chaque fonction **à la fin du travail**, vérifié sur le paquet
`target/deb/tessella_0.1.0_amd64.deb` installé par `apt install` dans `/usr/bin/tessella`
(Ubuntu 24.04.5, 4 cœurs, 16 Gio, sans GPU, X11 virtuel Xvfb).

Le 18 déc., un défaut vu en faisant les captures (un alias bien assorti passait sous une
note mal assortie dans les suggestions de lien) a été corrigé au commit `f823084`. Le
paquet `target/deb/tessella_0.1.2_amd64.deb` (SHA-256 `83e25e01e20fa264…`) a alors été
installé, et les preuves de la liste ci-dessous refaites sur lui (section 9.3). Les
statuts restent les mêmes.

Preuves, toutes produites sur ce binaire installé :

- **e2e** : `node ui/e2e/run.mjs /usr/bin/tessella`, 58 tests. Journal :
  [docs/audit/final/e2e-deb.log](docs/audit/final/e2e-deb.log). 57 passent au premier
  passage ; le 58ᵉ (extensions) échouait parce que le script cliquait dans une page de
  réglages fermée depuis l'arrivée des catégories. Le script ouvre maintenant la catégorie
  « Extensions » comme un utilisateur, et le test passe
  ([relance](docs/audit/final/e2e-deb-extensions-rerun.log)). L'app n'a pas changé entre
  les deux.
- **parcours** : `node ui/e2e/journeys.mjs /usr/bin/tessella`, 7 parcours sur 7.
  Résultats : [docs/audit/final/journeys-deb.json](docs/audit/final/journeys-deb.json),
  journal : [docs/audit/final/journeys-deb.log](docs/audit/final/journeys-deb.log).
- **démarrages** : 50 démarrages à froid consécutifs, 50 réussis
  ([bench-results/startup/starts-50-deb.txt](bench-results/startup/starts-50-deb.txt)) ;
  reprise quand une autre instance quitte sans répondre, 20 sur 20
  ([handoff-after.txt](bench-results/startup/handoff-after.txt), contre 0 sur 5 avant le
  correctif : [handoff-before.txt](bench-results/startup/handoff-before.txt)).
- **captures** : `node ui/e2e/polish.mjs`, mêmes écrans en sombre et en clair
  ([docs/audit/final/shots/](docs/audit/final/shots/)).

### Quotidien

| Fonction | Statut | Preuve | Reste |
|---|---|---|---|
| Écrire, enregistrer sur le disque | RÉELLE | e2e : typing is saved to disk ; parcours 3 | En cas d'arrêt brutal (SIGKILL) pendant la frappe, au plus 959 ms de frappe perdues sur 5 essais (157 caractères tapés à la vitesse du script) : l'enregistrement a lieu au plus tard 1 s après la première modification non enregistrée |
| Ouvrir une note (sélecteur, palette, liste) | RÉELLE | e2e : quick switcher…, Ctrl+K… ; parcours 6 (100 000 notes, clavier seul) | — |
| Nouvelle note (Ctrl+N, palette) | RÉELLE | e2e : new note (Ctrl+N)…, Ctrl+K: one bar… (défaut 1 corrigé) | — |
| Chercher (plein texte, opérateurs, requête expliquée) | RÉELLE | e2e : search finds text… ; parcours 6 | — |
| Suivre un lien, revenir | RÉELLE | e2e : clicking a wikilink… | — |
| Suggestion de liens à la frappe de `[[`, alias compris | RÉELLE (18 déc.) | e2e : typing [[ suggests notes and aliases… ; capture `alias` (sombre et clair) : « Home → Accueil » en tête pour `[[Hom`, Entrée écrit `[[Accueil\|Home]]` dans le fichier ([alias.json](docs/audit/final/shots/alias.json)) ; test `ui/tests/complete.test.ts` | Jusqu'au 18 déc., les alias étaient listés après toutes les notes, même mal assorties : corrigé (`f823084`) |
| Alias | RÉELLE | même test ; e2e : a link shows the note's name… | — |
| Lien affiché par le nom de la note, chemin en infobulle | RÉELLE | e2e : a link shows the note's name, its path in the tooltip, the file unchanged | — |
| Rétroliens, mentions non liées | RÉELLE | e2e : backlinks and unlinked mentions… | — |
| Renommer une note, un titre, un bloc sans casser les liens | RÉELLE | e2e : renaming a note (F2)…, renaming a heading or a block id… ; parcours 2 | — |
| Déplacer une note | RÉELLE | e2e : moving a note to a folder keeps the links… ; parcours 2 | — |
| Coller ou déposer une image | RÉELLE | e2e : pasted and dropped files… | — |
| Tags imbriqués, recherche par tag | RÉELLE | e2e : nested tags are listed under their parent… | — |
| Tâches : cocher en aperçu, requêtes de tâches | RÉELLE | e2e : ticking a task…, query blocks… | — |
| Notes quotidiennes, calendrier, modèles | RÉELLE | e2e : daily notes, calendar and templates | Dans un coffre Obsidian, le dossier des notes du jour et des modèles est à régler une fois (les réglages `.obsidian/` ne sont jamais lus, ADR 0013) |
| Historique : versions hors du coffre, restaurer | RÉELLE | e2e : history keeps versions…, a version from the history is restored | — |
| Modifications faites par un autre programme | RÉELLE | e2e : changes made by another program…, an edit made while… ; parcours 4 | — |
| Fichier non UTF-8 ouvert en lecture seule | RÉELLE | e2e : a file that is not UTF-8… | — |
| Ouvrir un coffre Obsidian sans rien modifier | RÉELLE | parcours 1 (19 fichiers, 15 ouverts, 0 modifié, empreinte identique) | — |

### Régulier

| Fonction | Statut | Preuve | Reste |
|---|---|---|---|
| Propriétés : affichage, modification sur place, renommer partout | RÉELLE | e2e : properties are edited in place, and a property is renamed in every note ; the properties of the whole vault… | — |
| Vues base de données (tableau, cartes, kanban, calendrier, `.base`) | RÉELLE | e2e : views: kanban moves, table edits and Bases files | Les fichiers `.base` sont lus, pas modifiés (affiché dans la vue) |
| Blocs de requête TQL | RÉELLE | e2e : query blocks… | — |
| Graphe global et local | RÉELLE | e2e : graph: WebGL view…, mesures (BENCHMARK_REPORT.md) | 60 i/s à 10 000 nœuds non atteint sur cette machine sans GPU (voir BENCHMARK_REPORT.md) ; dessin faux si la composition WebKit est coupée (`WEBKIT_DISABLE_COMPOSITING_MODE=1`) |
| Canvas (JSON Canvas) | RÉELLE | e2e : a new canvas takes a text card… | — |
| Export PDF | RÉELLE | parcours 7 (titre, liens, maths, images, aucun Markdown restant) | — |
| Synchronisation chiffrée, conflit hors ligne | RÉELLE | e2e : sync: end-to-end encrypted sync… ; parcours 5 (deux versions gardées sur les deux appareils) | — |
| Git (dépôt, commit, synchro) | RÉELLE | e2e : git: create a repository… | — |
| Publication en site statique | RÉELLE | e2e : publishing exports only… ; parcours 7 (images, maths, aucun lien mort) | — |
| Rechercher-remplacer dans tout le coffre | RÉELLE | e2e : find and replace in all notes… | — |
| Signets | RÉELLE | e2e : a bookmark is added with a visible notice and listed | — |

### Rare

| Fonction | Statut | Preuve | Reste |
|---|---|---|---|
| Encadrés repliables, diagrammes en aperçu en direct | RÉELLE | e2e : callouts and diagrams are drawn in live preview (défaut 2 corrigé) | — |
| Maths, code coloré, Mermaid en lecture | RÉELLE | e2e : reading view renders math, callouts and code | — |
| Tableaux, notes de bas de page, surlignage, commentaires | RÉELLE | e2e : tables, footnotes, highlights and comments are drawn… | — |
| Mode Vim | RÉELLE | e2e : Vim key bindings work when switched on | — |
| Commandes `/` | RÉELLE | e2e : slash commands insert blocks | — |
| Extraire une sélection, fusionner deux notes | RÉELLE | e2e : a selection moves to a new note, and a note is merged… | — |
| Volets divisés, volet miroir | RÉELLE | e2e : the side pane mirrors… | — |
| Fenêtres multiples | RÉELLE | e2e : a second window opens… | — |
| Palette de commandes | RÉELLE | e2e : Ctrl+K: one bar… | — |
| Raccourcis personnalisables | RÉELLE | e2e : a shortcut can be rebound, and reset | — |
| Dispositions enregistrées | RÉELLE | e2e : a named layout brings tabs back | — |
| Diapositives | RÉELLE | e2e : a note is presented as slides | — |
| Enregistreur audio | RÉELLE | e2e : the audio recorder saves a recording and links it | Sur une machine sans encodeur Opus dans WebKit, l'enregistrement est en WAV (plus lourd) |
| PDF : lecture, surlignage dans une note compagnon | RÉELLE | e2e : a PDF shows its text… | — |
| Pièces jointes inutilisées vers la corbeille | RÉELLE | e2e : unused attachments… | — |
| Extraits CSS | RÉELLE | e2e : a CSS snippet applies… | — |
| Extensions isolées | RÉELLE | e2e : extensions: install with consent… | — |
| Liens `tessella://` | RÉELLE | e2e : tessella:// links reach the running window | — |
| Barres latérales redimensionnables | RÉELLE | e2e : the side bars are resized… | — |
| Thème clair / sombre, français / anglais | RÉELLE | e2e : settings switch the language and the theme | — |
| Clavier, noms accessibles | RÉELLE | e2e : every control can be reached with the keyboard… ; axe-core | Lecteur d'écran : arbre AT-SPI lu comme Orca (fr, en), pas d'écoute d'Orca lui-même |
| HiDPI (échelle 2 sous X11) | RÉELLE | captures à 200 % de la passe de finition (docs/design/after/x2) | — |
| Wayland | NON VÉRIFIÉE | — | Aucune session Wayland sur la machine de test ; retiré du README |
| Ouvrir un `.md` depuis Fichiers | RÉELLE | 9.1 | Testé par `gio open`, le mécanisme de Fichiers ; Fichiers (Nautilus) lui-même non lancé |
| Notifications du bureau | NON VÉRIFIÉE | test Rust contre un faux serveur `org.freedesktop.Notifications` | Pas de session de bureau réelle ; retiré du README |
| Aucune télémétrie | RÉELLE | 9.1 | — |
| Ouvrir un autre coffre (boîte de dialogue) | NON VÉRIFIÉE | 9.1 | La boîte de dialogue s'ouvre ; le choix d'un dossier n'a pas pu être piloté sous Xvfb |
| Paquet .deb amd64 : installer, mettre à jour, désinstaller | RÉELLE | 9.3 : Ubuntu 24.04.5 et 26.04.1 vierges (conteneurs), lintian sans erreur ni avertissement | — |
| Paquet .deb arm64 : installer, mettre à jour, désinstaller | RÉELLE en émulation | 9.3 : Ubuntu 24.04.5 et 26.04.1 vierges, arm64 émulé par qemu | Aucun essai ni aucune mesure de performance sur du vrai matériel arm64 |
| Ouvrir un dossier comme coffre (ligne de commande, argument) | RÉELLE | e2e : opens the vault from a file argument | — |
| Suivre le thème clair ou sombre du système | RÉELLE | 9.1 | Testé avec le réglage de GTK ; le réglage de GNOME par le portail n'a pas été testé (pas de session GNOME) |

Aucune fonction **FACTICE** n'a été trouvée.

### 9.1 Vérifications hors des tests automatiques (18 déc. 2026)

- **Aucune télémétrie** : `strace -f -e trace=connect,sendto,sendmsg` sur
  `/usr/bin/tessella` ouvrant une note d'un coffre de 1 000 notes, 90 s, configuration
  neuve. 71 processus et fils suivis ; les 13 appels `connect()` visent tous des sockets
  locaux (`AF_UNIX` : affichage X, bus D-Bus, bus d'accessibilité) ; aucun `AF_INET` ni
  `AF_INET6`. Relevé : [docs/audit/final/telemetry-strace.txt](docs/audit/final/telemetry-strace.txt).
- **Ouvrir un `.md` depuis Fichiers** : après installation du .deb,
  `gio mime text/markdown` donne `org.tessella.Tessella.desktop` comme application par
  défaut ; `gio open ".../Note 000007.md"` lance Tessella sur cette note, avec son dossier
  dans l'explorateur. Capture : [docs/audit/final/open-from-files.png](docs/audit/final/open-from-files.png).
- **Thème du système** : lancée avec `GTK_THEME=Adwaita:dark` et le réglage « Comme le
  système », l'interface est sombre ; sans ce réglage, claire. Capture :
  [docs/audit/final/system-dark-theme.png](docs/audit/final/system-dark-theme.png).
- **Ouvrir un autre coffre** : la commande « Ouvrir un autre coffre » de la palette ouvre
  la boîte de dialogue de dossiers de GTK
  ([capture](docs/audit/final/open-vault-dialog.png)). Sous Xvfb, sans gestionnaire de
  fenêtres ni gvfs, la boîte n'affiche pas le contenu des dossiers et le test n'a pas pu
  y choisir un dossier. L'ouverture d'un dossier comme coffre elle-même est vérifiée par
  l'argument de la ligne de commande (e2e). Statut : **NON VÉRIFIÉE** pour le choix dans
  la boîte de dialogue.

### 9.2 Retiré du README

Le README n'affirme plus que ce qui est vérifié ci-dessus :

- tableau de performances (remplacé par un lien vers BENCHMARK_REPORT.md, qui donne aussi
  les objectifs non atteints) ;
- notifications du bureau (NON VÉRIFIÉE) ;
- « suit le thème du système » remplacé par « suit le thème clair ou sombre demandé par
  GTK » ;
- « ouvre les `.md` depuis Fichiers » remplacé par l'enregistrement comme application
  pour `.md`, vérifié par `gio open`.

La fonction de notification reste dans l'application (elle ne fait rien sans serveur de
notifications) ; sa vérification sur un vrai bureau est dans ROADMAP.md, avec Wayland.

### 9.3 Paquets et preuves refaites sur 0.1.2 (18 déc. 2026)

Sur `/usr/bin/tessella` installé depuis `tessella_0.1.2_amd64.deb` (commit `f823084`) :

- **e2e** : 58 tests sur 58 au premier passage
  ([journal](docs/audit/final/e2e-deb-0.1.2.log)).
- **parcours** : 7 sur 7 ([résultats](docs/audit/final/journeys-deb-0.1.2.json),
  [journal](docs/audit/final/journeys-deb-0.1.2.log)).
- **démarrages** : 50 démarrages à froid consécutifs, 50 réussis, aucun blocage
  ([relevé](bench-results/startup/starts-50-deb-0.1.2.txt)). Un conteneur arm64 émulé
  tournait en même temps : les durées (médiane 1 849 ms) ne servent pas de mesure de
  vitesse ; celle-ci est dans BENCHMARK_REPORT.md.
- **captures** : 22 écrans en sombre et en clair, même note, aucun menu resté ouvert sauf
  la capture `menu` elle-même ([docs/audit/final/shots/](docs/audit/final/shots/)) ;
  aucune boîte ne défile de côté ([overflow.json](docs/audit/final/shots/overflow.json)).

Installation, mise à jour et désinstallation, chacune dans un conteneur Ubuntu vierge
(`packaging/test-deb-container.sh`) : installation par `apt install`, vérification de
l'entrée de bureau, du type MIME, des icônes et de la page de manuel, lancement sur un
coffre sous Xvfb, coffre inchangé, mise à jour vers la version suivante, `apt purge`,
plus aucun fichier du paquet sur le disque. lintian : aucune erreur, aucun avertissement.

| Paquet | Ubuntu 24.04.5 | Ubuntu 26.04.1 |
|---|---|---|
| amd64, 0.1.0 → 0.1.2 | réussi ([journal](docs/audit/final/container-24.04-0.1.2.log)) | réussi ([journal](docs/audit/final/container-26.04-0.1.2.log)) |
| amd64, 0.1.0 → 0.1.1 (17-18 déc.) | réussi ([journal](docs/audit/final/container-24.04.log)) | réussi ([journal](docs/audit/final/container-26.04.log)) |
| arm64 émulé (qemu), 0.1.1 → 0.1.2 | réussi ([journal](docs/audit/final/container-24.04-arm64-0.1.2.log)) | réussi ([journal](docs/audit/final/container-26.04-arm64-0.1.2.log)) |
| arm64 émulé (qemu), 0.1.0 → 0.1.1 | réussi ([journal](docs/audit/final/container-24.04-arm64.log)) | réussi ([journal](docs/audit/final/container-26.04-arm64.log)) |

Le paquet arm64 0.1.2 est construit par compilation croisée au commit `f823084`.
arm64 n'a été essayé qu'en émulation : aucune mesure de performance sur du vrai matériel
arm64.

## 10. Mission « prête pour de vrais utilisateurs » (18 et 19 déc. 2026)

Statut de chaque point de la mission, avec sa preuve. Le paquet final est
`tessella_0.3.0` (commit indiqué en 10.9). Une preuve faite sur un paquet plus ancien
le dit ; 10.9 dit lesquelles ont été refaites sur 0.3.0 installé par apt.

### 10.1 Intégrité des notes

| Point | Statut | Preuve | Chiffres bruts |
|---|---|---|---|
| Endurance 8 h (frappe, modifications externes, renommages, déplacements, synchro entre deux instances, SIGKILL aléatoires) | voir 10.8 | `ui/e2e/endurance.mjs` ; bilan chaque heure dans `checkpoints/` | voir 10.8 |
| Disque plein, lecture seule, permission refusée, fichier supprimé pendant l'édition | FAIT (0.2.0) | `ui/e2e/write-errors.mjs` sur tmpfs plein, remontage en lecture seule, `chmod` ; [write-errors-0.2.0.json](bench-results/proofs/write-errors-0.2.0.json) | message par cause ; texte gardé hors du coffre ; réécrit 806 à 907 ms après le retour de la place ; texte gardé puis réécrit au démarrage suivant après un SIGKILL disque plein ; l'autre note jamais touchée (empreinte identique) |
| Frappe p99 < 25 ms (note de 10 000 lignes), perte ≤ 1 s après arrêt brutal | **NON ATTEINT** (perte : tenue) | BENCHMARK_REPORT section 0 ; [app-10000-cur.json](bench-results/2026-12-19/app-10000-cur.json) | p99 34 ms (référence 0.1.2 : 76 ms, mêmes minutes, machine chargée) ; perte au pire 868 ms (endurance 2 h) |

Cause du p99 restant : la machine de mesure était chargée par le test d'endurance
pendant toute la série (la référence passe de 52 à 76 ms dans les mêmes conditions) ;
l'enregistrement et l'analyse ne sont plus sur le chemin de la frappe (`7064a44`). Je
ne peux pas séparer davantage l'app de la machine tant qu'elle n'est pas à vide :
`scripts/bench/user-machine.sh` le mesurera sur un vrai poste.

### 10.2 Fonctions du quotidien

| Point | Statut | Preuve |
|---|---|---|
| Réglages `.obsidian/` lus en lecture seule (notes du jour, modèles, pièces jointes, nouvelles notes, style des liens) ; `.obsidian/` jamais modifié | FAIT | parcours 8 : empreintes SHA-256 des 6 fichiers de `.obsidian/` identiques avant et après ([journey8](bench-results/proofs/obsidian/journey8-2026-12-18.json)) ; ADR 0013 mis à jour |
| Note vide : curseur visible, « Commence à écrire… » aux couleurs de la palette | FAIT (0.2.1) | [daily/deb-0.2.1](bench-results/proofs/daily/deb-0.2.1/result.json), capture 1 |
| Onglets du même nom : dossier en petit gris | FAIT (0.2.1) | même fichier, capture 2 |
| `![[Note#Titre]]` en aperçu en direct | FAIT (0.2.1) | même fichier, capture 3 |
| Suggestions de liens : début de mot ou suite contenue ; « Hom » ne propose plus de note sans rapport | FAIT (0.2.1) | même fichier, capture 4 |
| Recherche : un seul extrait restant affiché | FAIT (0.2.1) | même fichier, capture 5 |
| Export PDF direct, sans boîte d'impression ; titres, liens, maths, images, code, encadrés vérifiés dans le PDF | FAIT | parcours 7 : `pdftotext` et `pdfimages` sur le PDF écrit (voir 10.9) |
| Ouvrir un autre coffre : choix d'un dossier dans la vraie boîte de dialogue | FAIT (0.2.1) | `ui/e2e/opendialog.mjs` sous mutter avec gvfs ; [opendialog/deb-0.2.1](bench-results/proofs/opendialog/deb-0.2.1/result.json), 3 captures |
| Plus aucune trace de « couleur d'accent du système » | FAIT | `grep` sur le code, les réglages, README et FEATURES.md (section 2) |

### 10.3 Synchro

| Point | Statut | Preuve |
|---|---|---|
| Compactage du journal, rétention réglable, dernière version de chaque fichier gardée | FAIT | 100 000 notes : journal 358,9 → 225,3 Mo, 160 001 → 100 001 entrées ; appareils identiques après ([compaction-100000.json](bench-results/proofs/sync/compaction-100000.json)) ; tests `compaction_keeps_*` |
| Renommage synchronisé comme un renommage ; renommage contre modification simultanée | FAIT | tests `a_rename_travels_as_a_rename`, `an_edit_at_the_old_path_follows_a_rename_made_elsewhere`, `a_rename_against_a_clashing_edit_keeps_both_texts_at_the_new_path` ([journal](bench-results/proofs/sync/cargo-test-tessella-sync-a3f01bc.log)) |
| Échec isolé du test réseau local | FAIT, cause dans l'app | la connexion passait par le proxy du système ; 100 passages sur 100 ([lan-100-a3f01bc.txt](bench-results/proofs/sync/lan-100-a3f01bc.txt)) |
| Échec isolé du test e2e Git | FAIT, trois causes | voir 10.3.1 |
| Coupure réseau pendant un envoi, horloges décalées de plusieurs heures, serveur redémarré pendant un cycle | FAIT | tests `a_connection_cut_in_the_middle_of_an_upload_loses_nothing`, `a_clock_hours_off_still_syncs` (+3 h et −5 h), `a_server_restarted_during_a_cycle_loses_nothing` |

#### 10.3.1 Le test e2e Git

1. 18 déc. : 99 passages sur 100. L'échec venait du nettoyage du test (dossier supprimé
   avant la fin de l'app) : **outil de test**, corrigé.
2. 19 déc., machine chargée : environ 1 échec sur 6, aussi sur le .deb 0.2.2. Le rapport
   d'échec ajouté au test a montré `index.lock: File exists` : le panneau relisait
   l'état du dépôt pendant le commit de la synchronisation. **Cause dans l'app**,
   corrigée (`a3f01bc`) ; test unitaire qui échoue sans la correction.
3. Ensuite, environ 1 échec sur 25 : le test cliquait sur « Valider » pendant que le
   dépôt se créait encore, bouton grisé, donc sans effet. **Outil de test** : il attend
   maintenant que le bouton soit actif. Aussi : un nettoyage qui échouait quand un
   processus de WebKit écrivait encore dans le dossier de données (outil de test).

100 passages consécutifs après ces corrections, 100 réussis ([git-e2e-100-after-lock-fix.txt](bench-results/proofs/sync/git-e2e-100-after-lock-fix.txt)), sur le build du commit `a3f01bc`.

#### 10.3.2 La suite e2e complète

Sur le build de `a3f01bc`, puis sur le .deb 0.2.2 pour comparer, la suite e2e complète
donnait 55 sur 58 : les trois tests qui suivent celui des liens `tessella://` échouaient,
alors qu'ils passent seuls. Le rapport ajouté au test a montré le focus dans un **PDF
intégré** : un test plus haut intègre un PDF dans la note « Courses », et le test de
l'enregistreur cliquait au milieu de cette note, donc dans le PDF. Les touches tapées
dans un PDF intégré restent dans le PDF, si bien que la palette ne s'ouvrait pas.
Cause du test : il donne maintenant le focus au texte de la note ; 58 sur 58
([journal](docs/audit/final/e2e-build-07aa001-58.log)). **Limite de l'app, non
corrigée** : quand le focus est dans un PDF intégré à une note, les raccourcis de
Tessella (palette, sélecteur…) ne répondent pas jusqu'à ce qu'on clique dans le texte.

### 10.4 Performance

Chiffres et méthode : BENCHMARK_REPORT.md, section 0, et
[`bench-results/2026-12-19/`](bench-results/2026-12-19/README.md). Chaque série a été
faite avec une version de référence dans les mêmes minutes (machine partagée et chargée
par l'endurance).

| Point | Statut | Chiffres bruts |
|---|---|---|
| Répartition du démarrage à froid | FAIT | 10 000 notes : WebKit 599 ms (`setup` → `page`), Tauri et GTK 130, chargement du script 134, index 163, interface et note 363 |
| Réduire ce qui dépend de Tessella | FAIT en partie | Vim chargé à la demande ; index lu pendant le démarrage de WebKit : 100 000 notes 3 054 ms contre 3 549 (0.2.2) ; à 10 000, phase de l'index 163 → 33 ms |
| Démarrage à froid < 1 s à 10 000 notes | **NON ATTEINT** | 1 584 ms (machine chargée ; réf. 0.1.2 1 633) ; 1 345 ms à vide le 17 déc. |
| Graphe 32 → 21 i/s expliqué et corrigé | **expliqué, non corrigé** | surface dessinée plus grande (1 060 × 866 → 1 288 × 932) ; i/s × Mpx ≈ 26–27 sans GPU ; 2 corrections essayées et retirées ([graph-drop](bench-results/proofs/graph-drop/README.md)) |
| Note ouverte à l'accent, noms longs coupés avec infobulle | FAIT | `a5fd2f4` ; e2e « graph » |
| Mesures 1 000 et 100 000 notes sur le .deb | FAIT (0.2.2) | BENCHMARK_REPORT section 0 |
| `scripts/bench/user-machine.sh` | FAIT, essai à blanc sur la VM | [dry-run](bench-results/proofs/user-machine/dry-run-vm-1000-notes.json) ; aucune connexion réseau, coffre dans `/tmp` |
| RAM, gros gaspillages faciles | FAIT en partie | mémoire rendue au système après l'ouverture : 100 000 notes 1 018 → 772 Mio au repos (réf. 0.1.2 : 810) ; l'arbre des fichiers ne dessine déjà que les dossiers ouverts ; le reste (index du processus Rust 376 Mio, liste des fichiers dans la page) demanderait de changer la structure de l'index : non fait (pas de refonte) |

### 10.5 Intégration Ubuntu

| Point | Statut | Preuve |
|---|---|---|
| Wayland sans écran (mutter et weston, `GDK_BACKEND=wayland`) : ouverture, frappe, menus, glisser-déposer, presse-papiers, HiDPI 200 %, fenêtres multiples | FAIT (0.2.1), 13 sur 13 | [wayland/deb-0.2.1](bench-results/proofs/wayland/deb-0.2.1/result.json), 7 captures ; les lettres accentuées ne se tapent pas par le clavier virtuel de mutter (clavier US), elles sont vérifiées par le presse-papiers : limite de l'outil de test |
| Notifications avec un vrai démon | FAIT (0.2.1) | `notification-daemon` de GNOME sous mutter : appel `Notify` vu sur le bus et fenêtre affichée ([notify/deb-0.2.1](bench-results/proofs/notify/deb-0.2.1/result.json)) |
| Ouvrir un `.md` depuis Fichiers, Nautilus lancé pour de vrai | FAIT | `ui/e2e/nautilus.sh` : Nautilus ouvre la note avec l'application par défaut, Tessella s'ouvre dessus ([nautilus](bench-results/proofs/nautilus/result.json), 3 captures) |

### 10.6 Accessibilité

`ui/e2e/a11y.mjs`, 19 écrans dont ceux jamais vérifiés (réglages par catégorie, palette,
vues base de données, historique, calendrier, Canvas, graphe), 4 passes :
[release-2026-12-19](bench-results/proofs/a11y/release-2026-12-19/result.json).

| Point | Statut | Détail |
|---|---|---|
| Tout au clavier, focus toujours visible, noms accessibles | FAIT | parcours Tab de chaque écran ; aucun élément sans nom, aucun focus invisible, aucune perte du focus |
| Contraste dans les deux thèmes | FAIT | axe-core : 0 violation, clair et sombre |
| « Réduire les animations » | FAIT | réglage GNOME lu par WebKit (`prefers-reduced-motion`) ; rien ne bouge plus de 10 ms |
| Texte à 200 % sans contenu coupé | FAIT | page d'au moins 360 px ; ouvrir le panneau de droite ferme celui de gauche quand la place manque |

Ces passes ont été faites sur le binaire de compilation ; elles sont refaites sur 0.3.0
installé (10.9).

### 10.7 Design

| Point | Statut | Preuve |
|---|---|---|
| Couleurs par défaut de CodeMirror (crochets, sélection, recherche…) remplacées par la palette | FAIT | `ui/e2e/colors.mjs` : chaque couleur dessinée dans l'éditeur, deux thèmes, aucune couleur écrite hors d'une variable |
| Page détachée du cadre en clair et en sombre (bordure fine, sans dégradé) | FAIT | `1ad973c` ; captures finales |
| Ligne de liste plus haute avec une image | FAIT | test `livepreview-images` |
| Passe sur tous les écrans (alignements, extensions, pas d'emoji ni de caractère comme icône, pas de contrôle brut) | FAIT | `3a07c52`, `1ad973c` (curseurs, nuancier, sélecteur de fichiers) |

### 10.8 Endurance

**Durée réellement atteinte : 5 h 57 min (356,7 min), pas 8 h.** La machine de test a
redémarré d'elle-même vers 19:06 UTC et a tué le test avant la fin
([détails](bench-results/proofs/endurance/2026-12-19-deb-0.2.2-357min/README.md)).
Sur le .deb 0.2.2 installé par apt (le code d'enregistrement n'a pas changé dans 0.3.0) :

- 5 bilans complets, un par heure, de 60 à 301 min : 0 ligne perdue, 0 abîmée, 0 note
  différente entre les deux appareils, 0 fichier restant ; 41 SIGKILL au bilan 5.
- Après le redémarrage (un arrêt brutal de tout, à 356,7 min) : 8 513 lignes, 47 SIGKILL,
  0 ligne abîmée ; les 2 seules lignes absentes avaient été tapées 266 et 226 ms avant
  un SIGKILL (objectif : perte ≤ 1 s) ; 77 notes identiques sur les deux appareils.
- Course précédente : 2 h sur 0.2.1, arrêtée par fichier STOP, 19 SIGKILL, 0 perte, pire
  perte autorisée 868 ms ([dossier](bench-results/proofs/endurance/2026-12-19-deb-0.2.1-120min/)).

Ce qui change entre 0.2.2 et 0.3.0 (lecture de l'index au démarrage, verrou de Git) n'a
pas été soumis à l'endurance : 0.3.0 passe la suite e2e, les parcours et les preuves de
10.9.


### 10.9 Preuves refaites sur 0.3.0 installé par apt

`sudo apt install ./target/deb/tessella_0.3.0_amd64.deb`, puis
`scripts/proofs-on-deb.sh 0.3.0` (le 19 déc. 2026 à 19:04 UTC, machine sans autre
charge ; `/usr/bin/tessella` SHA-256 `4c4c8316dd4b1d78…`). Chaque script s'est terminé sans
erreur ([résumé](bench-results/proofs/deb-0.3.0.txt)) :

| Preuve | Résultat | Dossier |
|---|---|---|
| e2e | 58 sur 58 au premier passage | [e2e/deb-0.3.0](bench-results/proofs/e2e/deb-0.3.0/run.log) |
| Parcours (dont 7 : PDF ; 8 : coffre Obsidian, `.obsidian/` jamais écrit) | 8 sur 8 | [journeys/deb-0.3.0](bench-results/proofs/journeys/deb-0.3.0/run.log) |
| Détails du quotidien (note vide, onglets, intégration, suggestions, extrait) | 5 sur 5, 5 captures | [daily/deb-0.3.0](bench-results/proofs/daily/deb-0.3.0/result.json) |
| « Ouvrir un autre coffre » dans la vraie boîte (mutter, gvfs) | réussi, 3 captures | [opendialog/deb-0.3.0](bench-results/proofs/opendialog/deb-0.3.0/result.json) |
| Notifications, vrai démon | réussi | [notify/deb-0.3.0](bench-results/proofs/notify/deb-0.3.0/result.json) |
| `.md` ouvert depuis Nautilus | réussi, 3 captures | [nautilus/deb-0.3.0](bench-results/proofs/nautilus/deb-0.3.0/result.json) |
| Wayland (mutter et weston à 200 %) | réussi, 7 captures | [wayland/deb-0.3.0](bench-results/proofs/wayland/deb-0.3.0/result.json) |
| Couleurs de l'éditeur, deux thèmes | réussi | [colors/deb-0.3.0](bench-results/proofs/colors/deb-0.3.0/result.json) |
| Accessibilité, 19 écrans × 4 passes | réussi | [a11y/deb-0.3.0](bench-results/proofs/a11y/deb-0.3.0/) |
| Captures finales, 27 écrans × 2 thèmes | 54 captures | [final-shots/deb-0.3.0](bench-results/proofs/final-shots/deb-0.3.0/) |
| Erreurs d'écriture (disque plein, lecture seule, permission, note supprimée, SIGKILL disque plein) | 6 sur 6 | [write-errors/deb-0.3.0](bench-results/proofs/write-errors/deb-0.3.0/result.json) |

Non refait sur 0.3.0 : l'endurance (10.8, sur 0.2.2) et les mesures de performance
(BENCHMARK_REPORT section 0, sur 0.2.2, sauf le démarrage avec l'index lu à l'avance,
mesuré sur le build de 0.3.0).

### 10.10 Paquets et publication

Paquets `tessella_0.3.0` construits au commit `a3f01bc` (le code n'a pas changé depuis,
seulement les tests et la documentation) :

| Paquet | SHA-256 |
|---|---|
| `tessella_0.3.0_amd64.deb` | `62153c9febdac9f4c9c4a0561be6878b4cb90ad4857a520594f4410726d57078` |
| `tessella_0.3.0_arm64.deb` (compilation croisée) | `6e8d837c39b119549fb88d39c49dd175f31c0b309546c4e087005a32538889b2` |

lintian : aucune erreur, aucun avertissement, sur les deux
([amd64](docs/audit/final/lintian-0.3.0-amd64.txt), [arm64](docs/audit/final/lintian-0.3.0-arm64.txt)).
Installation, lancement sur un coffre, mise à jour et `apt purge` dans des conteneurs
Ubuntu vierges (`packaging/test-deb-container.sh`) :

| Paquet | Ubuntu 24.04.5 | Ubuntu 26.04.1 |
|---|---|---|
| amd64, 0.2.2 → 0.3.0 | réussi ([journal](docs/audit/final/container-24.04-0.3.0.log)) | réussi ([journal](docs/audit/final/container-26.04-0.3.0.log)) |
| arm64 **émulé** (qemu), 0.1.2 → 0.3.0 | réussi ([journal](docs/audit/final/container-24.04-arm64-0.3.0.log)) | réussi ([journal](docs/audit/final/container-26.04-arm64-0.3.0.log)) |

arm64 n'a été essayé qu'en émulation : aucun essai ni aucune mesure sur du vrai
matériel arm64.

Dépôt APT, clé et GitHub : tout est préparé, **rien n'est publié ni poussé, aucune vraie
clé n'est créée**. `packaging/apt-repo.sh` signe avec une ou plusieurs clés ;
`packaging/test-key-rotation.sh` fait la rotation complète avec deux clés jetables
(ancienne seule, les deux, nouvelle seule) et réussit sur Ubuntu 24.04 et 26.04 avec le paquet 0.3.0 ([24.04](docs/audit/final/key-rotation-24.04-0.3.0.log), [26.04](docs/audit/final/key-rotation-26.04-0.3.0.log)) ;
`.github/workflows/release.yml` (étiquette `v*` → paquets amd64 et arm64, tests en
conteneur, brouillon de version) passe `actionlint`. Les étapes qui reviennent à
l'utilisateur sont dans [docs/RELEASE.md](docs/RELEASE.md).
