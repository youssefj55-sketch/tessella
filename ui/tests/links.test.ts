import { describe, expect, it } from "vitest";
import { linkMentions } from "../src/ui/panels";

const bytes = (s: string, sub: string, from = 0) => {
  const i = s.indexOf(sub, from);
  const enc = new TextEncoder();
  const start = enc.encode(s.slice(0, i)).length;
  return { start, end: start + enc.encode(sub).length };
};

describe("linkMentions", () => {
  it("links every mention in one pass and keeps the written words", () => {
    const text = "Café notes: café is good. Later, CAFÉ again.";
    const hits = [bytes(text, "café"), bytes(text, "Café"), bytes(text, "CAFÉ")];
    expect(linkMentions(text, hits, "Café")).toBe("[[Café]] notes: [[Café|café]] is good. Later, [[Café|CAFÉ]] again.");
  });

  it("leaves a mention that overlaps an earlier one", () => {
    const text = "New York City";
    const hits = [bytes(text, "New York"), bytes(text, "York City")];
    expect(linkMentions(text, hits, "New York")).toBe("[[New York]] City");
  });

  it("changes nothing without mentions", () => {
    expect(linkMentions("abc", [], "x")).toBe("abc");
  });
});
