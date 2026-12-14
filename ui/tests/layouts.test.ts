import { describe, expect, it } from "vitest";
import { cleanLayout, deleteLayout, existing, type Layout, MAX_LAYOUTS, readLayouts, saveLayout } from "../src/ui/layouts";

const layout: Layout = {
  tabs: ["a.md", "b.md"],
  active: "b.md",
  side: { path: "c.md", dir: "below", share: 40 },
  left: { shown: true, panel: "files" },
  right: { shown: false, panel: "outline" },
};

describe("layouts", () => {
  it("saves, lists sorted, replaces and deletes per vault", () => {
    localStorage.clear();
    saveLayout(localStorage, "/v1", "Writing", layout);
    saveLayout(localStorage, "/v1", " Review ", { ...layout, tabs: ["a.md"], active: "a.md" });
    saveLayout(localStorage, "/v2", "Other", layout);
    expect([...readLayouts(localStorage, "/v1").keys()]).toEqual(["Review", "Writing"]);
    saveLayout(localStorage, "/v1", "Writing", { ...layout, side: null });
    expect(readLayouts(localStorage, "/v1").get("Writing")!.side).toBeNull();
    expect(deleteLayout(localStorage, "/v1", "Review")).toBe(true);
    expect(deleteLayout(localStorage, "/v1", "Review")).toBe(false);
    expect([...readLayouts(localStorage, "/v1").keys()]).toEqual(["Writing"]);
    expect([...readLayouts(localStorage, "/v2").keys()]).toEqual(["Other"]);
  });

  it("refuses an empty name and more than the limit", () => {
    localStorage.clear();
    expect(() => saveLayout(localStorage, "/v", "  ", layout)).toThrow();
    for (let i = 0; i < MAX_LAYOUTS; i++) saveLayout(localStorage, "/v", `L${i}`, layout);
    expect(() => saveLayout(localStorage, "/v", "one more", layout)).toThrow();
    expect(() => saveLayout(localStorage, "/v", "L3", layout)).not.toThrow();
  });

  it("cleans damaged entries and ignores unreadable storage", () => {
    expect(cleanLayout(null)).toBeNull();
    const l = cleanLayout({ tabs: ["a.md", "a.md", 3, ""], active: "zzz", side: { path: "s.md", dir: "up", share: 500 }, right: { shown: false } })!;
    expect(l.tabs).toEqual(["a.md"]);
    expect(l.active).toBe("a.md");
    expect(l.side).toEqual({ path: "s.md", dir: "right", share: 85 });
    expect(l.left).toEqual({ shown: true, panel: "files" });
    expect(l.right).toEqual({ shown: false, panel: "links" });
    localStorage.setItem("tessella.layouts:/bad", "{not json");
    expect(readLayouts(localStorage, "/bad").size).toBe(0);
  });

  it("drops notes that no longer exist", () => {
    const l = existing(layout, (p) => p !== "b.md" && p !== "c.md");
    expect(l.tabs).toEqual(["a.md"]);
    expect(l.active).toBe("a.md");
    expect(l.side).toBeNull();
  });
});
