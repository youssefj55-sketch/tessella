# Themes

A Tessella theme is a **CSS snippet** (Settings › CSS snippets) that only
redefines the variables below. There is no separate format: you copy a
`.css` file into `~/.config/tessella/snippets/`, turn it on for the vault, and
the change shows at once (the folder is watched).

Like any snippet, a theme cannot load anything from the Internet: `@import`
rules and external `url()` references are removed before the snippet is applied, and Tessella says
how many.

Obsidian themes are not compatible: their CSS targets a different page structure
and different variable names.

## Example

```css
/* Sépia doux, en clair seulement */
:root:not([data-theme="dark"]) {
  --bg: #f4ecd8;
  --bg-side: #ebe1c8;
  --bg-raised: #fbf5e6;
  --bg-code: #e6dbc0;
  --border: #d3c6a6;
  --text: #3b3024;
  --text-muted: #75664f;
}

/* Valable dans les deux modes */
:root {
  --font-text: "Noto Serif", serif;
  --radius: 2px;
}
```

Light mode is set on `:root`, dark mode on `:root[data-theme="dark"]`.
The mode follows the Theme setting (same as the system, light, dark).

## Variables

### Base colors

Each mode, light and dark, gives its own value to each color; sizes and
spacing are the same in both, only the colors change.

