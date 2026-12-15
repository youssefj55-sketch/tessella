import { describe, expect, it } from "vitest";
import { addHighlight, companionPath, locate, newCompanion, parseHighlights, removeHighlight } from "../src/pdf/annotations";

describe("PDF annotations note (P07)", () => {
  it("names the note after the PDF", () => {
    expect(companionPath("Docs/Paper.pdf")).toBe("Docs/Paper.annotations.md");
    expect(companionPath("A.PDF")).toBe("A.annotations.md");
  });

  it("adds highlights under their page, in page order, and reads them back", () => {
    let text = newCompanion("Docs/Paper.pdf");
    expect(text).toBe('---\nannotation-target: "[[Paper.pdf]]"\n---\n# Paper.pdf\n');
    text = addHighlight(text, { page: 3, quote: "third page words", comment: "" });
    text = addHighlight(text, { page: 1, quote: "first", comment: "Why it matters.\nTwo lines." });
    text = addHighlight(text, { page: 3, quote: "more on three", comment: "ok" });
    expect(text).toBe(
      '---\nannotation-target: "[[Paper.pdf]]"\n---\n# Paper.pdf\n\n## Page 1\n\n> first\n\nWhy it matters.\nTwo lines.\n\n## Page 3\n\n> third page words\n\n> more on three\n\nok\n',
    );
    expect(parseHighlights(text)).toEqual([
      { page: 1, quote: "first", comment: "Why it matters.\nTwo lines." },
      { page: 3, quote: "third page words", comment: "" },
      { page: 3, quote: "more on three", comment: "ok" },
    ]);
  });

  it("keeps the user's own text and line endings", () => {
    const mine = "# Paper\r\n\r\nMy intro.\r\n\r\n## Page 2\r\n\r\n> kept\r\n\r\n## Summary\r\n\r\nDone.\r\n";
    const out = addHighlight(mine, { page: 2, quote: "new", comment: "" });
    expect(out).toBe("# Paper\r\n\r\nMy intro.\r\n\r\n## Page 2\r\n\r\n> kept\r\n\r\n> new\r\n\r\n## Summary\r\n\r\nDone.\r\n");
    expect(parseHighlights(out).map((h) => h.quote)).toEqual(["kept", "new"]);
    // Removing it gives the note back byte for byte.
    expect(removeHighlight(out, 2, "new")).toBe(mine);
  });

  it("removes a highlight with its comment and leaves the others", () => {
    const text = "## Page 1\n\n> a b\n> c\n\nnote on it\n\n> other\n";
    expect(removeHighlight(text, 1, "a b c")).toBe("## Page 1\n\n> other\n");
    expect(removeHighlight(text, 2, "a b c")).toBe(text);
    expect(parseHighlights("## Page 1\n\n> one\n> two\n")).toEqual([{ page: 1, quote: "one two", comment: "" }]);
    // Quotes outside a page section are the user's own.
    expect(parseHighlights("> not a highlight\n")).toEqual([]);
  });

  it("finds a quote among the spans of a page", () => {
    const pieces = ["The quick", "brown fox", " jumps over", "the lazy dog."];
    expect(locate(pieces, "quick brown")).toEqual([0, 1]);
    expect(locate(pieces, "FOX  jumps")).toEqual([1, 2]);
    expect(locate(pieces, "lazy dog.")).toEqual([3]);
    expect(locate(pieces, "cat")).toBeNull();
    expect(locate(pieces, "  ")).toBeNull();
  });
});
