# REALITY_CHECK.md — truth audit

This file states what really works in Tessella, with proof. It repeats no claim from
PROGRESS.md or from earlier reports: each status comes from a test or a screenshot made
on **the application installed from the .deb**.

Statuses:

- **REAL**: works end to end in the installed app, with the result written to disk
  or read back after a restart when the feature keeps state.
- **PARTIAL**: works in part; the "Missing" column says what.
- **FAKE**: button with no effect, simulated data or hard-coded result.
- **NOT VERIFIED**: not yet seen working in the installed app; the column says what
  prevents the test. A unit test (jsdom or Rust) is not enough for REAL.

## 1. Starting audit (Dec 16, 2026, before any change)

### What was tested

- Package: `tessella_0.1.0_amd64.deb` built from commit `ceffccc`
  (SHA-256 `e1eba51a60b96adeaa3abc785e7172e7e88c30127e4bedf474f06801cd8ec433`), installed
  with `apt install` on Ubuntu 24.04.5 (virtual machine, 4 cores, 15 GiB, no GPU,
  virtual X11 Xvfb 1280 × 800).
- End-to-end tests on `/usr/bin/tessella`: `node ui/e2e/run.mjs /usr/bin/tessella`.
  Log: [docs/audit/baseline/e2e.log](docs/audit/baseline/e2e.log), rerun of the
  tests affected by an ordering fault in the script:
  [docs/audit/baseline/e2e-rerun.log](docs/audit/baseline/e2e-rerun.log).
- Sweep of the 75 palette commands, run as a user would (Ctrl+K, name,
  Enter) in a rich vault in Obsidian format (`scripts/rich-vault.mjs`):
  `node ui/e2e/audit.mjs /usr/bin/tessella`. Record:
  [docs/audit/baseline/commands.json](docs/audit/baseline/commands.json), one screenshot
  per command.
- Baseline measurements: `tessella-bench all` (core) and `scripts/bench/app.mjs` (whole
  app, 10 runs, 10,000-line note for typing) on 1,000, 10,000 and
  100,000 notes. Results: [docs/audit/baseline/perf/](docs/audit/baseline/perf/).

### End-to-end test results

40 tests out of 47 pass, 1 is skipped.

- 4 failures came from the script, not the app: a new test left the note "Idées"
  open, and the following tests, which write into "Bienvenue", read the wrong
  file. Once the order was fixed, all 4 pass (rerun log).
- 3 failures are real app defects:
  1. **Ctrl+Alt+K after a note created from the palette**: the link is not inserted,
     because the cursor is not in the new note.
  2. **Callouts and diagrams in live preview**: the edit button of the Mermaid
     diagram does not receive the click ("click intercepted").
  3. **Accessibility (axe-core)**: insufficient contrast of the keys (`kbd`) in
     the shortcut editor, since the new color palette.
- Skipped: the audio recorder. The WebKit on this machine has no Opus encoder;
  the app tells the user so, but recording itself is not exercised.

## 2. Features: starting status

Proofs: "e2e: *name*" refers to the test of the same name in `ui/e2e/run.mjs`, "palette"
to the row of the sweep, "screenshot" to the screenshots of the sweep.

### Daily

| Feature | Status | Proof | Missing |
|---|---|---|---|
| Write, save to disk | REAL | e2e: typing is saved to disk | Maximum loss on a sudden power cut not measured (journey 3) |
| Open a note (Ctrl+O switcher, palette, list) | REAL | e2e: quick switcher…, Ctrl+K… | — |
| New note (Ctrl+N, palette) | PARTIAL | e2e: new note (Ctrl+N)…; palette | After creation from the palette, the cursor is not in the note (defect 1) |
| Search (full text, operators, explained) | REAL | e2e: search finds text… | — |
| Link: follow a link, go back | REAL | e2e: clicking a wikilink… | — |
| Link suggestions while typing `[[` | NOT VERIFIED | no test in the app | No test yet |
| Aliases | PARTIAL | screenshot 066 | `[[Home]]` to a note that has the alias "Home" shows as a broken link in reading mode |
| Backlinks, unlinked mentions | REAL | e2e: backlinks and unlinked mentions… | — |
| Rename a note without breaking links | REAL | e2e: renaming a note (F2)… | — |
| Rename a heading or a block | REAL | e2e: renaming a heading or a block id… | — |
| Move a note | PARTIAL | palette: "Move to folder…" dialog | Moving and link updates not tested in the app |
| Paste or drop an image | REAL | e2e: pasted and dropped files… | — |
| Tags (`#tag`, nested), tag view | PARTIAL | palette: "Show tags" opens the panel | Nested tags and search by tag not tested in the app |
| Tasks: tick in preview, task queries | REAL | e2e: ticking a task…, query blocks… | — |
| Daily notes, previous / next, calendar | REAL | e2e: daily notes, calendar and templates | In an Obsidian vault, the daily note goes to the root until the folder is set (the `.obsidian/` settings are not read) |
| Templates (insert, new note from a template) | REAL | e2e: daily notes, calendar and templates | Same remark: the "Modèles" folder of an Obsidian vault is not found on its own (palette: "No template found in the folder “Templates”") |
| File recovery (history outside the vault) | PARTIAL | e2e: history keeps versions… | Restoring a version is not tested in the app |
| Changes made by another program | REAL | e2e: changes made by another program…, an edit made while… | — |
| Non-UTF-8 file opened read-only | REAL | e2e: a file that is not UTF-8… | — |

### Regular

| Feature | Status | Proof | Missing |
|---|---|---|---|
| Properties (frontmatter) in preview | PARTIAL | e2e: live preview draws … properties | Editing a property from the interface not tested; list shown as raw text "[demo, accueil]" |
| Properties of the whole vault, rename a property everywhere | PARTIAL | e2e: the properties of the whole vault…; palette: dialog | Renaming everywhere not tested in the app |
| Database views (table, cards, kanban, calendar, `.base`) | REAL | e2e: views: kanban moves, table edits and Bases files | — |
| TQL query blocks | REAL | e2e: query blocks… | — |
| Global and local graph | PARTIAL | e2e: graph: WebGL view… | Works; 60 fps at 10,000 nodes not met without a GPU (earlier measurements: 32 to 35 fps), filters and groups not tested in the app |
| Canvas (JSON Canvas) | REAL | e2e: a new canvas takes a text card… | — |
| PDF export | PARTIAL | palette: message "In the print dialog, choose “Print to File”" | Goes through the system print dialog: more steps than a direct export, result (images, links, math) not verified |
| Encrypted sync (server) | REAL | e2e: sync: end-to-end encrypted sync… | Offline conflict between two instances not tested in the app (journey 5) |
| Git (repository, commit, sync) | REAL | e2e: git: create a repository… | — |
| Publishing as a static site | REAL | e2e: publishing exports only… | Math and images of the site not verified (journey 7) |
| Find and replace in the whole vault | REAL | e2e: find and replace in all notes… | — |

### Rare

