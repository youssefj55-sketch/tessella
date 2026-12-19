# ADR 0008: nothing is written in the vault without a user action

Status: accepted (replaces the mention of `.tessella/history` in ARCHITECTURE.md). The sentence about `.tessella/` is superseded by ADR 0013: a vault's settings are stored outside the vault.

## Context

Vaults are often synced (Git, Syncthing, Nextcloud, Dropbox). A history
or a cache stored in the vault grows, creates sync conflicts and clutters
Git repositories. Opening an existing Obsidian vault must also leave it
strictly identical, byte for byte (ADR 0003).

## Decision

- Index cache in `$XDG_CACHE_HOME`, history in `$XDG_DATA_HOME`, keyed by an
  identifier derived from the vault's path.
- The `.tessella/` folder is created in the vault only when a vault-specific setting
  is changed.
- The only writes to notes are those the user asks for (editing,
  renaming with link updates, property editing), always atomic and
  limited to the bytes concerned; non-UTF-8 files are never rewritten.

## Consequences

- Moving a vault on disk makes the cache start from scratch (fast rebuild)
  and the user gets the history back through "importer l'historique" (import the history).
- The `byte_preservation` integration test checks that opening, indexing, searching, caching
  and planning a rename do not modify any file in the vault.
