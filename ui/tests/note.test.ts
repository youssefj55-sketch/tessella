import { beforeEach, describe, expect, it, vi } from "vitest";
import { setInvoker, type SaveOutcome } from "../src/api";
import { NoteView, type NoteHost } from "../src/ui/note";
import { Explorer, buildTree } from "../src/ui/explorer";
import { pick, confirm, prompt } from "../src/ui/modal";

// A tiny stand-in for the Rust side: files in a map, save merges nothing but
// reports what it was given.
let disk: Map<string, string>;
let calls: { cmd: string; args: Record<string, unknown> }[];
let nextSave: SaveOutcome | null;

beforeEach(() => {
  disk = new Map([["a.md", "hello"]]);
  calls = [];
  nextSave = null;
  setInvoker(async (cmd, args = {}) => {
    calls.push({ cmd, args });
    if (cmd === "save") {
      const out = nextSave ?? { status: "saved" };
      disk.set(args.path as string, out.status === "merged" ? out.text : (args.text as string));
      return out;
    }
    if (cmd === "read") return { path: args.path, text: disk.get(args.path as string), utf8: true, mtime: 0 };
    if (cmd === "render") return `<p data-line="0">${String(args.text)}</p><ul><li data-line="1"><input type="checkbox" class="task-box"> x</li></ul>`;
    throw new Error(`unexpected ${cmd}`);
  });
});

function host(): NoteHost & { saves: SaveOutcome[] } {
  const saves: SaveOutcome[] = [];
  return {
    saves,
    editorSettings: () => ({ autosaveMs: 10_000, lineNumbers: false, spellcheck: false, vim: false }),
    closeNote: () => undefined,
    changed: () => undefined,
    saved: (_v, o) => void saves.push(o),
    failed: (_v, e) => {
      throw e;
    },
    openHref: () => undefined,
    openPath: () => undefined,
    toggleTaskIn: async () => undefined,
    setPropertyIn: async () => undefined,
    imageFor: async () => null,
    weekStartsSunday: () => false,
    attach: async (_p: string, name: string) => `![[${name}]]`,
    openLink: () => undefined,
    openUrl: () => undefined,
    resolveFile: async () => null,
    remoteMedia: () => false,
    notes: () => [],
    tags: () => [],
    headings: async () => [],
    linkText: (p) => p,
  };
}

function type(v: NoteView, text: string) {
  const end = v.editor.view.state.doc.length;
  v.editor.view.dispatch({ changes: { from: end, insert: text } });
}

