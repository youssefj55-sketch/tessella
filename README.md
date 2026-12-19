<p align="center"><img src="assets/logo.svg" width="96" alt="Tessella logo: three offset hexagonal tiles"></p>

# Tessella

**Your notes, your files, everything included. Free and open source.**

Tessella is a local Markdown note app for Ubuntu, licensed under GPL-3.0. Your notes stay
ordinary `.md` files in a folder you own. Tessella links them (links, backlinks, tags,
properties, graph), searches them and syncs them, with no account, no subscription and no
telemetry. The interface is available in English and French.

![The Tessella editor in the dark theme, with the links panel open on the right](docs/screenshots/editor-dark.png)

## Why Tessella?

| | What you get with Tessella | With Obsidian (as listed on obsidian.md, Dec 19 2026) |
|---|---|---|
| Source code | open source, GPL-3.0 | closed source (proprietary license, [terms of service](https://obsidian.md/terms)) |
| Encrypted sync | free, self-hostable or peer-to-peer on your local network | Obsidian Sync from $4 per month, billed annually ([pricing](https://obsidian.md/pricing)) |
| Publish as a website | free static site export | Obsidian Publish from $8 per month, billed annually ([pricing](https://obsidian.md/pricing)) |
| Ubuntu packages | native `.deb` for amd64 and arm64 | `.deb` for amd64; arm64 via AppImage ([download](https://obsidian.md/download)) |
| Task queries, calendar view, PDF annotation | built in | through community plugins ([core plugins](https://obsidian.md/help/plugins)) |
| Account and telemetry | none | no account required for the app ([pricing](https://obsidian.md/pricing)) |

Tessella opens your Obsidian vaults as they are, without changing a single file, so you can
try it with zero risk.

## What it does

- **Write**: CodeMirror 6 editor in source, live preview or reading mode; callouts, KaTeX
  math, Mermaid diagrams with zoom, tables, tasks, footnotes, highlights, `%%` comments, Vim
  mode, `/` commands. No auto-closing and no suggestions inside `$…$` math.
- **Link**: wikilinks and Markdown links, links to a heading or a block, embeds (including
  heading ranges), aliases, backlinks, unlinked mentions (link them one by one or all at
  once), a panel of unresolved links that creates the missing note in one click. Renaming a
  note, a heading or a block updates every link that points to it.
- **Find**: full-text search with operators (`tag:`, `path:`, `line:`, `[prop:value]`,
  regex…), accent-insensitive, find and replace across the whole vault with a preview, the
  query explained in words, quick switcher, command palette, and an "Exact matching" setting
  for those who prefer to avoid fuzzy matches.
- **Organize**: typed properties (the frontmatter is rewritten only for the key that
  changed), the TQL query language (`TABLE`, `LIST`, `TASK`) in query blocks, table, cards,
  list, kanban and calendar views, reading of `.base` files, daily to yearly periodic notes,
  templates that run no code, Canvas (JSON Canvas 1.0), a list of every property in the
  vault, unused attachments sent to the trash.
- **Read and annotate PDFs**: highlights and comments saved in a companion Markdown note
  (`X.annotations.md`); the PDF itself is never modified.
- **See**: global graph in WebGL2 and local graph, filtered with the same syntax as search,
  navigable with the keyboard.
- **Keep**: atomic writes, version history outside the vault with a comparison between any
  two versions, built-in Git (commit, log, diff, push/pull), three-way merge when a file
  changes outside the app.
- **Sync, for free** (no paid service: you host the server): end-to-end encryption
  (XChaCha20-Poly1305, key derived with Argon2id), self-hostable server (`.deb` package or
  Docker) or direct sync over the local network; no change is lost in a conflict.
- **Publish, for free**: static site export (links, graph and client-side search), from the
  app or with `tessella publish`.
- **Extend safely**: extensions isolated in Web Workers, with no disk or network access
  unless permissions are granted vault by vault; typed TypeScript API.
- **Ubuntu**: follows the light or dark theme requested by GTK, registers as an application
  for `.md` files (opened with `gio open`, the mechanism used by Files), `tessella://`
  links.
- **Accessibility**: everything works from the keyboard, ARIA roles, tested with axe-core
  (WCAG 2.1 A and AA) in the real WebKit; interface in English and French.

![A note in the reading view, in the light theme](docs/screenshots/reading-light.png)

The complete list, feature by feature, is in [FEATURES.md](FEATURES.md); the user
frustrations Tessella answers are in [PAIN_POINTS.md](PAIN_POINTS.md).

## Privacy

Tessella sends nothing. No telemetry, no account, no update check: started on a vault, it
opens no network connection, only local sockets (display, D-Bus), checked with `strace`
([record](docs/audit/final/telemetry-strace.txt)). The only network connections are the
ones you set up: sync, Git, and the domains you allow an extension to reach. Settings and
history live outside the vault (`~/.config/tessella`, `~/.local/share/tessella`).

## Install

Download the `.deb` for your architecture from the
[Releases page](https://github.com/youssefj55-sketch/tessella/releases), then:

```sh
sudo apt install ./tessella_<version>_<arch>.deb
```

The package targets Ubuntu 24.04 and 26.04, on amd64 and arm64. It installs the binary,
the desktop entry, the icons, the manual page (`man tessella`) and the AppStream metadata,
with no maintainer scripts; `sudo apt purge tessella` leaves nothing behind.
Installation, upgrade and removal were tested on clean Ubuntu 24.04 and 26.04, on amd64,
and on arm64 **in emulation only** (qemu): arm64 has not been tested on real arm64
hardware by us (logs and details: [REALITY_CHECK.md, section 10](REALITY_CHECK.md)).
Under Wayland, the app was tested in mutter and weston without a screen, not in a real
GNOME session.

## Build from source

```sh
sudo apt install build-essential pkg-config libwebkit2gtk-4.1-dev libsoup-3.0-dev \
  librsvg2-bin lintian dpkg-dev
cargo install tauri-cli --version '^2'
(cd ui && pnpm install --frozen-lockfile)
packaging/build-deb.sh          # builds the app and the .deb, then runs lintian
```

To run the app without a package: `cd crates/tessella-app && cargo tauri dev`.

## Use

```sh
tessella                        # reopens the last vault
tessella ~/Notes                # opens a folder as a vault
tessella ~/Notes/Idea.md        # opens the note and its vault
tessella publish ~/Notes ~/site --all
tessella sync now ~/Notes
```

Documentation: [templates and periodic notes](docs/TEMPLATES.md),
[TQL queries](docs/TQL.md), [views](docs/VIEWS.md), [graph](docs/GRAPH.md),
[attachments](docs/ATTACHMENTS.md), [sync](docs/SYNC.md),
[publishing](docs/PUBLISH.md), [extensions](docs/PLUGINS.md), [themes](docs/THEMES.md),
[tessella:// links](docs/URI.md).

## Obsidian vaults

- Notes, links, embeds, `^id` blocks, callouts, frontmatter and `.canvas` files are read
  and written in the same open formats.
- Opening, indexing and browsing a vault changes no byte (tested with SHA-256 checksums
  before and after).
- A few settings from `.obsidian/` are read, never written: daily notes folder and format,
  templates folder, attachments folder, new notes folder, link style (ADR 0013). The
  checksums of the files in `.obsidian/` are identical before and after using the vault
  (journey 8). Obsidian themes and plugins do not work in Tessella.

## Performance

The measurements, the machine, the method, the raw results and the targets that were not
met are in [BENCHMARK_REPORT.md](BENCHMARK_REPORT.md) and [`bench-results/`](bench-results/).
No speed or memory comparison with another program has been measured.

## Develop

| Part | Where | Check |
|---|---|---|
| Core (parsing, index, search, TQL, history, Git) | `crates/tessella-core` | `cargo test -p tessella-core` |
| Sync (protocol, client, server) | `crates/tessella-sync` | `cargo test -p tessella-sync` |
| Tauri application | `crates/tessella-app` | `cargo clippy --workspace --all-targets -- -D warnings` |
| Interface (strict TypeScript, CodeMirror 6) | `ui/` | `npx vitest run && npx tsc --noEmit -p . && npx eslint src tests e2e scripts` |
| End-to-end tests (real WebKit) | `ui/e2e` | `dbus-run-session -- xvfb-run -a node ui/e2e/run.mjs` |
| Measurements | `crates/tessella-bench`, `scripts/bench` | see [BENCHMARK_PROTOCOL.md](BENCHMARK_PROTOCOL.md) |

The CI ([`.github/workflows/ci.yml`](.github/workflows/ci.yml)) rejects core and sync line
coverage under 85%, a regression of more than 15% in the core measurements, and any
dependency whose license is not compatible with GPL-3.0.

The architecture is described in [ARCHITECTURE.md](ARCHITECTURE.md), the decisions in
[`docs/adr/`](docs/adr/), the progress milestone by milestone in [PROGRESS.md](PROGRESS.md).

To report a bug or ask for a feature, open an
[issue](https://github.com/youssefj55-sketch/tessella/issues).

## Clean room

Tessella is written from scratch. No code, CSS, icon or text from Obsidian or from any
community plugin was read or copied; only the public documentation, the public forum and
open formats were used (see [CLEANROOM.md](CLEANROOM.md)). Every dependency and its license
is listed in [THIRD_PARTY.md](THIRD_PARTY.md).

## How it was built

Tessella was built by a computer engineering student with Claude Fable 5.2 (about $2,000 in
credits). Because AI-written code needs more proof, not less, every feature is checked
against the installed .deb: 58 end-to-end tests, 8 user journeys, a nearly 6-hour
crash-and-sync endurance run in which nothing was lost except text typed less than one
second before a forced kill, and a public audit of what works and what doesn't
([REALITY_CHECK.md](REALITY_CHECK.md)).

## License

GPL-3.0, see [LICENSE](LICENSE).

---

Not affiliated with Obsidian. Obsidian is a trademark of its owner.
