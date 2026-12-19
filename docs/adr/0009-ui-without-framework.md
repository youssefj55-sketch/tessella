# ADR 0009: interface in TypeScript without a framework

Status: accepted.

## Context

The interface runs in WebKitGTK (Tauri 2). Cold start and idle RAM
are quantified targets (≤ 50% of Obsidian). Most of the screen is the
CodeMirror 6 editor, which manages its own DOM. The rest (file tree, tabs, panels,
dialogs) is small and changes little at a time.

## Decision

- Strict TypeScript (`strict`, `noUncheckedIndexedAccess`), no UI framework:
  an `h()` helper creates the elements, each component owns its root element and
  updates it itself.
- Panels that wait on the core number their refreshes: only the most
  recent one draws (a unit test and an end-to-end test check this).
- KaTeX, mermaid and the syntax-highlighting grammars are loaded on demand.
- Accessibility built into the components: ARIA roles (tree, tablist, listbox, menu,
  dialog), focus trapped in dialogs, an `aria-live` region for
  notifications, every control has a name (checked by an end-to-end test).

## Consequences

- Smaller JavaScript bundle and no extra rendering layer at startup.
- More hand-written interface code; offset by unit tests (jsdom) and
  end-to-end tests on the real binary.
