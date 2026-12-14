import { describe, expect, it } from "vitest";
import { footnotes } from "../src/ui/footnotes";

describe("footnotes", () => {
  it("lists definitions with their references and skips code", () => {
    const text = [
      "Intro[^a] and again[^a], then[^b].",
      "```",
      "[^c] in code",
      "```",
      "Inline `[^d]` code.",
      "Missing one[^e].",
      "",
      "[^b]: Second note[^a].",
      "[^a]: First note.",
      "[^z]: Never used.",
    ].join("\n");
    expect(footnotes(text)).toEqual([
      { label: "a", line: 8, text: "First note.", refs: [0, 0, 7] },
      { label: "b", line: 7, text: "Second note[^a].", refs: [0] },
      { label: "e", line: -1, text: "", refs: [5] },
      { label: "z", line: 9, text: "Never used.", refs: [] },
    ]);
  });
});
