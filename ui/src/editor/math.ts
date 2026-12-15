// Inside $…$ and $$…$$, Markdown help gets in the way of LaTeX: a typed "["
// must stay a single bracket, and "[[", "#" or "/" must not open link, tag or
// command suggestions (FEATURES F54, PAIN_POINTS P19).

import type { CompletionContext, CompletionResult, CompletionSource } from "@codemirror/autocomplete";
import { syntaxTree } from "@codemirror/language";
import { EditorState, Prec, type Extension } from "@codemirror/state";
import { EditorView } from "@codemirror/view";

const MATH = new Set(["InlineMath", "BlockMath"]);

/** Whether `pos` lies inside math: a parsed math node, or a "$" still open on its line. */
export function inMath(state: EditorState, pos: number): boolean {
  for (let n: ReturnType<ReturnType<typeof syntaxTree>["resolveInner"]> | null = syntaxTree(state).resolveInner(pos, -1); n; n = n.parent) {
    if (MATH.has(n.name)) return n.from < pos && pos < n.to;
    if (n.name === "InlineCode" || n.name === "FencedCode" || n.name === "CodeBlock") return false;
  }
  // While typing, the closing "$" is not there yet, so the parser sees no math.
  const line = state.doc.lineAt(pos);
  return openDollars(line.text.slice(0, pos - line.from)) % 2 === 1;
}

/** Number of math delimiters ("$" or "$$", not escaped, not in code) in `text`. */
export function openDollars(text: string): number {
  let n = 0;
  let code = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === "\\") {
      i++;
      continue;
    }
    if (c === "`") code = !code;
    else if (c === "$" && !code) {
      if (text[i + 1] === "$") i++;
      n++;
    }
  }
  return n;
}

const PAIRS = new Set(["(", "[", "{", "'", '"']);

/** Types brackets and quotes as they are inside math, before closeBrackets can pair them. */
export const plainBracketsInMath: Extension = Prec.highest(
  EditorView.inputHandler.of((view, from, to, text) => {
    if (!PAIRS.has(text) || view.state.readOnly || !inMath(view.state, from)) return false;
    view.dispatch({ changes: { from, to, insert: text }, selection: { anchor: from + 1 }, userEvent: "input.type" });
    return true;
  }),
);

/** A completion source that stays quiet inside math. */
export function outsideMath(src: CompletionSource): CompletionSource {
  return (cx: CompletionContext): CompletionResult | null | Promise<CompletionResult | null> => (inMath(cx.state, cx.pos) ? null : src(cx));
}
