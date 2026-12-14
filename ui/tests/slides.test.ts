import { describe, expect, it, vi } from "vitest";
import { printHtml, Presentation, splitSlides } from "../src/ui/slides";

describe("slides", () => {
  it("cuts at --- lines after an empty line, outside code and properties", () => {
    const text = "---\ntitle: x\n---\n# One\n\ntext\n\n---\n\n# Two\nSetext\n---\n\n```\n\n---\n```\n\n---\n# Three\n\n---\n\n";
    const s = splitSlides(text);
    expect(s.map((x) => x.text.trim().split("\n")[0])).toEqual(["# One", "# Two", "# Three"]);
    expect(s[1]!.text).toContain("Setext\n---");
    expect(s[1]!.text).toContain("```\n\n---\n```");
    expect(s[0]!.line).toBe(3);
    expect(splitSlides("")).toEqual([{ text: "", line: 0 }]);
    expect(splitSlides("only one").length).toBe(1);
  });

  it("goes forward and back with the keyboard and closes with Escape", async () => {
    const render = vi.fn(async (t: string) => `<p>${t}</p>`);
    const before = document.createElement("button");
    document.body.append(before);
    before.focus();
    const p = new Presentation(splitSlides("a\n\n---\n\nb\n\n---\n\nc"), { render, enhance: async () => {} }, "Talk");
    await new Promise((r) => setTimeout(r, 0));
    expect(p.el.querySelector(".slide")!.innerHTML).toBe("<p>a\n</p>");
    expect(p.el.querySelector(".slide-counter")!.textContent).toBe("1 / 3");
    p.el.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    p.el.dispatchEvent(new KeyboardEvent("keydown", { key: "End", bubbles: true }));
    await new Promise((r) => setTimeout(r, 0));
    expect(p.index).toBe(2);
    expect(p.el.querySelector(".slide")!.innerHTML).toBe("<p>\nc</p>");
    p.el.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    expect(p.index).toBe(2);
    p.el.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(document.querySelector(".presentation")).toBeNull();
    expect(document.activeElement).toBe(before);
  });

  it("prints only the note, then cleans up", async () => {
    let seen = "";
    await printHtml("<p>Body</p>", "My note", async () => {}, () => {
      seen = `${document.body.className}|${document.querySelector(".print-root")?.textContent}|${document.title}`;
    });
    expect(seen).toBe("printing|My noteBody|My note");
    expect(document.querySelector(".print-root")).toBeNull();
    expect(document.body.classList.contains("printing")).toBe(false);
  });
});
