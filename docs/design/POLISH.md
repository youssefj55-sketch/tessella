# Polish pass: visual review

Each screen is scored out of 10 for alignment (A), rhythm (R), hierarchy (H),
legibility (L) and calm (C), based on the real screenshots from `ui/e2e/polish.mjs`
(two themes, 1280 × 800 and 1920 × 1080) and the measurements from `ui/e2e/measure.mjs`.
Below 9, the defect is named. Scores are not rounded up.

"Before" screenshots: `docs/design/before/`; "after": `docs/design/after/` (100% and 200%). The intermediate screenshots of each pass stay out of the repository (`target/polish-pN`).

## Pass 1 (`before` screenshots + first fixes)

| Screen | A | R | H | L | C | Defects below 9 |
|---|---|---|---|---|---|---|
| Rich note, right panel | 9 | 9 | 9 | 9 | 9 | — (measured: single left edge, 24 px between sections, 12 px between entries) |
| Rich note, rhythm | 9 | 9 | 9 | 9 | 9 | — (vertical rhythm identical to the pixel; the horizontal offset of lists was only seen in pass 4) |
| Empty note | 9 | 9 | 9 | 9 | 9 | — |
| Long titles, nested folders | 9 | 9 | 9 | 9 | 9 | — |
| Left sidebar (header) | 6 | 8 | 8 | 8 | 7 | A: tab icons cut off (124 px box in 102 px); C: groups stuck together |
| Top bar, modes | 8 | 8 | 8 | 9 | 7 | C: Live preview / Source / Reading control too visible at rest |
| Search | 8 | 8 | 7 | 6 | 6 | L: snippets in raw Markdown ("[[…|…]]", "#^"); A: system sort list; C: system ▶ marker |
| Settings | 8 | 9 | 9 | 8 | 7 | L: system dropdown lists and number arrows; C: menu left open in the screenshot |
| Palette | 9 | 9 | 9 | 9 | 9 | — |
| "⋯" menu | 9 | 9 | 9 | 9 | 9 | — |
| Graph | 8 | 8 | 8 | 8 | 7 | A: labels without their nodes when compositing is turned off (`WEBKIT_DISABLE_COMPOSITING_MODE=1`) |
| Canvas | 9 | 9 | 9 | 9 | 8 | C: system zoom list in the bar |
| Base view | 9 | 9 | 9 | 9 | 9 | — |
| History, calendar | 9 | 9 | 9 | 9 | 9 | — |

Fixes: sidebar header (default width 288 px, window controls without margin, 16 px gaps reduced to 8 px and 24 px buttons when the sidebar is narrow); mode control with a nearly invisible background; lists, numbers and collapsible sections redrawn; readable search snippets with highlighting kept; capture script that closes the menus.

## Pass 2

| Screen | A | R | H | L | C | Defects below 9 |
|---|---|---|---|---|---|---|
| Rich note, right panel | 9 | 9 | 9 | 9 | 9 | — |
| Empty note, long titles, nested folders | 9 | 9 | 9 | 9 | 9 | — |
| Left sidebar (header) | 9 | 9 | 9 | 9 | 9 | — (measured at 1280: 124 px box for 124 px, no icon cut off) |
| Top bar, modes | 9 | 9 | 9 | 9 | 9 | — (measured: 4 px within a group, 16 px between groups) |
| Search | 8 | 9 | 9 | 9 | 8 | A: help, "Explain the query" checkbox and counter at 0–2 px from the edge, results at 4 px; C: system clear cross in the field |
| Settings | 9 | 9 | 9 | 9 | 9 | — |
| Palette, menus | 9 | 9 | 9 | 9 | 9 | — |
| Graph | 9 | 9 | 9 | 9 | 9 | — (compositing on) |
| Canvas | 8 | 8 | 9 | 8 | 9 | L: card links in the system blue (color outside the palette); A/R: embedded note offset by a page margin (48 px at the top) |
| Base view | 9 | 9 | 9 | 9 | 9 | — |
| Calendar | 9 | 9 | 9 | 9 | 9 | — |
| History | – | – | – | – | – | Not scored: the screenshot still showed the previous note (the keyboard stayed in the file tree). Script fixed. |

Fixes: common left edge in search (4 px); clear cross drawn by the app; Canvas cards in the app's Markdown (links in the accent color, reading rhythm, no page margin); script that gives the keyboard back to the page before opening a note.

## Pass 3 (100% and 200%, then an axe check of each screen)

