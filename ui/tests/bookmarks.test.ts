import { describe, expect, it } from "vitest";
import type { Bookmark } from "../src/api";
import { bookmark, bookmarkLabel, BookmarksPanel, moveInBookmarks, renameHeadingInBookmarks, toggleBookmark } from "../src/ui/bookmarks";

describe("bookmarks", () => {
  it("toggles, follows renames and names each kind", () => {
    let list: Bookmark[] = [];
    list = toggleBookmark(list, bookmark("note", "a/b.md")).list;
    list = toggleBookmark(list, bookmark("folder", "a")).list;
    list = toggleBookmark(list, bookmark("heading", "a/b.md", "Plan")).list;
    list = toggleBookmark(list, bookmark("search", "", "", "tag:#x")).list;
    expect(list).toHaveLength(4);
    const again = toggleBookmark(list, bookmark("note", "a/b.md"));
    expect(again.added).toBe(false);
    expect(again.list).toHaveLength(3);

    const moved = moveInBookmarks(list, "a", "z");
    expect(moved.map((b) => b.path)).toEqual(["z/b.md", "z", "z/b.md", ""]);
    expect(moveInBookmarks(list, "a/b.md", "c.md").map((b) => b.path)).toEqual(["c.md", "a", "c.md", ""]);
    // "ab" is not inside "a".
    expect(moveInBookmarks([bookmark("note", "ab/x.md")], "a", "z")[0]!.path).toBe("ab/x.md");
    expect(renameHeadingInBookmarks(list, "a/b.md", "Plan", "Plan B")[2]!.sub).toBe("Plan B");

    expect(list.map(bookmarkLabel)).toEqual(["b", "a/", "b › Plan", "tag:#x"]);
    expect(bookmarkLabel({ ...list[0]!, title: "Mine" })).toBe("Mine");
  });

  it("opens, reorders and removes from the panel", () => {
    let list: Bookmark[] = [bookmark("note", "a.md"), bookmark("search", "", "", "x"), bookmark("folder", "gone")];
    const opened: string[] = [];
    const panel = new BookmarksPanel({
      bookmarks: () => list,
      setBookmarks: (l) => (list = l),
      exists: (p) => p === "a.md",
      openNote: (p, sub, newTab) => opened.push(`${p}|${sub}|${newTab}`),
      searchFor: (q) => opened.push(`search:${q}`),
      revealFolder: (p) => opened.push(`folder:${p}`),
    });
    document.body.append(panel.el);
    panel.refresh();
    const items = () => [...panel.el.querySelectorAll<HTMLButtonElement>(".bookmark-open")];
    expect(items()).toHaveLength(3);
    expect(items()[2]!.classList.contains("missing")).toBe(true);
    items()[0]!.click();
    items()[1]!.click();
    items()[2]!.click();
    expect(opened).toEqual(["a.md|null|false", "search:x", "folder:gone"]);

    items()[0]!.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", altKey: true, bubbles: true }));
    expect(list.map((b) => b.kind)).toEqual(["search", "note", "folder"]);
    expect(document.activeElement).toBe(items()[1]);
    items()[2]!.dispatchEvent(new KeyboardEvent("keydown", { key: "Delete", bubbles: true }));
    expect(list.map((b) => b.kind)).toEqual(["search", "note"]);
    panel.el.remove();
  });
});
