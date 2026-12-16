import { describe, expect, it } from "vitest";
import { setInvoker } from "../src/api";
import { setLanguage } from "../src/i18n";
import { HistoryPanel, type PanelHost } from "../src/ui/panels";
import type { NoteView } from "../src/ui/note";

const tick = () => new Promise((r) => setTimeout(r, 0));

describe("history panel (P17)", () => {
  it("compares an earlier version with the current text or with any other version", async () => {
    setLanguage("en");
    const texts: Record<string, string> = { a: "one\n", b: "one\ntwo\n" };
    const diffs: [string, string][] = [];
    setInvoker(async (cmd, args = {}) => {
      // The core lists versions newest first.
      if (cmd === "versions") return [
        { path: "n.md", hash: "b", size: 8, time: Date.UTC(2026, 11, 2), reason: "save" },
        { path: "n.md", hash: "a", size: 4, time: Date.UTC(2026, 11, 1), reason: "save" },
      ];
      if (cmd === "git_log") throw new Error("not a repository");
      if (cmd === "version_text") return texts[args.hash as string];
      if (cmd === "diff") {
        diffs.push([args.old as string, args.new as string]);
        return [];
      }
      return null;
    });
    const note = { path: "n.md", text: () => "one\ntwo\nthree\n" } as unknown as NoteView;
    const p = new HistoryPanel({ current: () => note } as unknown as PanelHost);
    await p.refresh();
    const lines = [...p.el.querySelectorAll<HTMLButtonElement>(".plain-list .result-line")];
    expect(lines).toHaveLength(2);
    // The newest version is listed first.
    lines[1]!.click();
    await tick();
    await tick();
    expect(diffs.at(-1)).toEqual(["one\n", "one\ntwo\nthree\n"]);
    const select = p.el.querySelector<HTMLSelectElement>(".history-compare select")!;
    expect([...select.options].map((o) => o.textContent)).toEqual(["the current text", expect.stringContaining("·")]);
    select.value = select.options[1]!.value;
    select.dispatchEvent(new Event("change"));
    await tick();
    await tick();
    expect(diffs.at(-1)).toEqual(["one\n", "one\ntwo\n"]);
    expect(p.el.querySelector(".history-detail h3")!.textContent).toMatch(/^Changes from .+ to .+$/);
    expect(p.el.querySelector(".history-detail pre")!.textContent).toBe("No difference.");
  });
});
