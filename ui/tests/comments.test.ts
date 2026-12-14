import { describe, expect, it } from "vitest";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { ensureSyntaxTree } from "@codemirror/language";
import { EditorSelection, EditorState } from "@codemirror/state";
import { commentRanges, hiddenComments } from "../src/editor/comments";
import { tessellaMarkdown } from "../src/editor/syntax";

function state(doc: string, cursor = doc.length) {
  const s = EditorState.create({ doc, selection: EditorSelection.cursor(cursor), extensions: [markdown({ base: markdownLanguage, extensions: [tessellaMarkdown] }), hiddenComments] });
  ensureSyntaxTree(s, s.doc.length, 5000);
  return s;
}

function shown(s: EditorState): { text: string; hidden: boolean }[] {
  const out: { text: string; hidden: boolean }[] = [];
  s.field(hiddenComments).between(0, s.doc.length, (from, to, d) => {
    out.push({ text: s.sliceDoc(from, to), hidden: !d.spec.class });
  });
  return out;
}

describe("comments in live preview", () => {
  it("pairs markers outside code, like the renderer", () => {
    const doc = "a %%one%% b\n`%%code%%`\n```\n%% fenced\n```\n%%\nmulti\nline\n%% end\nonly %% one";
    const s = state(doc, 0);
    expect(commentRanges(s).map((r) => doc.slice(r.from, r.to))).toEqual(["%%one%%", "%%\nmulti\nline\n%%"]);
  });

  it("hides a multi-line comment unless the cursor is on one of its lines", () => {
    const doc = "intro\n%%\nsecret\n%%\noutro";
    expect(shown(state(doc, 0))).toEqual([{ text: "%%\nsecret\n%%", hidden: true }]);
    expect(shown(state(doc, doc.indexOf("secret") + 2))).toEqual([{ text: "%%\nsecret\n%%", hidden: false }]);
  });

  it("updates as the cursor moves and the text changes", () => {
    let s = state("x %%y%% z\nnext", 0);
    expect(shown(s)[0]!.hidden).toBe(false);
    s = s.update({ selection: { anchor: s.doc.length } }).state;
    expect(shown(s)[0]!.hidden).toBe(true);
    s = s.update({ changes: { from: 2, to: 7, insert: "" } }).state;
    expect(shown(s)).toEqual([]);
  });
});
