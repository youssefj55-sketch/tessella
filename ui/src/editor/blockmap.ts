// Keeps a list of whole-block ranges (callouts, diagrams, query blocks) up to
// date without rescanning a long note on every keystroke. A rescan is only
// needed when a changed line, before or after the change, could open, close
// or extend such a block; otherwise the blocks are moved with the change and
// the source of the blocks it touched is read again.

import type { Text, Transaction } from "@codemirror/state";

/** Lines that can start, end or continue a fenced, quoted or math block, or a
 * table, or that hold a note embed alone (`![[Note]]`). */
const STRUCTURE = /^\s*(?:`{3}|~{3}|>|\$\$|!\[\[)|\|/;

/** Beyond this many changed lines, a rescan is cheaper than checking each. */
const MAX_LINES = 40;

function linesSafe(doc: Text, from: number, to: number, budget: { left: number }): boolean {
  const first = doc.lineAt(from).number;
  const last = doc.lineAt(to).number;
  if (last - first + 1 > budget.left) return false;
  budget.left -= last - first + 1;
  for (let n = first; n <= last; n++) if (STRUCTURE.test(doc.line(n).text)) return false;
  return true;
}

/** True when no line touched by the transaction, old or new, can change the block structure. */
export function structureKept(tr: Transaction): boolean {
  if (!tr.docChanged) return true;
  const budget = { left: MAX_LINES };
  let safe = true;
  tr.changes.iterChangedRanges((fromA, toA, fromB, toB) => {
    if (safe) safe = linesSafe(tr.startState.doc, fromA, toA, budget) && linesSafe(tr.state.doc, fromB, toB, budget);
  });
  return safe;
}

export interface Ranged {
  from: number;
  to: number;
}

/**
 * Moves blocks through a change that kept the structure, giving `reread` the
 * moved range of each block that the change touched so it can read its new
 * source; untouched blocks are kept as they are (moved).
 */
export function mapBlocks<B extends Ranged>(blocks: readonly B[], tr: Transaction, reread: (block: B, from: number, to: number) => B): B[] {
  const touched: [number, number][] = [];
  tr.changes.iterChangedRanges((_fa, _ta, fromB, toB) => touched.push([fromB, toB]));
  return blocks.map((b) => {
    const from = tr.changes.mapPos(b.from, 1);
    const to = tr.changes.mapPos(b.to, -1);
    const hit = touched.some(([f, t]) => f <= to && t >= from);
    if (!hit) return from === b.from && to === b.to ? b : { ...b, from, to };
    return reread(b, from, to);
  });
}
