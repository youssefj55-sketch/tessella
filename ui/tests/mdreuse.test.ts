// The Markdown parser is patched (patches/@lezer__markdown@1.8.3.patch) so
// that an edit can reuse the tree up to the last heading before it, as it
// already did up to the last blank line. Without that, a note written without
// blank lines was reparsed from its start on every keystroke. These tests
// check that the incremental tree is always the tree of a fresh parse.

import { describe, expect, it } from "vitest";
import { markdownLanguage } from "@codemirror/lang-markdown";
import { TreeFragment, type Tree } from "@lezer/common";
import type { MarkdownParser } from "@lezer/markdown";
import { tessellaMarkdown } from "../src/editor/syntax";

const parser = (markdownLanguage.parser as MarkdownParser).configure(tessellaMarkdown);

/** A tree as text, with each node's range, so two trees compare exactly. */
function dump(tree: Tree): string {
  const out: string[] = [];
  tree.iterate({
    enter(n) {
      out.push(`${n.name}@${n.from}-${n.to}`);
    },
  });
  return out.join(" ");
}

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

// Lines that start, end or continue blocks, chosen to meet the new boundary
// (`#` in the first column) in every context where it is not a heading.
const LINES = [
  "Plain text with *emphasis* and a [[Wiki link]].",
  "more text",
  "",
  "",
  "# Title",
  "## Section",
  "###### Six",
  "####### seven is not a heading",
  "#hashtag at the start",
  "#",
  "  ## indented heading",
  "    # indented code",
  "> quote line",
  "> # heading in a quote",
  "> [!note] Callout",
  "- list item",
  "  continued item",
  "1. ordered",
  "```",
  "```python",
  "# comment inside code",
  "~~~",
  "$$",
  "x^2",
  "===",
  "---",
  "| a | b |",
  "|---|---|",
  "<div>",
  "</div>",
  "%%",
  "[ref]: https://example.org",
  "Footnote[^1]",
  "[^1]: The note.",
];

const PIECES = ["x", "#", "# ", "\n", "\n\n", "\n# ", "```", "> ", "- ", "==", "$$", " ", "%%", "\n```\n"];

function randomDoc(r: () => number, lines: number): string {
  return Array.from({ length: lines }, () => LINES[Math.floor(r() * LINES.length)]!).join("\n") + "\n";
}

describe("incremental Markdown parsing", () => {
  it("gives the tree of a fresh parse after any edit (fuzz)", () => {
    const r = rng(20261214);
    // MD_FUZZ_ROUNDS=6000 runs a longer search by hand.
    const env = (globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env;
    const rounds = Number(env?.MD_FUZZ_ROUNDS ?? 300);
    for (let round = 0; round < rounds; round++) {
      let doc = randomDoc(r, 20 + Math.floor(r() * 80));
      let tree = parser.parse(doc);
      let fragments = TreeFragment.addTree(tree);
      for (let edit = 0; edit < 8; edit++) {
        const from = Math.floor(r() * (doc.length + 1));
        const to = Math.min(doc.length, from + (r() < 0.6 ? 0 : Math.floor(r() * 30)));
        const insert = r() < 0.2 ? "" : PIECES[Math.floor(r() * PIECES.length)]!;
        doc = doc.slice(0, from) + insert + doc.slice(to);
        fragments = TreeFragment.applyChanges(fragments, [{ fromA: from, toA: to, fromB: from, toB: from + insert.length }]);
        tree = parser.parse(doc, fragments);
        fragments = TreeFragment.addTree(tree, fragments);
        const fresh = parser.parse(doc);
        if (dump(tree) !== dump(fresh)) {
          // Show the smallest useful context on failure.
          expect({ round, edit, doc, tree: dump(tree) }).toEqual({ round, edit, doc, tree: dump(fresh) });
        }
      }
    }
  });

  it("reuses the tree before an edit in a note without blank lines", () => {
    const doc = Array.from({ length: 5000 }, (_, i) => (i % 25 === 0 ? `## Section ${i / 25}` : `Line ${i}: the quick brown fox.`)).join("\n") + "\n";
    const tree = parser.parse(doc);
    const at = doc.indexOf("Line 4001:");
    expect(at).toBeGreaterThan(0);
    const next = doc.slice(0, at) + "x" + doc.slice(at);
    const fragments = TreeFragment.applyChanges(TreeFragment.addTree(tree), [{ fromA: at, toA: at, fromB: at, toB: at + 1 }]);
    // The reused part of the old tree is shared, so its nodes are the same
    // objects: the first section of the new tree is the old one.
    const again = parser.parse(next, fragments);
    expect(dump(again)).toBe(dump(parser.parse(next)));
    const firstOld = tree.topNode.firstChild!;
    const firstNew = again.topNode.firstChild!;
    expect(firstNew.tree ?? null).not.toBeNull();
    expect(firstNew.tree).toBe(firstOld.tree);
  });
});
