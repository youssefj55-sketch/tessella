# FEATURES.md — feature inventory

Inventory built solely from Obsidian's public documentation
(obsidian.md/help, list of "core plugins", "Search" page), its public changelog
and the public forum. No Obsidian code, CSS, icon or interface text
was viewed or copied (see CLEANROOM.md).

Target status:
- **parity**: Tessella does the same thing, at least as well;
- **better**: Tessella does it in a measurably better way (speed, native without a plugin, privacy…);
- **out of scope**: justified decision not to do it.

The actual implementation state (done / tested / remaining) is kept in PROGRESS.md,
not here: this file describes the target.

## 1. Vault and files

| # | Feature (from the public docs) | Target | How Tessella does better |
|---|---|---|---|
| F01 | Vault = plain local folder of `.md` files | parity | Same model. No config file in the vault: vault-specific settings are stored outside the vault, in `$XDG_CONFIG_HOME/tessella/vaults/` (ADR 0013). |
| F02 | Open an existing vault without modifying it | better | Tested guarantee: a vault that is opened, indexed and browsed stays byte-for-byte identical (integration test that compares SHA-256 hashes before/after). The `.obsidian/` folder is only used to recognize the vault root: its files are neither read nor written (their keys are not publicly documented, ADR 0013); the folder, format and template of daily notes are set once in Tessella. |
| F03 | File explorer (create, rename, move, delete, sort) | better | Rename/move updates all incoming links (wikilinks and Markdown links) in one transaction; deletion goes to the system trash (freedesktop specification), never a direct `rm`. |
| F04 | Attachments (images, PDF, audio, video) in the vault | parity | **Done** (docs/ATTACHMENTS.md). Pasting or dropping one or more files saves them in the vault under a free name and inserts the link where they were dropped; configurable folder (root, note's folder, subfolder, fixed folder), wiki or Markdown link; never any write outside the vault. |
| F05 | Files modified outside the app during editing | better | inotify watching (`notify` crate), three-way merge if the editor has unsaved changes; never a silent overwrite. |
| F06 | File recovery (regular snapshots) | better | Version history stored as compressed, deduplicated blobs (zstd + hash) outside the vault (`~/.local/share/tessella`), comparison (diff) between any two versions — forum request "compare snapshots". |
| F07 | Safe writes | better | Atomic write: temporary file in the same folder + `fsync` + `rename` + `fsync` of the folder. No half-written file after a power cut. |

## 2. Links

| # | Feature | Target | How to do better |
|---|---|---|---|
| F10 | Wikilinks `[[Note]]`, `[[Note\|texte]]` | parity | Identical resolution: shortest path, case-insensitive, optional `.md` extension. |
| F11 | Markdown links `[texte](Note.md)` | parity | Both syntaxes are indexed as links. |
| F12 | Links to a heading `[[Note#Titre]]` | better | Renaming a heading updates the links that target it (forum request, 80 replies). |
| F13 | Links to a block `[[Note#^id]]` and `^id` identifiers | better | Same for blocks; stable identifier generation without collisions. |
| F14 | Aliases (`aliases` property) | parity | Aliases take part in resolution, the quick switcher and unlinked mentions. |
| F15 | Embeds `![[Note]]`, `![[Note#Titre]]`, `![[Note#^bloc]]` | better | Range embeds: `![[Note#Titre A..Titre C]]` (forum request, 73 replies), while remaining readable by Obsidian as a normal link. |
| F16 | Embeds of images, PDF, audio, video, with size `![[img.png\|300]]` | parity | |
| F17 | Backlinks (incoming links) and unlinked mentions | better | Incremental computation in the Rust core; "link" an unlinked mention in one click, or all at once. |
| F18 | Outgoing links | parity | |
| F19 | Link preview on hover | parity | |
| F20 | Link suggestions when typing `[[` | better | Accent-insensitive fuzzy search (the most-followed forum request on the page, 161 replies). |

## 3. Graph

| # | Feature | Target | How to do better |
|---|---|---|---|
| F25 | Global graph | better | **Done** (docs/GRAPH.md). WebGL2 rendering (instanced rendering) + Barnes-Hut force simulation in a worker, adaptive quality, announced keyboard navigation. Target 60 fps with 10,000 nodes, usable at 100,000: measured without a GPU at 32–35 fps and 11.6 fps while zooming; to be checked on a real GPU (PROGRESS, M6). |
| F26 | Local graph (adjustable depth) | parity | **Done**: depth 1–6, incoming/outgoing links, labels. |
| F27 | Filters (tags, folders, orphans, attachments), color groups | parity | **Done**. Filters and groups = the same query syntax as search (properties included). |

## 4. Tags and properties

| # | Feature | Target | How to do better |
|---|---|---|---|
| F30 | Tags `#tag` and nested `#a/b/c` | parity | |
| F31 | Tags view (with counts) | parity | |
| F32 | Typed properties (YAML frontmatter): text, list, number, checkbox, date, date-time | parity | Unknown values are preserved as is; the property editor rewrites only the modified key (the rest of the frontmatter keeps its formatting byte for byte). |
| F33 | Vault properties view | parity | |
| F34 | Bases: filtered and sorted table/card views on properties, editable | better | **Done** (docs/VIEWS.md). A single query engine (TQL) shared with search, query blocks and the graph; native table, card, list, kanban and calendar views. Obsidian `.base` files: simple filters are read (see §12). |

## 5. Editor

| # | Feature | Target | How to do better |
|---|---|---|---|
| F40 | Source mode | parity | CodeMirror 6. |
| F41 | Live preview | parity | CodeMirror decorations: syntax is hidden outside the active line. |
| F42 | Reading mode | parity | HTML rendering from the Rust core (pulldown-cmark), the same as export and publishing. |
| F43 | Callouts `> [!note] Titre`, foldable `+/-` | parity | **Done**: drawn in reading mode and in live preview (source shown under the cursor), foldable with the mouse and the keyboard, checkboxes and links active. |
| F44 | LaTeX math `$…$` and `$$…$$` | parity | KaTeX (MIT). |
| F45 | Mermaid diagrams | better | Drawn in reading mode and in live preview, with zoom (Ctrl+wheel, buttons, keyboard) and panning by dragging or arrow keys, without an extension (forum requests with 51 and 19 replies). |
| F46 | Code syntax highlighting | parity | |
| F47 | Tables, task lists, footnotes, highlighting `==…==`, comments `%%…%%` | parity | |
| F48 | Vim mode | parity | `@replit/codemirror-vim` (MIT). |
| F49 | Slash commands `/` | parity | |
| F50 | Word and character count | parity | |
| F51 | Note outline (table of contents) | parity | |
| F52 | Footnotes view | parity | |
| F53 | Note composer (merge, extract a selection into a new note) | parity | |
| F54 | Skip Markdown auto-completion inside math blocks | better | Forum request: no automatic closing of `*`, `_` or `[[` inside `$…$`. |

## 6. Navigation and interface

| # | Feature | Target | How to do better |
|---|---|---|---|
| F60 | Tabs | parity | |
| F61 | Split panes | parity | |
| F62 | Multiple windows | parity | Native Tauri windows. |
| F63 | Quick switcher (open/create a note) | better | Fuzzy index on the Rust side, accent-insensitive, < 5 ms over 100,000 notes. |
| F64 | Command palette | parity | |
| F65 | Customizable shortcuts | better | Conflict detection, export/import. |
| F66 | Bookmarks (notes, headings, searches, folders) | parity | |
| F67 | Workspaces (saved layouts) | parity | |
| F68 | Random note | parity | |
| F69 | Unique timestamped note (Zettelkasten) | parity | |
| F70 | Built-in web browser | out of scope | Opening a browser inside the app adds a large attack surface; external links open in the system browser (xdg portal). |

## 7. Search

| # | Feature | Target | How to do better |
|---|---|---|---|
| F75 | Full-text search, implicit AND, `OR`, `-`, quotes, parentheses | better | Inverted index in Rust; target < 50 ms over 100,000 notes. |
| F76 | Operators `file:`, `path:`, `content:`, `tag:`, `line:`, `block:`, `section:`, `task:`, `task-todo:`, `task-done:`, `match-case:`, `ignore-case:` | parity | |
| F77 | Properties `[prop]`, `[prop:valeur]`, `[prop:null]`, `[prop:<5]` | parity | |
| F78 | Regular expressions `/…/` | parity | Rust `regex` engine (linear time, no ReDoS). |
| F79 | Query block embedded in a note | better | The same block also accepts table-type queries (replaces Dataview, see PAIN_POINTS). |
| F80 | Explain the query | parity | |
| F81 | Vault-wide search/replace | better | Native, with a preview of the replacements and undo through the history. |

## 8. Productivity

| # | Feature | Target | How to do better |
|---|---|---|---|
| F85 | Daily notes (date format, folder, template) | better | **Done.** Also weekly, monthly, quarterly and yearly; native calendar panel (dots by length, open tasks, week numbers, full keyboard); FR/EN date formats with live preview; previous/next existing note (Alt+Shift+←/→). See docs/TEMPLATES.md. |
| F86 | Templates with `{{date}}`, `{{time}}`, `{{title}}` | better | **Done.** Variables with format and offset (`{{date+1w:dddd}}`), `{{cursor}}`, prompts and choices, links to the previous/next note; template properties merged into the note without overwriting its own; new note from a template — without running code. |
| F87 | Canvas (open JSON Canvas format) | parity | JSON Canvas 1.0 read/write, preserving unknown keys. |
| F88 | Slides from a note (`---` separator) | parity | |
| F89 | Audio recorder | parity | |
| F90 | Importer (from other apps) | out of scope (v1) | Tessella already reads Obsidian vaults natively; Notion/Evernote import is planned after v1. |

## 9. Appearance and extensibility

| # | Feature | Target | How to do better |
|---|---|---|---|
| F95 | Light/dark themes | better | Follows Ubuntu's light/dark theme live; fixed accent. |
| F96 | Community themes | parity (own format) | Themes = one CSS file of documented variables. Obsidian themes are not compatible: their CSS targets a different DOM. |
| F97 | CSS snippets | parity | Folder `$XDG_CONFIG_HOME/tessella/snippets` (outside the vault, ADR 0013), enabled one by one, hot-reloaded; rules that load remote resources are removed. |
| F98 | Community plugins | better | **Done** (ADR 0018, docs/PLUGINS.md). Isolated plugins (Web Worker without DOM, no Node API), explicit permissions (file read/write, network by domain) shown before activation, typed TypeScript API, extension stopped if it stops responding. Obsidian plugins are not compatible (different API). |

## 10. Sync, publishing, export

| # | Feature | Target | How to do better |
|---|---|---|---|
| F100 | Sync (paid at Obsidian) | better | **Done** (ADR 0017, docs/SYNC.md): free, end-to-end encrypted (XChaCha20-Poly1305, Argon2id-derived key), self-hostable server (binary + Docker image) and P2P on the local network. Conflicts: both versions are kept and merged, no loss; guard against mass deletions; command-line sync. |
| F101 | Publish (paid) | better | **Done** (docs/PUBLISH.md): free export as a static site, HTML, resolved links, client-side graph and search, from the application or `tessella publish`. |
| F102 | PDF export | parity | Through WebView printing. |
| F103 | Version history | better | See F06 + native Git integration (commit, log, diff, push/pull) without a plugin. |

## 11. System and accessibility

| # | Feature | Target | How to do better |
|---|---|---|---|
| F110 | `obsidian://` URI | parity (own scheme) | `tessella://open`, `tessella://new`, `tessella://search` (docs/URI.md); only toward a recent vault, and `new` shows the note before creating it. |
| F111 | Open a `.md` from the file manager | better | `text/markdown` MIME type declared in the `.desktop`. |
| F112 | Wayland / X11 / HiDPI | better | Native WebKitGTK, no Electron. |
| F113 | Native notifications | better | Desktop notification over D-Bus (org.freedesktop.Notifications) when a background sync fails or leaves conflicts, window not active; can be turned off in the settings. |
| F114 | Screen reader and keyboard | better | ARIA roles on all components, all panels keyboard-accessible, automated axe-core test (WCAG 2.1 A and AA) in the real WebKit, with zero serious violations. |
| F115 | Translation | parity | Complete French and English; JSON translation files. |
| F116 | Telemetry | better | None. No network request except explicitly allowed sync/plugins. |

## 12. Format compatibility

| Format | Read | Write |
|---|---|---|
| CommonMark + GFM | yes | yes |
| YAML frontmatter | yes | yes, key-by-key editing without reformatting the rest |
| Wikilinks, embeds, `^id` blocks, callouts, `==surlignage==`, `%%commentaires%%` | yes | yes |
| JSON Canvas 1.0 (`.canvas`) | yes | yes, unknown keys preserved |
| `.base` (Bases) | filters, translatable formulas, columns, groups, sorts; table, card, list views | no (Tessella saves its views as `.tql`) |
| `.obsidian/` folder | no (only used to recognize the vault root, ADR 0013) | never |
