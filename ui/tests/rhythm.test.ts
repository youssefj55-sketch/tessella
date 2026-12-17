import { describe, expect, it } from "vitest";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { ensureSyntaxTree } from "@codemirror/language";
import { EditorState } from "@codemirror/state";
import { tessellaMarkdown } from "../src/editor/syntax";
import { blocks, gapBetween, rhythmDecorations } from "../src/editor/rhythm";

const state = (doc: string) => {
  const s = EditorState.create({ doc, extensions: [markdown({ base: markdownLanguage, extensions: [tessellaMarkdown] })] });
  ensureSyntaxTree(s, s.doc.length, 5000);
  return s;
};
/** The rhythm classes, as "line: classes". */
const classes = (doc: string, skip: { from: number; to: number } | null = null) => {
  const s = state(doc);
  const out: string[] = [];
  rhythmDecorations(s, skip).between(0, s.doc.length, (from, _to, d) => {
    out.push(`${s.doc.lineAt(from).number}: ${(d.spec as { class: string }).class}`);
  });
  return out;
};

describe("rhythm (DESIGN.md §2)", () => {
  it("asks for the spaces of the rules", () => {
    expect(gapBetween("para", "para")).toBe(16);
    expect(gapBetween("para", "h2")).toBe(40);
    expect(gapBetween("h2", "para")).toBe(12);
    expect(gapBetween("h2", "list")).toBe(12);
    expect(gapBetween("para", "image")).toBe(24);
    expect(gapBetween("image", "para")).toBe(24);
    expect(gapBetween("h1", "h2")).toBe(40);
  });

  it("puts the space on the blank line, once, and keeps extra blank lines small", () => {
    expect(classes("Un.\n\nDeux.\n\n\n## Titre\n\nTrois.\n")).toEqual(["2: cm-gap cm-gap-16", "4: cm-gap cm-gap-40", "5: cm-gap cm-gap-extra", "7: cm-gap cm-gap-12"]);
  });

  it("gives an image its own space", () => {
    expect(classes("Avant.\n\n![[carte.png|240]]\n\nAprès.\n")).toEqual(["2: cm-gap cm-gap-24", "4: cm-gap cm-gap-24"]);
    expect(blocks(state("Voir ![[carte.png]] ici.\n"))[0]!.kind).toBe("para");
  });

  it("pads blocks that touch, without a blank line", () => {
    expect(classes("## Titre\nTexte.\n")).toEqual(["2: cm-touch cm-touch-12"]);
    expect(classes("Texte.\n## Titre\n")).toEqual(["2: cm-touch cm-touch-40"]);
    expect(classes("Texte.\n```\ncode\n```\n")).toEqual(["1: cm-touch-after cm-touch-after-16"]);
  });

  it("spaces the items of a loose list like paragraphs", () => {
    expect(classes("- un\n\n- deux\n")).toEqual(["2: cm-gap cm-gap-16"]);
  });

  it("leaves the properties block alone", () => {
    const doc = "---\na: 1\n---\n\n# Titre\n";
    expect(classes(doc, { from: 0, to: 12 })).toEqual(["4: cm-gap cm-gap-extra"]);
  });

  it("marks the lines on screen exactly as a walk of the whole note would", () => {
    // A long note of every kind of block, with loose lists and runs of blank lines.
    const parts = ["Para one.", "## Heading", "- a\n- b\n\n- c", "![[img.png]]", "Para\nnext line.", "> quote", "```\ncode\n```", "### Small", "1. one\n2. two"];
    let doc = "---\ntitle: x\n---\n";
    for (let i = 0; i < 60; i++) doc += parts[i % parts.length] + "\n".repeat(1 + ((i * 7) % 4));
    const s = state(doc);
    const fm = { from: 0, to: s.doc.line(3).to };
    const lines = (set: ReturnType<typeof rhythmDecorations>, lo: number, hi: number) => {
      const out: string[] = [];
      set.between(0, s.doc.length, (from, _to, d) => {
        const n = s.doc.lineAt(from).number;
        if (n >= lo && n <= hi) out.push(`${n}: ${(d.spec as { class: string }).class}`);
      });
      return out;
    };
    const full = rhythmDecorations(s, fm);
    for (let lo = 1; lo < s.doc.lines; lo += 7) {
      const hi = Math.min(s.doc.lines, lo + 11);
      const range = [{ from: s.doc.line(lo).from, to: s.doc.line(hi).to }];
      expect(lines(rhythmDecorations(s, fm, range), lo, hi)).toEqual(lines(full, lo, hi));
    }
  });
});