describe("note view", () => {
  it("saves with the text it started from as base", async () => {
    const h = host();
    const v = new NoteView("a.md", "hello", true, "live", h);
    document.body.append(v.el);
    expect(v.dirty).toBe(false);
    type(v, " world");
    expect(v.dirty).toBe(true);
    await v.save();
    const save = calls.find((c) => c.cmd === "save")!;
    expect(save.args).toEqual({ path: "a.md", text: "hello world", base: "hello" });
    expect(disk.get("a.md")).toBe("hello world");
    type(v, "!");
    await v.save();
    expect(calls.filter((c) => c.cmd === "save")[1]!.args.base).toBe("hello world");
    v.destroy();
  });

  it("saves at least once a second while typing goes on", async () => {
    vi.useFakeTimers();
    try {
      // A long pause setting: typing without a break would otherwise never be saved.
      const v = new NoteView("a.md", "hello", true, "source", host());
      for (let i = 0; i < 25; i++) {
        type(v, "x");
        await vi.advanceTimersByTimeAsync(100);
      }
      const saves = calls.filter((c) => c.cmd === "save").length;
      expect(saves).toBeGreaterThanOrEqual(2);
      expect(disk.get("a.md")!.length).toBeGreaterThan("hello".length + 15);
      v.destroy();
    } finally {
      vi.useRealTimers();
    }
  });

  it("sends only the changes while the note holds the text they were made on", async () => {
    let stale = false;
    setInvoker(async (cmd, args = {}) => {
      calls.push({ cmd, args });
      if (cmd === "save_changes") return stale ? null : `h${calls.length}`;
      if (cmd === "save") return { status: "saved", hash: "full" };
      throw new Error(`unexpected ${cmd}`);
    });
    const v = new NoteView("a.md", "hello", true, "source", host(), "h0");
    type(v, " world");
    await v.save();
    expect(calls[0]).toEqual({ cmd: "save_changes", args: { path: "a.md", baseHash: "h0", changes: [[5, 5, " world"]] } });
    type(v, "!");
    await v.save();
    expect(calls[1]!.args).toEqual({ path: "a.md", baseHash: "h1", changes: [[11, 11, "!"]] });
    // Changed on disk meanwhile: the whole text goes, with its base, to be merged.
    stale = true;
    type(v, "?");
    await v.save();
    expect(calls.slice(2).map((c) => c.cmd)).toEqual(["save_changes", "save"]);
    expect(calls[3]!.args).toEqual({ path: "a.md", text: "hello world!?", base: "hello world!" });
    v.destroy();
  });

  it("keeps the text and tries again by itself while the disk is full", async () => {
    vi.useFakeTimers();
    try {
      let full = true;
      const kept = new Map<string, string>();
      setInvoker(async (cmd, args = {}) => {
        calls.push({ cmd, args });
        if (cmd === "save") {
          if (full) throw new Error("[no-space] I/O error: No space left on device (os error 28)");
          disk.set(args.path as string, args.text as string);
          return { status: "saved" };
        }
        if (cmd === "keep_unsaved") return void kept.set(args.path as string, args.text as string);
        if (cmd === "forget_unsaved") return void kept.delete(args.path as string);
        throw new Error(`unexpected ${cmd}`);
      });
      const fails: { first: boolean; kept: boolean; code: string }[] = [];
      let resumed = 0;
      const h = { ...host(), failed: (_v: NoteView, e: unknown, first: boolean, k: boolean) => void fails.push({ first, kept: k, code: String(e).slice(7, 17) }), resumed: () => void resumed++ };
      const v = new NoteView("a.md", "hello", true, "source", h);
      type(v, " world");
      await vi.advanceTimersByTimeAsync(1100);
      expect(fails).toEqual([{ first: true, kept: true, code: "[no-space]" }]);
      expect(kept.get("a.md")).toBe("hello world");
      expect(v.dirty).toBe(true);
      // Typing goes on: the newest text is kept within a second, the vault is
      // not tried again before 2 s.
      type(v, "!");
      await vi.advanceTimersByTimeAsync(1100);
      expect(kept.get("a.md")).toBe("hello world!");
      expect(calls.filter((c) => c.cmd === "save").length).toBe(1);
      await vi.advanceTimersByTimeAsync(1400);
      expect(calls.filter((c) => c.cmd === "save").length).toBe(2);
      expect(fails.map((f) => f.first)).toEqual([true, false]);
      // Room again: the next try (4 s later) writes it and forgets the kept copy.
      full = false;
      await vi.advanceTimersByTimeAsync(4500);
      expect(disk.get("a.md")).toBe("hello world!");
      expect(kept.has("a.md")).toBe(false);
      expect(v.dirty).toBe(false);
      expect(resumed).toBe(1);
      v.destroy();
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps the text of a note deleted while it is open", async () => {
    const kept = new Map<string, string>();
    setInvoker(async (cmd, args = {}) => {
      if (cmd === "keep_unsaved") return void kept.set(args.path as string, args.text as string);
      throw new Error(`unexpected ${cmd}`);
    });
    const v = new NoteView("a.md", "hello", true, "source", host());
    expect(await v.lost()).toBe(true);
    expect(kept.get("a.md")).toBe("hello");
    expect(v.dirty).toBe(true);
    v.destroy();
  });

  it("takes the merged text from the Rust side", async () => {
    const v = new NoteView("a.md", "hello", true, "source", host());
    type(v, " world");
    nextSave = { status: "merged", text: "intro\nhello world" };
    await v.save();
    expect(v.text()).toBe("intro\nhello world");
    // The merged text is now the base: no extra save is pending.
    expect(v.dirty).toBe(false);
    v.destroy();
  });

  it("reloads from disk when not edited and leaves unsaved edits to the merge", async () => {
    const v = new NoteView("a.md", "hello", true, "live", host());
    disk.set("a.md", "changed elsewhere");
    await v.reload();
    expect(v.text()).toBe("changed elsewhere");
    expect(v.dirty).toBe(false);
    type(v, " + mine");
    disk.set("a.md", "changed again");
    await v.reload();
    const save = calls.filter((c) => c.cmd === "save").pop()!;
    expect(save.args).toMatchObject({ text: "changed elsewhere + mine", base: "changed elsewhere" });
    v.destroy();
  });

  it("never saves a file that is not UTF-8", async () => {
    const v = new NoteView("a.md", "bytes", false, "live", host());
    expect(v.editor.view.state.readOnly).toBe(true);
    v.dirty = true;
    await v.save();
    expect(calls.some((c) => c.cmd === "save")).toBe(false);
    v.destroy();
  });

  it("renders the reading view and toggles tasks from it", async () => {
    const v = new NoteView("a.md", "para\n- [ ] x", true, "reading", host());
    document.body.append(v.el);
    await v.renderReading();
    const box = v.el.querySelector<HTMLInputElement>(".task-box")!;
    box.click();
    expect(v.text()).toBe("para\n- [x] x");
    expect(v.dirty).toBe(true);
    v.destroy();
  });
});

describe("explorer", () => {
  const listing = {
    folders: ["b", "a", "a/inner"],
    files: [
      { path: "z.md", kind: "note" as const, size: 1, mtime: 3 },
      { path: "a/n10.md", kind: "note" as const, size: 1, mtime: 1 },
      { path: "a/n9.md", kind: "note" as const, size: 1, mtime: 2 },
      { path: "a/inner/pic.png", kind: "image" as const, size: 1, mtime: 0 },
    ],
  };
  it("builds a sorted tree, folders first, numbers in natural order", () => {
    const tree = buildTree(listing);
    expect(tree.children.map((c) => c.name)).toEqual(["a", "b", "z.md"]);
    expect(tree.children[0]!.children.map((c) => c.name)).toEqual(["inner", "n9.md", "n10.md"]);
    expect(buildTree(listing, "modified").children[0]!.children.map((c) => c.name)).toEqual(["inner", "n9.md", "n10.md"]);
  });
  it("is a keyboard-navigable tree", () => {
    const opened: string[] = [];
    const ex = new Explorer({ open: (p) => void opened.push(p), menu: () => undefined, move: () => undefined });
    document.body.append(ex.el);
    ex.setListing(listing);
    const items = () => [...ex.el.querySelectorAll<HTMLElement>("[role=treeitem]")].map((x) => x.dataset.path);
    expect(items()).toEqual(["a", "b", "z.md"]);
    ex.focus();
    const key = (k: string) => (document.activeElement as HTMLElement).dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true }));
    key("ArrowRight"); // open "a"
    expect(items()).toEqual(["a", "a/inner", "a/n9.md", "a/n10.md", "b", "z.md"]);
    key("ArrowDown");
    key("ArrowDown");
    key("Enter");
    expect(opened).toEqual(["a/n9.md"]);
    key("ArrowLeft"); // to parent
    expect((document.activeElement as HTMLElement).dataset.path).toBe("a");
    key("ArrowLeft"); // collapse
    expect(items()).toEqual(["a", "b", "z.md"]);
    ex.setActive("a/inner/pic.png");
    expect(items()).toContain("a/inner/pic.png");
    expect(ex.el.querySelector("[aria-selected=true]")?.getAttribute("data-path")).toBe("a/inner/pic.png");
    ex.el.remove();
  });
});

