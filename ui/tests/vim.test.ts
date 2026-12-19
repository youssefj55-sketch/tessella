import { beforeAll, describe, expect, it } from "vitest";
import { getCM, Vim } from "@replit/codemirror-vim";
import { setInvoker } from "../src/api";
import { NoteView, type NoteHost } from "../src/ui/note";
import { loadVim } from "../src/editor/vimload";

// jsdom has no layout: Vim scrolls the cursor into view, which measures text.
const noRects = () => Object.assign([], { item: () => null }) as unknown as DOMRectList;
Range.prototype.getClientRects ??= noRects;
Range.prototype.getBoundingClientRect ??= () => new DOMRect();

function host(vim: boolean, closed: NoteView[]): NoteHost {
  return {
    editorSettings: () => ({ autosaveMs: 10_000, lineNumbers: false, spellcheck: false, vim }),
    closeNote: (v) => void closed.push(v),
    changed: () => undefined,
    saved: () => undefined,
    failed: (_v, e) => {
      throw e;
    },
    openHref: () => undefined,
    openPath: () => undefined,
    toggleTaskIn: async () => undefined,
    setPropertyIn: async () => undefined,
    imageFor: async () => null,
    weekStartsSunday: () => false,
    attach: async (_p: string, name: string) => name,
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

describe("vim mode", () => {
  // As the app does before it opens a note for someone who uses Vim.
  beforeAll(() => loadVim());

  it("edits with normal-mode keys and saves and closes with ex commands", async () => {
    const saved: string[] = [];
    setInvoker(async (cmd, args = {}) => {
      if (cmd === "save") {
        saved.push(args.text as string);
        return { status: "saved" };
      }
      if (cmd === "render") return "";
      throw new Error(`unexpected ${cmd}`);
    });
    const closed: NoteView[] = [];
    const v = new NoteView("a.md", "one\ntwo\nthree", true, "source", host(true, closed));
    const cm = getCM(v.editor.view);
    expect(cm).not.toBeNull();
    if (!cm) return;
    v.editor.view.dispatch({ selection: { anchor: 0 } });
    Vim.handleKey(cm, "d", "test");
    Vim.handleKey(cm, "d", "test");
    expect(v.editor.text()).toBe("two\nthree");
    Vim.handleKey(cm, "u", "test");
    expect(v.editor.text()).toBe("one\ntwo\nthree");
    Vim.handleKey(cm, "x", "test");
    expect(v.editor.text()).toBe("ne\ntwo\nthree");
    Vim.handleEx(cm as Parameters<typeof Vim.handleEx>[0], "w");
    await new Promise((r) => setTimeout(r, 0));
    expect(saved).toEqual(["ne\ntwo\nthree"]);
    Vim.handleEx(cm as Parameters<typeof Vim.handleEx>[0], "wq");
    await new Promise((r) => setTimeout(r, 0));
    expect(closed).toEqual([v]);
    v.destroy();
  });

  it("can be turned on and off without reopening the note", () => {
    const v = new NoteView("a.md", "abc", true, "source", host(false, []));
    expect(getCM(v.editor.view)).toBeNull();
    v.editor.setOptions({ vim: true });
    expect(getCM(v.editor.view)).not.toBeNull();
    v.editor.setOptions({ vim: false });
    expect(getCM(v.editor.view)).toBeNull();
    v.destroy();
  });
});
