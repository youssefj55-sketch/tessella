// %%comments%% are hidden in live preview, also when they span several lines,
// unless the cursor is inside one. The pairing matches the Rust renderer's
// `blank_comments`: every %% outside code is a marker, taken two by two.

import { syntaxTree } from "@codemirror/language";
import { type EditorState, StateField, type Text, type Transaction } from "@codemirror/state";
import { Decoration, type DecorationSet, EditorView } from "@codemirror/view";

const CODE = new Set(["InlineCode", "FencedCode", "CodeBlock", "InlineMath", "BlockMath", "HTMLBlock", "Frontmatter"]);

function inCode(state: EditorState, pos: number): boolean {
  for (let n: ReturnType<ReturnType<typeof syntaxTree>["resolveInner"]> | null = syntaxTree(state).resolveInner(pos, 1); n; n = n.parent) {
    if (CODE.has(n.name)) return true;
  }
  return false;
}

/** Positions of every "%%" in the document, overlapping ones included (a marker cannot span lines). */
function scanMarks(doc: Text): number[] {
  const out: number[] = [];
  let pos = 0;
  for (const it = doc.iterLines(); !it.next().done; ) {
    const line = it.value;
    for (let i = line.indexOf("%%"); i >= 0; i = line.indexOf("%%", i + 1)) out.push(pos + i);
    pos += line.length + 1;
  }
  return out;
}

/** "%%" positions per document, carried from one version to the next while typing. */
const marksOf = new WeakMap<Text, number[]>();

function marks(doc: Text): number[] {
  let m = marksOf.get(doc);
  if (!m) marksOf.set(doc, (m = scanMarks(doc)));
  return m;
}

function noPercent(doc: Text, from: number, to: number): boolean {
  const a = doc.lineAt(from);
  const b = doc.lineAt(to);
  return !doc.sliceString(a.from, b.to).includes("%");
}

/** Moves the known "%%" positions through an edit that touched no line holding a "%". */
function carryMarks(tr: Transaction): void {
  const before = marksOf.get(tr.startState.doc);
  if (!before || marksOf.has(tr.state.doc)) return;
  let kept = true;
  let lines = 0;
  tr.changes.iterChangedRanges((fromA, toA, fromB, toB) => {
    lines += tr.state.doc.lineAt(toB).number - tr.state.doc.lineAt(fromB).number + 1;
    if (kept) kept = lines <= 200 && noPercent(tr.startState.doc, fromA, toA) && noPercent(tr.state.doc, fromB, toB);
  });
  if (kept) marksOf.set(tr.state.doc, before.map((p) => tr.changes.mapPos(p, 1)));
}

/** Every comment in the document, as [from, to) ranges including the %% markers. */
export function commentRanges(state: EditorState): { from: number; to: number }[] {
  const found: number[] = [];
  let next = 0;
  for (const p of marks(state.doc)) {
    if (p < next) continue;
    if (inCode(state, p)) {
      next = p + 1;
      continue;
    }
    found.push(p);
    next = p + 2;
  }
  const out: { from: number; to: number }[] = [];
  for (let k = 0; k + 1 < found.length; k += 2) out.push({ from: found[k]!, to: found[k + 1]! + 2 });
  return out;
}

const cache = new WeakMap<Text, { tree: unknown; ranges: { from: number; to: number }[] }>();

function cached(state: EditorState): { from: number; to: number }[] {
  const tree = syntaxTree(state);
  const hit = cache.get(state.doc);
  if (hit && hit.tree === tree) return hit.ranges;
  const ranges = commentRanges(state);
  cache.set(state.doc, { tree, ranges });
  return ranges;
}

const hidden = Decoration.replace({});
const marked = Decoration.mark({ class: "tk-comment" });

function build(state: EditorState): DecorationSet {
  const doc = state.doc;
  const lines = new Set<number>();
  for (const r of state.selection.ranges) {
    for (let l = doc.lineAt(r.from).number; l <= doc.lineAt(r.to).number; l++) lines.add(l);
  }
  const out = [];
  for (const c of cached(state)) {
    let touched = false;
    for (let l = doc.lineAt(c.from).number; l <= doc.lineAt(c.to).number && !touched; l++) touched = lines.has(l);
    out.push((touched ? marked : hidden).range(c.from, c.to));
  }
  return Decoration.set(out, true);
}

/** Hides comments outside the lines that hold the cursor (live preview only). */
export const hiddenComments = StateField.define<DecorationSet>({
  create: build,
  update(value, tr) {
    if (tr.docChanged) carryMarks(tr);
    if (tr.docChanged || tr.selection || syntaxTree(tr.startState) !== syntaxTree(tr.state)) return build(tr.state);
    return value;
  },
  provide: (f) => EditorView.decorations.from(f),
});
