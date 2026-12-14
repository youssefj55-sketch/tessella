import { beforeEach, describe, expect, it, vi } from "vitest";

const { planReplace, applyPlan, undoReplace } = vi.hoisted(() => ({ planReplace: vi.fn(), applyPlan: vi.fn(), undoReplace: vi.fn() }));
vi.mock("../src/api", () => ({ api: { planReplace, applyPlan, undoReplace } }));

import { openReplaceDialog, undoReplace as undo } from "../src/ui/replace";

const plan = {
  id: 1,
  moves: [],
  files: [{ path: "a.md", changes: 2, samples: [{ line: 0, before: "old cat", after: "new cat" }] }],
  skipped: [{ path: "bin.md", reason: "not utf-8" }],
  links_updated: 2,
};

function host() {
  return { folders: () => ["notes"], saveAll: vi.fn(async () => {}), applied: vi.fn(async () => {}) };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

describe("replace in all notes", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
    planReplace.mockReset().mockResolvedValue(plan);
    applyPlan.mockReset().mockResolvedValue(["a.md"]);
    undoReplace.mockReset();
  });

  it("previews before it changes anything, then applies", async () => {
    const h = host();
    openReplaceDialog(h, "old");
    const find = document.querySelector<HTMLInputElement>(".replace-form input[type=text]")!;
    expect(find.value).toBe("old");
    expect(document.activeElement).toBe(find);
    const inputs = document.querySelectorAll<HTMLInputElement>(".replace-form input[type=text]");
    inputs[1]!.value = "new";
    const folder = document.querySelector<HTMLSelectElement>(".replace-form select")!;
    expect([...folder.options].map((o) => o.value)).toEqual(["", "notes"]);
    document.querySelector<HTMLFormElement>(".replace-form")!.requestSubmit();
    await flush();
    expect(h.saveAll).toHaveBeenCalled();
    expect(planReplace).toHaveBeenCalledWith({ find: "old", replacement: "new", regex: false, caseSensitive: false, folder: "" });
    expect(applyPlan).not.toHaveBeenCalled();
    const text = document.querySelector(".replace-results")!.textContent!;
    expect(text).toContain("a.md");
    expect(text).toContain("old cat");
    expect(text).toContain("new cat");
    expect(text).toContain("bin.md");
    const go = document.querySelector<HTMLButtonElement>(".replace-form button.danger")!;
    expect(go.hidden).toBe(false);
    go.click();
    await flush();
    expect(applyPlan).toHaveBeenCalledWith(1);
    expect(h.applied).toHaveBeenCalledWith(["a.md"]);
  });

  it("hides the apply button once the search changes", async () => {
    openReplaceDialog(host(), "old");
    document.querySelector<HTMLFormElement>(".replace-form")!.requestSubmit();
    await flush();
    const go = document.querySelector<HTMLButtonElement>(".replace-form button.danger")!;
    expect(go.hidden).toBe(false);
    const find = document.querySelector<HTMLInputElement>(".replace-form input[type=text]")!;
    find.value = "older";
    find.dispatchEvent(new Event("input"));
    expect(go.hidden).toBe(true);
  });

  it("says when nothing matches", async () => {
    planReplace.mockResolvedValue({ ...plan, files: [], skipped: [], links_updated: 0 });
    openReplaceDialog(host(), "zzz");
    document.querySelector<HTMLFormElement>(".replace-form")!.requestSubmit();
    await flush();
    expect(document.querySelector<HTMLButtonElement>(".replace-form button.danger")!.hidden).toBe(true);
  });

  it("undo reloads what it put back", async () => {
    undoReplace.mockResolvedValue({ restored: ["a.md"], kept: ["b.md"] });
    const applied = vi.fn(async () => {});
    await undo(applied);
    expect(applied).toHaveBeenCalledWith(["a.md"]);
  });
});
