import { describe, expect, it, vi } from "vitest";
import { CanvasView, type CanvasHost } from "../src/canvas/view";

globalThis.requestAnimationFrame ??= ((cb: FrameRequestCallback) => setTimeout(() => cb(0), 0)) as typeof requestAnimationFrame;

const src = '{\n\t"nodes":[\n\t\t{"id":"a","type":"text","text":"Alpha","x":0,"y":0,"width":200,"height":100,"mine":1},\n\t\t{"id":"b","type":"file","file":"n.md","x":400,"y":0,"width":200,"height":100}\n\t],\n\t"edges":[],\n\t"extra":{"keep":true}\n}\n';

function setup(text = src) {
  const saves: string[] = [];
  const host: CanvasHost = {
    save: vi.fn(async (_p: string, t: string) => {
      saves.push(t);
    }),
    render: vi.fn(async (_p: string, t: string) => `<p>${t}</p>`),
    enhance: vi.fn(async () => {}),
    read: vi.fn(async () => "# N"),
    fileUrl: vi.fn(async (p: string) => `asset://${p}`),
    kindOf: (p: string) => (p === "n.md" ? "note" : null),
    open: vi.fn(),
    openUrl: vi.fn(),
    pickFile: vi.fn(async () => "n.md"),
    prompt: vi.fn(async () => "Label"),
    notice: vi.fn(),
  };
  const v = new CanvasView("board.canvas", text, host);
  document.body.replaceChildren(v.el);
  return { v, host, saves };
}

const key = (el: Element, k: string, o: KeyboardEventInit = {}) => el.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true, ...o }));
const card = (id: string) => document.querySelector<HTMLElement>(`.canvas-node[data-id="${id}"]`)!;
const flush = () => new Promise((r) => setTimeout(r, 0));

describe("canvas view", () => {
  it("draws every card with a name for screen readers", async () => {
    setup();
    await flush();
    expect(card("a").getAttribute("aria-label")).toBe("Text: Alpha");
    expect(card("b").getAttribute("aria-label")).toBe("File: n");
    expect(card("a").querySelector(".canvas-body")!.innerHTML).toBe("<p>Alpha</p>");
  });

  it("joins cards from the keyboard and keeps unknown keys on save", async () => {
    const { v, saves } = setup();
    card("a").focus();
    key(card("a"), " ");
    card("b").focus();
    key(card("b"), " ");
    key(card("b"), "c");
    await v.save();
    const out = JSON.parse(saves.at(-1)!);
    expect(out.edges).toHaveLength(1);
    expect(out.edges[0]).toMatchObject({ fromNode: "a", toNode: "b", toEnd: "arrow" });
    expect(out.extra).toEqual({ keep: true });
    expect(out.nodes[0].mine).toBe(1);
    expect(saves.at(-1)!.startsWith('{\n\t"nodes"')).toBe(true);
    expect(document.querySelectorAll(".canvas-edge").length).toBe(1);
    // The arrowhead is a path of its own, drawn in the edge's colour; no marker.
    expect(document.querySelectorAll(".canvas-edge .canvas-edge-head").length).toBe(1);
    expect(document.querySelector("[marker-end], marker")).toBeNull();
  });

  it("uses the app's icons with tooltips in a toolbar, no text glyphs", () => {
    setup();
    const buttons = [...document.querySelectorAll<HTMLButtonElement>(".canvas-bar button")];
    expect(buttons.length).toBeGreaterThan(5);
    for (const b of buttons) {
      expect(b.querySelector("svg.icon-svg")).not.toBeNull();
      expect(b.dataset.tip).toBeTruthy();
      expect(b.textContent).toBe("");
    }
  });

  it("shows a note card's name only when its first heading differs", async () => {
    setup();
    await flush();
    await flush();
    // "# N" is the first heading of n.md: the name would say it twice.
    expect(card("b").querySelector<HTMLElement>(".canvas-file-name")!.hidden).toBe(true);
  });

  it("moves, removes and undoes", async () => {
    const { v, saves } = setup();
    card("a").focus();
    key(card("a"), "ArrowRight", { shiftKey: true });
    await v.save();
    expect(JSON.parse(saves.at(-1)!).nodes[0].x).toBe(50);
    key(card("a"), "Delete");
    await v.save();
    expect(JSON.parse(saves.at(-1)!).nodes.map((n: { id: string }) => n.id)).toEqual(["b"]);
    key(v.el.querySelector(".canvas-viewport")!, "z", { ctrlKey: true });
    await v.save();
    expect(JSON.parse(saves.at(-1)!).nodes.map((n: { id: string }) => n.id)).toEqual(["a", "b"]);
  });

  it("adds and edits a text card", async () => {
    const { v, saves } = setup();
    key(v.el.querySelector(".canvas-viewport")!, "n");
    const area = document.querySelector<HTMLTextAreaElement>("textarea.canvas-edit")!;
    expect(document.activeElement).toBe(area);
    area.value = "New idea";
    area.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await v.save();
    const out = JSON.parse(saves.at(-1)!);
    expect(out.nodes).toHaveLength(3);
    expect(out.nodes[2]).toMatchObject({ type: "text", text: "New idea", width: 260, height: 140 });
    expect(out.nodes[2].id).toMatch(/^[0-9a-f]{16}$/);
  });

  it("writes nothing when nothing changed, and leaves a broken file alone", async () => {
    const { v, saves } = setup();
    await v.save();
    expect(saves).toEqual([]);
    const b = setup("{ not json");
    expect(document.querySelector(".canvas-broken")).not.toBeNull();
    key(b.v.el.querySelector(".canvas-viewport")!, "n");
    await b.v.save();
    expect(b.saves).toEqual([]);
  });

  it("opens a note card with Enter", () => {
    const { host } = setup();
    card("b").focus();
    key(card("b"), "Enter");
    expect(host.open).toHaveBeenCalledWith("n.md", undefined);
  });
});