describe("dialogs", () => {
  it("picks with the keyboard", async () => {
    let chosen: string | null = "none";
    const done = pick<string>({ label: "L", placeholder: "p", items: (q) => ["one", "two", "three"].filter((x) => x.includes(q)), render: (x) => document.createTextNode(x), choose: (x) => void (chosen = x) });
    await new Promise((r) => setTimeout(r, 0));
    const input = document.querySelector<HTMLInputElement>(".modal-input")!;
    expect(document.querySelectorAll("[role=option]").length).toBe(3);
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await done;
    expect(chosen).toBe("two");
    expect(document.querySelector(".modal")).toBeNull();
  });
  it("prompts and confirms", async () => {
    const p = prompt("Name", "old.md");
    const input = document.querySelector<HTMLInputElement>(".modal-input")!;
    expect(input.selectionEnd).toBe(3);
    input.value = "new";
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(await p).toBe("new");
    const c = confirm("Sure?", "body", "Yes");
    document.querySelector<HTMLElement>(".modal")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(await c).toBe(false);
  });
});

describe("panels", () => {
  it("draws once when refreshed again before the first refresh ends", async () => {
    const { LinksPanel } = await import("../src/ui/panels");
    setInvoker(async (cmd) => {
      await new Promise((r) => setTimeout(r, cmd === "backlinks" ? 5 : 1));
      if (cmd === "backlinks") return [{ source: "b.md", line: 0, context: "see [[a]]", embed: false }];
      return [];
    });
    const note = { path: "a.md" } as unknown as NoteView;
    const panel = new LinksPanel({ open: async () => undefined, current: () => note, linkText: (p) => p });
    await Promise.all([panel.refresh(), panel.refresh(), panel.refresh()]);
    expect(panel.el.querySelectorAll(".panel-section")).toHaveLength(1);
    expect(panel.el.querySelectorAll(".link-entry")).toHaveLength(1);
  });
});
