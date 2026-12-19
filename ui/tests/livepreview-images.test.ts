import { describe, expect, it } from "vitest";
import { Text } from "@codemirror/state";
import { wordsAround } from "../src/editor/livepreview";

const at = (line: string, embed: string) => {
  const doc = Text.of([line]);
  const from = line.indexOf(embed);
  return wordsAround(doc, from, from + embed.length);
};

describe("a picture among words", () => {
  it("is among words in a sentence or a list item with text", () => {
    expect(at("- Point 7 : voir ![[carte.png]] pour le détail.", "![[carte.png]]")).toBe(true);
    expect(at("Voir ![](a.png)", "![](a.png)")).toBe(true);
  });
  it("is alone on a line, in a list item, a task or a quote", () => {
    expect(at("![[carte.png|240]]", "![[carte.png|240]]")).toBe(false);
    expect(at("- ![[carte.png]]", "![[carte.png]]")).toBe(false);
    expect(at("  12. ![[carte.png]]  ", "![[carte.png]]")).toBe(false);
    expect(at("- [x] ![[carte.png]]", "![[carte.png]]")).toBe(false);
    expect(at("> > ![[carte.png]]", "![[carte.png]]")).toBe(false);
  });
});
