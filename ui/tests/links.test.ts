import { describe, expect, it } from "vitest";
import { setInvoker } from "../src/api";
import { setLanguage } from "../src/i18n";
import { linkMentions, type PanelHost, UnresolvedPanel } from "../src/ui/panels";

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

describe("broken links panel (P30)", () => {
  it("lists each target with its notes and creates the note in one click", async () => {
    setLanguage("en");
    let links = [
      { target: "Plan", sources: ["a.md", "b.md"] },
      { target: "photo.png", sources: ["a.md"] },
    ];
    setInvoker(async (cmd) => (cmd === "unresolved_links" ? links : null));
    const opened: string[] = [];
    const followed: string[] = [];
    const host = {
      open: async (p: string) => void opened.push(p),
      followLink: async (target: string) => {
        followed.push(target);
        links = links.filter((l) => l.target !== target);
      },
    } as unknown as PanelHost;
    const p = new UnresolvedPanel(host);
    await p.refresh();
    expect(p.el.textContent).toContain("2 link target(s) with no note or file");
    const items = [...p.el.querySelectorAll(".unresolved-item")];
    expect(items.map((i) => i.querySelector(".unresolved-target")!.textContent)).toEqual(["Plan", "photo.png"]);
    // An attachment cannot be created from here.
    expect(items[1]!.querySelector<HTMLButtonElement>(".unresolved-create")!.disabled).toBe(true);
    items[0]!.querySelector<HTMLButtonElement>(".result-line")!.click();
    expect(opened).toEqual(["a.md"]);
    items[0]!.querySelector<HTMLButtonElement>(".unresolved-create")!.click();
    await new Promise((r) => setTimeout(r, 0));
    await new Promise((r) => setTimeout(r, 0));
    expect(followed).toEqual(["Plan"]);
    expect(p.el.querySelectorAll(".unresolved-item").length).toBe(1);
    links = [];
    await p.refresh();
    expect(p.el.textContent).toBe("Every link leads to a note or a file.");
  });
});
