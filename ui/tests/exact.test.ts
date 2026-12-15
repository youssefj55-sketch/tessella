import { afterEach, describe, expect, it } from "vitest";
import { exact, rank, setExactMatch } from "../src/fuzzy";

describe("exact matching (P18)", () => {
  afterEach(() => setExactMatch(false));

  it("needs every word whole, in order, ignoring case and accents", () => {
    expect(exact("mtng", "Meeting Notes")).toBeNull();
    expect(exact("note", "Meeting Notes")?.positions).toEqual([8, 9, 10, 11]);
    expect(exact("ete reunion", "Été/Réunion du lundi")).not.toBeNull();
    expect(exact("reunion ete", "Été/Réunion du lundi")).toBeNull();
    expect(exact("", "x")).toEqual({ score: 0, positions: [] });
  });

  it("prefers a start of word", () => {
    expect(exact("plan", "Explanations/Plan")?.positions[0]).toBe(13);
  });

  it("switches rank between fuzzy and exact", () => {
    const items = ["Meeting Notes", "Mtg"];
    expect(rank("mtg", items, (x) => x).map((r) => r.item)).toEqual(["Mtg", "Meeting Notes"]);
    setExactMatch(true);
    expect(rank("mtg", items, (x) => x).map((r) => r.item)).toEqual(["Mtg"]);
  });
});
