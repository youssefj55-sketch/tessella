# Progress

This file is updated at the end of each milestone (see ROADMAP.md). The figures are
measured, never estimated; the raw results are in `bench-results/`.

## Measurement machine (milestone M1)

Ubuntu 24.04.5 container, 4 Intel Xeon cores at 2.1 GHz, 15 GB of RAM, virtual disk.
Rust 1.97 (release profile, thin LTO). Synthetic vaults produced by
`tessella-bench gen` (fixed seed), see BENCHMARK_PROTOCOL.md.

## M0 — Phase 0: done

FEATURES.md (F01–F116), PAIN_POINTS.md (P01–P30), BENCHMARK_PROTOCOL.md, CLEANROOM.md,
ARCHITECTURE.md, ROADMAP.md, ADR 0001–0008.

## M1 — Rust core: done

Crate `tessella-core` (no graphical dependency, `#![forbid(unsafe_code)]`):

- Markdown parsing (CommonMark + GFM via pulldown-cmark, plus wikilinks, embeds,
  tags, block identifiers, tasks, `%%` comments, typed YAML frontmatter);
- index: stable identifiers, interned strings, links resolved with the same rules
  as an Obsidian vault (absolute path, relative path, closest name), backlinks, unresolved
  links, unlinked mentions, hierarchical tags, properties, tasks;
- full-text search with operators (`tag:`, `path:`, `file:`, `line:`, `section:`,
  `task-todo:`, `[prop:valeur]`, comparisons, regex, OR, negation, quotes);
- index cache outside the vault (checksum, incremental reopening);
- version history outside the vault (deduplicated, compressed, configurable retention,
  diff, restore) and three-way merge;
- folder watching (external changes, renames, deletions) that ignores
  its own writes;
- atomic writes (temporary file, fsync, rename, fsync of the folder);
- renaming and moving notes and folders, renaming headings and
  block identifiers, with minimal rewriting of links (wikilinks, Markdown links that are
  encoded or in angle brackets, embeds, aliases, subpaths); preview before
  applying, refusal if a file changed in the meantime;
- property editing (add, change, delete, key rename, rename
  across the whole vault) that touches only the affected lines and checks the result by
  reading it back.

### Tests

- 74 unit tests, 2 byte-for-byte preservation integration tests (vault with
  CRLF, BOM, Latin-1 file, binaries, `.obsidian/`, invalid frontmatter), 5 property-based
  fuzzing tests (Markdown parsing, parsing of arbitrary Unicode, queries,
  property edits, renames on random vaults).
- Long fuzzing: 20,000 cases per property, no failure after fixes (two defects
  found and fixed: insufficient YAML quoting for `a:` and `,`).
- Core line coverage: **93.3%** (cargo-llvm-cov), target ≥ 85%.
- clippy with no warnings, rustfmt.

### Core measurements (medians, no interface)

| Vault | Full indexing | RSS after indexing | Reopening from the cache | RSS after reopening | Slowest query (18 queries) |
|---|---|---|---|---|---|
| 1,000 notes | 76 ms | 43 MB | 12 ms | 8.5 MB | 1.6 ms |
| 10,000 notes | 781 ms | 114 MB | 132 ms | 38 MB | 2.2 ms |
| 100,000 notes (378 MB of text) | 10.1 s | 403 MB | 1.24 s | 313 MB | 19.4 ms |

Target "search < 50 ms on 100,000 notes": met (19.4 ms for the worst query
measured, a two-letter word that matches almost the whole vault).

These figures do not compare anything yet: the comparison with Obsidian (startup, RAM,
typing latency, graph) is done at the application level, in the following milestones, and
will be reported in BENCHMARK_REPORT.md.

### Known limits

- Files that are not UTF-8 are read (tolerantly) and indexed, but
  never rewritten; a rename reports their links instead of changing them.
- Markdown "reference" links (`[a][ref]`) are reported during a rename
  rather than changed.

## M2 — Application and editor: done

Crate `tessella-app` (Tauri 2) and interface `ui/` (strict TypeScript, CodeMirror 6, no
framework, see ADR 0009):

- opening a vault (a folder, or a `.md` file passed as an argument: the vault is
  found by walking up to `.tessella/` or `.obsidian/`), recent vaults, state of
  tabs and sidebars kept per vault;
- editor with live preview (markup hidden outside the cursor line, links,
  clickable checkboxes, KaTeX formulas, properties shown as a table), source
  mode, reading mode (rendered by the core, callouts, mermaid, code highlighting);
- completion of `[[` links, `[[note#` headings and tags; formatting
  shortcuts;
- keyboard-accessible file tree with drag and drop, tabs with back/forward
  history, fuzzy quick switcher (aliases included), command palette;
- panels: search (with duration shown), tags, links (backlinks, outgoing, unlinked
  mentions with a "Link" button), outline, typed properties, version history with
  diff and restore;
- renaming from the title with link updates, deletion to the system
  trash, new note;
- automatic saving with three-way merge if another program changed the
  file; refresh of the open note when it changes on disk;
- settings: language (French, English, system), light/dark/system theme, accent
  color with checked contrast (WCAG 4.5:1), text size, reading width,
  line numbers, spell checker, remote media off by default;
- security: strict CSP, `asset:` protocol limited to the vault folder, no network
  access except remote images if the user turns them on.

### Tests

- Interface: 31 unit tests (vitest + jsdom); tsc and strict eslint with no errors.
- Application: 7 Rust tests, clippy with no warnings.
- End to end (ADR 0010): **17 scenarios on the release binary, 17 passed** (three
  runs in a row): opening by argument, live preview, typing saved to
  disk, checkbox ticked, Ctrl+O switcher, link followed and back with Alt+←, backlinks and
  mentions, search with Ctrl+Shift+F, rename that rewrites links, external change,
  merge with an external change, reading mode with Ctrl+E, Latin-1 file read-only
  and intact, Ctrl+N then deletion to the trash, history outside the vault,
  language and theme, accessible name of every control.
- Defects found by these tests and fixed: new note created without a dot before
  the extension, links panel drawn twice during close refreshes,
  checkboxes without an accessible name, a code block's language highlighted as a tag.
- Core line coverage: **93.5%**. Interface line coverage by
  unit tests: 38% (the rest, `app.ts` and the panels, is covered by the
  end-to-end tests).
- Licenses: 693 dependencies (Rust and npm), all compatible with GPL-3.0
  (`scripts/third_party.py --check`).

### Screenshots

`docs/screenshots/`: live preview, quick switcher, search, reading mode,
dark theme in French.

### Known limits (handled in the milestones shown)

- ~~Multi-line `%%…%%` comments hidden in live preview~~: done in M10.
- ~~System accent color read from GNOME~~: done in M10.
- ~~Canvas~~: done in M10.
- Measurements of the whole application (cold startup, idle RAM, typing latency)
  and comparison with Obsidian: M11, in BENCHMARK_REPORT.md.

