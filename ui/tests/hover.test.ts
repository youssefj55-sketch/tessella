import { afterEach, describe, expect, it, vi } from "vitest";
import { findSubLine, HoverPreview, linkAt, splitTarget } from "../src/ui/hover";

describe("link preview", () => {
  afterEach(() => vi.useRealTimers());

  it("finds link targets, headings and blocks", () => {
    expect(linkAt("see [[Other#Plan|the plan]] now", 8)).toBe("Other#Plan");
    expect(linkAt("see [[Other]] now", 1)).toBeNull();
    expect(linkAt("a [x](Notes/My%20note.md) b", 5)).toBe("Notes/My note.md");
    expect(linkAt("a [x](https://e.org) b", 5)).toBeNull();
    expect(splitTarget("A#B#C")).toEqual({ target: "A", sub: "B#C" });
    expect(splitTarget("A")).toEqual({ target: "A", sub: null });
    const lines = ["# Top", "text ^blk", "## Plan B ##", "x"];
    expect(findSubLine(lines, "Top#Plan B")).toBe(2);
    expect(findSubLine(lines, "^blk")).toBe(1);
    expect(findSubLine(lines, "Top#Plan B..Nope")).toBe(2);
    expect(findSubLine(lines, "Nope")).toBe(-1);
  });

  it("shows on hover in the reading view, needs Ctrl in the editor, and closes with Escape", async () => {
    vi.useFakeTimers();
    const root = document.createElement("div");
    root.innerHTML = `<div class="reading"><a class="internal-link" data-href="Other#Plan" href="#">x</a></div><div class="cm-editor"><span class="cm-wikilink" data-wikilink="Other">y</span></div>`;
    document.body.append(root);
    const opened: string[] = [];
    const hover = new HoverPreview(
      {
        resolve: async (t) => (t === "Other" ? "Other.md" : null),
        read: async () => "# Other\ntext\n## Plan\nmore",
        render: async () => `<h1 data-line="0">Other</h1><p data-line="1">text</p><h2 data-line="2">Plan</h2>`,
        open: (p, sub) => opened.push(`${p}#${sub}`),
      },
      root,
    );
    const a = root.querySelector("a")!;
    a.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    await vi.advanceTimersByTimeAsync(400);
    expect(hover.el.hidden).toBe(false);
    expect(hover.el.querySelector(".hover-body h2")?.textContent).toBe("Plan");
    expect(hover.el.getAttribute("aria-label")).toContain("Other");
    hover.el.querySelector<HTMLButtonElement>(".hover-title")!.click();
    expect(opened).toEqual(["Other.md#Plan"]);
    expect(hover.el.hidden).toBe(true);

    const span = root.querySelector("span")!;
    span.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    await vi.advanceTimersByTimeAsync(400);
    expect(hover.el.hidden).toBe(true);
    span.dispatchEvent(new MouseEvent("mouseover", { bubbles: true, ctrlKey: true }));
    await vi.advanceTimersByTimeAsync(400);
    expect(hover.el.hidden).toBe(false);
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(hover.el.hidden).toBe(true);

    vi.useRealTimers();
    const before = document.createElement("button");
    document.body.append(before);
    before.focus();
    expect(await hover.show("Other", new DOMRect(0, 0, 10, 10), null, true)).toBe(true);
    expect(document.activeElement).toBe(hover.el.querySelector(".hover-title"));
    hover.hide();
    expect(document.activeElement).toBe(before);
    expect(await hover.show("Missing", new DOMRect())).toBe(false);
    hover.destroy();
    root.remove();
    before.remove();
  });
});
