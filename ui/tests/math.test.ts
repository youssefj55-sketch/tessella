import { describe, expect, it } from "vitest";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { ensureSyntaxTree } from "@codemirror/language";
import { EditorSelection, EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { closeBrackets, CompletionContext } from "@codemirror/autocomplete";
import { tessellaMarkdown } from "../src/editor/syntax";
import { inMath, openDollars, outsideMath, plainBracketsInMath } from "../src/editor/math";

function state(doc: string) {
  const s = EditorState.create({ doc, extensions: [markdown({ base: markdownLanguage, extensions: [tessellaMarkdown] })] });
  ensureSyntaxTree(s, s.doc.length, 5000);
  return s;
}

describe("math", () => {
  it("knows when a position is inside math", () => {
    const doc = "a $x^2$ b $$y$$ `$c$` d";
    const s = state(doc);
    expect(inMath(s, doc.indexOf("x"))).toBe(true);
    expect(inMath(s, doc.indexOf("y"))).toBe(true);
    expect(inMath(s, doc.indexOf("b"))).toBe(false);
    expect(inMath(s, doc.indexOf("c"))).toBe(false);
    expect(inMath(s, doc.indexOf("d"))).toBe(false);
    // Still being typed: no closing "$" yet.
    expect(inMath(state("see $\\frac{a"), 12)).toBe(true);
    expect(inMath(state("costs \\$5 and"), 13)).toBe(false);
  });

  it("counts open delimiters", () => {
    expect(openDollars("$a$ $b")).toBe(3);
    expect(openDollars("$$")).toBe(1);
    expect(openDollars("\\$ `$` $")).toBe(1);
  });

  it("types a bracket as it is inside math, and pairs it outside", () => {
    const parent = document.createElement("div");
    const view = new EditorView({ parent, state: EditorState.create({ doc: "$x $ y ", extensions: [markdown({ base: markdownLanguage, extensions: [tessellaMarkdown] }), plainBracketsInMath, closeBrackets()] }) });
    const type = (pos: number, text: string) => {
      view.dispatch({ selection: EditorSelection.cursor(pos) });
      const handled = view.state.facet(EditorView.inputHandler).some((f) => f(view, pos, pos, text, () => view.state.update({ changes: { from: pos, insert: text } })));
      if (!handled) view.dispatch({ changes: { from: pos, insert: text } });
    };
    type(3, "[");
    expect(view.state.doc.toString()).toBe("$x [$ y ");
    type(view.state.doc.length, "[");
    expect(view.state.doc.toString()).toBe("$x [$ y []");
    view.destroy();
  });

  it("silences suggestions inside math", () => {
    const src = () => ({ from: 0, options: [{ label: "x" }] });
    const doc = "$[[a$ [[b";
    const s = state(doc);
    expect(outsideMath(src)(new CompletionContext(s, 3, false))).toBeNull();
    expect(outsideMath(src)(new CompletionContext(s, doc.length, false))).not.toBeNull();
  });
});
