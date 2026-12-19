# ADR 0019 — M10 parity features: where data lives, what is allowed

Status: accepted.

## Context

M10 adds what was missing for parity with Obsidian's public features:
replace across the whole vault, CSS snippets, JSON Canvas canvases, slides,
second pane and windows, saved shortcuts and layouts, `tessella://`
links, audio recorder. Each one touches either the disk, or privacy,
or security; this ADR settles those points.

## Decisions

- **Nothing new in the vault** (continuation of ADR 0008). CSS snippets are in
  `$XDG_CONFIG_HOME/tessella/snippets/`, the list of active ones in the vault's settings
  (outside the vault), shortcuts in `settings.json`, layouts in the
  application's local storage, per vault. Only files the user creates
  (notes, `.canvas`, audio recordings) are written in the vault.
- **CSS snippets**: `@import` and `url()` pointing to anything other than `data:` or `#` are
  replaced with `none` on read: a snippet cannot load anything from the network. Size
  limited to 512 KiB. Hot reload by BLAKE3 hash of the folder, checked every
  second.
- **Canvas**: read and written in JSON Canvas 1.0 format; unknown keys and the
  file's formatting (tabs, spaces, compact) are preserved. Renaming or moving
  a note updates only the `"file"` value concerned, byte for byte everywhere else.
  "Web link" cards open no connection: they display the address.
  Known limitation: links from a canvas do not count in backlinks yet.
- **Replace across the whole vault**: always a preview first, then one atomic
  write per note, each note keeping its previous version in the history;
  "Undo" only restores notes that have not been modified since.
- **Windows**: a second window joins the open vault (same process, same
  index); writes are announced to the other windows, which reload.
- **`tessella://` links**: see docs/URI.md. A link can only target a vault already
  opened in Tessella; it can neither open an arbitrary folder nor write without
  confirmation. A single instance: a second launch (file or link) is forwarded to
  the open window over D-Bus (`tauri-plugin-single-instance`); without a session bus,
  Tessella starts normally.
- **Microphone**: the web view refuses any camera, screen or microphone request, except a
  single audio-only request within the 10 seconds following a click on "Enregistrer" (Record), only
  once. The recording (Opus in WebM or Ogg, via GStreamer) is written to the
  attachments folder; nothing leaves the computer.

## Consequences

- Snippets and shortcuts follow the user from one vault to another, not the vault
  from one computer to another; JSON export/import of shortcuts makes up for it.
- The recorder depends on the GStreamer plugins recommended by the package; the
  automated tests use WebKit's test microphone (`TESSELLA_MOCK_MEDIA=1`), not a real
  microphone.
