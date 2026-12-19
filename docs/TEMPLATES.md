# Daily notes, calendar and templates

## Periodic notes

Settings → **Periodic notes**. Each period (day, week, month, quarter,
year) has its own switch, folder, name format and template. The preview under
the format shows the name today's note would have.

| Period | Default format | Example |
|---|---|---|
| Day | `YYYY-MM-DD` | `2026-12-13` |
| Week | `gggg-[W]ww` | `2026-W50` |
| Month | `YYYY-MM` | `2026-12` |
| Quarter | `YYYY-[Q]Q` | `2026-Q4` |
| Year | `YYYY` | `2026` |

A format can contain folders: `YYYY/MM/YYYY-MM-DD` files notes by month.
A file name is recognized as a periodic note only if the format gives back
exactly that name: `2026-12-13 brouillon.md` stays an ordinary note.

Settings are stored outside the vault (`~/.config/tessella/vaults/`), never in
`.obsidian/` or in the notes.

### Commands

| Command | Shortcut |
|---|---|
| Daily note | Alt+D |
| Yesterday's / tomorrow's note | — |
| Previous / next existing periodic note | Alt+Shift+← / Alt+Shift+→ |
| Previous / next period (creates the note) | — |
| Note of the week, month, quarter, year | — |
| Show the calendar | — |

All shortcuts can be changed in the command palette.

### Calendar

The **Calendar** panel in the right sidebar shows the month: one dot per
250 words (three at most), a circle when the note has open tasks. A
click opens or creates the daily note; Ctrl+click opens it in a new tab. The
week number and the month title open the week and month notes if
they are enabled. With the keyboard: arrows (day, week), Page Up/Page Down
(month), Home/End (start and end of week).

## Templates

A template is a note in the templates folder (`Templates` by default). Alt+T inserts it
at the cursor, Alt+N creates a note from a template. A template chosen in the
settings of a period is used every time a note for that period is created.

### Variables

| Variable | Gives |
|---|---|
| `{{title}}` | the name of the note |
| `{{date}}` | the date of the note (the start of its period for a periodic note, otherwise today), in the format from the settings |
| `{{date:dddd D MMMM}}` | the same date in another format |
| `{{date+1d}}`, `{{date-1w:YYYY-MM-DD}}` | a shifted date: `d`/`j` days, `w`/`sem` weeks, `m`/`mo`/`mois` months, `y`/`a`/`an` years |
| `{{time}}`, `{{time:HH[h]mm}}` | the current time |
| `{{now}}` | current date and time (`YYYY-MM-DD HH:mm`) |
| `{{cursor}}` | where to place the cursor after insertion |
| `{{prompt:Sujet}}`, `{{prompt:Lieu\|Bureau}}` | a question asked at insertion, with a default answer |
| `{{choice:Humeur\|bien\|moyen}}` | a list of choices |
| `{{previous}}`, `{{next}}` | a link to the previous or next periodic note |

The same question (same label) is asked only once. An unknown variable stays
as is: no code is executed.

### Properties

If the template starts with a frontmatter, its properties are added to those of the
note. A property the note already has keeps its value.

### Date formats

| Token | Example (fr) | Token | Example (fr) |
|---|---|---|---|
| `YYYY` / `YY` | 2026 / 26 | `dddd` / `ddd` / `dd` | dimanche / dim. / di |
| `MMMM` / `MMM` | décembre / déc. | `d` / `E` | 0 (Sunday) / 7 (ISO) |
| `MM` / `M` / `Mo` | 12 / 12 / 12 (1er in January) | `ww` / `w` / `wo` | week (configured start) |
| `DD` / `D` / `Do` | 13 / 13 / 13 (1er) | `WW` / `W` / `Wo` | ISO week |
| `DDDD` / `DDD` | day of the year | `gggg` / `GGGG` | week year / ISO |
| `Q` / `Qo` | quarter | `HH` `hh` `mm` `ss` `A` `a` | time |
| `X` | Unix timestamp | `[texte]` | literal text |
