import { beforeEach, describe, expect, it, vi } from "vitest";

const { snippetsRead, snippetsList } = vi.hoisted(() => ({ snippetsRead: vi.fn(), snippetsList: vi.fn() }));
vi.mock("../src/api", () => ({ api: { snippetsRead, snippetsList, snippetsOpenFolder: vi.fn() } }));

import { SnippetStyles, snippetsSection } from "../src/ui/snippets";

const files: Record<string, { css: string; removed: number }> = {
  wide: { css: ".a{max-width:none}", removed: 0 },
  accent: { css: ":root{--accent:red}", removed: 2 },
};
const flush = () => new Promise((r) => setTimeout(r, 0));

describe("CSS snippets", () => {
  beforeEach(() => {
    document.head.innerHTML = "";
    document.body.innerHTML = "";
    snippetsRead.mockReset().mockImplementation(async (n: string) => {
      const f = files[n];
      if (!f) throw new Error(`${n}.css: not found`);
      return f;
    });
    snippetsList.mockReset().mockResolvedValue({ dir: "/cfg/snippets", items: [{ name: "accent", size: 20, modified: 1 }, { name: "wide", size: 2048, modified: 1 }] });
  });

  it("applies the chosen snippets in order and takes off the others", async () => {
    const s = new SnippetStyles();
    await s.apply(["wide", "accent"]);
    let styles = [...document.head.querySelectorAll<HTMLStyleElement>("style[data-snippet]")];
    expect(styles.map((e) => e.dataset.snippet)).toEqual(["wide", "accent"]);
    expect(styles[1]!.textContent).toBe(":root{--accent:red}");
    const st = await s.apply(["accent", "gone"]);
    styles = [...document.head.querySelectorAll<HTMLStyleElement>("style[data-snippet]")];
    expect(styles.map((e) => e.dataset.snippet)).toEqual(["accent", "gone"]);
    expect(st).toEqual([{ name: "accent", removed: 2 }, { name: "gone", removed: 0, error: "Error: gone.css: not found" }]);
    s.clear();
    expect(document.head.querySelectorAll("style").length).toBe(0);
  });

  it("an older read never wins over a newer one", async () => {
    const s = new SnippetStyles();
    let release!: () => void;
    snippetsRead.mockImplementationOnce(() => new Promise((r) => (release = () => r(files.wide))));
    const first = s.apply(["wide"]);
    await s.apply(["accent"]);
    release();
    await first;
    expect([...document.head.querySelectorAll<HTMLStyleElement>("style")].map((e) => e.dataset.snippet)).toEqual(["accent"]);
  });

  it("the settings section turns snippets on and off", async () => {
    const set = vi.fn(async (names: string[]) => names.map((name) => ({ name, removed: files[name]?.removed ?? 0 })));
    const el = snippetsSection({ enabled: ["accent", "old"], set });
    document.body.append(el);
    await flush();
    await flush();
    const rows = [...el.querySelectorAll("li.snippet")];
    expect(rows.map((r) => r.textContent)).toEqual([
      expect.stringContaining("accent"),
      expect.stringContaining("wide"),
      expect.stringContaining("old"),
    ]);
    expect(rows[0]!.textContent).toContain("2 rules");
    expect(rows[2]!.classList.contains("missing")).toBe(true);
    const wide = el.querySelector<HTMLInputElement>('input[aria-label="wide"]')!;
    expect(wide.checked).toBe(false);
    wide.checked = true;
    wide.dispatchEvent(new Event("change"));
    await flush();
    expect(set).toHaveBeenLastCalledWith(["accent", "old", "wide"]);
    await flush();
    el.querySelector<HTMLButtonElement>("li.missing button")!.click();
    await flush();
    expect(set).toHaveBeenLastCalledWith(["accent", "wide"]);
  });
});