| Feature | Status | Proof | Missing |
|---|---|---|---|
| Foldable callouts in live preview | PARTIAL | e2e: callouts and diagrams… (failure) | Diagram edit button cannot be clicked (defect 2) |
| Math, highlighted code, Mermaid in reading view | REAL | e2e: reading view renders math, callouts and code | Diagram zoom not tested in the app |
| Tables, footnotes, highlighting, comments | PARTIAL | screenshot 066 (table, footnote) | No test that checks each element |
| Vim mode | NOT VERIFIED | unit test `vim.test.ts` only | No test in the app |
| `/` commands | NOT VERIFIED | unit test `slash.test.ts` only | No test in the app |
| Word count | REAL | screenshot 066 (status bar "162 words") | — |
| Outline, footnote view | REAL | e2e: renaming a heading… (outline); screenshot 066 | — |
| Composer: extract, merge | PARTIAL | palette: dialogs | Merge and extract not tested end to end |
| Tabs, split panes | PARTIAL | e2e: the side pane mirrors… | Narrow pane: the Preview / Source / Reading control covers the tab title, and the empty-state text shows behind the note (screenshot 066) |
| Multiple windows | REAL | e2e: a second window opens… | — |
| Command palette | PARTIAL | e2e: Ctrl+K… (failure), palette | Defect 1 |
| Customizable shortcuts | REAL | e2e: a shortcut can be rebound, and reset | Export and import of shortcuts not tested |
| Bookmarks | PARTIAL | palette | "Bookmark this note" shows nothing on screen (screen-reader announcement only) |
| Saved layouts | REAL | e2e: a named layout brings tabs back | — |
| Random note, timestamped note | REAL | palette (tab opened, `202612160911.md` created) | — |
| Slides | REAL | e2e: a note is presented as slides | — |
| Audio recorder | NOT VERIFIED | e2e skipped | No Opus encoder in the WebKit on this machine |
| PDF: reading and highlighting in a companion note | REAL | e2e: a PDF shows its text… | — |
| Unused attachments to the trash | REAL | e2e: unused attachments go to the system trash | — |
| CSS snippets | REAL | e2e: a CSS snippet applies… | — |
| Sandboxed extensions | REAL | e2e: extensions: install with consent… | — |
| `tessella://` links | REAL | e2e: tessella:// links reach the running window | — |
| Light / dark theme | REAL | e2e: settings switch the language and the theme | — |
| System accent color | REMOVED | grep over the code, the settings, README and FEATURES.md (Dec 18) | The accent is fixed |
| French and English | REAL | e2e: settings switch the language… | Completeness of the translations checked by a unit test only |
| Keyboard navigation, accessible names | REAL (2026-12-17) | e2e: every control can be reached…; axe-core with no violation on 68 screenshots (bench-results/a11y-screens.json); AT-SPI tree read as Orca reads it, fr and en (bench-results/orca-names*.json) | At the start: contrast (defect 3), Orca names not verified. Orca itself (speech synthesis) not run: the AT-SPI tree is what it reads |
| Open a `.md` from Files | NOT VERIFIED | MIME type declared in the `.desktop` | No test on a real desktop |
| Wayland, HiDPI | NOT VERIFIED | — | Only X11 (Xvfb) is tested |
| Desktop notifications | NOT VERIFIED | Rust test with a fake D-Bus server | No test in a desktop session |
| No telemetry | NOT VERIFIED | — | No record of the app's network connections yet |
| Open another vault | NOT VERIFIED | palette: no effect visible to WebDriver | Opens the GTK dialog, which WebDriver does not see |

