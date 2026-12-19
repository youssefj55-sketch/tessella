<p align="center"><img src="assets/logo.svg" width="96" alt="Logo de Tessella : trois tesselles hexagonales décalées"></p>

# Tessella

Tessella est une application de notes Markdown locale et libre (GPL-3.0) pour Ubuntu.
Vos notes restent des fichiers `.md` ordinaires dans un dossier à vous. Tessella les relie
(liens, rétroliens, tags, propriétés, graphe), les cherche et les synchronise, sans compte,
sans abonnement et sans télémétrie.

Elle ouvre aussi un coffre Obsidian existant tel quel : les fichiers ne sont pas réécrits
à l'ouverture, et le dossier `.obsidian/` est lu mais jamais modifié.

![Aperçu en direct d'une note dans Tessella](docs/screenshots/live-preview.png)

*In English: Tessella is a local, open-source (GPL-3.0) Markdown note app for Ubuntu.
The interface is available in English and French. See [Install](#installer) and
[Build](#compiler-depuis-les-sources) below; the commands are the same in both languages.*

## Ce qu'elle fait

- **Écrire** : éditeur CodeMirror 6 en mode source, aperçu en direct ou lecture ; encadrés
  (callouts), maths KaTeX, diagrammes Mermaid avec zoom, tableaux, tâches, notes de bas de
  page, surlignage, commentaires `%%`, mode Vim, commandes `/`. Pas de fermeture
  automatique ni de suggestions dans les maths `$…$`.
- **Relier** : wikilinks et liens Markdown, liens vers un titre ou un bloc, intégrations
  (y compris de plages de titres), alias, rétroliens, mentions non liées (à lier une par
  une ou toutes à la fois), panneau des liens non résolus avec création de la note en un
  clic. Renommer une note, un titre ou un bloc met à jour tous les liens qui le visent.
- **Retrouver** : recherche plein texte avec opérateurs (`tag:`, `path:`, `line:`,
  `[prop:valeur]`, regex…), insensible aux accents, rechercher-remplacer dans tout le
  coffre avec aperçu, requête expliquée en mots, sélecteur rapide, palette de commandes,
  réglage « correspondance exacte » pour qui préfère éviter le flou.
- **Organiser** : propriétés typées (le frontmatter n'est réécrit que pour la clé modifiée),
  langage de requête TQL (`TABLE`, `LIST`, `TASK`) dans des blocs de requête, vues tableau,
  cartes, liste, kanban et calendrier, lecture des fichiers `.base`, notes du jour à
  l'année, modèles sans code exécuté, Canvas (JSON Canvas 1.0), liste de toutes les
  propriétés du coffre, pièces jointes non utilisées à envoyer à la corbeille.
- **Lire et annoter des PDF** : surlignages et commentaires enregistrés dans une note
  Markdown compagnon (`X.annotations.md`) ; le PDF n'est jamais modifié.
- **Voir** : graphe global en WebGL2 et graphe local, filtrés avec la même syntaxe que la
  recherche, navigables au clavier.
- **Garder** : écritures atomiques, historique des versions hors du coffre avec
  comparaison entre deux versions quelconques, Git intégré (commit, journal, diff,
  push/pull), fusion à trois voies quand un fichier change hors de l'app.
- **Synchroniser, gratuitement** (pas de service payant : vous hébergez le serveur) : chiffrement de bout en bout (XChaCha20-Poly1305, clé
  dérivée par Argon2id), serveur auto-hébergeable (paquet `.deb` ou Docker) ou synchro
  directe sur le réseau local ; aucune modification perdue en cas de conflit.
- **Publier, gratuitement** : export en site statique (liens, graphe et recherche côté
  client), depuis l'app ou `tessella publish`.
- **Étendre sans risque** : extensions isolées dans des Web Workers, sans accès au disque
  ni au réseau sauf permissions accordées coffre par coffre ; API TypeScript typée.
- **Ubuntu** : suit le thème clair ou sombre demandé par GTK, s'enregistre comme
  application pour les fichiers `.md` (ouverture par `gio open`, le mécanisme de
  Fichiers), liens `tessella://`.
- **Accessibilité** : tout au clavier, rôles ARIA, testée avec axe-core (WCAG 2.1 A et AA)
  dans le vrai WebKit ; interface en français et en anglais.

La liste complète, fonction par fonction, est dans [FEATURES.md](FEATURES.md) ; les
frustrations d'utilisateurs auxquelles Tessella répond sont dans
[PAIN_POINTS.md](PAIN_POINTS.md).

## Vie privée

Tessella n'envoie rien. Pas de télémétrie, pas de compte, pas de vérification de mise à
jour : lancée sur un coffre, elle n'ouvre aucune connexion réseau, seulement des sockets
locaux (affichage, D-Bus), vérifié avec `strace`
([relevé](docs/audit/final/telemetry-strace.txt)). Les seules connexions réseau sont celles que vous configurez : la synchro, Git, et
les domaines que vous autorisez à une extension. Les réglages et l'historique vivent hors
du coffre (`~/.config/tessella`, `~/.local/share/tessella`).

## Performances

Les mesures, la machine, la méthode, les résultats bruts et les objectifs non atteints
sont dans [BENCHMARK_REPORT.md](BENCHMARK_REPORT.md) et [`bench-results/`](bench-results/).
Aucune comparaison de vitesse ou de mémoire avec un autre logiciel n'a été mesurée.

## Installer

Il n'y a pas encore de dépôt APT public : le paquet se construit localement (voir
ci-dessous), puis :

```sh
sudo apt install ./target/deb/tessella_0.3.0_amd64.deb
```

Le paquet vise Ubuntu 24.04 et 26.04, en amd64 et arm64. Il installe le binaire, l'entrée
de bureau, les icônes, la page de manuel (`man tessella`) et la fiche AppStream, sans
script de maintenance ; `sudo apt purge tessella` ne laisse rien derrière lui.
Installation, mise à jour et désinstallation ont été essayées sur Ubuntu 24.04 et 26.04
vierges, en amd64, et en arm64 **émulé seulement** (qemu) : aucun essai sur du vrai
matériel arm64 (journaux et détails : [REALITY_CHECK.md, section 10](REALITY_CHECK.md)).
Sous Wayland, l'app a été essayée dans mutter et weston sans écran, pas dans une vraie
session GNOME.

Le script [`packaging/apt-repo.sh`](packaging/apt-repo.sh) produit un dépôt APT signé
avec la clé que vous lui donnez (voir [packaging/README.md](packaging/README.md)). Les
étapes de publication, de création et de rotation de la clé sont dans
[docs/RELEASE.md](docs/RELEASE.md).

## Compiler depuis les sources

```sh
sudo apt install build-essential pkg-config libwebkit2gtk-4.1-dev libsoup-3.0-dev \
  librsvg2-bin lintian dpkg-dev
cargo install tauri-cli --version '^2'
(cd ui && pnpm install --frozen-lockfile)
packaging/build-deb.sh          # construit l'app et le .deb, puis lintian
```

Pour lancer l'app sans paquet : `cd crates/tessella-app && cargo tauri dev`.

## Utiliser

```sh
tessella                        # rouvre le dernier coffre
tessella ~/Notes                # ouvre un dossier comme coffre
tessella ~/Notes/Idée.md        # ouvre la note et son coffre
tessella publish ~/Notes ~/site --all
tessella sync now ~/Notes
```

Documentation : [modèles et notes périodiques](docs/TEMPLATES.md),
[requêtes TQL](docs/TQL.md), [vues](docs/VIEWS.md), [graphe](docs/GRAPH.md),
[pièces jointes](docs/ATTACHMENTS.md), [synchro](docs/SYNC.md),
[publication](docs/PUBLISH.md), [extensions](docs/PLUGINS.md), [thèmes](docs/THEMES.md), [liens tessella://](docs/URI.md).

## Coffres Obsidian

- Les notes, les liens, les intégrations, les blocs `^id`, les encadrés, le frontmatter et
  les fichiers `.canvas` sont lus et écrits dans les mêmes formats ouverts.
- Ouvrir, indexer et parcourir un coffre ne change aucun octet (testé par empreintes
  SHA-256 avant/après).
- Quelques réglages de `.obsidian/` sont lus, jamais écrits : dossier et format des notes
  du jour, dossier des modèles, dossier des pièces jointes, dossier des nouvelles notes,
  style des liens (ADR 0013). Les empreintes des fichiers de `.obsidian/` sont identiques
  avant et après l'usage du coffre (parcours 8). Les thèmes et extensions Obsidian ne
  fonctionnent pas dans Tessella.

## Développer

| Partie | Où | Vérifier |
|---|---|---|
| Cœur (analyse, index, recherche, TQL, historique, Git) | `crates/tessella-core` | `cargo test -p tessella-core` |
| Synchro (protocole, client, serveur) | `crates/tessella-sync` | `cargo test -p tessella-sync` |
| Application Tauri | `crates/tessella-app` | `cargo clippy --workspace --all-targets -- -D warnings` |
| Interface (TypeScript strict, CodeMirror 6) | `ui/` | `npx vitest run && npx tsc --noEmit -p . && npx eslint src tests e2e scripts` |
| Tests de bout en bout (vrai WebKit) | `ui/e2e` | `dbus-run-session -- xvfb-run -a node ui/e2e/run.mjs` |
| Mesures | `crates/tessella-bench`, `scripts/bench` | voir [BENCHMARK_PROTOCOL.md](BENCHMARK_PROTOCOL.md) |

La CI ([`.github/workflows/ci.yml`](.github/workflows/ci.yml)) refuse une couverture du
cœur et de la synchro sous 85 % des lignes, une régression de plus de 15 % sur les
mesures du cœur, et toute dépendance dont la licence n'est pas compatible GPL-3.0.

L'architecture est décrite dans [ARCHITECTURE.md](ARCHITECTURE.md), les décisions dans
[`docs/adr/`](docs/adr/), l'avancement jalon par jalon dans [PROGRESS.md](PROGRESS.md).

## Salle blanche

Tessella est écrite de zéro. Aucun code, CSS, icône ou texte d'Obsidian ni d'extension
communautaire n'a été lu ou copié ; seules la documentation publique, le forum public et
les formats ouverts ont servi (voir [CLEANROOM.md](CLEANROOM.md)). Chaque dépendance et sa
licence sont listées dans [THIRD_PARTY.md](THIRD_PARTY.md).

Obsidian est un logiciel de Dynalist Inc. Tessella n'a aucun lien avec Obsidian ni avec
Dynalist Inc. ; le nom n'est cité que pour dire avec quels fichiers Tessella est compatible.

## Licence

GPL-3.0, voir [LICENSE](LICENSE).
