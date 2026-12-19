# ARCHITECTURE.md

## Overview

```
┌─────────────────────────────────── tessella (Tauri 2 binary) ────────────────────────────────────┐
│  ui/ (strict TypeScript, Vite)                                                                   │
│   ├─ CodeMirror 6 editor (source / live preview) + reading view (HTML from the core)             │
│   ├─ panels: files, search, backlinks, outline, tags, properties, calendar, graph                │
│   └─ plugin host: isolated Web Workers + permissions                                             │
│            │  Tauri IPC (typed commands, JSON)                                                   │
│  app/src-tauri (Rust) — thin layer: commands, windows, XDG portal, notifications                 │
│            │                                                                                     │
│  crates/tessella-core (Rust, no graphical dependency)                                            │
│   ├─ parse    : Markdown → Document (headings, blocks, links, embeds, tags, tasks, frontmatter)  │
│   ├─ vault    : traversal, link resolution, atomic writes, rename + links                        │
│   ├─ index    : backlinks, tags, properties, tasks, full-text index, persistent cache            │
│   ├─ query    : search language (Obsidian-style operators)                                       │
│   ├─ tql      : TABLE / LIST / TASK queries on the index (query blocks, ADR 0012)                │
│   ├─ views    : view options (table, cards, kanban, calendar) (ADR 0014)                         │
│   ├─ bases    : reading `.base` files translated into TQL, without rewriting (ADR 0014)          │
│   ├─ periodic : daily/weekly/monthly/quarterly/yearly notes, FR/EN date formats (ADR 0013)       │
│   ├─ template : templates with variables, prompts and cursor, no code executed (ADR 0013)        │
│   ├─ history  : version history (deduplicated zstd blobs)                                        │
│   ├─ watch    : inotify watching, detection of external changes, 3-way merge                     │
│   ├─ git      : the system's `git`, non-interactive; sync with lossless merge (ADR 0011)         │
│   └─ render   : HTML (reading, export, publishing)                                               │
│  crates/tessella-sync   : E2E encrypted protocol, client, server (binary + Docker), LAN P2P      │
│  crates/tessella-export : static site                                                            │
│  crates/tessella-bench  : vault generator, core measurements                                     │
└──────────────────────────────────────────────────────────────────────────────────────────────────┘
```

## Principles

1. **The core depends on nothing graphical**: testable on its own, usable from a CLI, fuzzable.
2. **The disk is the truth**: the index is a rebuildable cache; we never store
   a piece of information that exists only in the index.
3. **Never rewrite what the user has not edited**: opening/indexing = read-only.
   A property change rewrites only the bytes of that key.
4. **Atomic writes** everywhere (`vault::atomic_write`): a temporary file in the same folder,
   `fsync`, `rename`, `fsync` of the parent folder; previous version saved in
   the history before overwriting.
5. **Secure by default**: no network request without an explicit action; isolated plugins;
   no code execution in templates or queries; linear-time regex.

## Core data model

- `NoteId` = normalized relative path (separator `/`), a stable key as long as the file does not move.
- `Document`: `frontmatter` (raw YAML + byte range + parsed values), `headings`
  (level, text, range), `blocks` (range, optional `^id`), `links` (target, subpath
  `#titre`/`#^bloc`, alias, embed?, range), `tags`, `tasks` (status, text, dates, line).
- `Index`: `notes: HashMap<NoteId, NoteMeta>`, `backlinks: HashMap<NoteId, Vec<LinkRef>>`,
  `by_basename` (wikilink resolution to the shortest path), `tags`, `properties`,
  full-text index.

## Full-text index

In-house inverted index: normalized tokens (lowercase, NFD without diacritics) →
sorted list of `(note, positions)`. Substring queries (the behaviour expected
by Obsidian users) are resolved by: trigram index → candidates →
verification on the text. This choice avoids Tantivy (heavier, relevance-oriented);
see docs/adr/0004.

## Concurrency

Parallel initial indexing (`rayon`). The index sits behind a `RwLock`; updates
coming from the watcher are incremental (one note = re-parse of the note + update
of its edges).

## Persistence

Nothing is written in the vault apart from the notes the user modifies (ADR 0008):

- index cache: `$XDG_CACHE_HOME/tessella/vaults/<id>/index.bin` (zstd, blake3 checksum,
  format version; incremental opening by size and modification date);
- version history: `$XDG_DATA_HOME/tessella/vaults/<id>/history/` (zstd objects
  addressed by blake3, append-only `log.jsonl` journal, configurable retention);
- vault-specific settings: `.tessella/` in the vault, created only when the first setting
  is changed (so that they travel with the vault when it is synced).

`<id>` = first 16 hexadecimal characters of the blake3 of the vault's absolute path.