| Screen | A | R | H | L | C | Defects below 9 |
|---|---|---|---|---|---|---|
| Rich note, right panel | 9 | 9 | 9 | 9 | 9 | — |
| Empty note, long titles, nested folders | 9 | 9 | 9 | 9 | 9 | — |
| Left sidebar (header) | 9 | 9 | 9 | 9 | 9 | — (end-to-end test: first window dot 1 px from the axis of the folder arrows) |
| Top bar, modes | 9 | 9 | 9 | 9 | 9 | — |
| Search | 9 | 9 | 9 | 9 | 9 | — (measured: help, checkbox and results on the same edge at 4 px) |
| Settings, palette, menus | 9 | 9 | 9 | 9 | 9 | — |
| Graph | 8 | 9 | 9 | 8 | 9 | A/L: the name of one node sits on the dot of another ("2026-12-14" on "Accueil") |
| Canvas | 9 | 9 | 9 | 9 | 9 | — |
| Base view | 9 | 9 | 9 | 9 | 9 | — (full-width table: intended for a data view) |
| History | 9 | 9 | 9 | 9 | 9 | — (captured for the first time) |
| Calendar | 9 | 9 | 9 | 8 | 9 | L: days outside the month at 2.43:1 in light, 3.6:1 in dark (axe, below AA) |
| Reading | 9 | 9 | 9 | 8 | 9 | L: links to a note not yet created at 3.11:1 in light, 3.75:1 in dark (axe) |

axe check (WCAG 2.1 A and AA, 17 screens × 2 themes): in addition to the two contrasts, property checkboxes read as "false" by Orca (ARIA attribute not allowed on an element without a role) and a note's text area without a focusable element flagged on "Quarante liens".

Fixes: a graph name never covers the dot of another node (it moves above, or hides); days outside the month in secondary text without transparency; links to create in the link color, with a dashed underline; property checkboxes named "Checked" / "Not checked"; editing area in the tab order.

## Pass 4 (100%, two themes, two sizes, axe on each screenshot)

axe: no violations on the 68 screenshots.

| Screen | A | R | H | L | C | Defects below 9 |
|---|---|---|---|---|---|---|
| Rich note, live preview ↔ reading | 8 | 9 | 9 | 8 | 9 | A: list text at 467 px in live preview, 478 px in reading (measured), the page jumps when the mode changes; L: "Plan Atlas#Jalons" and "#^decision" raw in reading; "<https://example.org>" raw and grey in live preview |
| Graph | 9 | 9 | 9 | 9 | 9 | — (no more names on another node) |
| Calendar, Reading | 9 | 9 | 9 | 9 | 9 | — |
| Other screens | 9 | 9 | 9 | 9 | 9 | — |

Fixes: in reading, a link to a heading or a block reads "Plan Atlas › Jalons", as in the editor; in live preview, an address between angle brackets becomes a link (angle brackets at the cursor only); reading takes the list geometry measured in the editor font (bullet, indent, numbered indent): list text at 467 px in both modes.

## Pass 5 (100% with axe, then 200%, two themes, two sizes; measurements in the app)

axe: no violations on the 68 screenshots at 100%. Orca (AT-SPI tree, French and English):
main window 56 controls, palette 15, settings 20, none without a name.

| Screen | A | R | H | L | C | Defects below 9 |
|---|---|---|---|---|---|---|
| Rich note, right panel | 9 | 8 | 9 | 9 | 9 | R: mention snippets spaced 28, 28 then 25 px apart (measured: each button took the height of a control, 28 px, and centered its line in it) |
| Rich note, live preview | 9 | 9 | 9 | 8 | 9 | L: block identifier "^decision" shown raw outside the cursor line |
| Outline ("Quarante liens") | – | – | – | – | – | Never captured in passes 1 to 4: the "plan" command opened the note "Plan Atlas". Script fixed, screen scored 9 everywhere |
| Graph at 200% | 9 | 9 | 9 | 9 | 8 | C: orange focus ring on the graph (the screenshot was taken before focus was lost; wait raised to 900 ms at 200%) |
| Other screens | 9 | 9 | 9 | 9 | 9 | — |

Fixes: links panel buttons without a control height (snippets at a regular 21 px,
measured on the screenshot); block identifier hidden outside the cursor
line; a setting's help read as its description by Orca.

Typing and scrolling (check 5): the 10,000-line note typed more slowly
than before the polish pass (first frame 17 ms against 11 ms, median). Cause measured by
bisection: the links panel drew its 9,600 entries, which the browser laid out again
on every keystroke; the editor rhythm also walked the whole note. Fixed:
100 entries at a time with a button for the rest, rhythm computed on the lines on screen.
After the fix, same session: typing 26 ms (median) against 25, first frame 10 against
11, scrolling 17 against 16 ms per frame (bench-results/polish-typing-scroll-10000.json).
The 99th percentile stays higher (68 against 47 ms): the note is saved at least once
per second while typing, and the keystroke that lands on that save waits for it.

Remaining defects (features, noted and not fixed here): task status "[/]" raw in
live preview; an alias ([[Home]]) reads "To create" in the panel and in reading, because the core
does not resolve links by alias yet; embedding a heading shown in live preview as a
"↳" link, in reading as the embedded section; ".base" extension in the palette;
a list line taller when it contains an inline image; graph without its nodes
if WebKit compositing is turned off. Screenshots at 200% in 1920 × 1080: black band at the bottom
right, caused by the sizing of the capture window (GDK_SCALE), not by the app.
