# ARCHITECTURE.md

## Vue d'ensemble

```
┌──────────────────────────────── tessella (binaire Tauri 2) ───────────────────────────────┐
│  ui/ (TypeScript strict, Vite)                                                              │
│   ├─ éditeur CodeMirror 6 (source / aperçu en direct) + rendu lecture (HTML du cœur)         │
│   ├─ panneaux : fichiers, recherche, backlinks, plan, tags, propriétés, calendrier, graphe   │
│   └─ hôte de plugins : Web Workers isolés + permissions                                      │
│            │  IPC Tauri (commandes typées, JSON)                                            │
│  app/src-tauri (Rust) — couche mince : commandes, fenêtres, portail XDG, notifications      │
│            │                                                                                 │
│  crates/tessella-core (Rust, sans dépendance graphique)                                      │
│   ├─ parse    : Markdown → Document (titres, blocs, liens, embeds, tags, tâches, frontmatter)│
│   ├─ vault    : parcours, résolution des liens, écritures atomiques, renommage + liens       │
│   ├─ index    : backlinks, tags, propriétés, tâches, index plein texte, cache persistant     │
│   ├─ query    : langage de recherche (opérateurs type Obsidian)                              │
│   ├─ tql      : requêtes TABLE / LIST / TASK sur l'index (blocs de requête, ADR 0012)        │
│   ├─ views    : options des vues (tableau, cartes, kanban, calendrier) (ADR 0014)            │
│   ├─ bases    : lecture des `.base` traduits en TQL, sans réécriture (ADR 0014)              │
│   ├─ periodic : notes du jour/semaine/mois/trimestre/année, formats de date FR/EN (ADR 0013) │
│   ├─ template : modèles à variables, invites et curseur, sans code exécuté (ADR 0013)        │
│   ├─ history  : historique des versions (blobs zstd dédupliqués)                             │
│   ├─ watch    : surveillance inotify, détection des modifications externes, fusion 3 voies   │
│   ├─ git      : `git` du système, non interactif ; synchro avec fusion sans perte (ADR 0011) │
│   └─ render   : HTML (lecture, export, publication)                                           │
│  crates/tessella-sync   : protocole chiffré E2E, client, serveur (binaire + Docker), P2P LAN │
│  crates/tessella-export : site statique                                                       │
│  crates/tessella-bench  : générateur de vaults, mesures du cœur                               │
└─────────────────────────────────────────────────────────────────────────────────────────────┘
```

## Principes

1. **Le cœur ne dépend de rien de graphique** : testable seul, utilisable en CLI, fuzzable.
2. **Le disque est la vérité** : l'index est un cache reconstructible ; on ne stocke jamais
   une information qui n'existe que dans l'index.
3. **Ne jamais réécrire ce que l'utilisateur n'a pas édité** : ouvrir/indexer = lecture seule.
   Une modification de propriété réécrit uniquement les octets de cette clé.
4. **Écritures atomiques** partout (`vault::atomic_write`) : temporaire dans le même dossier,
   `fsync`, `rename`, `fsync` du dossier parent ; version précédente enregistrée dans
   l'historique avant écrasement.
5. **Sécurité par défaut** : aucune requête réseau sans action explicite ; plugins isolés ;
   pas d'exécution de code dans les modèles ni les requêtes ; regex en temps linéaire.

## Modèle de données du cœur

- `NoteId` = chemin relatif normalisé (séparateur `/`), clé stable tant que le fichier ne bouge pas.
- `Document` : `frontmatter` (YAML brut + plage d'octets + valeurs parsées), `headings`
  (niveau, texte, plage), `blocks` (plage, `^id` éventuel), `links` (cible, sous-chemin
  `#titre`/`#^bloc`, alias, embed ?, plage), `tags`, `tasks` (statut, texte, dates, ligne).
- `Index` : `notes: HashMap<NoteId, NoteMeta>`, `backlinks: HashMap<NoteId, Vec<LinkRef>>`,
  `by_basename` (résolution des wikilinks au chemin le plus court), `tags`, `properties`,
  index plein texte.

## Index plein texte

Index inversé maison : tokens normalisés (minuscules, NFD sans diacritiques) →
liste triée de `(note, positions)`. Les requêtes de sous-chaîne (comportement attendu
par les utilisateurs d'Obsidian) se résolvent par : index de trigrammes → candidats →
vérification sur le texte. Ce choix évite Tantivy (plus lourd, orienté pertinence) ;
voir docs/adr/0004.

## Concurrence

Indexation initiale parallèle (`rayon`). L'index est derrière un `RwLock` ; les mises
à jour issues du watcher sont incrémentales (une note = ré-analyse de la note + mise à jour
de ses arêtes).

## Persistance

Rien n'est écrit dans le vault en dehors des notes que l'utilisateur modifie (ADR 0008) :

- cache d'index : `$XDG_CACHE_HOME/tessella/vaults/<id>/index.bin` (zstd, somme blake3,
  version du format ; ouverture incrémentale par taille et date de modification) ;
- historique des versions : `$XDG_DATA_HOME/tessella/vaults/<id>/history/` (objets zstd
  adressés par blake3, journal `log.jsonl` en ajout seul, rétention configurable) ;
- réglages propres au vault : `.tessella/` dans le vault, créé seulement au premier réglage
  modifié (pour qu'ils voyagent avec le vault quand on le synchronise).

`<id>` = 16 premiers caractères hexadécimaux du blake3 du chemin absolu du vault.
