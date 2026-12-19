# ADR 0014: views on properties, `.tql` files and reading `.base` files

Status: accepted.

## Context

Database-style views (table, cards, kanban) are among the most
requested features (PAIN_POINTS P04: kanban and editable tables require
plugins that store their data in their own formats). Obsidian introduced
`.base` files, whose syntax is described publicly in its documentation
(obsidian.md/help/bases/syntax). Constraints:

- clean room (ADR 0002): only the public documentation is used to understand
  the `.base` format; no code is consulted;
- byte-for-byte compatibility (ADR 0003): opening a vault must not modify any
  file, `.base` files included;
- a single query engine: TQL (ADR 0012) already exists, tested and measured on
  100,000 notes. A second engine would double the defects and discrepancies.

## Decision

- A view is a TQL query preceded by options in comments (`// vue: kanban`,
  `// colonnes: …`, `// date: …`, `// image: …`). The file stays readable, editable by
  hand and lossless in any editor. The options live in a
  ```` ```tql ```` block of a note or in a `.tql` file, which can contain several views
  separated by a `---` line.
- Editing a cell or moving a kanban card changes the property in the source
  note with the existing property editing (`propedit`), which touches no other
  byte. The data stays in the notes; the view has no state of its own.
- A `.base` file is read by `bases.rs`, which translates its filters, formulas, columns,
  sorts, groupings and limits into TQL. The file is never rewritten. What does not
  translate (an unknown view type, a summary, a function missing from TQL) is
  flagged in the view; an untranslated filter prevents the view from being displayed rather than
  showing a wrong one. The user can save a copy as `.tql`.
- Cover images come only from the vault, never from an Internet address
  (no implicit network request, a privacy differentiator).

## Consequences

- Simple `.base` files display without a plugin; more advanced ones show
  clearly what is missing. The format's coverage rate depends on TQL, which can be
  extended function by function.
- A `.base` modified in Tessella does not exist: the editable version is the `.tql`.
  This is a deliberate choice so as never to risk corrupting a file that Obsidian reads again.
- Random tests check that every error-free translation gives a valid TQL
  query.
