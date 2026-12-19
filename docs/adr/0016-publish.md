# ADR 0016: publishing as a static site

Status: accepted.

## Context

Publishing notes on the web is a paid service at Obsidian, and a recurring
complaint (PAIN_POINTS P10). FEATURES F101 targets a free static-site export,
with resolved links, graph and reader-side search. Constraints specific to Tessella:
no data leaves without intent (a vault often mixes public and private
notes), no network requests, a site that also works when opened from a folder, and the
clean room (ADR 0002): the site's layout and script are designed here.

## Decision

- **Cautious selection by default**: only notes with `publish: true` are
  published; "every note" still excludes `publish: false`; a filter in search
  syntax narrows the selection. The preview of the number of notes comes before any export.
- **The resolver decides what goes out.** Rendering reuses `render::render` (the same
  one as reading mode) with a resolver that refuses unpublished notes, Canvas files and
  `.base` files. A refused link becomes a `<span>` with no address or target name; a
  refused embed is not read. Only attachments that are actually shown are
  copied. Backlinks, the graph and tag pages count only
  published notes. A test checks that a secret from an excluded note appears in no
  file of the site.
- **Queries run at export time**: `tql` blocks are replaced by their result,
  restricted to published notes; the site contains neither a query engine nor an index.
- **Addresses**: a note `a/b.md` becomes `a/b.html`, attachments keep their
  path; reserved names (`index`, `notes`, `graph`, `404`, `_site/`, `tags/`…) and
  case-insensitive collisions get a `-2`, `-3` suffix; a vault folder
  under a reserved folder is moved (`tags-2/`). All URLs are
  relative, so the site works in a subfolder, on a domain or from
  `file://`.
- **Classic scripts, no modules or fetch**: browsers refuse modules
  and fetch over `file://`. The site script (`ui/src/site`, 24 KiB) and the data
  (`nav-data.js`, `search-data.js`, `graph-data.js`, word index) are
  `<script>` files loaded on demand. KaTeX, Mermaid and highlighting (CodeMirror
  grammars, reused from the editor) are loaded only by the pages that need
  them. Pages stay readable without JavaScript.
- **No outside requests**: a Content-Security-Policy in each page
  allows only `'self'`; KaTeX fonts are included (WOFF2 only).
  `_site/LICENSES.txt` contains the license of each included package, collected by the
  build script from the modules actually bundled.
- **Search on large sites**: the search text is limited to 40 MB for the whole
  site. Beyond that, each note keeps its beginning (at least 400 characters; titles and
  headings always complete) and a **word index** covers the rest: one file per
  pair of first characters (`_site/words/<hex>.js`), note numbers as base-36
  differences, loaded only for the words typed. The beginning of a note is searched by
  substring, the rest by word start.
- **Safe output folder**: never in the vault or around it; an existing folder
  is replaced only if it is empty or carries the `.tessella-site` marker. The site is
  written next to it (`.<nom>.tessella-new-<pid>`) and then swapped in by renames: an
  interrupted export leaves the old site intact.
- **Deterministic and parallel**: pages are rendered in parallel (rayon) and written as
  they come, with sorted output; two exports of the same vault are identical byte for byte.
- **Two entry points**: the "Publish as a static site" window (options kept in the
  vault settings, outside the vault, ADR 0008) and `tessella publish` on the command line,
  which writes no cache. "Open the site" goes through a Rust command that opens
  only the `index.html` of a folder carrying the marker.

## Consequences

- Mermaid weighs 5.3 MiB and highlighting 1.5 MiB: each site is at least 7.7 MB, but
  the reader downloads these files only on the pages that contain them. The
  scripts are embedded in the binary at compile time (`build.rs`).
- Site search finds the rest of long notes by word start only, and
  only on sites with more than 40 MB of text (the export report and the window
  say so).
- On 100,000 notes, the folder tree loads 5.3 MB of data after the page is
  displayed (the text is displayed first). Splitting it by folder remains possible.
- No custom theme or managed domain: the site is a folder, and hosting
  is the user's choice (docs/PUBLISH.md).
