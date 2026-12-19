# ADR 0020 — Incremental Markdown parsing in notes without blank lines

Status: accepted.

## Context

The M11 measurement (scripts/bench/app.mjs) gave about 45 ms between a keystroke and
the frame that shows it in a 5,000-line note, against a target of 16 ms. When
breaking down the time in WebKit, 21 of the 23 ms of state computation came from Markdown
parsing (CodeMirror's language state field), not from Tessella's extensions.

The parser (@lezer/markdown 1.8.3) reuses the tree located before an edit only
up to the last blank line before it: only a blank line proves that no block
continues. A note written without blank lines (`texte` then `## Titre`, common in
notes) was therefore reparsed from its start on every keystroke. In the application, the
computation hit CodeMirror's 20 ms budget and stopped there, on every keystroke.

## Decision

A patch to the dependency, applied by pnpm (`ui/patches/@lezer__markdown@1.8.3.patch`):
a line that starts, in the first column, with an ATX heading marker (1 to 6 `#`
followed by a space, a tab or a line end) counts as a blank line
for this search. Such a heading ends any block that precedes it (paragraph, list,
quote) and continues none; inside a code or math block, the enclosing block
crosses the limit and is not reused, which stays correct. The marker must be in the
unmodified part.

## Verification

- `ui/tests/mdreuse.test.ts` compares, after each random edit, the
  incremental tree with a full parse: 300 documents × 8 edits in CI, 6,000 × 8
  by hand (`MD_FUZZ_ROUNDS=6000`), with `#` in code, quotes, lists,
  math, Setext headings. The test does fail if reuse is unlimited.
- Outside the application, a keystroke in the middle of a 5,000-line note without a blank line goes
  from 21 ms to 0.4 ms.

## Consequences

On each update of @lezer/markdown, pnpm refuses to install if the patch no longer
applies: it must be carried forward, or removed if upstream fixes the case. Proposing the
patch upstream is a publication: it waits for the project owner's approval.
