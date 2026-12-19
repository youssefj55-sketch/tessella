# Views: table, cards, kanban, calendar

A view shows the result of a TQL query (see [TQL.md](TQL.md)) in the
most useful form. You write it in a `.tql` file (the **New
view** command) or in a ```` ```tql ```` block of a note. The options are
comments placed before the query: the query stays usable as it is.

```
// view: kanban
// name: Projets
// columns: idée, en cours, fini
TABLE échéance FROM #projet GROUP BY statut
---
// view: cards
// cover: couverture
TABLE couverture, auteur FROM "Lectures"
```

A `.tql` file can contain several views separated by a `---` line;
each one has its own tab. **Edit the query** shows the file's text.

| Option | Values | Effect |
|---|---|---|
| `view` (`vue`) | `table`, `cards`, `list`, `kanban`, `calendar` (also in French) | form of the view |
| `name` (`nom`) | text | tab title |
| `columns` (`colonnes`) | comma-separated values; `-` for "(no value)" | order of the kanban columns, shown even when empty |
| `date` | name of a column | column that places each note in the calendar |
| `cover` (`couverture`) | name of a column | image at the top of each card |

## Table

Columns that show a property as it is (`statut`,
`prop("Mon statut")`) can be edited in place: double-click, Enter or F2, then
Enter to save and Esc to cancel. An emptied cell removes the
property. Only the line of that property changes in the note; the rest of the
file stays identical, byte for byte.

## Kanban

One column per value of the `GROUP BY` property. Dragging a card into
another column, or Alt+← / Alt+→ when the card's title has focus,
changes the note's property. The "(no value)" column removes the property.

## Calendar

Each note is placed on the day of the `date` column, or of the first column
that contains dates. The footer shows how many notes have no date.

## Cards

One card per note with its fields. An image is shown only if it is
in the vault: no image is loaded from the web.

## Obsidian `.base` files

A `.base` file opens read-only, each view in its own tab. Tessella
reads the filters (`and`, `or`, `not`, comparisons, `&&`, `||`, `!`,
`file.hasTag`, `file.inFolder`, `file.hasLink`, `file.hasProperty`,
`.contains`, `.startsWith`, `.endsWith`, `.isEmpty`, `date()`, `today()`,
`now()`, `if()`, durations such as `"1 week"`), the formulas (copied into the
query), `order`, `displayName`, `groupBy`, `sort` and `limit`, for the
`table`, `cards` and `list` views.

What cannot be translated is stated, never silently ignored: an untranslated
column is removed with a warning; an untranslated filter prevents
the view from being displayed, with the reason, rather than showing the wrong notes.
**Save as a Tessella view** writes a `.tql` file next to it; the `.base`
is never modified.
