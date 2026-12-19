# PAIN_POINTS.md — 30 user frustrations and Tessella's response

Sources: the public "Feature requests" category of the forum (forum.obsidian.md/c/feature-requests),
public descriptions of the most-installed community plugins, public articles.
Only the public plugin descriptions were read, never their code.

Decision: **native** (built-in feature), **justified** (not done, with a reason).

| # | Frustration / need | Public source | Tessella decision |
|---|---|---|---|
| P01 | Queries on notes and metadata (tables, lists) — Dataview plugin | plugin description, widely installed | **native**: TQL language (`TABLE`, `LIST`, `TASK`, `WHERE`, `SORT`, `GROUP BY`, `LIMIT`) run by the Rust core, in ```` ```tql ```` blocks. No JavaScript execution (DataviewJS): security risk. |
| P02 | Vault-wide task management (due dates, recurrence, filters) — Tasks plugin | plugin description | **native**: task index with `📅`/`due::` dates, priority, simple recurrence, `TASK` queries. |
| P03 | Daily notes calendar — Calendar plugin | plugin description | **native**: calendar panel, daily/weekly/monthly notes. |
| P04 | Kanban — Kanban plugin | plugin description | **Resolved** — **native**: kanban view of a TQL query grouped by property (drag = change the property). |
| P05 | Git versioning — Git plugin | plugin description | **native**: commit/log/diff/pull/push via the system `git` (libgit2 avoided: GPLv2 license with linking exception, compatible, but the system binary handles SSH keys better). |
| P06 | Advanced templates — Templater plugin | plugin description | **partially native**: variables, date formats, cursor, prompts, template inclusion. **Justified**: no arbitrary JS execution in templates (security). |
| P07 | PDF annotation | PDF annotation plugins | **native**: highlights and notes on PDFs (pdf.js, Apache-2.0) saved in a companion Markdown note, never in the PDF. |
| P08 | Excalidraw / drawing | Excalidraw plugin | **justified (after v1)**: Canvas covers note diagrams; freehand drawing is a separate product. |
| P09 | Paid sync | recurring complaints | **Resolved** (M8, docs/SYNC.md): native, free, E2E, self-hostable server (.deb, Docker), P2P on the local network, lossless merge. |
| P10 | Paid Publish | recurring complaints | **native, done (M7)**: free static site export, hostable anywhere (docs/PUBLISH.md). |
| P11 | Accents ignored in link suggestions / quick switcher (161 replies) | forum | **native**: Unicode NFD normalization + diacritic removal in all fuzzy indexes. |
| P12 | Automatic link updates when renaming a heading or a block (80 replies) | forum | **native**. |
| P13 | Link/embed a range of headings or blocks (73 replies) | forum | **native**: `![[Note#A..C]]`. |
| P14 | PDF export on mobile (111 replies) | forum | **justified**: Tessella targets the Ubuntu desktop; no mobile app in v1. |
| P15 | Size/alignment/zoom of Mermaid diagrams (51 + 19 replies) | forum | **native**. |
| P16 | Automatic plugin updates | forum | **Resolved** (M9, docs/PLUGINS.md): no automatic updates and no catalog; an update is installed by hand, and an extension that asks for an extra permission stays stopped until the new list is reviewed and accepted. A catalog with one-click updates is not done: it would require a server and extension signing. |
| P17 | Compare recovery snapshots | forum | **native**: diff between any two versions. |
| P18 | Disable fuzzy search / slow it down (debounce) | forum | **native**: "Exact matching" setting; search needs no debounce because it is < 50 ms. |
| P19 | No Markdown assistance inside math | forum | **native**. |
| P20 | Large vaults are slow (startup, indexing) | articles, "performance" forum | **native**: Rust core, persistent index cache, parallel indexing. Measured in BENCHMARK_REPORT.md. |
| P21 | Electron memory usage | articles | **native**: Tauri + system WebKitGTK, no embedded Chromium. |
| P22 | Plugins with full disk and network access | security articles | **Resolved** (M9, ADR 0018): each extension runs in a Web Worker with no network or storage access; reading, writing, the editor and each network host are permissions granted vault by vault, checked on every call. |
| P23 | Proprietary license, closed source | articles | **native**: GPL-3.0. |
| P24 | Sync conflicts that lose changes | forum (sync) | **native**: three-way merge; on a conflict that cannot be merged, both versions are kept in the file with readable markers and the history keeps everything. |
| P25 | Linux package: AppImage/Snap/Flatpak, mediocre system integration | Linux forum | **native**: `.deb` + signed APT repository, follows the Ubuntu theme/accent. |
| P26 | Outliner (manage lists like Workflowy) | forum | **partially native**: move/indent/fold list items with the keyboard. |
| P27 | Global search/replace | forum + plugins | **native**. |
| P28 | Queries in the graph (filter by property) | forum | **native**: graph filters = TQL. |
| P29 | Orphaned attachments to clean up | cleanup plugins | **native**: "Unused attachments" command (moved to the system trash). |
| P30 | Broken links hard to find | plugins | **native**: "liens non résolus" (unresolved links) panel with one-click creation. |