## M3 — .deb package and Ubuntu integration: done

`packaging/build-deb.sh` produces `tessella_<version>_<arch>.deb` (native amd64, arm64 by
cross-compilation):

- stripped binary in `/usr/bin`, `.desktop` file (FR/EN, `MimeType=text/markdown`,
  opening `.md` files from Files), AppStream metadata, icons from 16 to 512 px and SVG,
  `tessella(1)` man page, DEP-5 copyright, changelog, `THIRD_PARTY.md`;
- dependencies computed by `dpkg-shlibdeps` (WebKitGTK 4.1, GTK 3…), `git` and
  `gstreamer1.0-plugins-good` recommended;
- command line: `--help`, `--version`, `tessella <dossier|fichier.md>`, GTK options
  ignored, exit code 2 for an unknown option.

### Checks

- lintian `--fail-on error,warning`: no error or warning (amd64 and arm64),
  a single documented override (false positive "embedded libyaml": yaml-rust2 reuses
  its error messages). `desktop-file-validate` with no remarks; `appstreamcli validate`:
  a single warning, no website URL, because no public address exists yet.
- Test in a clean container (`packaging/test-deb-container.sh`): installation, man
  page, MIME type and icons registered, launch on a virtual display with a
  "Tessella" window on a vault, vault unchanged to the byte, upgrade 0.1.0 → 0.1.1,
  purge with no file left:
  - amd64: **passed on Ubuntu 24.04.5 LTS and 26.04.1 LTS**;
  - arm64 (under qemu emulation): **passed on Ubuntu 24.04.5 LTS**; **passed on Ubuntu 26.04.1 LTS** (installation, launch on a vault, upgrade 0.1.0 → 0.1.1, uninstallation with no file left; under qemu).
- Signed APT repository (`packaging/apt-repo.sh`, `test-apt-repo.sh`): repository built with
  `apt-ftparchive`, signed with a throwaway key created for the test, installed then upgraded
  by `apt` in a container; a missing key is correctly refused. The real key and
  the hosting of the repository are left for the owner to choose: nothing has been signed with
  a real key or published.
- CI written (`.github/workflows/ci.yml`): format, clippy, coverage ≥ 85%, performance
  check, licenses, interface, end to end, package, container tests on amd64 and
  arm64. No GitHub repository is connected: it was run locally, step by step.

## M4 — History, merge, native Git, renames: done

History outside the vault, external watching and three-way merge were
done in M1/M2. Added in M4:

- **Native Git** (ADR 0011): Git panel (tracked branch, ahead/behind, list of
  clickable changes, message, Commit, Synchronise, recent commits), repository
  creation on request, Git commits of a note in its History panel with diff and
  restore, palette commands, optional automatic commit (5 to 60 min) followed or
  not by a sync. Lossless sync: line-by-line merge, otherwise a
  conflict copy of the remote version, committed. Vault in a subfolder of a repository:
  only the vault is committed.
- **Rename a heading** (F2 or right-click in the outline, or the palette), **a block
  identifier** `^id` and **a property in every note**, with all
  links updated and a report of the links that cannot be changed.

### Tests

- Core: 88 unit tests (including 6 for Git on real repositories: two clones and a bare
  repository, the same note changed on both sides, deletion against change, vault in a
  subfolder) + 2 byte preservation + 7 fuzz. Line coverage: **93.4%**.
- The fuzz found a false positive in its own check (escaped text in a
  quoted attribute): check fixed, case added as a regression test.
- Interface: 36 unit tests (5 new ones for the Git panel).
- End to end: **19/19** on the release binary (two runs in a row), including
  renaming a heading and a block with links rewritten, and Git: creating the repository from
  the interface, commit, then a real sync with another clone (receiving its
  change in the open note, sending the local change).
- Screenshot: `docs/screenshots/git-panel.png`.

## M5 — Queries and organization: done

### Done: TQL, query blocks and tasks (ADR 0012, docs/TQL.md)

- TQL language written in the Rust core (`tql.rs`): `TABLE [WITHOUT ID]`, `LIST`, `TASK`,
  `FROM` (tags, folders, `[[liens]]`, `outgoing([[…]])`, search, `and`/`or`/`-`),
  `WHERE` (comparisons, `contains`, dates, durations, 26 functions), `SORT`, `GROUP BY`,
  `LIMIT`. `file.*` fields, frontmatter properties and inline fields, task fields
  (`due`, `scheduled`, `start`, `done`, `priority`, `recurrence`, `tags`…). Plain-language error
  messages with the position. No JavaScript execution.
- ```` ```tql ````, ```` ```query ```` and ```` ```dataview ```` blocks rendered in live
  preview and in reading mode, with clickable links (Ctrl+click: new tab); results
  refreshed after each save or external change.
- Ticking a task in a result changes the source note (even when open elsewhere), adds
  `✅ date` and first checks that the line has not changed; no other byte is changed.

### Done: periodic notes, calendar and templates (ADR 0013, docs/TEMPLATES.md)

- Daily, weekly, monthly, quarterly and yearly notes: folder, date
  format and template specific to each period; week starting on Monday (ISO) or
  Sunday; optional opening of the daily note at startup.
- Date formats written in the core (`periodic.rs`): usual tokens (`YYYY`, `MMMM`,
  `dddd`, `Do`, `gggg-[W]ww`, `Q`…), FR/EN names, strict reading of a file name
  (a file is recognized only if it gives back exactly the same name).
- Calendar panel in the right sidebar: one dot per 250 words,
  a circle for open tasks, clickable week numbers, clickable month
  title, full keyboard navigation, names read by Orca.
- Templates (`template.rs`): `{{title}}`, `{{date[±N][:format]}}`, `{{time}}`, `{{now}}`,
  `{{cursor}}`, `{{prompt:…}}`, `{{choice:…}}`, `{{previous}}`, `{{next}}`; insertion at the
  cursor (Alt+T) that merges properties; new note from a template (Alt+N).
- Commands: Alt+D (today), yesterday, tomorrow, Alt+Shift+←/→ (existing neighbouring note),
  previous/next period, week, month, quarter, year.
- Settings stored outside the vault (`$XDG_CONFIG_HOME/tessella/vaults/<id>.json`).

### Done: table, cards, list, kanban and calendar views, and `.base` files (ADR 0014, docs/VIEWS.md)

- A TQL query preceded by lines `// vue: kanban`, `// colonnes: …`, `// date: …`,
  `// image: …` becomes a view: a table whose property cells can be edited
  in place (Enter or double-click, Esc cancels), cards with a cover image taken
  from the vault (never from the internet), list, kanban grouped by a property, month
  calendar on a date property.
