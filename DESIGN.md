# Interface finish rules

Tessella's look is settled: a familiar three-column structure, Inter, a fixed accent
(#E08A5B in dark, #A84B24 in light), its current character. This document sets the level
of finish. **Every screen, present or future, follows these rules and passes the visual
check below before it is declared finished.** The values live in the variables of
`ui/src/styles.css` (documented in `docs/THEMES.md`); no design value is hard-coded in a
component.

Not allowed: a new identity, a new pattern, gradients, ornaments, extra colors,
hard-coded values, copying Obsidian's icons, CSS or text. The finish changes no feature
and no shortcut, and never dresses up a screen that does not work.

## 1. Right panel

- No raw syntax: no "!", no "#^", no "[[ ]]", no `.md` extension.
- Outgoing links: a single entry per linked file. Title in 14 px, primary text;
  folder in 12 px, secondary text, on the line below.
- Targeted headings and blocks: indented sub-rows under their note ("Jalons"
  (Milestones)).
- Images and PDFs: type icon and file name. Missing notes: secondary text and
  the label "To create".
- Linked mentions: title, then an excerpt of 2 lines at most, with the cited name in
  weight 600. An excerpt that contains only the link is hidden.
- Same left edge for headings, sections and empty-state messages. 24 px between
  sections, 12 px between entries. The hover background covers the whole entry.
- Long lists: 100 entries drawn at a time, then a quiet "Show 100 more (N left)" line
  on the same edge. The section counter stays the total.
  A list of thousands of entries slows down typing: it is never drawn in full.

## 2. Editor rhythm

- Images: 24 px above and below.
- Level 2 heading: 40 px before, 12 px after. Paragraphs: 16 px between them. Same
  rhythm for lists, tables, callouts and code blocks.
- In live preview, an empty line in the file does not double these spaces and does not
  get in the way of the cursor. The file's text is never changed to get this rendering.
- A date or a short name is not split in the middle of a link if it fits on the next
  line.
- Live preview and Reading have the same rhythm: no jump when switching from one to the
  other.

## 3. Dark mode

- Three levels: frame #131416, editor #1E1F22, floating surfaces #2A2B30.
- Page edge: white at 5%. Floating surfaces: soft shadow and white edge at 8%.
- Primary text #E1E2E4, secondary text #A8AAAF.

## 4. Top bar

- Clear groups: 4 px between the icons of a group, 16 px between groups.
- Idle icons in secondary text, active icon in primary text; name and
  shortcut in a tooltip.
- Live preview / Source / Reading kept quiet: an almost invisible background, only the
  active mode stands out. Narrow window: a single button with a menu.
- Tabs always keep priority over the available space.

## 5. Sidebar

- A folder's counter counts all visible files in the folder and its
  subfolders; it is hidden when it is 0.
- When a badge shows the type, the extension is hidden ("Suivi" + BASE).
- Long titles: "…" at the end, full title in a tooltip.

## 6. Details

- Checkboxes: outline at 3:1 at least (#6F7177 in dark, #8C8982 in light).
- Tabular figures in dates, counters and properties.
- Optically aligned icons, consistent nested radii (inner radius = outer
  radius − padding), thin and quiet scrollbars.
- Hover in 120 ms, panels and menus in 200 ms, never delaying an action.
  "Réduire les animations" (reduce animations) is respected.

## 7. Same level everywhere

Search, palette, menus, settings, graph, Canvas, database views, history,
calendar, notifications, empty states and errors use the same components,
variables and spacing as the main screen. No raw system control (checkbox,
drop-down list, slider, default scrollbar) appears.

## Visual check

A screen is finished when it passes this check:

1. Screenshots in both themes, at 1280 × 800 and 1920 × 1080, at 100% and 200%
   (`ui/e2e/polish.mjs`, `SHOT_SCALE=1|2`).
2. Cases tested: rich note, empty note, note with 40 links, very long titles, nested
   folders, panels open and closed (`scripts/rich-vault.mjs`).
3. Alignments and spacing measured in the app (`ui/e2e/measure.mjs`), not estimated.
4. Score out of 10 for alignment, rhythm, hierarchy, readability and calm. Below 9, the
   exact defect is named, fixed, and the screen captured again. At least four passes,
   without inflating the scores. Scores and defects are kept in `docs/design/POLISH.md`.
5. WCAG AA contrast, keyboard navigation, Orca, French and English, no slowdown
   while typing and scrolling.
6. The whole test suite passes: no regression.