| Variable | Role |
|---|---|
| `--bg` | page background: the editor and the views, set on the frame |
| `--bg-side` | the frame: panels, row of tabs and window buttons, status bar |
| `--bg-raised` | menus, dialogs, tooltips, notifications |
| `--bg-hover` | hover over a row or a button (transparent color) |
| `--bg-select` | selected row or tab (transparent neutral grey) |
| `--text-select` | selected text in a note |
| `--bg-code` | background of code and code blocks |
| `--sep` | separator, where it is essential |
| `--sep-strong` | sharper line: edge of a panel being dragged, quotes, callouts |
| `--border` | former name of `--sep`, kept for existing themes |
| `--field` | background of fields, buttons and cards |
| `--field-line` | outline of a hovered field, of a tag |
| `--seg-bg` | background of the segmented control (Live preview, Source, Reading) |
| `--pill-bg` | background of property values shown as pills |
| `--seg-active` | chosen segment |
| `--seg-shadow` | shadow of the chosen segment (light mode) |
| `--btn-strong-bg` | background of a dialog's main button |
| `--btn-strong-text` | text of that button |
| `--check` | checkboxes and sliders |
| `--check-border` | outline of an unchecked box, at least 3:1 (#8C8982 light, #6F7177 dark) |
| `--text` | text |
| `--text-muted` | secondary text |
| `--mark` | `==text==` highlighting and search results |
| `--link` | links (the accent by default) |
| `--tag` | `#tag` tags |
| `--danger` | errors, deletions |
| `--on-danger` | text set on `--danger` |
| `--success` | successes |
| `--warning` | warnings |
| `--overlay` | veil behind a dialog |
| `--shadow-pop` | shadow of menus, tooltips and notifications |
| `--shadow-dialog` | shadow of dialogs and of the palette |
| `--shadow-page` | barely visible shadow of the page set on the frame |
| `--wc` | the three window buttons (close, minimize, maximize) |
| `--shadow-card` | shadow of canvas cards and PDF pages |

### Accent

`--accent` is reserved for links, the cursor and keyboard focus. By default it is
fixed: #A84B24 in light, #E08A5B in dark. A CSS snippet can redefine it.

### Code and formats

| Variable | Role |
|---|---|
| `--code-keyword` | keywords in a code block |
| `--code-string` | strings |
| `--code-number` | numbers |
| `--code-def` | definitions |
| `--callout-warning` | warning callouts |
| `--callout-success` | success and tip callouts |
| `--paper` | background of a PDF page and of printing |
| `--pdf-mark` | highlighted passages in a PDF |
| `--print-text` | text when printing |

### Text and shapes

| Variable | Role |
|---|---|
| `--font-ui` | interface font |
| `--font-text` | note font |
| `--font-mono` | code font |
| `--font-size` | size of note text (written by the Text size setting, 17 px by default) |
| `--ui-size`, `--ui-small` | size of interface text (13 px) and of small captions (12 px) |
| `--leading` | line height of notes (1.65) |
| `--list-dot` | width of a list bullet in the note font, measured by the app (0.4 em before measurement) |
| `--list-hang` | indent of a bulleted list: width of "-" followed by a space, measured by the app (0.7 em before measurement) |
| `--list-number-hang` | indent of a numbered list: width of "1.", measured by the app (1.2 em before measurement) |
| `--heading-weight`, `--heading-tracking` | weight (600) and letter spacing (-0.02 em) of headings |
| `--ui-micro`, `--ui-tiny`, `--ui-large` | very small captions (10 and 11 px) and enlarged interface text (15 px) |
| `--title-size` | title of a home page or of a view (28 px) |
| `--panel-title-size`, `--panel-text-size`, `--panel-leading` | right panel: headings (14 px), snippets (13 px) and line height (1.5) |
| `--weight-regular`, `--weight-medium`, `--weight-strong`, `--weight-bold` | weights 400, 500, 600 and 700 |

### Spacing, sizes and radii

Everything is set on a 4 px grid.

| Variable | Role |
|---|---|
| `--space-1`, `--space-2`, `--space-3`, `--space-4`, `--space-5`, `--space-6`, `--space-8` | spacing of 4, 8, 12, 16, 20, 24 and 32 px |
| `--space-0-5`, `--space-1-5`, `--space-2-5`, `--space-3-5` | half steps of the grid: 2, 6, 10 and 14 px |
| `--hairline-thin`, `--hairline`, `--hairline-strong` | thin lines: 0.5, 1 and 1.5 px |
| `--rule`, `--rule-strong` | marked lines (2 and 3 px): quotes, active tab |
| `--focus-offset`, `--focus-offset-far` | gap between an element and its focus outline (2 and 3 px) |
| `--line-pad-left`, `--line-pad-right` | inner margin of an editor line, on which properties, callouts and code blocks align |
| `--tree-indent` | indent of a folder's content in the file list (16 px) |
| `--control-sm`, `--control-lg` | small and large buttons (24 and 32 px) |
| `--icon-xs`, `--icon-sm`, `--icon`, `--icon-lg`, `--icon-glyph`, `--hero-icon` | icons of 12, 14, 16 and 20 px, 16 px glyph, large icon of an empty screen (96 px) |
| `--sidebar-width`, `--sidebar-min`, `--sidebar-min-narrow`, `--sidebar-max-narrow` | width of the side panels and its bounds, in a wide and a narrow window |
| `--tab-min`, `--tab-max` | minimum and maximum width of a tab |
| `--welcome-width`, `--modal-width`, `--modal-wide`, `--palette-width`, `--menu-min`, `--notice-max`, `--tip-max`, `--panel-min`, `--settings-nav` | widths of the welcome screen, dialogs, palette, menus, notifications, tooltips, a panel and the settings list |
| `--prop-key-min`, `--prop-key-col`, `--prop-key-max` | column of property names |
| `--card-min`, `--kanban-column`, `--calendar-cell`, `--floating-panel`, `--view-min` | cards, kanban columns, calendar cells, floating panels and minimum width of views |
| `--canvas-min`, `--canvas-notice` | minimum width of a Canvas card and of its message |
| `--slide-width`, `--slide-text-min`, `--slide-text-max` | width of a slide and bounds of the text size |
| `--bar` | height of the tab row and of panel headers (40 px) |
| `--row` | height of a list or menu row (28 px) |
| `--control` | height of a button or a tab (28 px) |
| `--column` | width of the text column (680 px) |
| `--page-top`, `--page-side` | space above the text (48 px) and on its sides |
| `--rhythm-para`, `--rhythm-after-heading`, `--rhythm-image`, `--rhythm-h3`, `--rhythm-h2`, `--rhythm-extra` | vertical rhythm of notes (DESIGN.md §2): 16 px between paragraphs, 12 px after a heading, 24 px around an image and before a heading 4 to 6, 32 px before a heading 3, 40 px before a heading 1 or 2, 8 px per extra empty line |
| `--page-margin` | margin between the page and the frame (8 px) |
| `--radius` | default rounding |
| `--radius-xs`, `--radius-sm`, `--radius-md`, `--radius-menu`, `--radius-lg` | nested radii: 4, 6, 8, 10 and 12 px (the page and dialogs take the largest) |
| `--radius-xxs`, `--radius-pill` | very small rounding (2 px) and fully rounded pill |
| `--chevron` | size of the small signs drawn by the app: chevron of lists and sections, cross of the search field (10 px) |
| `--glyph-chevron-down`, `--glyph-image`, `--glyph-embed` | icons drawn in CSS (masks): chevron of a collapsible callout, remote image not loaded, embed shown as a link; same paths as the app's icon set |

Window size queries (`@media`, `@container` at 1,100 and 600 px) keep
hard-coded values: CSS does not accept a variable in that place.

### Motion

| Variable | Role |
|---|---|
| `--curve` | curve of all animations, cubic-bezier(0.2, 0, 0, 1) |
| `--dur-hover` | hovers, tooltips (120 ms) |
| `--dur-panel` | panels, menus, palette, dialogs (200 ms) |
| `--ease`, `--ease-panel` | duration and curve together, for a hover and for a panel |
| `--stagger`, `--stagger-start` | delay between elements that appear one after another (40 ms, starting at 60 ms) |
| `--dur-pulse` | beat of a saving indicator (1.2 s) |
| `--dur-none` | near-zero duration used when animations are reduced |

When the system asks to reduce animations, Tessella turns them all off.
| `--focus` | keyboard focus outline (keep it clearly visible: it is used for keyboard navigation and by Orca) |

### Graph

| Variable | Role |
|---|---|
| `--graph-note` | note nodes |
| `--graph-attachment` | attachment nodes |
| `--graph-unresolved` | nodes of unresolved links |
| `--graph-tag` | tag nodes |
| `--graph-line` | links between nodes |

The graph reads these colors again when the theme changes.

### Canvas

`--canvas-color-1` to `--canvas-color-6`: the six preset colors of JSON Canvas
(red, orange, yellow, green, cyan, purple), for cards and arrows.

## Going further

A snippet can also target specific elements (`.note-view`, `.sidebar`…), but
these classes are not a stable interface: they can change from one version to
the next. The variables above, on the other hand, are guaranteed and checked by the tests
(`ui/tests/themes.test.ts`).