- Kanban: moving a card (drag and drop, or Alt+←/→ on the keyboard with an announcement)
  changes the property in the note, without touching the other bytes; column order
  set by `// colonnes:`, empty columns kept.
- `.tql` files: several views separated by `---`, tabs usable from the keyboard, source
  editable in the tab (Ctrl+S). "New view" command.
- Obsidian `.base` files (public format described in its documentation): read and
  shown read-only, never rewritten. `and`/`or`/`not` filters, formulas,
  display names, columns, sorting, grouping, limit, table, cards and list views.
  What does not translate is reported in the view, with no silent failure. "Save as a
  Tessella view" button that creates a `.tql` next to it.

### Done: pasted or dropped attachments (docs/ATTACHMENTS.md)

- Pasting or dropping one or more files into a note saves them in the vault
  (atomic write, never a replacement: a number is added) and inserts the link at
  the cursor or drop position. The bytes travel as a raw body between the interface
  and the core, without JSON encoding.
- Per-vault setting, stored outside the vault: root, note's folder, subfolder or fixed
  folder; wiki link or relative Markdown link. A folder outside the vault is refused.
- A screenshot image gets a dated name; a dropped file keeps its name;
  characters that would break a link are replaced.

### Done: callouts and diagrams in live preview

- Callouts (`> [!type]`) and Mermaid blocks are drawn in live preview
  as in reading mode; the source reappears under the cursor or with the `</>` button.
- Collapsible callouts (`+`/`-`) with the mouse and the keyboard, in reading as in live mode;
  inside a callout, checkboxes change the note's line and links
  open.
