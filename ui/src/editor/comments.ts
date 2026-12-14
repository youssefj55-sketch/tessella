// %%comments%% are hidden in live preview, also when they span several lines,
// unless the cursor is inside one. The pairing matches the Rust renderer's
// `blank_comments`: every %% outside code is a marker, taken two by two.

import { syntaxTree } from "@codemirror/language";
import { type EditorState, StateField, type Text } from "@codemirror/state";
import { Decoration, type DecorationSet, EditorView } from "@codemirror/view";

const CODE = new Set(["InlineCode", "FencedCode", "CodeBlock", "InlineMath", "BlockMath", "HTMLBlock", "Frontmatter"]);

function inCode(state: EditorState, pos: number): boolean {
  for (let n: ReturnType<ReturnType<typeof syntaxTree>["resolveInner"]> | null = syntaxTree(state).resolveInner(pos, 1); n; n = n.parent) {
    if (CODE.has(n.name)) return true;
  }
  return false;
}

/** Every comment in the document, as [from, to) ranges including the %% markers. */
export function commentRanges(state: EditorState): { from: number; to: number }[] {
  const doc: Text = state.doc;
  const text = doc.toString();
  const marks: number[] = [];
  for (let i = text.indexOf("%%"); i >= 0; i = text.indexOf("%%", i)) {
    if (inCode(state, i)) {
      i += 1;
      continue;
    }
    marks.push(i);
    i += 2;
  }
  const out: { from: number; to: number }[] = [];
  for (let k = 0; k + 1 < marks.length; k += 2) out.push({ from: marks[k]!, to: marks[k + 1]! + 2 });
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
    if (tr.docChanged || tr.selection || syntaxTree(tr.startState) !== syntaxTree(tr.state)) return build(tr.state);
    return value;
  },
  provide: (f) => EditorView.decorations.from(f),
});
