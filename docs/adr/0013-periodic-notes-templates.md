# ADR 0013: periodic notes and templates, settings outside the vault

Status: accepted. Replaces, in ADR 0008, the sentence about creating `.tessella/`.

## Context

Daily notes and templates are among the most used features. Each period needs
a folder, a date format and a template, and templates need variables. Three
constraints:

- the clean-room rule (ADR 0002): the settings files in `.obsidian/` are not
  publicly documented; reading their keys would mean guessing them or studying
  Obsidian's code;
- nothing is written to the vault without a user action (ADR 0008), and an
  opened vault must stay identical byte for byte (ADR 0003);
- a template must never execute code (scripted template extensions are a
  source of security complaints, PAIN_POINTS).

## Decision

- Vault-specific settings (periodic notes, templates) are stored in
  `$XDG_CONFIG_HOME/tessella/vaults/<id>.json`, where `<id>` is derived from the vault path, as
  for the cache and the history. The vault is never modified by a setting.
- `.obsidian/` identifies the root of a vault. Since the revision of December 18, 2026
  (see below), a few settings are read from it in read-only mode; no file is ever
  created, modified or deleted there. When no setting is read, the default format
  (`YYYY-MM-DD`) is the one most vaults already use.
- The core has its own date format engine (`periodic.rs`): common tokens
  publicly documented by date libraries, FR/EN names, ISO weeks or weeks
  starting on Sunday. Reading a file name is strict: a file is a periodic note
  only if the format gives back exactly its name.
- Templates (`template.rs`) are text with fixed variables: title, dates with
  offset and format, time, cursor, prompts, choices, links to neighboring notes. An
  unknown variable is left as is. No code is evaluated.
- Inserting a template merges its properties into the note's frontmatter without
  overwriting existing keys, then places the body at the cursor.

## Consequences

- Moving a vault loses its periodic settings (like the cache); they fit in a
  few lines and take a minute to set up again.
- Two synced devices each keep their own settings: this is intended, daily note
  folders sometimes differ from one device to another. Sync (M8) could carry
  these settings if the user asks for it.
- An Obsidian template that uses only `{{title}}`, `{{date}}`, `{{time}}` (with or without
  a format) works as is; a scripted template does not run, and its tags stay
  visible.

## Revision of December 18, 2026: Obsidian settings read in read-only mode

Request: an Obsidian vault must work without manual setup. Tessella therefore
reads, on every opening, the settings that decide where files go
(`tessella-core/src/obsidian.rs`):

| File in `.obsidian/` | Key | Use in Tessella |
|---|---|---|
| `app.json` | `attachmentFolderPath` | attachments folder (`/` root, `./` the note's folder, `./nom` a folder next to the note, otherwise a vault folder) |
| `app.json` | `useMarkdownLinks` | link format for attachments (`[texte](chemin)` if true) |
| `app.json` | `newFileLocation` = `folder` + `newFileFolderPath` | folder for new notes |
| `daily-notes.json` | `folder`, `format`, `template` | folder, date format and template of the daily note |
| `daily-notes.json` | `autorun` | open the daily note at startup |
| `templates.json` | `folder` | templates folder |

Sources, all public, none of them code from Obsidian or from a plugin:
- official help: obsidian.md/help/attachments (the four choices for the
  attachments folder), obsidian.md/help/plugins/daily-notes (date format, location,
  template);
- forum: forum.obsidian.md/t/daily-notes-format-not-saving/81308 (the daily note
  settings are in `.obsidian/daily-notes.json`),
  forum.obsidian.md/t/template-folder-getting-removed/76344 (the templates folder is
  in `.obsidian/templates.json`);
- vault files published by their owners: a `daily-notes.json` on GitHub
  (keys `folder`, `format`, `template`, `autorun`), `app.json` files shown on
  discourse.gohugo.io (`attachmentFolderPath`, `newFileLocation: "folder"`,
  `newFileFolderPath`, `newLinkFormat`, `useMarkdownLinks`), site.aaronhsyong.com and
  wikidocs.net;
- documentation of a third-party tool that reads these files without writing them
  (voicebraindump.com/learn/export-to-obsidian): meaning of `/`, `.` and `./…` in
  `attachmentFolderPath`, key `folder` of `templates.json`.

What is not read, for lack of a reliable public source: the other values of
`newFileLocation` (Tessella then keeps its own behavior: the new note goes next
to the open note) and `newLinkFormat` (Tessella already writes the shortest link
when it is unambiguous).

Rules:
- read-only: `std::fs::read` on three named files; a file that is missing, empty,
  unreadable or of an unexpected type gives nothing, and Tessella keeps its setting;
- priority: a setting the user changed in Tessella stays theirs; a setting still
  equal to the last value taken from `.obsidian/` follows the vault when the
  vault changes (`VaultSettings::follow_obsidian`); on first opening, Obsidian's
  settings take precedence over hints drawn from the shape of the vault (`guess.rs`);
- proof that `.obsidian/` is never modified: tests in `obsidian.rs` and an e2e
  journey that compares the SHA-256 checksum of every file in `.obsidian/` before and
  after a full session.