- Defects found by the end-to-end test and fixed: a click on a link in a
  drawn block made the web view leave the application (the link's default behaviour
  was not cancelled); reading-mode checkboxes had no name
  for screen readers (they now carry the task's text).

### Tests and measurements

- Attachments: 3 core unit tests (folders, names, links), 1 application
  test (free name, subfolder, Markdown link, folder outside the vault refused
  without writing anything), 4 interface tests, 1 end-to-end test (a pasted image
  saved to the byte and shown, a dropped PDF). Coverage: attach.rs 94.6%.
- Callouts and diagrams: 3 interface tests, 1 end-to-end test (callout collapsed
  then opened, checkbox ticked with no other byte changed, source shown, diagram drawn,
  link followed without leaving the application).
- Views: 3 core unit tests (reading options, translating `.base` files and
  running on a real vault), 2 fuzz (arbitrary `.base` files and random expressions,
  40,000 cases: the fuzz found two invalid translations, `!` in front of a comparison
  and `hasLink` in an equality, fixed), 7 interface tests, 1 end-to-end test
  (keyboard move checked in the file, cell edited, `.base` shown with
  its column name, clear error for an untranslated formula, saving as
  `.tql`). The end-to-end test also revealed a kanban squeezed to the width of one
  column: fixed and checked. Coverage: bases.rs 91.4%, views.rs 99.0%, core 92.7%.
- Periodic notes and templates: 7 core unit tests, 2 fuzz (arbitrary formats and
  templates, 40,000 cases with no panic, format → reading round trip checked),
  1 application test, 8 interface tests, 1 end-to-end test (settings, template
  prompt, daily note, calendar, weekly note, template insertion).
  Coverage: periodic.rs 89.6%, template.rs 96.1%, core 92.7%.
- Core: 110 unit tests (8 for TQL), 13 fuzz including 2 for TQL that generate
  random queries (no panic on 20,000 cases). The fuzz found a split in the
  middle of a UTF-8 character in the fast reading of task fields: fixed.
  Core line coverage: **92.8%** (tql.rs 89.4%).
- Application: 12 tests; interface: 69 tests (11 for query blocks, 8 for the calendar and templates, 7 for views, 7 for attachments and callouts).
- End to end: **24/24** on the release binary (22/22 before attachments and callouts, 21/21 before views, 20/20 before periodic notes), including a real table block and a real
  task block, a task ticked in another note, and navigation by link.
- On 100,000 notes and 349,000 tasks (medians, `tessella-bench tql`): 43 to 78 ms for
  queries on properties, links and groups, 12 ms with `FROM #tag … LIMIT 50`,
  56 ms for `TASK WHERE !completed`, 112 ms for `TASK WHERE due <= …` (reading the dates
  of every task, 280 ms before optimization).
- Screenshots: `docs/screenshots/query-blocks.png`, `docs/screenshots/calendar.png`,
  `docs/screenshots/views-kanban.png`, `docs/screenshots/live-callouts.png`.

### Remaining after M5

~~Zooming and panning Mermaid diagrams (F45, "better")~~: done in M10.

## M6 — Global and local graph: done (ADR 0015, docs/GRAPH.md)

### Done

- Core: `graph.rs` builds the graph from the index (notes, attachments, unresolved
  links, tags with their levels), filtered with the search syntax,
  with color groups (the first that matches) and a local graph by breadth-first
  traversal (depth, incoming and outgoing links). Syntax errors in a filter or
  a group are shown, never ignored.
- Interface:
  - force-directed layout (Barnes–Hut) in a Web Worker;
  - instanced WebGL2 rendering, with a Canvas 2D fallback;
  - non-overlapping labels;
  - global graph in a tab (Ctrl+G) and local graph in the right sidebar
    (Ctrl+Shift+G);
  - per-vault settings stored outside the vault: filter, display options, groups, size, forces,
    depth.
- Keyboard and screen reader: the arrows go from linked node to linked node, Enter opens,
  every move is announced (name, type, number of links, neighbours).
- Adaptive quality: when frames arrive at less than about 45 per second
  during a movement, rendering is lightened automatically.
  - Links are drawn at reduced resolution.
  - On a very large graph, only a regular sample of 60,000 links is drawn.
  - During a zoom or a pan, the links image is moved instead of being
    redrawn.
  - An exact image is drawn as soon as the view stops.
- Defects found by the tests and fixed:
  - Ctrl+Shift+G also opened the editor's search, and Ctrl+G its find-next.
    These editor shortcuts are left to the application's commands; F3 remains
    available.
  - The graph kept Ctrl shortcuts for itself (Ctrl+0, Ctrl+−).
  - When the language changed, a dialog opened while tabs were being reopened was
    closed.
  - The local graph panel of the previous layout was not released.

### Tests

- Core: 6 tests of `graph.rs` (filters, options, groups, depth and direction of the local
  graph, partial JSON options). Coverage of `graph.rs`: 99.2%; core: 92.9%.
- Interface: 20 graph tests.
  - Layout: convergence, determinism, coincident points, pinned node, Barnes–Hut
    error against the exact computation (median < 5%).
  - Engine and worker, camera, keyboard selection, non-overlapping labels.
  - Link sample, adaptive quality.
  - Graph tab and local graph with fake core responses.
  - Total: 89 interface tests.
- End to end: **25/25** on the release binary.
  - The graph is rendered with WebGL2 and its layout runs in a worker.
  - Keyboard navigation announced and note opened with Enter.
  - Local graph of the open note.
  - No editor search opened by the shortcut.
  - Screenshots: `docs/screenshots/graph.png`, `docs/screenshots/local-graph.png`.

### Measurements

Container without a GPU (no `/dev/dri`): WebGL goes through Mesa's software rasterizer,
under Xvfb, 1600×1000 window, 4 cores. This is an unfavourable case; no measurement on a
real GPU could be made here. Raw results: `bench-results/graph-*.json`
(`ui/e2e/graph-bench.mjs`).

Graph construction in the core (`tessella-bench graph`, medians):

| Vault | Global graph | With tags and unresolved links | Local graph, depth 2 |
|---|---|---|---|
| 10,000 notes | 8.5 ms (10,000 nodes, 59,197 links) | 18 ms | 10.9 ms |
| 100,000 notes | 75 ms (100,000 nodes, 596,746 links) | 167 ms | 109 ms (73,024 nodes) |

In the application (software rendering):

| Vault | Graph shown | During layout | Layout stable after | Zoom on stable graph | Keyboard selection |
|---|---|---|---|---|---|
| 10,000 notes | 0.7 to 1.5 s | 15 fps | 6.9 s | 32 to 35 fps, frame 12 ms (p95 17 ms) | 93 to 112 ms |
| 100,000 notes | 3.9 s | 6.8 fps | 122 s | 11.6 fps, frame 56 ms (p95 73 ms) | 0.5 s |

Before the optimizations, zooming on 10,000 nodes ran at 8 fps, with 100 ms per
frame. The gain comes from the following steps:

- without hardware antialiasing: 17 fps;
- links at reduced resolution: 21 fps;
- links image moved during the zoom: 32 to 35 fps.

At 100,000 nodes, during layout, the link sample takes the graph
from 1.6 to 6.8 fps.

### What remains

- **The target of 60 fps with 10,000 nodes is not verified.** Without a GPU, zooming
  reaches 32 to 35 fps. The drawing time (12 ms) is under the 16 ms budget of a
  frame; the gap comes from how the web view presents frames under Xvfb. A
  measurement on an Ubuntu machine with a real GPU is needed.
- At 100,000 nodes, the graph remains usable (zoom at 11 fps with software rendering), but the
  layout takes 2 minutes to stabilize, at 0.4 s per step.
- Ideas, not done:
  - layout in Rust compiled to WebAssembly, or in several workers;
  - initial node positions by folder;
  - binary transfer of the graph instead of JSON (10 MB at 100,000 nodes).

## M7 — Static site publishing: done (ADR 0016, docs/PUBLISH.md)

### Done

- Export of a vault as a static HTML site by the Rust core (`publish.rs`), with no
  paid service or account: "Publier le site" (Publish the site) command in the application and
  `tessella publish` on the command line (man page updated).
- Selection: by default, only notes with `publish: true` go out; "Every note"
  option with a filter. A link to an unpublished note becomes plain
  text, with no target name in the page; so does a dead link. TQL queries are
  run at export time.
- Content: links resolved to relative paths, collapsible callouts, KaTeX, code
  highlighting, Mermaid, backlinks, properties, tag pages, graph, client-side search.
  The site works when opened from `file://` and on any static host; every page
  carries a security policy (CSP) and loads nothing from outside the folder.
- Atomic output (temporary folder then swap) and deterministic; pages rendered in
  parallel and written as they go.
- Large sites: above 40 MB of text, the search index keeps the beginning of
  each note, and a prefix word index, loaded on demand, covers the rest.
- Licenses of all embedded libraries (112 packages) copied into
  `_site/LICENSES.txt`.
- "Publish" dialog: preview of the number of notes, output folder, options,
  button to open the exported site.

### Tests

- Core: 6 export tests (link privacy, single h1, word index,
  cutting text at character boundaries). `publish.rs` coverage 93.94% of
  lines; core 92.97%.
- Application: opening test limited to exported sites.
- UI: vitest tests of the dialog and of the site search.
- Application e2e: export from the dialog (26/26).
- Site e2e (`ui/e2e/site.mjs`, MiniBrowser): expected files, no private text,
  links, callouts, math, code, Mermaid, backlinks, search, graph, no request
  outside the folder.

### Measurements

Export by the core (`tessella-bench publish`, median):

| Vault | Export | Size | Max memory |
|---|---|---|---|
| 1,000 notes | 125 ms | 12 MB | 51 MB |
| 10,000 notes | 1.5 to 1.7 s | 130 MB | 137 MB |
| 100,000 notes | 25.5 s | 1.08 GB | 1,014 MB |

Site opened in MiniBrowser (software rendering, `ui/e2e/site-bench.mjs`):

| Measurement | 10,000 notes | 100,000 notes |
|---|---|---|
| Note page ready (DOMContentLoaded) | 7 ms | 8 ms |
| Note page loaded | 87 ms | 472 ms |
| Opening the search | 1.1 s | 1.6 s |
| Query (typing included) | 191 to 216 ms | 344 to 410 ms |
| Graph page | 0.4 s | 4.0 s |

The queries find the right number of notes (1, 10 and 100) at both sizes.

### What remains

- At 100,000 notes, the export takes 25 s and 1 GB of memory; the navigation data
  weighs 5.3 MB and delays the `load` event (472 ms).
- Above 40 MB of text, the search finds words by their beginning only,
  outside the beginning of each note.
- A minimal site weighs 7.7 MB because of KaTeX, Mermaid and the code languages.
- No customizable theme for the site yet.

## M8 — End-to-end encrypted sync: done (ADR 0017, docs/SYNC.md)

### Done

- New crate `tessella-sync` (Rust, `#![forbid(unsafe_code)]` for the library):
  - encrypted entries (XChaCha20-Poly1305 after zstd compression), keyed blake3
    identifiers, Argon2id master key then subkeys;
  - Ed25519-signed requests; the server keeps only the public key;
  - append-only log with a checksum per record, repaired at startup
    after a power cut;
  - lossless three-way merge: conflict copy when the changes
    overlap, a change wins over a deletion;
  - guard against mass deletions (more than half of the vault and at least
    20 files), checked before any write;
  - hidden folders (`.git`, `.obsidian`…) are never synced.
- Server `tessella-sync-server`: options `--data`, `--listen`, `--workers`, `--ping`,
  invitation code (`TESSELLA_INVITE`), clean shutdown on SIGINT/SIGTERM.
  - Non-root Docker image (119 MB) with a health check, `compose.yaml` with
    Caddy for HTTPS.
  - `tessella-sync-server` package separate from the application: hardened systemd unit
    (dynamic user, read-only system), man page, clean lintian.
- Local network without a server: mDNS announcement and discovery (`_tessella._tcp`), label
  derived from the vault key, each device serves its own log.
- Join code (`TSL1-…`) with a checksum; it contains no secret.
- Application:
  - Sync panel (turn on, join, status, conflicts, settings, code, turn off);
  - indicator in the status bar and "Sync now" command;
  - sync at startup, 3 s after a change, at regular intervals and on
    request;
  - every version written by the sync, and the local version it replaces, go
    into the note's history.
- Command line: `tessella sync join|now|status|code`; man pages
  `tessella(1)` and `tessella-sync-server(1)`.

### Tests

- `tessella-sync`: 21 unit tests, 2 for the server, 16 integration tests (merges,
  conflicts, deletions, power cuts, wrong passphrase, skewed clock, guard
  against mass deletions, first upload in several batches), 2 on the real local
  network (mDNS), 1 against an external server (passed against the Docker image, 200 notes).
  Coverage: 92.34% of lines.
- Application: 3 tests of the sync service (two vaults through a server, with
  history and index; loop at startup, after a change and on request; failure
  reported without a crash) and command-line tests.
- UI: 6 vitest tests of the panel.
- Application e2e (27/27): sync set up from the interface, no plain text
  in the server's data, identical bytes on a second device (including a
  Latin-1 file), `.git` not synced, remote change received in the editor,
  local change sent on its own.
