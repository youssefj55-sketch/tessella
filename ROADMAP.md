# ROADMAP.md — milestones, in order

| Milestone | Content | Exit criterion |
|---|---|---|
| M0 | Research: FEATURES, PAIN_POINTS, BENCHMARK_PROTOCOL, ARCHITECTURE, ADR | documents reviewed, committed |
| M1 | Rust core: parser, vault, index (links, backlinks, tags, properties, tasks), search with operators, atomic writes, byte-for-byte preservation, vault generator, core benchmarks, fuzzing | tests green, coverage ≥ 85%, search < 50 ms on 100,000 notes |
| M2 | Tauri 2 application + UI: CM6 editor (source, live preview, reading), explorer, tabs, quick switcher, palette, search, backlinks, outline, tags, properties | e2e green under Xvfb |
| M3 | .deb package: .desktop, MIME, icons, AppStream, man, lintian, clean Ubuntu container test (install/launch/upgrade/uninstall), signed APT repository (scripts) | lintian with no errors, container test green |
| M4 | Version history, external watching + merge, native Git, renaming with link updates (files, headings, blocks) | integration tests green |
| M5 | TQL (tables, lists, tasks) **done**; daily/periodic notes, calendar, templates **done**; kanban, table/cards/list/calendar views and reading `.base` files **done**; pasted/dropped attachments, callouts and Mermaid in live preview **done** — **M5 finished** | tests green |
| M6 | Global/local WebGL graph **done** (ADR 0015, docs/GRAPH.md) — measured without a GPU: 32–35 fps when zooming at 10,000 nodes, 11.6 fps at 100,000; 60 fps to be checked on a real GPU (see PROGRESS) | 60 fps at 10,000 nodes measured |
| M7 | Static site export **done** (ADR 0016, docs/PUBLISH.md) — 10,000 notes exported in 1.5 s, site search 0.2 s; 100,000 notes in 25.5 s (see PROGRESS) | generated site tested |
| M8 | E2E sync **done** (ADR 0017, docs/SYNC.md): server (.deb, Docker), client, LAN P2P, lossless merge — 10,000 notes: first upload 1.5 s, change received by the other device in 85 ms (see PROGRESS) | integration tests green |
| M9 | Isolated plugins + typed API **done** (ADR 0018, docs/PLUGINS.md) — plugin startup measured at 7–9 ms (see PROGRESS) | tests green |
| M10 | **Done** (ADR 0019) — axe-core at zero serious violations, e2e 38/39 (audio recorder to be checked on a real desktop, see PROGRESS): Canvas, Vim, FR/EN i18n, accessibility, system light/dark theme (fixed accent since December 2026), URI, split panes and multiple windows, PDF export, slides, bookmarks, workspaces, custom shortcuts, CSS snippets, find/replace across the whole vault, Mermaid diagram zoom, multi-line `%%` comments hidden in live preview | tests green |
| M11 | BENCHMARK_REPORT.md, complete README, screenshots | completion criteria |

## After Dec 19, 2026: to check or to do

| Topic | Where things stand | Criterion |
|---|---|---|
| Measurements on a real workstation with a GPU | measurement machine without a GPU, shared; `scripts/bench/user-machine.sh` ready | graph at 60 fps at 10,000 nodes measured or disproved; typing and startup measured on an idle machine |
| Cold start < 1 s at 10,000 notes | 1,584 ms on a loaded machine, 1,345 ms idle on Dec 17; WebKit alone takes 599 ms | under 1 s, or proof that it is impossible with WebKitGTK |
| Typing p99 < 25 ms in a 10,000-line note | 34 ms on a loaded machine (ref. 0.1.2: 76 ms) | measurement on an idle machine, on the VM then on a real workstation |
| Graph: recover the fps lost with the new layout | per-pixel cost without a GPU, two attempts with no effect | measurement with a GPU first |
| Real GNOME session under Wayland | tested in mutter and weston without a display | e2e in a real session |
| arm64 on real hardware | packages tested in emulation only | installation and measurements on an arm64 machine |
| RAM at 100,000 notes | 772 MiB at rest; the Rust index and the file list account for most of it | keep in memory only what the interface shows: requires a change to the index structure |
| RAM < 250 MB at 10,000 notes | impossible with WebKitGTK (205 MiB for an empty page) | would require a native interface: a rewrite, not planned |
| Publishing (GitHub, APT repository, real key) | everything is prepared, nothing is published | user's decisions, docs/RELEASE.md |
| Shortcuts when focus is in an embedded PDF | keys stay in the PDF (frame from another origin) | shortcuts active, or embedded PDF shown by Tessella's viewer |
