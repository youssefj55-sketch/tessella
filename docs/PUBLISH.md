# Publishing as a static site

Tessella turns notes into a website: ordinary HTML files, to open directly from a
folder or to upload to any static file host. No account, no server to run, no
outside requests.

- **In the application**: the "Publish as a static site…" command (Ctrl+P then
  "publish").
- **On the command line**: `tessella publish [OPTION]... VAULT DOSSIER`, without opening
  a window (scripts, continuous integration).

## Which notes are published

By default, **only the notes that ask for it** are published: those with the
property `publish: true` (or `yes`, `oui`).

```yaml
---
publish: true
---
```

- "Every note" (`--all`) publishes everything, except notes with `publish: false`.
- A **filter** in search syntax narrows the selection further, for example
  `path:Blog`, `tag:#public` or `-tag:#brouillon`.
- Before any export, the window shows how many notes will be published and how many are
  left out.

What is not published leaves no trace in the site:

- a link to an unpublished note becomes plain text, with no address or file
  name; an unpublished embedded note (`![[…]]`) is not shown;
- backlinks come only from published notes;
- only attachments shown by a published page are copied;
- Canvas and `.base` files are never copied;
- query blocks (`tql`) are run at export time and show only published
  notes.

## What the site contains

- One page per note: properties, tags, table of contents, backlinks, local
  graph, collapsible callouts, formulas, Mermaid diagrams, code highlighting,
  checkboxes (read-only).
- A home page (the chosen note, otherwise the list of notes), the list of all
  notes, one page per tag (nested tags included), the global graph and
  a 404 page.
- A folder tree, a **search** (`/` key or Ctrl+K) that ignores accents and
  capitalization, a keyboard-navigable graph.
- `sitemap.xml` if the public address is given.
- Pages readable without JavaScript; the script only adds search, the graph,
  the tree and the formula and diagram libraries, loaded only on the
  pages that need them.
- Light or dark theme following the reader's system, layout for mobile and for
  print.
- `_site/LICENSES.txt`: licenses of the libraries included in the site.

Very large sites (more than 40 MB of text) keep the beginning of each note for
search, and a word index split into small files, loaded on demand,
covers the rest: beyond the beginning of a note, a word is found by its start
("éléph" finds "éléphant"), not by a piece from the middle.

## The site folder

The chosen folder must be **outside the vault**, and must either not exist, be empty, or
have been created by a previous export (it then contains the `.tessella-site` file).
It is then replaced entirely: the new site is written next to it and then swapped into
place in one go, so that an interrupted export leaves the old site intact. A folder that
contains anything else is refused.

The same vault exported twice gives byte-for-byte identical files.

## Command-line options

| Option | Effect |
|---|---|
| `--all` | all notes, except `publish: false` |
| `--filter REQUÊTE` | only the notes that match |
| `--title TEXTE` | site name (by default, the name of the vault folder) |
| `--home NOTE` | note shown as the home page |
| `--lang fr\|en` | language of the site's text (default: en) |
| `--base-url URL` | public address, for `sitemap.xml` |
| `--utc-offset MINUTES` | time zone of `today()` in queries |
| `--no-search`, `--no-graph`, `--no-backlinks`, `--no-properties` | remove an element |

Exit codes: 0 on success, 1 if the export fails, 2 for an unknown option.

## Hosting the site

The folder is uploaded as is. A few examples:

- **On your computer**: open `index.html` in a browser.
- **GitHub Pages, Codeberg Pages, GitLab Pages**: publish the folder as a site; the
  `.nojekyll` file is already there.
- **A web server** (nginx, Apache, Caddy): copy the folder into the site root,
  for example with `rsync -a --delete site/ serveur:/var/www/notes/`.

For an automatic export, for example in a scheduled task:

```sh
tessella publish --title "Mes notes" --home Accueil --lang fr \
  --base-url https://exemple.org/notes/ ~/Notes ~/site
```

The site declares a security policy (Content-Security-Policy) that allows only
its own files: it loads no fonts, scripts or analytics from anywhere else.