- Server package: installed in an Ubuntu 24.04 container that boots systemd; the
  service starts under a dynamic user, reads its invitation code, responds,
  stops and uninstalls cleanly (`packaging/test-server-deb.sh`). On Ubuntu
  26.04, installed, started and stopped by hand, unit validated by `systemd-analyze verify`.

### Measurements

`tessella-bench sync`: server and two devices in the same process, on the same
machine (Linux container, local disk). First upload and first download: one
run; cycle with no change and change: medians of 5 runs (3 at 100,000 notes).

| Vault | First upload | First download | Cycle with no change | Change received by the other device | Log | Memory |
|---|---|---|---|---|---|---|
| 1,000 notes | 0.12 s | 1.0 s | 6 ms | 59 ms | 2.2 MB | 28 MB |
| 10,000 notes | 1.5 s | 11.9 s | 40 ms | 85 ms | 22 MB | 127 MB |
| 100,000 notes | 11.8 s | 62.7 s | 312 ms | 620 ms | 223 MB | 344 MB |

- Before the 8 MiB batches in the disk scan, the first upload of 100,000 notes
  took 35 s and 942 MB of memory.
- The first download is limited by the `fsync` of each note written (atomic
  write); this is intended, so that a power cut does not leave a half-written note.

### What remains

- The log is not purged: it keeps the whole history.
- At 100,000 notes, a cycle with no change takes 0.3 s (walking and `stat` of every
  file); it could rely on disk watching instead of walking
  everything.
- A rename is a deletion followed by a creation.
- Booting systemd in an Ubuntu 26.04 container could not be tested here
  (sandbox limit: `RLIMIT_CORE`); the CI runs it only on Ubuntu 24.04.

## M9 — Isolated plugins and typed API: done (ADR 0018, docs/PLUGINS.md)

### Done

- Rust side (`tessella-app/src/plugins.rs`): checked manifest, installation copied
  atomically (regular files only, 16 MiB at most), activation vault by
  vault, stored outside the vault with the exact list of accepted permissions, data specific to
  each plugin (1 MiB), deactivation of an update that asks for one more
  permission.
- Plugin network access (`plugin_fetch`): `https://` to a host name on the list,
  no redirects, public IP addresses only (resolver that refuses the local network,
  loopback and reserved addresses), headers that change the target refused, response
  cut at 10 MiB.
- Application side: each plugin in its own Web Worker (bootstrap script that
  removes network and storage, frozen API), security policy `worker-src 'self' blob:`,
  host that checks every call (permissions, paths, types, limits), "ping"
  watchdog that stops a stuck plugin.
- API 1: commands, status bar, notifications, drawn code blocks (in live
  preview and reading view), vault (list, read, search, write, trash),
  editor, events (open, save, vault change), data, network.
  Types published in `examples/plugins/tessella.d.ts`.
- Settings → Plugins: install from a folder, permissions shown in plain language
  before activation, status ("started in N ms", "a cessé de répondre" (stopped responding)), review,
  turn off, remove.
- Three examples: progress bars, reading time, Wikipedia summary; their types
  are checked by `npm run typecheck` (so in CI).
- Privacy fix found along the way: the reading view loaded remote
  images even when the "médias distants" (remote media) setting was off. A remote image there
  now becomes a link, and sanitizing removes any remote `src`; a
  plugin's rendering never shows remote media.

### Tests

- Rust: 8 plugin tests (manifest, permissions, installation, activation, update
  with a new permission, data, refused hosts and addresses, headers) and 1 test
  of rendering without remote media.
- UI: 9 vitest tests (paths and hosts, block languages, bootstrap that removes the
  globals, API matching the types file, granted and refused calls, events,
  data, network, plugin that no longer responds, rendering too slow, syntax error).
- Application e2e (28/28) in the real WebKit: installation with consent from the
  settings, probe plugin that checks that `fetch`, `XMLHttpRequest`, `WebSocket` and
  `importScripts` are absent, that `eval` is blocked, that network access and writing without
  permission are refused and that `.git/` is inaccessible; command run from the
  palette; block drawn in live preview and in reading view; stuck plugin stopped
  while the application stays usable.

### Measurements

| Measurement | Result |
|---|---|
| Plugin startup (from script loading to "ready") | 9 ms and 7 ms (e2e, release build under Xvfb, `bench-results/plugins.json`) |

### What remains

- No catalogue and no one-click update (see PAIN_POINTS P16).
- A plugin cannot add a panel or a view.
- A plugin that uses a lot of memory while still answering "pings" is not
  stopped.

## M10 — Parity of common features: done (ADR 0019, docs/URI.md)

### Done

- Editor: Vim mode (F48, `@replit/codemirror-vim`), slash commands `/` (F49), link preview
  on hover (F19), footnotes with their view (F47, F52), `%%…%%` comments
  hidden in live preview except on the cursor line.
- Notes: bookmarks for notes, headings, searches and folders (F66), random note (F68),
  timestamped unique note (F69), extract a selection to a note, merge two notes.
- Find and replace across the whole vault (F81): per-file preview before writing,
  case, regular expressions, limit to a folder, undo through the history.
- JSON Canvas 1.0 canvas (F87): text, note and link cards, arrows, panning and
  zooming, unknown keys kept, links updated on rename.
- Slides from a note (F88) and PDF export through printing (F102).
- CSS snippets outside the vault, hot-reloaded (F97).
- Second pane next to the note and multiple windows on the same vault.
- Customizable shortcuts (F65): key capture, conflicts reported with the choice
  to take the key over, reset, export and import.