No **FAKE** feature was found: every command run either acted or
showed why it could not act (for example "Git: this vault is not in a Git
repository"), and no script error was recorded in the page during the
sweep.

## 3. Palette commands (starting sweep)

"None" means that nothing changed on screen or on disk. The explained cases:
"Default text size" (the size was already the default), "Save now" (the note was
already saved), "Go back / Go forward" (no history at that moment),
"Open another vault" (GTK dialog, invisible to WebDriver),
"Bookmark this note" (bookmark added but no visible feedback, see above),
"Switch between editing and reading / live preview and source" (the record does not read
the display mode; these two toggles are proven by the Ctrl+E e2e test). The
commands are shown in English because the sweep runs with `LANG=C`.

| Command | Observed effect | Message shown | Errors |
|---|---|---|---|
| About Tessella | text shown, dialog, "About Tessella" |  | 0 |
| Bookmark the current search | panel | Type a search first, then bookmark it. | 0 |
| Bookmark the heading at the cursor | **none** |  | 0 |
| Bookmark this note (or remove its bookmark) | **none** |  | 0 |
| Close the tab | active tab, text shown, tabs |  | 0 |
| Customize keyboard shortcuts | text shown, dialog, "Keyboard shortcuts" |  | 0 |
| Default text size | **none** |  | 0 |
| Export the note to PDF… | **none** | In the print dialog, choose “Print to File” and the PDF format. | 0 |
| Find and replace in all notes… | text shown, dialog, "Find and replace in all notes" |  | 0 |
| Focus the file list | text shown, panel |  | 0 |
| Git: commit all changes | panel | Git: this vault is not in a Git repository | 0 |
| Git: synchronise | **none** | Git: this vault is not in a Git repository | 0 |
| Go back | **none** |  | 0 |
| Go forward | **none** |  | 0 |
| Insert a template | **none** | No template found in the folder “Templates”. Choose the templates folder in Sett | 0 |
| Keyboard shortcuts | dialog, "Keyboard shortcuts" | No template found in the folder “Templates”. Choose the templates folder in Sett | 0 |
| Larger text | appearance |  | 0 |
| Merge this note into another… | dialog, "Merge Accueil into…" |  | 0 |
| Move the note to a folder | dialog, "Move to folder…" |  | 0 |
| Move the selection to a new note | **none** | Select the text to move first. | 0 |
| New canvas | active tab, tabs, `Untitled canvas.canvas` created |  | 0 |
| New folder | text shown, dialog, "New folder" |  | 0 |
| New note | active tab, text shown, dialog, tabs, `Untitled.md` created, "Rename…" |  | 0 |
| New note from a template | **none** | No template found in the folder “Templates”. Choose the templates folder in Sett | 0 |
| New note named after the current time | active tab, text shown, tabs, `202612160911.md` created |  | 0 |
| New view (table, cards, kanban, calendar) | active tab, text shown, tabs, `View.tql` created |  | 0 |
| Next tab | active tab |  | 0 |
| Open a note | dialog, "Open a note" |  | 0 |
| Open a random note | active tab |  | 0 |
| Open a saved layout | **none** | No saved layouts in this vault yet. | 0 |
| Open another vault | **none** |  | 0 |
| Open note to the side | dialog |  | 0 |
| Open the graph | active tab, tabs |  | 0 |
| Open the next existing daily note | dialog | No later note | 0 |
| Open the note of the next day, week or month | active tab, tabs, `2026-12-17.md` created |  | 0 |
| Open the note of the previous day, week or month | active tab, tabs, `2026-12-15.md` created |  | 0 |
| Open the previous existing daily note | active tab, tabs |  | 0 |
| Open today's daily note | active tab, dialog, tabs, `2026-12-16.md` created |  | 0 |
| Open tomorrow's daily note | active tab, tabs |  | 0 |
| Open yesterday's daily note | active tab, dialog, tabs |  | 0 |
| Present the note as slides | dialog, "Presentation of Accueil" |  | 0 |
| Preview the link at the cursor | dialog | Put the cursor on a link to a note first. | 0 |
| Previous tab | active tab |  | 0 |
| Publish as a static site… | dialog, "Publish as a static site" |  | 0 |
| Record audio into this note | dialog | This system cannot record audio here: GStreamer's Opus and WebM or Ogg plugins a | 0 |
| Rename a property in every note | dialog, "Rename property in every note" |  | 0 |
| Rename block id and update links | dialog | The cursor is not on a line with a block id (^id). | 0 |
| Rename heading and update links | dialog, "Rename heading" |  | 0 |
| Rename the note | dialog, "Rename…" |  | 0 |
| Save layout as… | dialog, "Layout name" |  | 0 |
| Save now | dialog |  | 0 |
| Search the vault | dialog, panel |  | 0 |
| Settings | dialog, "Settings" |  | 0 |
| Show bookmarks | dialog, panel |  | 0 |
| Show links to this note | panel, sidebar |  | 0 |
| Show or hide the left sidebar | panel, sidebar |  | 0 |
| Show or hide the right sidebar | panel, sidebar |  | 0 |
| Show properties | panel, sidebar |  | 0 |
| Show tags | panel, sidebar |  | 0 |
| Show the calendar | panel |  | 0 |
| Show the local graph | panel |  | 0 |
| Show the note in the file list | panel |  | 0 |
| Show the note's history | panel |  | 0 |
| Show the outline | panel |  | 0 |
| Smaller text | appearance |  | 0 |
| Switch between editing and reading | **none** |  | 0 |
| Switch between light and dark | appearance |  | 0 |
| Switch between live preview and source | **none** |  | 0 |
| Sync: sync now | panel |  | 0 |
| Undo the last replace in all notes | **none** | there is no replace to undo | 0 |
| Unused attachments… | dialog, "Unused attachments" |  | 0 |
| Open a new window | **none** |  | 0 |
| Delete a saved layout | **none** | No saved layouts in this vault yet. | 0 |
| Delete the note | text shown, dialog, "Delete" |  | 0 |
| Close the vault | active tab, text shown, panel, sidebar, tabs |  | 0 |

## 4. Shortcuts (start)

Verified in the installed app by an e2e test: Ctrl+K, Ctrl+P (palette), Ctrl+O
(switcher), Ctrl+N (new note), Ctrl+W (close the tab), Ctrl+E (reading),
Ctrl+G (graph), Ctrl+, (settings), Alt+D (daily note), Alt+← (back), F2 (rename),
Ctrl+Z (undo).

NOT VERIFIED in the app (no test presses them yet): Ctrl+Shift+F, F1, Ctrl+Shift+N,
Ctrl+\\, F6, Ctrl+Shift+E, Ctrl+S, Ctrl+Tab / Ctrl+Shift+Tab, Ctrl+PageUp / PageDown,
Alt+→, F9, Shift+F9, Ctrl+Shift+L, Ctrl+Shift+D, Ctrl+= / Ctrl+- / Ctrl+0, Alt+T, Alt+N,
Ctrl+Shift+G, Alt+Shift+← / →, and those of the editor (Ctrl+B, Ctrl+I, Ctrl+Shift+X,
Ctrl+Shift+H, Ctrl+`, Ctrl+L, Ctrl+Alt+K, Ctrl+Alt+0 to 6). Known defect: Ctrl+Alt+K
after a note created from the palette (defect 1).

## 5. Settings (start)

| Setting | Status | Proof or what is missing |
|---|---|---|
| Language | REAL | e2e: settings switch the language and the theme |
| Light / dark / system theme | REAL | same test |
| Accent color (theme, desktop, custom) | TO BE REMOVED | The accent becomes fixed (#E08A5B in dark, #A84B24 in light) |
| Text size | NOT VERIFIED | Zoom (Ctrl+= / Ctrl+-) works (palette); the setting itself is not tested |
| Reading width | NOT VERIFIED | No test |
| Spell checker | NOT VERIFIED | No test |
| Vim mode | NOT VERIFIED | Unit test only |
| Line numbers | NOT VERIFIED | No test |
| Focus mode | REAL | e2e: typing fades the frame away… |
| Autosave (delay) | NOT VERIFIED | No test of the delay |
| Remote media | NOT VERIFIED | No test |
| Exact match (search) | NOT VERIFIED | Unit test `exact.test.ts` only |
| Desktop notifications | NOT VERIFIED | Rust test with a fake D-Bus server only |
| Git: automatic commit, automatic sync | NOT VERIFIED | No test of the timer |
| Attachments: folder, link style | PARTIAL | e2e: pasted and dropped files… (default setting only) |
| Periodic notes: folder, format, template, start of week | PARTIAL | e2e: daily notes… (some of the settings) |
| Templates: folder, date and time format | PARTIAL | e2e: daily notes… |

## 6. Stated information (README, FEATURES.md)

| Claim | Status | Remark |
|---|---|---|
| "follows […] the system accent color" (README, F95) | REMOVED | README and F95 say "fixed accent" |
| README "Performance" table | TO BE REPLACED | Measured with a 5,000-line note for typing; the new measurements use 10,000 lines and give the 95th percentile |
| "Graph: target 60 fps with 10,000 nodes" (F25) | PARTIAL | Not met without a GPU; to be measured and explained |
| "tested with axe-core […] at zero serious violations" (F114) | FALSE at the start | One contrast violation since the new palette (defect 3) |
| "opens `.md` files from Files" | NOT VERIFIED | See above |
| "Wayland / X11 / HiDPI" (F112) | NOT VERIFIED for Wayland and HiDPI | See above |
| "No network requests" (F116) | NOT VERIFIED | See above |
| "PDF export" (F102) | PARTIAL | See above |
| "There is no public APT repository yet" | Accurate | The signed repository stays local |

## 7. Usage ranking

The requested ranking (daily, regular, rare) was checked against the following public
sources, read on Dec 16, 2026:

- The 28 "core plugins" in Obsidian's documentation
  (<https://obsidian.md/help/plugins>): the list of features the publisher considers
  useful enough to ship itself.
- Community plugin downloads
  (<https://www.obsidianstats.com/most-downloaded>), which show the needs that the
  core features do not cover: Excalidraw 9.4 M (drawing), Templater 6.4 M
  (templates), Dataview 5.5 M (queries and property tables), Tasks 4.8 M (tasks
  with due dates), Git 3.6 M, Advanced Tables 3.5 M (editing Markdown tables),
  Calendar 3.4 M (daily notes), Kanban 2.9 M, Remotely Save 2.4 M (sync),
  Omnisearch 2.2 M (search), Outliner 1.6 M (lists), Recent Files 1.3 M.
- Forum requests (<https://forum.obsidian.md/c/feature-requests/8>): fully
  visual editor (189 replies, 39,495 views), edit an embedded note in place
  (208 replies, 33,225 views), tasks in Bases (33 replies, 11,288 views), Bases
  calendar view (22 replies, 9,853 views).

Adjustments kept:

- **Daily**: the requested list, plus two needs that downloads place
  very high: editing Markdown **tables** (Advanced Tables) and access to
  **recent notes** (Recent Files). **Tasks** gain due dates (Tasks).
- **Regular**: the requested list, plus **kanban** (2.9 M), which is part of
  Tessella's database views.
- **Rare**: everything else. **Freehand drawing** (Excalidraw) is the most
  downloaded need but does not exist in Tessella: it goes into ROADMAP.md, not into
  the interface.

## 8. Starting performance (Dec 16, 2026, before any change)

Measured on the .deb of commit `ceffccc`, installed in `/usr/bin/tessella`, on the
work machine: Ubuntu 24.04.5, 4 cores, 15 GiB of RAM, no GPU (Xvfb, software
rendering). Synthetic vaults of 1,000, 10,000 and 100,000 notes
(`tessella-bench gen --seed 42`, as in BENCHMARK_PROTOCOL.md). Raw data:
`docs/audit/baseline/perf/*.json`; launch script: `docs/audit/baseline/perf/perf-app.sh`.
Tables produced by `python3 scripts/bench/report_tables.py --dir docs/audit/baseline/perf`.

Limits of these starting measurements, corrected for the later measurements:

- The core bench still took the upper middle value as the median for an even number
  of runs; it now averages the two middle values.
- Core indexing was measured only once per size; the option
  `--index-runs 10` was added for what follows.
- With 10 runs, the nearest-rank p95 is the maximum.

| Measurement | 1,000 notes | 10,000 notes | 100,000 notes |
|---|---|---|---|
| First open (index built) | 2,673 ms | 3,824 ms | 14,602 ms |
| Warm start, median (p95), 10 runs | 1,342 ms (p95 1,584) | 1,466 ms (p95 1,644) | 3,548 ms (p95 3,904) |
| Cold start, caches dropped, median (p95), 10 runs | 1,372 ms (p95 1,490) | 1,682 ms (p95 1,772) | 4,472 ms (p95 4,984) |
| Idle RAM (PSS, all processes, 60 s), median (p95) | 417.1 MiB (p95 425.3) | 458.7 MiB (p95 460.1) | 852.8 MiB (p95 881.0) |
| RAM under load (21 tabs, search, graph) | 768.6 MiB | 809.3 MiB | 1,394.4 MiB |
| Typing, key → frame that draws the character | 16 ms (p95 23) | 16 ms (p95 22) | 16 ms (p95 22) |
| Typing, key → next frame (upper bound) | 34 ms (p95 45) | 34 ms (p95 44) | 33 ms (p95 45) |
| Commit measured | `ceffccc` | `ceffccc` | `ceffccc` |

| Measurement (core only) | 1,000 notes | 10,000 notes | 100,000 notes |
|---|---|---|---|
| Full indexing | 862 ms (1 run) | 2,960 ms (1 run) | 31,190 ms (1 run) |
| Process memory after indexing (RSS) | 45 MB | 118 MB | 410 MB |
| Search, worst median over 18 queries | 1.78 ms | 5.53 ms | 21.70 ms |
| Search, worst p95 over 18 queries | 2.92 ms | 13.11 ms | 33.19 ms |
| Quick switcher, worst median (8 queries) | 0.18 ms | 1.09 ms | 5.13 ms |
| Quick switcher, worst p95 | 2.33 ms | 7.51 ms | 6.63 ms |
| TQL queries, worst median (5 queries) | 0.79 ms | 18.01 ms | 165.30 ms |

Search detail on 100,000 notes (median and p95 over 10 runs):

| Query | Results | Median | p95 |
|---|---|---|---|
| `zxqrareone` | 1 | 4.03 ms | 11.88 ms |
| `zxqrareten` | 10 | 3.91 ms | 4.05 ms |
| `zxqrarehundred` | 100 | 4.90 ms | 5.88 ms |
| `kalo` | 73,258 | 13.76 ms | 16.78 ms |
| `ka` | 100,000 | 21.70 ms | 33.19 ms |
| `"rare marker"` | 100 | 8.37 ms | 9.07 ms |
| `tag:#t3` | 12,124 | 2.54 ms | 2.81 ms |
| `tag:area` | 66,920 | 13.29 ms | 18.47 ms |
| `[status:done]` | 24,794 | 2.89 ms | 5.60 ms |
| `[score:<10]` | 10,015 | 2.01 ms | 2.63 ms |
| `file:000123` | 1 | 4.63 ms | 7.98 ms |
| `path:d1/d2` | 2,000 | 3.50 ms | 3.98 ms |
| `zxqrarehundred OR zxqrareten` | 100 | 7.32 ms | 8.27 ms |
| `kalo -mine` | 29,681 | 13.50 ms | 18.49 ms |
| `task-todo:kalo` | 3,708 | 11.96 ms | 13.33 ms |
| `line:(rare marker)` | 100 | 3.47 ms | 4.23 ms |
| `/zxqrare(one\|ten)/` | 10 | 16.48 ms | 19.40 ms |
| `section:(zxqrareten marker)` | 10 | 1.80 ms | 2.08 ms |


Gaps to the targets at this stage:

- **Typing < 16 ms at p95**: missed (22 to 23 ms for the frame that draws the character).
- **Search < 50 ms on 100,000 notes**: met for the core (worst p95 33 ms); to be
  verified in the app.
- **≤ 50 % of Obsidian**: not measurable here (see BENCHMARK_REPORT.md, section 6).
- **Graph at 60 fps**: not measurable without a GPU.

## 9. Final status (Dec 17, 2026)

Sections 1 to 8 are the starting audit, kept as is. This section gives the status
of each feature **at the end of the work**, verified on the package
`target/deb/tessella_0.1.0_amd64.deb` installed with `apt install` in `/usr/bin/tessella`
(Ubuntu 24.04.5, 4 cores, 16 GiB, no GPU, virtual X11 Xvfb).

On Dec 18, a defect seen while taking the screenshots (a well-matched alias ranked below a
poorly matched note in the link suggestions) was fixed in commit `f823084`. The
package `target/deb/tessella_0.1.2_amd64.deb` (SHA-256 `83e25e01e20fa264…`) was then
installed, and the proofs in the list below were redone on it (section 9.3). The
statuses stay the same.

Proofs, all produced on this installed binary:

- **e2e**: `node ui/e2e/run.mjs /usr/bin/tessella`, 58 tests. Log:
  [docs/audit/final/e2e-deb.log](docs/audit/final/e2e-deb.log). 57 pass on the first
  run; the 58th (extensions) failed because the script clicked in a settings page
  that had been closed since categories were introduced. The script now opens the
  "Extensions" category as a user would, and the test passes
  ([rerun](docs/audit/final/e2e-deb-extensions-rerun.log)). The app did not change between
  the two.
- **journeys**: `node ui/e2e/journeys.mjs /usr/bin/tessella`, 7 journeys out of 7.
  Results: [docs/audit/final/journeys-deb.json](docs/audit/final/journeys-deb.json),
  log: [docs/audit/final/journeys-deb.log](docs/audit/final/journeys-deb.log).
- **starts**: 50 consecutive cold starts, 50 succeeded
  ([bench-results/startup/starts-50-deb.txt](bench-results/startup/starts-50-deb.txt));
  takeover when another instance quits without answering, 20 out of 20
  ([handoff-after.txt](bench-results/startup/handoff-after.txt), against 0 out of 5 before the
  fix: [handoff-before.txt](bench-results/startup/handoff-before.txt)).
- **screenshots**: `node ui/e2e/polish.mjs`, the same screens in dark and in light
  ([docs/audit/final/shots/](docs/audit/final/shots/)).

### Daily

| Feature | Status | Proof | Remaining |
|---|---|---|---|
| Write, save to disk | REAL | e2e: typing is saved to disk; journey 3 | On a sudden stop (SIGKILL) while typing, at most 959 ms of typing lost over 5 runs (157 characters typed at the script's speed): saving happens at most 1 s after the first unsaved change |
| Open a note (switcher, palette, list) | REAL | e2e: quick switcher…, Ctrl+K…; journey 6 (100,000 notes, keyboard only) | — |
| New note (Ctrl+N, palette) | REAL | e2e: new note (Ctrl+N)…, Ctrl+K: one bar… (defect 1 fixed) | — |
| Search (full text, operators, explained query) | REAL | e2e: search finds text…; journey 6 | — |
| Follow a link, go back | REAL | e2e: clicking a wikilink… | — |
| Link suggestions while typing `[[`, aliases included | REAL (Dec 18) | e2e: typing [[ suggests notes and aliases…; screenshot `alias` (dark and light): "Home → Accueil" at the top for `[[Hom`, Enter writes `[[Accueil\|Home]]` into the file ([alias.json](docs/audit/final/shots/alias.json)); test `ui/tests/complete.test.ts` | Until Dec 18, aliases were listed after all notes, even poorly matched ones: fixed (`f823084`) |
| Aliases | REAL | same test; e2e: a link shows the note's name… | — |
| Link shown by the note's name, path in the tooltip | REAL | e2e: a link shows the note's name, its path in the tooltip, the file unchanged | — |
| Backlinks, unlinked mentions | REAL | e2e: backlinks and unlinked mentions… | — |
| Rename a note, a heading, a block without breaking links | REAL | e2e: renaming a note (F2)…, renaming a heading or a block id…; journey 2 | — |
| Move a note | REAL | e2e: moving a note to a folder keeps the links…; journey 2 | — |
| Paste or drop an image | REAL | e2e: pasted and dropped files… | — |
| Nested tags, search by tag | REAL | e2e: nested tags are listed under their parent… | — |
| Tasks: tick in preview, task queries | REAL | e2e: ticking a task…, query blocks… | — |
| Daily notes, calendar, templates | REAL | e2e: daily notes, calendar and templates | In an Obsidian vault, the folder for daily notes and templates has to be set once (the `.obsidian/` settings are never read, ADR 0013) |
| History: versions outside the vault, restore | REAL | e2e: history keeps versions…, a version from the history is restored | — |
| Changes made by another program | REAL | e2e: changes made by another program…, an edit made while…; journey 4 | — |
| Non-UTF-8 file opened read-only | REAL | e2e: a file that is not UTF-8… | — |
| Open an Obsidian vault without changing anything | REAL | journey 1 (19 files, 15 opened, 0 changed, identical fingerprint) | — |

### Regular

| Feature | Status | Proof | Remaining |
|---|---|---|---|
| Properties: display, editing in place, rename everywhere | REAL | e2e: properties are edited in place, and a property is renamed in every note; the properties of the whole vault… | — |
| Database views (table, cards, kanban, calendar, `.base`) | REAL | e2e: views: kanban moves, table edits and Bases files | `.base` files are read, not changed (shown in the view) |
| TQL query blocks | REAL | e2e: query blocks… | — |
| Global and local graph | REAL | e2e: graph: WebGL view…, measurements (BENCHMARK_REPORT.md) | 60 fps at 10,000 nodes not met on this machine without a GPU (see BENCHMARK_REPORT.md); wrong drawing if WebKit compositing is turned off (`WEBKIT_DISABLE_COMPOSITING_MODE=1`) |
| Canvas (JSON Canvas) | REAL | e2e: a new canvas takes a text card… | — |
| PDF export | REAL | journey 7 (title, links, math, images, no Markdown left) | — |
| Encrypted sync, offline conflict | REAL | e2e: sync: end-to-end encrypted sync…; journey 5 (both versions kept on both devices) | — |
| Git (repository, commit, sync) | REAL | e2e: git: create a repository… | — |
| Publishing as a static site | REAL | e2e: publishing exports only…; journey 7 (images, math, no dead links) | — |
| Find and replace in the whole vault | REAL | e2e: find and replace in all notes… | — |
| Bookmarks | REAL | e2e: a bookmark is added with a visible notice and listed | — |

### Rare

| Feature | Status | Proof | Remaining |
|---|---|---|---|
| Foldable callouts, diagrams in live preview | REAL | e2e: callouts and diagrams are drawn in live preview (defect 2 fixed) | — |
| Math, highlighted code, Mermaid in reading view | REAL | e2e: reading view renders math, callouts and code | — |
| Tables, footnotes, highlighting, comments | REAL | e2e: tables, footnotes, highlights and comments are drawn… | — |
| Vim mode | REAL | e2e: Vim key bindings work when switched on | — |
| `/` commands | REAL | e2e: slash commands insert blocks | — |
| Extract a selection, merge two notes | REAL | e2e: a selection moves to a new note, and a note is merged… | — |
| Split panes, mirror pane | REAL | e2e: the side pane mirrors… | — |
| Multiple windows | REAL | e2e: a second window opens… | — |
| Command palette | REAL | e2e: Ctrl+K: one bar… | — |
| Customizable shortcuts | REAL | e2e: a shortcut can be rebound, and reset | — |
| Saved layouts | REAL | e2e: a named layout brings tabs back | — |
| Slides | REAL | e2e: a note is presented as slides | — |
| Audio recorder | REAL | e2e: the audio recorder saves a recording and links it | On a machine with no Opus encoder in WebKit, recording is in WAV (larger) |
| PDF: reading, highlighting in a companion note | REAL | e2e: a PDF shows its text… | — |
| Unused attachments to the trash | REAL | e2e: unused attachments… | — |
| CSS snippets | REAL | e2e: a CSS snippet applies… | — |
| Sandboxed extensions | REAL | e2e: extensions: install with consent… | — |
| `tessella://` links | REAL | e2e: tessella:// links reach the running window | — |
| Resizable sidebars | REAL | e2e: the side bars are resized… | — |
| Light / dark theme, French / English | REAL | e2e: settings switch the language and the theme | — |
| Keyboard, accessible names | REAL | e2e: every control can be reached with the keyboard…; axe-core | Screen reader: AT-SPI tree read as Orca reads it (fr, en), no listening to Orca itself |
| HiDPI (scale 2 under X11) | REAL | 200 % screenshots from the polish pass (docs/design/after/x2) | — |
| Wayland | NOT VERIFIED | — | No Wayland session on the test machine; removed from the README |
| Open a `.md` from Files | REAL | 9.1 | Tested with `gio open`, the mechanism Files uses; Files (Nautilus) itself not run |
| Desktop notifications | NOT VERIFIED | Rust test against a fake `org.freedesktop.Notifications` server | No real desktop session; removed from the README |
| No telemetry | REAL | 9.1 | — |
| Open another vault (dialog) | NOT VERIFIED | 9.1 | The dialog opens; choosing a folder could not be driven under Xvfb |
| amd64 .deb package: install, upgrade, uninstall | REAL | 9.3: clean Ubuntu 24.04.5 and 26.04.1 (containers), lintian with no error or warning | — |
| arm64 .deb package: install, upgrade, uninstall | REAL | 9.3: clean Ubuntu 24.04.5 and 26.04.1, arm64 emulated by qemu; GitHub Actions CI on Dec 20, 2026: built, installed, launched, upgraded and removed in clean Ubuntu 24.04 and 26.04 containers on an `ubuntu-24.04-arm` runner | Tested on real arm64 hardware (GitHub Actions), performance not measured |
| Open a folder as a vault (command line, argument) | REAL | e2e: opens the vault from a file argument | — |
| Follow the system's light or dark theme | REAL | 9.1 | Tested with the GTK setting; the GNOME setting through the portal was not tested (no GNOME session) |

No **FAKE** feature was found.

### 9.1 Checks outside the automated tests (Dec 18, 2026)

- **No telemetry**: `strace -f -e trace=connect,sendto,sendmsg` on
  `/usr/bin/tessella` opening a note from a vault of 1,000 notes, 90 s, fresh
  configuration. 71 processes and threads followed; the 13 `connect()` calls all target
  local sockets (`AF_UNIX`: X display, D-Bus bus, accessibility bus); no `AF_INET` and no
  `AF_INET6`. Record: [docs/audit/final/telemetry-strace.txt](docs/audit/final/telemetry-strace.txt).
- **Open a `.md` from Files**: after installing the .deb,
  `gio mime text/markdown` gives `org.tessella.Tessella.desktop` as the default
  application; `gio open ".../Note 000007.md"` launches Tessella on that note, with its folder
  in the file explorer. Screenshot: [docs/audit/final/open-from-files.png](docs/audit/final/open-from-files.png).
- **System theme**: launched with `GTK_THEME=Adwaita:dark` and the setting "Same as the
  system", the interface is dark; without that setting, light. Screenshot:
  [docs/audit/final/system-dark-theme.png](docs/audit/final/system-dark-theme.png).
- **Open another vault**: the palette command "Open another vault" opens
  the GTK folder dialog
  ([screenshot](docs/audit/final/open-vault-dialog.png)). Under Xvfb, with no window
  manager and no gvfs, the dialog does not show the contents of folders and the test could not
  choose a folder in it. Opening a folder as a vault is itself verified through
  the command-line argument (e2e). Status: **NOT VERIFIED** for the choice in
  the dialog.

### 9.2 Removed from the README

The README now only claims what is verified above:

- performance table (replaced by a link to BENCHMARK_REPORT.md, which also gives
  the targets that were not met);
- desktop notifications (NOT VERIFIED);
- "follows the system theme" replaced by "follows the light or dark theme requested by
  GTK";
- "opens `.md` files from Files" replaced by registration as the application
  for `.md`, verified with `gio open`.

The notification feature stays in the application (it does nothing without a
notification server); checking it on a real desktop is in ROADMAP.md, along with Wayland.

### 9.3 Packages and proofs redone on 0.1.2 (Dec 18, 2026)

On `/usr/bin/tessella` installed from `tessella_0.1.2_amd64.deb` (commit `f823084`):

- **e2e**: 58 tests out of 58 on the first run
  ([log](docs/audit/final/e2e-deb-0.1.2.log)).
- **journeys**: 7 out of 7 ([results](docs/audit/final/journeys-deb-0.1.2.json),
  [log](docs/audit/final/journeys-deb-0.1.2.log)).
- **starts**: 50 consecutive cold starts, 50 succeeded, no hang
  ([record](bench-results/startup/starts-50-deb-0.1.2.txt)). An emulated arm64 container
  was running at the same time: the durations (median 1,849 ms) do not serve as a speed
  measurement; that is in BENCHMARK_REPORT.md.
- **screenshots**: 22 screens in dark and in light, same note, no menu left open except
  the `menu` screenshot itself ([docs/audit/final/shots/](docs/audit/final/shots/));
  no box scrolls sideways ([overflow.json](docs/audit/final/shots/overflow.json)).

Installation, upgrade and uninstallation, each in a clean Ubuntu container
(`packaging/test-deb-container.sh`): installation with `apt install`, check of
the desktop entry, the MIME type, the icons and the man page, launch on a
vault under Xvfb, vault unchanged, upgrade to the next version, `apt purge`,
no package file left on disk. lintian: no error, no warning.

| Package | Ubuntu 24.04.5 | Ubuntu 26.04.1 |
|---|---|---|
| amd64, 0.1.0 → 0.1.2 | succeeded ([log](docs/audit/final/container-24.04-0.1.2.log)) | succeeded ([log](docs/audit/final/container-26.04-0.1.2.log)) |
| amd64, 0.1.0 → 0.1.1 (Dec 17-18) | succeeded ([log](docs/audit/final/container-24.04.log)) | succeeded ([log](docs/audit/final/container-26.04.log)) |
| arm64 emulated (qemu), 0.1.1 → 0.1.2 | succeeded ([log](docs/audit/final/container-24.04-arm64-0.1.2.log)) | succeeded ([log](docs/audit/final/container-26.04-arm64-0.1.2.log)) |
| arm64 emulated (qemu), 0.1.0 → 0.1.1 | succeeded ([log](docs/audit/final/container-24.04-arm64.log)) | succeeded ([log](docs/audit/final/container-26.04-arm64.log)) |

The arm64 0.1.2 package is built by cross-compilation at commit `f823084`.
arm64 was tested on real arm64 hardware (GitHub Actions), performance not measured
(see section 10).

## 10. "Ready for real users" mission (Dec 18 and 19, 2026)

Status of each point of the mission, with its proof. The final package is
`tessella_0.3.0` (commit given in 10.9). A proof made on an older package
says so; 10.9 says which ones were redone on 0.3.0 installed with apt.

### 10.1 Note integrity

| Point | Status | Proof | Raw figures |
|---|---|---|---|
| 8 h endurance (typing, external changes, renames, moves, sync between two instances, random SIGKILLs) | see 10.8 | `ui/e2e/endurance.mjs`; checkpoint every hour in `checkpoints/` | see 10.8 |
| Full disk, read-only, permission denied, file deleted while editing | DONE (0.2.0) | `ui/e2e/write-errors.mjs` on a full tmpfs, read-only remount, `chmod`; [write-errors-0.2.0.json](bench-results/proofs/write-errors-0.2.0.json) | one message per cause; text kept outside the vault; rewritten 806 to 907 ms after space comes back; text kept then rewritten at the next start after a full-disk SIGKILL; the other note never touched (identical fingerprint) |
| Typing p99 < 25 ms (10,000-line note), loss ≤ 1 s after a sudden stop | **NOT MET** (loss: met) | BENCHMARK_REPORT section 0; [app-10000-cur.json](bench-results/2026-12-19/app-10000-cur.json) | p99 34 ms (0.1.2 reference: 76 ms, same minutes, loaded machine); worst loss 868 ms (2 h endurance) |

Cause of the remaining p99: the measurement machine was loaded by the endurance test
during the whole series (the reference goes from 52 to 76 ms under the same conditions);
saving and parsing are no longer on the typing path (`7064a44`). I
cannot separate the app from the machine any further as long as the machine is not idle:
`scripts/bench/user-machine.sh` will measure it on a real computer.

### 10.2 Daily features

| Point | Status | Proof |
|---|---|---|
| `.obsidian/` settings read read-only (daily notes, templates, attachments, new notes, link style); `.obsidian/` never changed | DONE | journey 8: SHA-256 fingerprints of the 6 files in `.obsidian/` identical before and after ([journey8](bench-results/proofs/obsidian/journey8-2026-12-18.json)); ADR 0013 updated |
| Empty note: visible cursor, "Start writing…" in the palette's colors | DONE (0.2.1) | [daily/deb-0.2.1](bench-results/proofs/daily/deb-0.2.1/result.json), screenshot 1 |
| Tabs with the same name: folder in small gray text | DONE (0.2.1) | same file, screenshot 2 |
| `![[Note#Titre]]` in live preview | DONE (0.2.1) | same file, screenshot 3 |
| Link suggestions: start of a word or contained sequence; "Hom" no longer suggests an unrelated note | DONE (0.2.1) | same file, screenshot 4 |
| Search: a single remaining excerpt shown | DONE (0.2.1) | same file, screenshot 5 |
| Direct PDF export, without a print dialog; headings, links, math, images, code, callouts checked in the PDF | DONE | journey 7: `pdftotext` and `pdfimages` on the written PDF (see 10.9) |
| Open another vault: choosing a folder in the real dialog | DONE (0.2.1) | `ui/e2e/opendialog.mjs` under mutter with gvfs; [opendialog/deb-0.2.1](bench-results/proofs/opendialog/deb-0.2.1/result.json), 3 screenshots |
| No trace left of "system accent color" | DONE | `grep` over the code, the settings, README and FEATURES.md (section 2) |

### 10.3 Sync

| Point | Status | Proof |
|---|---|---|
| Log compaction, adjustable retention, latest version of each file kept | DONE | 100,000 notes: log 358.9 → 225.3 MB, 160,001 → 100,001 entries; devices identical afterwards ([compaction-100000.json](bench-results/proofs/sync/compaction-100000.json)); tests `compaction_keeps_*` |
| Rename synced as a rename; rename against a simultaneous edit | DONE | tests `a_rename_travels_as_a_rename`, `an_edit_at_the_old_path_follows_a_rename_made_elsewhere`, `a_rename_against_a_clashing_edit_keeps_both_texts_at_the_new_path` ([log](bench-results/proofs/sync/cargo-test-tessella-sync-a3f01bc.log)) |
| Isolated failure of the local network test | DONE, cause in the app | the connection went through the system proxy; 100 runs out of 100 ([lan-100-a3f01bc.txt](bench-results/proofs/sync/lan-100-a3f01bc.txt)) |
| Isolated failure of the Git e2e test | DONE, three causes | see 10.3.1 |
| Network cut during an upload, clocks several hours apart, server restarted during a cycle | DONE | tests `a_connection_cut_in_the_middle_of_an_upload_loses_nothing`, `a_clock_hours_off_still_syncs` (+3 h and −5 h), `a_server_restarted_during_a_cycle_loses_nothing` |

#### 10.3.1 The Git e2e test

1. Dec 18: 99 runs out of 100. The failure came from the test's cleanup (folder deleted
   before the app had finished): **test tool**, fixed.
2. Dec 19, loaded machine: about 1 failure in 6, also on the 0.2.2 .deb. The failure
   report added to the test showed `index.lock: File exists`: the panel was rereading
   the repository state during the sync commit. **Cause in the app**,
   fixed (`a3f01bc`); a unit test fails without the fix.
3. Then, about 1 failure in 25: the test clicked "Commit" while the
   repository was still being created, with the button grayed out, so with no effect. **Test tool**: it now waits
   for the button to be active. Also: a cleanup that failed when a
   WebKit process was still writing into the data folder (test tool).

100 consecutive runs after these fixes, 100 succeeded ([git-e2e-100-after-lock-fix.txt](bench-results/proofs/sync/git-e2e-100-after-lock-fix.txt)), on the build of commit `a3f01bc`.

#### 10.3.2 The full e2e suite

On the build of `a3f01bc`, then on the 0.2.2 .deb for comparison, the full e2e suite
gave 55 out of 58: the three tests that follow the `tessella://` links test failed,
although they pass on their own. The report added to the test showed the focus in an **embedded
PDF**: an earlier test embeds a PDF in the note "Courses", and the
recorder test clicked in the middle of that note, so in the PDF. Keys typed
in an embedded PDF stay in the PDF, so the palette did not open.
Cause in the test: it now gives focus to the note's text; 58 out of 58
([log](docs/audit/final/e2e-build-07aa001-58.log)). **App limitation, not
fixed**: when the focus is in a PDF embedded in a note, Tessella's shortcuts
(palette, switcher…) do not respond until you click in the text.

### 10.4 Performance

Figures and method: BENCHMARK_REPORT.md, section 0, and
[`bench-results/2026-12-19/`](bench-results/2026-12-19/README.md). Each series was
run with a reference version in the same minutes (machine shared and loaded
by the endurance test).

| Point | Status | Raw figures |
|---|---|---|
| Breakdown of the cold start | DONE | 10,000 notes: WebKit 599 ms (`setup` → `page`), Tauri and GTK 130, script loading 134, index 163, interface and note 363 |
| Reduce what depends on Tessella | DONE in part | Vim loaded on demand; index read while WebKit starts: 100,000 notes 3,054 ms against 3,549 (0.2.2); at 10,000, index phase 163 → 33 ms |
| Cold start < 1 s at 10,000 notes | **NOT MET** | 1,584 ms (loaded machine; ref. 0.1.2 1,633); 1,345 ms idle on Dec 17 |
| Graph 32 → 21 fps explained and fixed | **explained, not fixed** | larger drawn surface (1,060 × 866 → 1,288 × 932); fps × Mpx ≈ 26–27 without a GPU; 2 fixes tried and removed ([graph-drop](bench-results/proofs/graph-drop/README.md)) |
| Open note in the accent color, long names cut with a tooltip | DONE | `a5fd2f4`; e2e "graph" |
| 1,000 and 100,000 note measurements on the .deb | DONE (0.2.2) | BENCHMARK_REPORT section 0 |
| `scripts/bench/user-machine.sh` | DONE, dry run on the VM | [dry-run](bench-results/proofs/user-machine/dry-run-vm-1000-notes.json); no network connection, vault in `/tmp` |
| RAM, large easy waste | DONE in part | memory returned to the system after opening: 100,000 notes 1,018 → 772 MiB idle (ref. 0.1.2: 810); the file tree already draws only open folders; the rest (index of the Rust process 376 MiB, file list in the page) would require changing the structure of the index: not done (no rewrite) |

### 10.5 Ubuntu integration

| Point | Status | Proof |
|---|---|---|
| Headless Wayland (mutter and weston, `GDK_BACKEND=wayland`): opening, typing, menus, drag and drop, clipboard, HiDPI 200 %, multiple windows | DONE (0.2.1), 13 out of 13 | [wayland/deb-0.2.1](bench-results/proofs/wayland/deb-0.2.1/result.json), 7 screenshots; accented letters cannot be typed with mutter's virtual keyboard (US keyboard), they are checked through the clipboard: a limit of the test tool |
| Notifications with a real daemon | DONE (0.2.1) | GNOME's `notification-daemon` under mutter: `Notify` call seen on the bus and window shown ([notify/deb-0.2.1](bench-results/proofs/notify/deb-0.2.1/result.json)) |
| Open a `.md` from Files, with Nautilus actually launched | DONE | `ui/e2e/nautilus.sh`: Nautilus opens the note with the default application, Tessella opens on it ([nautilus](bench-results/proofs/nautilus/result.json), 3 screenshots) |

### 10.6 Accessibility

`ui/e2e/a11y.mjs`, 19 screens including those never checked before (settings by category, palette,
database views, history, calendar, Canvas, graph), 4 passes:
[release-2026-12-19](bench-results/proofs/a11y/release-2026-12-19/result.json).

| Point | Status | Detail |
|---|---|---|
| Everything by keyboard, focus always visible, accessible names | DONE | Tab walk through each screen; no element without a name, no invisible focus, no focus loss |
| Contrast in both themes | DONE | axe-core: 0 violations, light and dark |
| "Reduce animation" | DONE | GNOME setting read by WebKit (`prefers-reduced-motion`); nothing moves for more than 10 ms |
| Text at 200 % with no content cut off | DONE | page of at least 360 px; opening the right panel closes the left one when space runs out |

These passes were made on the build binary; they are redone on 0.3.0
installed (10.9).

### 10.7 Design

| Point | Status | Proof |
|---|---|---|
| CodeMirror default colors (brackets, selection, search…) replaced by the palette | DONE | `ui/e2e/colors.mjs`: every color drawn in the editor, two themes, no color written outside a variable |
| Page set apart from the frame in light and in dark (thin border, no gradient) | DONE | `1ad973c`; final screenshots |
| Taller list row with an image | DONE | test `livepreview-images` |
| Pass over every screen (alignment, extensions, no emoji or character used as an icon, no raw control) | DONE | `3a07c52`, `1ad973c` (sliders, swatches, file picker) |

### 10.8 Endurance

**Duration actually reached: 5 h 57 min (356.7 min), not 8 h.** The test machine
restarted on its own around 19:06 UTC and killed the test before the end
([details](bench-results/proofs/endurance/2026-12-19-deb-0.2.2-357min/README.md)).
On the 0.2.2 .deb installed with apt (the saving code did not change in 0.3.0):

- 5 full checkpoints, one per hour, from 60 to 301 min: 0 lines lost, 0 damaged, 0 notes
  differing between the two devices, 0 files left over; 41 SIGKILLs at checkpoint 5.
- After the restart (a sudden stop of everything, at 356.7 min): 8,513 lines, 47 SIGKILLs,
  0 damaged lines; the only 2 missing lines had been typed 266 and 226 ms before
  a SIGKILL (target: loss ≤ 1 s); 77 notes identical on both devices.
- Previous run: 2 h on 0.2.1, stopped by a STOP file, 19 SIGKILLs, 0 loss, worst
  allowed loss 868 ms ([folder](bench-results/proofs/endurance/2026-12-19-deb-0.2.1-120min/)).

What changes between 0.2.2 and 0.3.0 (reading the index at startup, Git lock) has
not been put through the endurance test: 0.3.0 passes the e2e suite, the journeys and the proofs of
10.9.


### 10.9 Proofs redone on 0.3.0 installed with apt

`sudo apt install ./target/deb/tessella_0.3.0_amd64.deb`, then
`scripts/proofs-on-deb.sh 0.3.0` (on Dec 19, 2026 at 19:04 UTC, machine with no other
load; `/usr/bin/tessella` SHA-256 `4c4c8316dd4b1d78…`). Each script finished without
error ([summary](bench-results/proofs/deb-0.3.0.txt)):

| Proof | Result | Folder |
|---|---|---|
| e2e | 58 out of 58 on the first run | [e2e/deb-0.3.0](bench-results/proofs/e2e/deb-0.3.0/run.log) |
| Journeys (including 7: PDF; 8: Obsidian vault, `.obsidian/` never written) | 8 out of 8 | [journeys/deb-0.3.0](bench-results/proofs/journeys/deb-0.3.0/run.log) |
| Daily details (empty note, tabs, embedding, suggestions, excerpt) | 5 out of 5, 5 screenshots | [daily/deb-0.3.0](bench-results/proofs/daily/deb-0.3.0/result.json) |
| "Open another vault" in the real dialog (mutter, gvfs) | succeeded, 3 screenshots | [opendialog/deb-0.3.0](bench-results/proofs/opendialog/deb-0.3.0/result.json) |
| Notifications, real daemon | succeeded | [notify/deb-0.3.0](bench-results/proofs/notify/deb-0.3.0/result.json) |
| `.md` opened from Nautilus | succeeded, 3 screenshots | [nautilus/deb-0.3.0](bench-results/proofs/nautilus/deb-0.3.0/result.json) |
| Wayland (mutter and weston at 200 %) | succeeded, 7 screenshots | [wayland/deb-0.3.0](bench-results/proofs/wayland/deb-0.3.0/result.json) |
| Editor colors, two themes | succeeded | [colors/deb-0.3.0](bench-results/proofs/colors/deb-0.3.0/result.json) |
| Accessibility, 19 screens × 4 passes | succeeded | [a11y/deb-0.3.0](bench-results/proofs/a11y/deb-0.3.0/) |
| Final screenshots, 27 screens × 2 themes | 54 screenshots | [final-shots/deb-0.3.0](bench-results/proofs/final-shots/deb-0.3.0/) |
| Write errors (full disk, read-only, permission, deleted note, full-disk SIGKILL) | 6 out of 6 | [write-errors/deb-0.3.0](bench-results/proofs/write-errors/deb-0.3.0/result.json) |

Not redone on 0.3.0: the endurance test (10.8, on 0.2.2) and the performance measurements
(BENCHMARK_REPORT section 0, on 0.2.2, except startup with the index read ahead,
measured on the 0.3.0 build).

### 10.10 Packages and publishing

`tessella_0.3.0` packages built at commit `a3f01bc` (the code has not changed since,
only the tests and the documentation):

| Package | SHA-256 |
|---|---|
| `tessella_0.3.0_amd64.deb` | `62153c9febdac9f4c9c4a0561be6878b4cb90ad4857a520594f4410726d57078` |
| `tessella_0.3.0_arm64.deb` (cross-compiled) | `6e8d837c39b119549fb88d39c49dd175f31c0b309546c4e087005a32538889b2` |

lintian: no error, no warning, on both
([amd64](docs/audit/final/lintian-0.3.0-amd64.txt), [arm64](docs/audit/final/lintian-0.3.0-arm64.txt)).
Installation, launch on a vault, upgrade and `apt purge` in clean
Ubuntu containers (`packaging/test-deb-container.sh`):

| Package | Ubuntu 24.04.5 | Ubuntu 26.04.1 |
|---|---|---|
| amd64, 0.2.2 → 0.3.0 | succeeded ([log](docs/audit/final/container-24.04-0.3.0.log)) | succeeded ([log](docs/audit/final/container-26.04-0.3.0.log)) |
| arm64 **emulated** (qemu), 0.1.2 → 0.3.0 | succeeded ([log](docs/audit/final/container-24.04-arm64-0.3.0.log)) | succeeded ([log](docs/audit/final/container-26.04-arm64-0.3.0.log)) |
| arm64 on real hardware (GitHub Actions `ubuntu-24.04-arm` runner, Dec 20, 2026, `ubuntu:24.04` and `ubuntu:26.04` images), 0.0.0+ci → 0.3.0 | succeeded | succeeded |

arm64 was tested on real arm64 hardware (GitHub Actions), performance not measured.

APT repository, key and GitHub: everything is prepared, **nothing is published or pushed, no real
key has been created**. `packaging/apt-repo.sh` signs with one or more keys;
`packaging/test-key-rotation.sh` performs the full rotation with two throwaway keys
(old only, both, new only) and succeeds on Ubuntu 24.04 and 26.04 with the 0.3.0 package ([24.04](docs/audit/final/key-rotation-24.04-0.3.0.log), [26.04](docs/audit/final/key-rotation-26.04-0.3.0.log));
`.github/workflows/release.yml` (tag `v*` → amd64 and arm64 packages, container
tests, draft release) passes `actionlint`. The steps left to the
user are in [docs/RELEASE.md](docs/RELEASE.md).
