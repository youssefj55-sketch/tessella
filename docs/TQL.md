# TQL: querying your notes

TQL (Tessella Query Language) shows, inside a note, a table, a list or a task
list computed from the whole vault. You write it in a code block:

````markdown
```tql
TABLE statut, échéance AS "Pour le", échéance - today() AS "Reste"
FROM #projet AND "Travail"
WHERE statut != "fini"
SORT échéance ASC
```
````

The result updates when a note in the vault changes. In live preview,
placing the cursor in the block (or clicking `</>`) shows the query; in
reading mode, only the result is shown.

A ```` ```query ```` block contains a search (same syntax as the Search
panel) and shows the notes and lines found. The ```` ```dataview ```` blocks
of an existing vault are read as TQL: the basic form
(`TABLE`/`LIST`/`TASK`, `FROM`, `WHERE`, `SORT`, `GROUP BY`, `LIMIT`) is the
same. JavaScript (`dataviewjs` blocks) is never executed.

Execution happens in the Rust core, from the index: no note is read from disk
again, and a query can neither write nor launch a program.

## Shape of a query

```
TABLE [WITHOUT ID] expr [AS "nom"], …   |   LIST [expr]   |   TASK
[FROM source]
[WHERE condition]          (peut être répété)
[SORT expr [ASC|DESC], …]
[GROUP BY expr]
[LIMIT n]
```

(In the block above, "peut être répété" means "can be repeated".)

Clauses can come in any order. Keywords are not case-sensitive. `//` starts a
comment that runs to the end of the line.

- `TABLE`: one row per note, one column per expression. The first column is
  the note, except with `WITHOUT ID`.
- `LIST`: one note per line, followed by the value of the expression if there
  is one.
- `TASK`: one row per task (`- [ ]`). Checking a box in the result changes
  the line in the original note, even if it is not open; if the line has
  changed in the meantime, nothing is changed. A task that carries a date
  (`📅`, `⏳`, `🛫`, `due::`…) gets `✅ AAAA-MM-JJ` when it is checked, and
  loses it when it is unchecked.

## Sources (`FROM`)

| Source | Notes selected |
|---|---|
| `#projet` | notes with the tag (sub-tags `#projet/…` included) |
| `"Travail"` | notes in the folder (subfolders included) or the note `Travail.md` |
| `[[Note]]` | notes that link to Note |
| `outgoing([[Note]])` | notes that Note links to |
| `search("…")` | notes found by a search |

Sources combine with `AND`, `OR`, `NOT` (or `-`, `!`) and parentheses:
`FROM #projet AND -"Archives"`.

## Values

- Text: `"…"` or `'…'`. Number: `12`, `3.5`. Boolean: `true`/`false`
  (`vrai`/`faux`). No value: `null`.
- Date: `2026-12-31`, `2026-12-31T08:30`. Duration: `7d`, `2w`, `3h`, `30min`,
  `1mo`, `1y` (also `j`, `jours`, `semaines`, `mois`, `ans`).
- Link: `[[Note]]`.
- Property: its name (`statut`), `prop("nom avec espaces")` for any name,
  `auteur.nom` inside a compound property. A text property written as a date
  is a date.
- Note containing the query: `this.statut`, `this.file.name`.

### File fields

`file.name`, `file.path`, `file.folder`, `file.ext`, `file.link`, `file.size`,
`file.mtime` (modification date and time), `file.mday` (modification day),
`file.tags`, `file.aliases`, `file.headings`, `file.words`,
`file.lines`, `file.outlinks`, `file.inlinks` (number of notes that lead to
it), `file.tasks`, `file.day` (date taken from a name such as `2026-12-13`).

### Task fields (`TASK` queries)

`text`, `status`, `completed` (`[x]`), `checked` (any non-empty box), `due`,
`scheduled`, `start`, `done`, `priority` (0 to 5, from `⏬` to `🔺`),
`recurrence`, `line` (starting at 1), `tags`. You can also write `task.due`.

## Operators

`+ - * /`, `= != < <= > >=`, `contains` (and `not contains`), `AND`, `OR`,
`NOT`/`!`, parentheses.

- Text comparison ignores case; numbers inside text are compared by value
  ("note 2" before "note 10").
- A missing value is neither smaller nor larger than anything:
  `WHERE échéance < today()` does not select notes without a due date.
- Date ± duration gives a date, date − date gives a duration.
- `liste contains x`: an element equals x (`file.tags contains #projet` counts
  sub-tags). `texte contains x`: x appears in the text.

## Functions

| Function | Result |
|---|---|
| `today()`, `now()` | today's date, date and time (computer's time zone) |
| `date(x)` | date from a text, a daily note link, or `today`, `tomorrow`, `yesterday` (`demain`, `hier`) |
| `dur("1 week")` | duration from a text |
| `year(d)`, `month(d)`, `day(d)` | parts of a date |
| `number(x)`, `string(x)` | conversions |
| `lower`, `upper`, `length`, `replace(t, a, b)` | texts and lists |
| `contains(a, b)`, `startswith`, `endswith`, `regextest(motif, texte)` | tests |
| `default(x, sinon)`, `choice(cond, si, sinon)` | fallback values |
| `round(n, chiffres)`, `min(…)`, `max(…)`, `sum(…)` | calculations (on values or a list) |
| `join(liste, séparateur)`, `list(…)`, `link(chemin, texte)` | lists and links |

## Results

Sorting puts missing values last, in both directions. With `GROUP BY`, groups
are sorted by key, with the group without a value last. Beyond 5,000 results,
the display stops and shows the total.

A syntax error is shown in place of the result, with the position of the
problem.