- Saved layouts (F67): tabs, side pane and sidebars per vault.
- `tessella://` links (F110): single-instance application, scheme declared in the
  `.desktop` file and checked in the installation container; only recent vaults are
  reachable, and a note created by a link is shown before being written.
- Mermaid diagrams that can be zoomed and panned with the mouse and the keyboard (F45).
- Audio recorder (F89): the microphone is granted only for 10 seconds after a click
  on "Enregistrer" (Record), audio only; any other camera, microphone or screen access is refused.
- ~~System accent color (GNOME 47 and later, or Ubuntu 24.04's Yaru theme)~~:
  removed in December 2026, the accent is fixed.
- Accessibility (F114): axe-core test (WCAG 2.1 A and AA) on five states of the application.
  Fixed along the way: contrast of tags, code and search results, settings
  fields without a label, button nested in tabs (closing from the keyboard with
  Delete), focus lost in the shortcut editor, Esc that did not always close the
  slides.

### Tests

- Rust: 19 new tests (`tessella://` links, snippets, merge and
  replace plans, canvas on rename, microphone granted only once, accent color).
- UI: 15 new vitest files (56 tests); 176 tests in total.
- Application e2e in the real WebKit: 38 out of 39, 1 skipped. New: replace
  with preview, snippet, canvas, slides, second pane, second window, shortcut
  changed then reset, layout restored, `tessella://` links to the open
  window, axe-core.
- Skipped: the audio recorder. The test container's WebKitGTK 2.52 declares no
  recording format (`MediaRecorder.isTypeSupported` false for WebM, Ogg and MP4,
  and a recording without a format produces nothing), even though the GStreamer plugins are
  installed and the test microphone works. The test checks that the application says so
  clearly; the recording itself remains to be checked on a real Ubuntu desktop.

### Measurements

| Measurement | Result |
|---|---|
| Serious or critical axe-core violations (5 states) | 0 (`bench-results/a11y.json`) |
| Replace in 2 notes, preview then write (e2e) | 617 ms, clicks included |

### What remains

- Audio recorder: to be tried on a real desktop (see above).
- The local network sync test failed once under load (all
  Rust tests in parallel) then passed 4 times in a row; cause not found yet.
- M11: BENCHMARK_REPORT.md, complete README, audit of FEATURES.md.
- The Git e2e test (sync with another clone) failed once in the
  full suite, then passed twice on its own and in the next full suite; cause not
  found yet.

## M11 — Final report: in progress (paused at the user's request on Dec 14 at 21:45 and 22:35; resumed on Dec 15 at 7:20)

### Done

- `scripts/bench/app.mjs`: measurements of the whole application following BENCHMARK_PROTOCOL.md
  (cold and warm startup until the first editable note, PSS of all
  processes at idle and under load, typing latency key → second frame, in a
  5,000-line note). `TESSELLA_BENCH=1` makes the application write the
  "editable note" instant; without this variable, nothing is written. `BENCH_DIAG=1` shows the
  breakdown of time spent per key.
- First try on the 1,000-note vault (2 launches, not a publishable result):
  `bench-results/app-1000.json`.
- Status bar: the word and character count reread the whole note on every key;
  it now waits for a 300 ms pause.

### Typing latency: cause found and fixed (resumed Dec 14, 22:05)

- The cause was not primarily in Tessella: by timing each state field in
  WebKit, 21 of the 23 ms came from Markdown parsing. @lezer/markdown reuses the tree
  from before a change only up to the last blank line; a note without blank lines
  (`texte` then `## Titre`) was reparsed from its beginning on every key. Fix
  of the dependency through pnpm (`ui/patches/@lezer__markdown@1.8.3.patch`, ADR 0020): an ATX
  heading in the first column counts as a blank line for this search. Checked by
  `ui/tests/mdreuse.test.ts` (incremental tree = full parse; 300 × 8 changes
  in CI, 6,000 × 8 by hand; the test fails if the tree is reused without a limit).
- Callouts, diagrams, query blocks (`ui/src/editor/blockmap.ts`) and `%%` comments
  no longer reread the note when the change touches no line that opens, closes
  or extends a block (or no `%`). Checked by `ui/tests/blockmap.test.ts` (fuzz against
  a full reread; fails if the reread is wrongly skipped).
- Measurement in the application (1,000-note vault, 5,000-line note, 300 keys,
  `BENCH_DIAG=1`, a single launch, not yet publishable): computation per key 23 ms → 2 ms,
  total work per key about 4 ms; key → frame that draws the character
  13 ms (median), 21 ms (p95); key → next frame (upper bound) 28 ms (median),
  40 ms (p95), against 45 to 51 ms before. The rest is waiting for frames at 60 per second,
  not computation. The report will have to give both measurements, for Tessella as for Obsidian.
- Tests at the time of the pause: vitest 180 passed, tsc and eslint clean, e2e 38/39
  (1 skipped: the audio recorder, for lack of an encoder in the container), THIRD_PARTY up to date
  (751 compatible dependencies). Rust unchanged since the previous pause.

### Audit of FEATURES.md and PAIN_POINTS.md (Dec 15, 2026, 8:00)

On rereading each line against the code, several features marked "parity",
"better" or "native" were not done. They were done before the final
measurements, which cover the final code. All of them are done:

| Line | Gap found | Status |
|---|---|---|
| F15, P13 | Embedding a range of headings `![[Note#A..C]]` | done (302ed3f), core tests + e2e |
| F17 | "Link" every unlinked mention at once | done (4ea2bb2), vitest + e2e |
| F33 | View of the whole vault's properties (with counters) | done (db5eab0), core + e2e |
| F54, P19 | No auto-closing and no link suggestions inside `$…$` | done (948c631), vitest |
| F80 | "Explain the query" in the search panel | done (ab6cf88), vitest + e2e |
| F96 | Theme CSS variables documented | done (9b68ef3), docs/THEMES.md checked by a test |
| F113 | System notifications | done (4038da4), D-Bus test + vitest |
| P07 | PDF annotation (highlights and notes in a companion note) | done (f5d427a), vitest + e2e |
| P17 | Compare any two versions in the history | done (95b65a6), vitest + e2e |
| P18 | "Exact matching" setting for fuzzy searches | done (8038d7a), core + vitest |
| P29 | "Unused attachments" command (to the trash) | done (6b2d274), core + vitest + e2e |
| P30 | Unresolved links panel with one-click creation | done (5e42fd6), core + vitest + e2e |
| F63 | Quick switcher < 5 ms on 100,000 notes | done (cbe96ac, 25b3afa): median 0.9 to 3.9 ms; an isolated maximum at 19.7 ms |

### Final measurements (Dec 15, 2026, 8:30 to 11:00)

- Core: `bench-results/core-{1000,10000,100000}.json` redone on the final code, with the
  quick switcher; `scripts/bench_check.py` passes.
- Quick switcher (F63): 45 to 75 ms on 100,000 notes at the first measurement, above
  the 5 ms target. Each file now keeps its case-folded label, a byte search
  rules out most files before the score is computed, and the score is computed
  in parallel: 0.9 to 3.6 ms median.
- **Error found in the application benchmark.** `scripts/bench/app.mjs` launched
  the application on a note in a subfolder; with no `.tessella` or `.obsidian` folder,
  the application opened that subfolder (50 notes) as the vault. Startup and idle RAM
  were therefore measuring 50 notes at every size (1.2 s and 394 MiB everywhere). Typing and
  RAM under load, run on a note at the root, were not affected. These first
  figures are discarded and do not appear in the report.
- Two application defects fixed along the way:
  - a note opened from Files in a vault without a marker folder opened its
    folder alone; a vault that is already open now counts as a marker;
  - the index was written to disk only when the window closed; a session
    that was killed or closed by logging out rebuilt it at the next launch (13 s at
    100,000 notes). It is now written 3 s after opening when the copy on
    disk is missing or out of date.
- The benchmark declares the vault as already open, lets the first launch write the index
  and checks that a single index, the one for the whole vault, was written.
- Search: Ctrl+Shift+F selects the previous query, so that typing replaces it
  (found by an e2e test).
- Screenshots requested by the user: two messages were still in English in the
  French interface. Refusing a `tessella://` link now gives a code that
  the window translates (`uri.why.*`); the other message was a notice shown before the
  switch to French in the test.
- Vault settings: the window sometimes kept the old version after several
  quick changes, and Alt+D right after closing the settings could ignore the
  template. Saves now go through in order, on a copy, and the
  periodic notes and templates commands wait for the last one.
- Git e2e test: waits for the panel to list the local change before clicking
  Synchronise (the panel was redrawing under the click).
- Full e2e twice in a row: 42 out of 43, the audio recorder skipped (no
  GStreamer Opus plugins on the test machine).
- Application measurements redone on commit `9a0e00f`, with no other program
  running.

### Resume point (in order)

1. ~~Complete measurements on 1,000, 10,000 and 100,000 notes.~~ Done on Dec 15 on
   `9a0e00f`; see BENCHMARK_REPORT.md.
2. ~~Measure Obsidian as a black box.~~ Abandoned on Dec 15: Obsidian's terms of use
   (obsidian.md/terms) forbid accessing it to develop a competing
   product. The user's choice: compare with figures published by third parties,
   sources cited and marked "not measured by us".
3. ~~BENCHMARK_REPORT.md, complete README, audit of FEATURES.md and PAIN_POINTS.md.~~
   Done on Dec 15.
5. Still open: page RAM at 100,000 notes (load only the visible folders);
   graph at 60 fps to be checked on a machine with a GPU; audio recorder to be tried on
   a real desktop; an isolated failure of the `tessella-sync` local network test
   (`devices_sync_directly_over_the_local_network`), not reproduced in about twenty
   tries.
4. Propose the @lezer/markdown fix upstream only with the
   user's agreement (publication).

## "Apple Design Award" redesign: paused (2026-12-15 14:50, at the user's request)

Done: Inter embedded (OFL-1.1, THIRD_PARTY.md, copyright); window without a title bar
(buttons in the top row, drag areas, double-click to maximize); "+"
before "…", file tools in "…"; right panel collapsed at first launch then
remembered; focus mode (configurable); single Ctrl+K palette (notes, creation,
commands; insert link moves to Ctrl+Alt+K); link preview without Ctrl; mosaic empty
state; page set on the frame (12 px, 8 px margin); colors of both themes; editor
17 px, 1.65, 680 px column, 72 px at the top; lists, tasks, quotes, code, tables in the
reading view; spacing, radius, shadow and duration variables (docs/THEMES.md); sliding
selection in the list and in Preview / Source / Reading; page entrance on opening;
tables drawn in live preview; quote ">" hidden outside the active line.
Vitest 209/209, tsc and eslint clean, tessella-app Rust tests passed, tour
(tour.mjs) with no problem on the previous binary.

To resume:
1. CSS: links in the preview card in link color (`.hover-body a`), smaller h1 heading
   in the card; tabs: minimum width (≈ 64 px) so they do not disappear in
   a narrow window; sidebars capped at about 220 px below 1100 px of width.
2. Rebuild, then full e2e (`ui/e2e/run.mjs`): the last series failed in a cascade
   because the Ctrl+K test looked for "toggle reading" (fixed to "switch between") and
   left the palette open; make this test safe (Esc in a finally).
3. Tour of both themes, visual critique, fixes; screenshots of light, dark, empty
   state, palette.
4. clippy, full cargo test, third_party --check, bench_check; amd64 and
   arm64 .deb packages and container tests; commit.
5. Report: Ctrl+K taken by "Insert link", moved to Ctrl+Alt+K; merged title bar
   possible, but without a system shadow around the window.

## "Beat Obsidian" mission (2026-12-16): in progress, stopped at step 2

Done:
- Reality audit on the .deb ceffccc: REALITY_CHECK.md, screenshots, baseline measurements
  (docs/audit/baseline).
- Bugs found during the audit and fixed: Restore in the history brought back the
  current version (reversed order); Vim mode swallowed the app's shortcuts
  (Ctrl+P…); link completion left the cursor before "]]" already there and
  waited for aliases over IPC; the diagram zoom bar hid the
  "</>" button; the hover card could appear at the top left after a click on a
  link; the footer of choice lists announced a wrong shortcut.
- PDF export, vault guessed at first launch, bounded typing loss
  (MAX_UNSAVED_MS), fallback WAV recording.
- Full suite green: e2e 57/57, vitest 215/215, cargo test, clippy, fmt, eslint,
  tsc, third_party, bench_check.

Stopping point (2026-12-16 11:00): interface polish pass requested by
the user, in separate commits (see DESIGN.md and the next section).

Rest of the mission, in order:
1. Automated journeys (ui/e2e/journeys.mjs, 7 journeys) on the installed binary.
2. Check PDF export, WAV recorder, guessed vault, key contrast (D3);
   statuses and evidence in REALITY_CHECK.md.
3. Regular then rare features; remove from the interface and the README what remains
   partial, with a "Removed from the interface" section in ROADMAP.md.
4. Performance: typing p95 < 16 ms, RAM (WebKit cache model to be measured), index
   repeated 10 times, graph fps, BENCHMARK_REPORT.md.
5. amd64 and arm64 packages, apt repository signed with the test key, 24.04 and
   26.04 containers, lintian, Wayland, HiDPI, Files, notifications; new full audit.

## Interface polish pass (DESIGN.md): done (2026-12-17)

Done, in separate commits: right panel without raw syntax, editor rhythm (preview and
reading identical to the pixel), three-level dark mode, top bar (4/16 px groups,
discreet modes), sidebar (counter of all files, badges without extension,
tooltip for long titles, icons never cut off), details (checkboxes at 3:1, tabular
figures, radii, 120/200 ms), system controls replaced (lists, numbers, sections,
search clear button), readable search excerpts, Canvas cards in the app's Markdown.

Check: 5 passes recorded in docs/design/POLISH.md; "before" screenshots
(docs/design/before), "after" at 100% (docs/design/after) and at 200% (after/x2),
comparisons in docs/design/compare. axe: no violation on 68 screenshots. Orca
(AT-SPI, fr and en): no control without a name. Typing in a 10,000-line note back
to the level before the polish (links panel in pages of 100, rhythm limited to the screen;
bench-results/polish-typing-scroll-10000.json). Full suite green: e2e 57/57,
vitest 236/236, cargo test, clippy, fmt, eslint, tsc, third_party, bench_check.

Remaining defects (features, to be handled with the main mission): task status "[/]"
raw in preview; alias links not resolved by the core ([[Home]] read as "To create");
heading embed shown as a link in preview; ".base" extension in the palette;
taller list line with an inline image; graph without its nodes if WebKit
compositing is turned off; higher 99th percentile of typing (save every second).

Next: resume the main mission at the "Rest of the mission" list above.

Screens to handle later, once their feature is real: those marked PARTIAL or
NOT VERIFIED in REALITY_CHECK.md (audio recorder, PDF export to be checked).

## Pause of Dec 17, 2026, 16:00 (at the user's request)

List of Dec 17 13:56: items 1 to 7 done and proven (commits aa079bc to 573d7ff).
The .deb installed in `/usr/bin/tessella` is the one from commit 573d7ff: 50/50
cold startups, 7/7 journeys, e2e 58/58 (docs/audit/final/).

Item 8, measurements made on the installed .deb (machine: Xeon 2.30 GHz, 4 cores, 16 GiB,
Xvfb, no GPU):

- `bench-results/app-10000.json` (10,000 notes, 10 runs): cold startup median
  1,345 ms (1,279 to 1,464); warm 1,243 ms; idle RAM 465 MiB PSS all processes
  (tessella 128, WebKit web process 316, WebKit network 20); typing in a
  10,000-line note, key → frame that draws the character: median 10 ms, p95 18 ms;
  key → next frame: median 25 ms, p95 34 ms; scrolling p95 20 ms.
  Targets < 1 s, < 250 MB, < 16 ms at p95: **not met**.
- `bench-results/webkit-floor.jsonl` (`scripts/bench/webkit_floor.py --idle 60`,
  5 cold launches): a GTK window with a one-line page already costs
  295 MiB PSS in total, of which 204 to 205 MiB for the WebKit processes alone (web
  184 MiB, network 20 MiB); first frame at 296 to 340 ms. That leaves about
  45 MiB under 250 MB for the whole interface and the index: proof that the RAM target
  is unrealistic with WebKitGTK.

Resume point (in this order):

1. Item 8: core search on 100,000 notes (`tessella-bench all /tmp/vault-100000
   --runs 10`), graph at 10,000 and 100,000 (`ui/e2e/graph-bench.mjs`), then
   BENCHMARK_REPORT.md (new figures, WebKit floor) and README rewritten with
   verifiable facts only.
2. Item 9: telemetry (strace connect), opening a `.md` from Files
   (xdg-mime, gio launch), section 9.1 of REALITY_CHECK.md (section 9 already written,
   not committed before this pause), ROADMAP.md, amd64 and arm64 packages on clean
   24.04 and 26.04 containers (installation, upgrade, purge), lintian.
3. Final dark and light screenshots (`ui/e2e/polish.mjs`, hover, focus and
   nothing-open shots added, not yet run), PROGRESS.md, final report.

## List of Dec 17: done (Dec 18, 2026)

Resumed on Dec 18 at 10:44 on the user's word. All nine items are done;
the details and evidence are in REALITY_CHECK.md (section 9) and BENCHMARK_REPORT.md.

- Item 8: search on 100,000 notes, worst median 28 ms (target < 50 ms met);
  graph measured at 10,000 and 100,000 nodes (60 fps not met without a GPU); startup,
  RAM and typing not met, with the WebKitGTK floors measured. README reduced to
  verified facts.
- Item 9: telemetry (no network connection), opening from Files with
  `gio open`, GTK theme, ROADMAP.md. Defect found during the screenshots and fixed
  (`f823084`): aliases ranked below poorly matching notes in link
  suggestions, and the list was in a monospace font. Package 0.1.2 built and installed:
  58/58 e2e, 7/7 journeys, 50/50 cold startups, 22 screens × 2 themes. Packages
  amd64 and arm64 0.1.2 passed on clean Ubuntu 24.04 and 26.04 (arm64 in emulation
  only).

Still open (ROADMAP.md, "After Dec 18, 2026"): startup, RAM,
typing and graph targets; Wayland; notifications on a real desktop; choosing a folder in
the "Open another vault" dialog; measurements on real arm64 hardware.

## "Ready for real users" mission (Dec 18 and 19, 2026)

Received on Dec 18 at 13:52; paused on Dec 18 at 18:04; resumed on Dec 19 at 10:47.
Item-by-item status and evidence: REALITY_CHECK.md, section 10. Measurements:
BENCHMARK_REPORT.md, section 0.

- **Integrity**: write errors (disk full, read-only, permission denied,
  note deleted) handled without loss; saving and parsing off the typing
  path; endurance test with an integrity check every hour (2 h passed on 0.2.1,
  then the long series of 10.8).
- **Everyday use**: `.obsidian/` settings read, never written; empty note, tabs with the same
  name, heading embeds, link suggestions, single excerpt, direct PDF export,
  "Open another vault" dialog proven under mutter with gvfs.
- **Sync**: renames, compaction, power cuts, skewed clocks, restarted server;
  local network test 100/100; Git test: three causes found (one in the app, two in
  the test tool), all fixed.
- **Performance**: startup breakdown; Vim loaded on demand; index read during
  WebKit startup; memory returned to the system; each series measured with a
  baseline. Not met: startup < 1 s, typing p99 < 25 ms, graph at 32 fps.
- **Ubuntu**: headless Wayland (mutter, weston), real notification daemon, Nautilus.
- **Accessibility**: 19 screens, 4 passes (light, dark, reduced motion, text at
  200%).
- **Design**: CodeMirror colors replaced, page edge, images in lists,
  pass over all screens.
- **Packages**: 0.3.0 amd64 and arm64 (arm64 emulated), clean lintian; APT repository,
  key rotation tested with a throwaway key, publishing workflow ready, nothing published.
