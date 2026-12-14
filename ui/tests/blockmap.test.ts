// The live-preview fields keep their blocks and comments up to date while
// typing instead of rereading the whole note. After any edit, what they hold
// must be what a fresh read of the note gives.

import { describe, expect, it } from "vitest";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { ensureSyntaxTree } from "@codemirror/language";
import { EditorSelection, EditorState } from "@codemirror/state";
import { blockPreview, findPreviewBlocks } from "../src/editor/blockpreview";
import { findQueryBlocks, queryPreview } from "../src/editor/querypreview";
import { commentRanges, hiddenComments } from "../src/editor/comments";
import { tessellaMarkdown } from "../src/editor/syntax";

function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const LINES = [
  "Some text with %%a comment%% inside.",
  "plain words",
  "",
  "## Heading",
  "> [!note] Callout",
  "> inside the callout",
  "> plain quote",
  "```mermaid",
  "graph TD; A-->B",
  "```tql",
  "list from #tag",
  "```dataview",
  "```",
  "~~~",
  "`%%code%%`",
  "%%",
  "multi line comment",
  "%% end",
  "$$",
  "x^2 %% not a comment in math",
];
const PIECES = ["x", "%", "%%", "\n", "> ", "```", "~~~", "`", "$$", "\n\n", " text ", "#"];

const lang = markdown({ base: markdownLanguage, extensions: [tessellaMarkdown] });

function fresh(doc: string, cursor: number): EditorState {
  const s = EditorState.create({ doc, selection: EditorSelection.cursor(cursor), extensions: [lang, hiddenComments, blockPreview, queryPreview] });
  ensureSyntaxTree(s, s.doc.length, 5000);
  return s;
}

describe("incremental live-preview fields", () => {
  it("match a fresh read after any edit (fuzz)", () => {
    const r = rng(1412);
    for (let round = 0; round < 150; round++) {
      const doc = Array.from({ length: 10 + Math.floor(r() * 40) }, () => LINES[Math.floor(r() * LINES.length)]!).join("\n");
      let s = fresh(doc, 0);
      for (let edit = 0; edit < 10; edit++) {
        const from = Math.floor(r() * (s.doc.length + 1));
        const to = Math.min(s.doc.length, from + (r() < 0.6 ? 0 : Math.floor(r() * 20)));
        const insert = r() < 0.2 ? "" : PIECES[Math.floor(r() * PIECES.length)]!;
        s = s.update({ changes: { from, to, insert }, selection: EditorSelection.cursor(from + insert.length) }).state;
        ensureSyntaxTree(s, s.doc.length, 5000);
        const text = s.doc.toString();
        const ctx = { round, edit, text };
        expect({ ...ctx, blocks: s.field(blockPreview).blocks }).toEqual({ ...ctx, blocks: findPreviewBlocks(s.doc) });
        expect({ ...ctx, queries: s.field(queryPreview).blocks }).toEqual({ ...ctx, queries: findQueryBlocks(s.doc) });
        expect({ ...ctx, comments: commentRanges(s) }).toEqual({ ...ctx, comments: commentRanges(fresh(text, 0)) });
      }
    }
  });
});
