import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_GRAPH, setInvoker, type GraphData, type GraphOptions, type GraphPrefs } from "../src/api";
import { fit, FIT_MAX_ZOOM, toScreen, toWorld, zoomAt } from "../src/graph/camera";
import { LayoutEngine } from "../src/graph/engine";
import { placeLabels } from "../src/graph/labels";
import { Simulation, uniqueLinks } from "../src/graph/layout";
import { adjacency, nodeAt, step } from "../src/graph/pick";
import { shuffledPairs, type DrawStyle, type Renderer } from "../src/graph/render";
import { InlineRunner } from "../src/graph/runner";
import { GraphCanvas, LABEL_MAX, nodeLabel, nodeRadius, parseColor, shortLabel } from "../src/graph/view";
import { setLanguage } from "../src/i18n";
import { globalOptions, GraphView, localOptions, LocalGraphPanel, type GraphHost } from "../src/ui/graph";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Two rings of 20 nodes joined by one link. */
function rings(): { n: number; edges: Uint32Array } {
  const e: number[] = [];
  for (let r = 0; r < 2; r++) for (let i = 0; i < 20; i++) e.push(r * 20 + i, r * 20 + ((i + 1) % 20));
  e.push(0, 20);
  return { n: 40, edges: Uint32Array.from(e) };
}

describe("layout", () => {
  it("keeps each undirected link once and drops loops", () => {
    const [s, t] = uniqueLinks(4, Uint32Array.from([0, 1, 1, 0, 2, 2, 3, 1, 1, 3, 0, 9]));
    expect([...s]).toEqual([0, 1]);
    expect([...t]).toEqual([1, 3]);
  });

  it("brings linked nodes together and pushes the rest apart", () => {
    const { n, edges } = rings();
    const sim = new Simulation(n, edges);
    for (let i = 0; i < 400 && !sim.settled; i++) sim.tick();
    expect(sim.settled).toBe(true);
    for (let i = 0; i < n; i++) expect(Number.isFinite(sim.x[i]!) && Number.isFinite(sim.y[i]!)).toBe(true);
    let far = 0;
    let pairs = 0;
    for (let i = 0; i < 20; i++)
      for (let j = 20; j < 40; j++) {
        far += Math.hypot(sim.x[i]! - sim.x[j]!, sim.y[i]! - sim.y[j]!);
        pairs++;
      }
    // The two rings end up apart: their nodes are on average much further than a link.
    expect(far / pairs).toBeGreaterThan(2 * sim.meanLinkLength());
    expect(sim.meanLinkLength()).toBeGreaterThan(5);
  });

  it("is deterministic and separates nodes that start on the same spot", () => {
    const start = new Float32Array(10).fill(0);
    const a = new Simulation(5, new Uint32Array(0), start);
    const b = new Simulation(5, new Uint32Array(0), start);
    for (let i = 0; i < 50; i++) {
      a.tick();
      b.tick();
    }
    expect([...a.x]).toEqual([...b.x]);
    const spread = Math.max(...a.x) - Math.min(...a.x) + Math.max(...a.y) - Math.min(...a.y);
    expect(spread).toBeGreaterThan(1);
  });

  it("approximates the exact repulsion closely (Barnes–Hut)", () => {
    const n = 600;
    let seed = 7;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) >>> 0) / 4294967296) * 1000 - 500;
    const start = Float32Array.from({ length: 2 * n }, rnd);
    const sim = new Simulation(n, new Uint32Array(0), start, { repel: 1, linkDistance: 1, gravity: 0 });
    sim.tick();
    // One tick from rest: velocity = force × 0.6 (no links, no gravity).
    const errors: number[] = [];
    for (let i = 0; i < n; i++) {
      let fx = 0;
      let fy = 0;
      for (let j = 0; j < n; j++) {
        if (j === i) continue;
        const dx = start[2 * j]! - start[2 * i]!;
        const dy = start[2 * j + 1]! - start[2 * i + 1]!;
        let l = dx * dx + dy * dy;
        if (l < 1) l = Math.sqrt(l);
        fx += (dx * -60) / l;
        fy += (dy * -60) / l;
      }
      const got = [sim.vx[i]! / 0.6, sim.vy[i]! / 0.6];
      errors.push(Math.hypot(got[0]! - fx, got[1]! - fy) / Math.hypot(fx, fy));
    }
    errors.sort((a, b) => a - b);
    expect(errors[Math.floor(n / 2)]!).toBeLessThan(0.05);
    expect(errors[Math.floor(n * 0.95)]!).toBeLessThan(0.2);
  });

  it("holds a dragged node where it is put", () => {
    const { n, edges } = rings();
    const sim = new Simulation(n, edges);
    sim.pin(3, 500, -200);
    for (let i = 0; i < 30; i++) sim.tick();
    expect([sim.x[3], sim.y[3]]).toEqual([500, -200]);
    sim.unpin(3);
    sim.reheat(0.5);
    for (let i = 0; i < 30; i++) sim.tick();
    expect(sim.x[3]).not.toBe(500);
  });

  it("runs from messages and drops those about an older graph", () => {
    const e = new LayoutEngine();
    const { n, edges } = rings();
    expect(e.step(5)).toBeNull();
    expect(e.handle({ type: "start", gen: 2, n, edges, start: null, forces: { repel: 1, linkDistance: 1, gravity: 1 }, alpha: 1 })).toBe(true);
    const f = e.step(1)!;
    expect(f.gen).toBe(2);
    expect(f.positions.length).toBe(2 * n);
    expect(f.ticks).toBeGreaterThan(0);
    expect(e.handle({ type: "drag", gen: 1, i: 0, x: 0, y: 0 })).toBe(false);
    expect(e.handle({ type: "drag", gen: 2, i: 0, x: 99, y: 98 })).toBe(true);
    const g = e.step(1)!;
    expect([g.positions[0], g.positions[1]]).toEqual([99, 98]);
    e.handle({ type: "stop" });
    expect(e.running).toBe(false);
  });

  it("settles on the main thread when there is no worker", async () => {
    const r = new InlineRunner();
    const frames: number[] = [];
    r.onFrame = (f) => frames.push(f.alpha);
    const { n, edges } = rings();
    r.post({ type: "start", gen: 1, n, edges, start: null, forces: { repel: 1, linkDistance: 1, gravity: 1 }, alpha: 0.01 });
    await sleep(300);
    expect(frames.length).toBeGreaterThan(0);
    expect(frames.at(-1)!).toBeLessThan(0.01);
    r.destroy();
  });
});

describe("link sample", () => {
  it("reorders the links without losing or splitting any, the same way every time", () => {
    const edges = Uint32Array.from(Array.from({ length: 2000 }, (_, i) => (i % 2 ? i * 3 : i)));
    const a = shuffledPairs(edges);
    expect([...a]).toEqual([...shuffledPairs(edges)]);
    expect([...a]).not.toEqual([...edges]);
    const pairs = (x: Uint32Array) => Array.from({ length: x.length / 2 }, (_, i) => `${x[2 * i]}-${x[2 * i + 1]}`).sort();
    expect(pairs(a)).toEqual(pairs(edges));
    // The first tenth is spread over the whole list.
    const firstTenth = Array.from({ length: 100 }, (_, i) => a[2 * i]! / 2);
    expect(Math.max(...firstTenth) - Math.min(...firstTenth)).toBeGreaterThan(800);
  });
});

describe("camera and picking", () => {
  it("zooms around the pointer and fits every node", () => {
    const c = { x: 10, y: -5, zoom: 2 };
    const [wx, wy] = toWorld(c, 800, 600, 123, 456);
    const z = zoomAt(c, 800, 600, 123, 456, 1.7);
    const [sx, sy] = toScreen(z, 800, 600, wx, wy);
    expect(sx).toBeCloseTo(123);
    expect(sy).toBeCloseTo(456);
    const pos = Float32Array.from([-100, 0, 300, 50, 0, -400]);
    const f = fit(pos, 800, 600, 40);
    for (let i = 0; i < 3; i++) {
      const [px, py] = toScreen(f, 800, 600, pos[2 * i]!, pos[2 * i + 1]!);
      expect(px).toBeGreaterThanOrEqual(39);
      expect(px).toBeLessThanOrEqual(761);
      expect(py).toBeGreaterThanOrEqual(39);
      expect(py).toBeLessThanOrEqual(561);
    }
    expect(fit(new Float32Array(0), 100, 100)).toEqual({ x: 0, y: 0, zoom: 1 });
    // Room for the names under the lowest nodes; a small graph is not blown up.
    const g = fit(pos, 800, 600, 40, undefined, 20);
    const ys = [0, 1, 2].map((i) => toScreen(g, 800, 600, pos[2 * i]!, pos[2 * i + 1]!)[1]);
    expect(Math.min(...ys)).toBeGreaterThanOrEqual(39);
    expect(Math.max(...ys)).toBeLessThanOrEqual(541);
    expect(Math.max(...ys) - Math.min(...ys)).toBeGreaterThanOrEqual(499);
    expect(fit(Float32Array.from([0, 0, 10, 10]), 800, 600, 40).zoom).toBe(FIT_MAX_ZOOM);
  });

  it("finds the node under the pointer and the next one in a direction", () => {
    const pos = Float32Array.from([0, 0, 50, 0, 0, 50, -50, 0, 30, 2]);
    const r = Float32Array.from([5, 5, 5, 5, 5]);
    expect(nodeAt(pos, r, 49, 1, 0)).toBe(1);
    expect(nodeAt(pos, r, 20, 20, 0)).toBe(-1);
    expect(nodeAt(pos, r, 20, 20, 30)).toBe(4);
    const adj = adjacency(5, Uint32Array.from([0, 1, 1, 0, 0, 2, 0, 3]));
    expect([...adj[0]!].sort()).toEqual([1, 2, 3]);
    expect([...adj[1]!]).toEqual([0]);
    // A linked node wins over a nearer unlinked one.
    expect(step(0, "right", pos, adj[0]!, 5)).toBe(1);
    expect(step(0, "down", pos, adj[0]!, 5)).toBe(2);
    expect(step(0, "left", pos, adj[0]!, 5)).toBe(3);
    // Nothing linked upwards, nothing at all upwards.
    expect(step(0, "up", pos, adj[0]!, 5)).toBe(-1);
    // From a node with no links, the nearest node in that direction.
    expect(step(4, "right", pos, adj[4]!, 5)).toBe(1);
  });
});

describe("labels", () => {
  const base = {
    pos: Float32Array.from([0, 0, 1, 0, 200, 0]),
    radius: Float32Array.from([10, 3, 3]),
    order: Uint32Array.from([0, 1, 2]),
    w: 800,
    h: 600,
    minZoom: 1,
    always: [] as number[],
    max: 100,
    lineHeight: 14,
    textWidth: () => 60,
  };
  it("never puts two names on top of each other", () => {
    const placed = placeLabels({ ...base, cam: { x: 0, y: 0, zoom: 1 } });
    expect(placed.map((p) => p.i)).toEqual([0, 2]);
  });
  it("never puts a name over another node's dot", () => {
    // Node 1's name would fall on node 2, just under it: it goes above instead.
    const placed = placeLabels({ ...base, cam: { x: 0, y: 0, zoom: 1 }, pos: Float32Array.from([0, 0, 300, 0, 300, 20]), radius: Float32Array.from([3, 3, 8]), order: Uint32Array.from([1, 2, 0]) });
    expect(placed.map((p) => p.i).sort()).toEqual([0, 1, 2]);
    // Node 1's name went above its dot.
    expect(placed.find((p) => p.i === 1)!.y).toBeLessThan(300);
  });
  it("keeps the names of the focused node and the big hubs when zoomed out", () => {
    const placed = placeLabels({ ...base, cam: { x: 0, y: 0, zoom: 0.5 }, always: [1] });
    expect(placed.map((p) => p.i).sort()).toEqual([1]);
    const hubs = placeLabels({ ...base, radius: Float32Array.from([40, 3, 3]), cam: { x: 0, y: 0, zoom: 0.5 } });
    expect(hubs.map((p) => p.i)).toEqual([0]);
  });
});

describe("graph canvas", () => {
  afterEach(() => {
    setLanguage("en");
    document.body.innerHTML = "";
  });

  class FakeRenderer implements Renderer {
    readonly kind = "webgl2" as const;
    radius: Float32Array = new Float32Array(0);
    colors: Uint8Array = new Uint8Array(0);
    edges: Uint32Array = new Uint32Array(0);
    states: Uint8Array = new Uint8Array(0);
    lit: Uint32Array = new Uint32Array(0);
    draws: DrawStyle[] = [];
    setGraph(r: Float32Array, c: Uint8Array, e: Uint32Array): void {
      this.radius = r;
      this.colors = c;
      this.edges = e;
    }
    setColors(c: Uint8Array): void {
      this.colors = c;
    }
    setRadius(r: Float32Array): void {
      this.radius = r;
    }
    setPositions(): void {}
    setHighlight(s: Uint8Array, l: Uint32Array): void {
      this.states = s;
      this.lit = l;
    }
    draw(_c: unknown, _w: number, _h: number, _d: number, style: DrawStyle): void {
      this.draws.push(style);
    }
    finish(): void {}
    destroy(): void {}
  }

  const data: GraphData = {
    ids: ["A.md", "Dir/B.md", "C.md", "pic.png", "Missing", "#tag"],
    kinds: [0, 0, 0, 1, 2, 3],
    groups: [0, -1, -1, -1, -1, -1],
    hops: [0, 0, 0, 0, 0, 0],
    edges: [0, 1, 0, 2, 0, 3, 1, 4, 2, 5],
    group_errors: [],
  };
  const prefs: GraphPrefs = { ...DEFAULT_GRAPH, groups: [{ query: "x", color: "#ff0000" }] };

  function make(local = false) {
    const fake = new FakeRenderer();
    const opened: [string, number, boolean][] = [];
    const c = new GraphCanvas({ activate: (id, kind, nt) => void opened.push([id, kind, nt]) }, { local, renderer: () => fake, runner: () => new InlineRunner() });
    Object.defineProperty(c.el, "clientWidth", { value: 800 });
    Object.defineProperty(c.el, "clientHeight", { value: 600 });
    document.body.append(c.el);
    return { c, fake, opened };
  }

  it("names, sizes and colours nodes", () => {
    expect(nodeLabel("Dir/B.md", 0)).toBe("B");
    expect(nodeLabel("Dir/pic.png", 1)).toBe("pic.png");
    expect(nodeLabel("#a/b", 3)).toBe("#a/b");
    expect(shortLabel("Court")).toBe("Court");
    const long = shortLabel("Compte rendu de la réunion trimestrielle avec les partenaires");
    expect(long.length).toBeLessThanOrEqual(LABEL_MAX);
    expect(long).toBe("Compte rendu de la réunion\u2026");
    expect(shortLabel("x".repeat(50))).toBe(`${"x".repeat(LABEL_MAX - 1)}\u2026`);
    expect(nodeRadius(0, 4, 1)).toBeGreaterThan(nodeRadius(0, 0, 1));
    expect(nodeRadius(0, 4, 2)).toBeCloseTo(2 * nodeRadius(0, 4, 1));
    expect(parseColor("#ff0000", [0, 0, 0, 0])).toEqual([1, 0, 0, 1]);
    expect(parseColor("not a colour", [0.5, 0.5, 0.5, 1])).toEqual([0.5, 0.5, 0.5, 1]);
    const { c, fake } = make();
    c.setData(data, prefs);
    expect(c.size).toEqual({ nodes: 6, links: 5 });
    // Group colour on A, its own colour elsewhere.
    expect([...fake.colors.slice(0, 4)]).toEqual([255, 0, 0, 255]);
    expect(fake.radius[0]!).toBeGreaterThan(fake.radius[1]!);
    expect(c.el.getAttribute("aria-label")).toContain("6 nodes, 5 links");
    c.destroy();
  });

  it("moves along links with the arrow keys, announces each node and opens with Enter", () => {
    const { c, fake, opened } = make();
    c.setData(data, prefs);
    c.select("A.md");
    const live = c.el.querySelector("[aria-live]")!;
    expect(live.textContent).toBe("A, 5 links: B, C, pic.png, …".replace("5 links: B, C, pic.png, …", "3 links: B, C, pic.png"));
    // A is lit, its neighbours lit, the others dimmed.
    expect(fake.states[0]).toBe(3);
    expect(fake.states[1]).toBe(2);
    expect(fake.states[4]).toBe(1);
    expect(fake.lit.length).toBe(6);
    const before = c.selectedId;
    c.el.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    const after = c.selectedId;
    expect(after).not.toBe(before);
    expect(["Dir/B.md", "C.md", "pic.png"]).toContain(after);
    c.el.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(opened).toEqual([[after, after === "pic.png" ? 1 : 0, false]]);
    c.el.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(c.selectedId).toBeNull();
    expect(live.textContent).toBe("Selection cleared.");
    c.destroy();
  });

  it("keeps the place of known nodes when the graph changes", async () => {
    const { c } = make();
    c.setData(data, prefs);
    await sleep(120);
    const a = c.positionOf("A.md")!;
    const next = { ...data, ids: [...data.ids, "New.md"], kinds: [...data.kinds, 0], groups: [...data.groups, -1], hops: [...data.hops, 0], edges: [...data.edges, 6, 0] };
    c.setData(next, prefs);
    expect(c.positionOf("A.md")).toEqual(a);
    // The new note starts next to the note it links to.
    const nw = c.positionOf("New.md")!;
    expect(Math.hypot(nw[0] - a[0], nw[1] - a[1])).toBeLessThan(10);
    c.destroy();
  });

  it("draws the links coarser while slow frames keep coming, and sharp once still", () => {
    const { c, fake } = make();
    const n = 1000;
    const edges: number[] = [];
    for (let i = 0; i < 3000; i++) edges.push(i % n, (i * 7 + 1) % n);
    let clock = 10_000;
    vi.spyOn(performance, "now").mockImplementation(() => clock);
    const raf = vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      clock += 45;
      cb(clock);
      return 0;
    });
    const scales = () => fake.draws.map((d) => d.lineScale);
    c.setData({ ids: Array.from({ length: n }, (_, i) => `n${i}.md`), kinds: new Array(n).fill(0), groups: new Array(n).fill(-1), hops: new Array(n).fill(0), edges, group_errors: [] }, DEFAULT_GRAPH);
    clock += 500;
    fake.draws = [];
    // Frames 50 ms apart (20 per second), each asked for just after the last one.
    for (let i = 0; i < 20; i++) {
      clock += 5;
      c.requestDraw();
    }
    expect(scales()[0]).toBe(1);
    expect(scales()).toContain(0.5);
    expect(scales().at(-1)).toBe(0.35);
    // Still again: the next frame is sharp.
    clock += 500;
    c.requestDraw();
    expect(scales().at(-1)).toBe(1);
    // Fast frames never lower the resolution.
    c.setData({ ...data }, prefs);
    fake.draws = [];
    raf.mockImplementation((cb) => {
      clock += 11;
      cb(clock);
      return 0;
    });
    for (let i = 0; i < 20; i++) {
      clock += 5;
      c.requestDraw();
    }
    expect(new Set(scales())).toEqual(new Set([1]));
    vi.restoreAllMocks();
    c.destroy();
  });

  it("opens a node clicked with the mouse and pans when dragging the background", () => {
    const { c, opened } = make();
    c.setData(data, prefs);
    c.el.getBoundingClientRect = () => ({ left: 0, top: 0, right: 800, bottom: 600, width: 800, height: 600, x: 0, y: 0, toJSON: () => ({}) });
    const [x, y] = c.positionOf("C.md")!;
    // The camera was fitted to the graph: find C's spot on screen through a click on the background first.
    const ev = (type: string, cx: number, cy: number, extra: PointerEventInit = {}) => new PointerEvent(type, { clientX: cx, clientY: cy, button: 0, pointerId: 1, bubbles: true, ...extra });
    // Fitted view: the centre of the canvas is the centre of the graph's bounds.
    c.refit();
    const cam = (c as unknown as { cam: { x: number; y: number; zoom: number } }).cam;
    const sx = (x - cam.x) * cam.zoom + 400;
    const sy = (y - cam.y) * cam.zoom + 300;
    c.el.dispatchEvent(ev("pointerdown", sx, sy, { ctrlKey: true }));
    c.el.dispatchEvent(ev("pointerup", sx, sy));
    expect(opened).toEqual([["C.md", 0, true]]);
    // Drag on empty space: the view moves, nothing opens.
    c.el.dispatchEvent(ev("pointerdown", 5, 5));
    c.el.dispatchEvent(ev("pointermove", 105, 55));
    c.el.dispatchEvent(ev("pointerup", 105, 55));
    const moved = (c as unknown as { cam: { x: number; y: number } }).cam;
    expect(moved.x).toBeCloseTo(cam.x - 100 / cam.zoom);
    expect(opened.length).toBe(1);
    c.destroy();
  });
});

describe("graph tab and local graph", () => {
  afterEach(() => {
    setInvoker(async (cmd) => {
      throw new Error(`unexpected ${cmd}`);
    });
    document.body.innerHTML = "";
  });

  function host(): GraphHost & { saved: GraphPrefs[]; p: GraphPrefs } {
    const h = {
      p: { ...DEFAULT_GRAPH } as GraphPrefs,
      saved: [] as GraphPrefs[],
      graphPrefs: () => h.p,
      saveGraphPrefs: (p: GraphPrefs) => {
        h.p = p;
        h.saved.push(p);
      },
      currentPath: () => "A.md" as string | null,
      activate: () => undefined,
      canvasOptions: () => ({ renderer: () => new (class implements Renderer {
        readonly kind = "canvas2d" as const;
        setGraph(): void {}
        setColors(): void {}
        setRadius(): void {}
        setPositions(): void {}
        setHighlight(): void {}
        draw(): void {}
        finish(): void {}
        destroy(): void {}
      })(), runner: () => new InlineRunner() }),
    };
    return h;
  }

  it("builds the queries sent to the core", () => {
    const p = { ...DEFAULT_GRAPH, filter: "tag:x", tags: true, localDepth: 3, localTags: true, localIncoming: false };
    expect(globalOptions(p)).toEqual({ filter: "tag:x", attachments: false, unresolved: false, orphans: true, tags: true, groups: [], local: null });
    expect(localOptions(p, "A.md").local).toEqual({ path: "A.md", depth: 3, incoming: false, outgoing: true });
    expect(localOptions(p, "A.md").tags).toBe(true);
    expect(localOptions(p, "A.md").filter).toBe("");
  });

  it("loads the graph, reports group errors and reloads when a filter changes", async () => {
    const calls: GraphOptions[] = [];
    setInvoker(async (cmd, args) => {
      if (cmd !== "graph") throw new Error(cmd);
      const o = (args as { options: GraphOptions }).options;
      calls.push(o);
      return { ids: ["A.md", "B.md"], kinds: [0, 0], groups: [-1, -1], hops: [0, 0], edges: [0, 1], group_errors: o.groups.length ? [[0, "unclosed quote"]] : [] };
    });
    const hh = host();
    const v = new GraphView(hh);
    document.body.append(v.el);
    await v.ready;
    expect(calls[0]!.local).toBeNull();
    expect(v.el.querySelector(".graph-summary")!.textContent).toBe("2 nodes, 1 links");
    expect(v.canvas.size).toEqual({ nodes: 2, links: 1 });
    // The settings start closed and open with their button.
    const toggle = v.el.querySelector<HTMLButtonElement>(".graph-toggle")!;
    expect(v.el.querySelector<HTMLElement>(".graph-controls")!.hidden).toBe(true);
    toggle.click();
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(v.el.querySelector<HTMLElement>(".graph-controls")!.hidden).toBe(false);
    toggle.click();
    const filter = v.el.querySelector<HTMLInputElement>("input[type=search]")!;
    filter.value = "tag:x";
    filter.dispatchEvent(new Event("input"));
    await sleep(700);
    expect(calls.at(-1)!.filter).toBe("tag:x");
    expect(hh.p.filter).toBe("tag:x");
    // Adding a group with a broken query shows the error.
    v.el.querySelector<HTMLButtonElement>(".graph-groups + button")!.click();
    const q = v.el.querySelector<HTMLInputElement>(".graph-group input[type=search]")!;
    q.value = '"broken';
    q.dispatchEvent(new Event("change"));
    await sleep(400);
    expect(calls.at(-1)!.groups).toEqual([{ query: '"broken', color: "#e5484d" }]);
    const err = v.el.querySelector<HTMLElement>(".graph-error")!;
    expect(err.hidden).toBe(false);
    expect(err.textContent).toContain("Group 1");
    // An error opens the settings so it can be seen.
    expect(v.el.querySelector<HTMLElement>(".graph-controls")!.hidden).toBe(false);
    // Sliders change the forces without reloading.
    const before = calls.length;
    const slider = v.el.querySelector<HTMLInputElement>("input[type=range]")!;
    slider.value = "2";
    slider.dispatchEvent(new Event("input"));
    expect(hh.p.nodeSize).toBe(2);
    await sleep(300);
    expect(calls.length).toBe(before);
    v.destroy();
  });

  it("shows the local graph of the current note and follows its depth setting", async () => {
    const calls: GraphOptions[] = [];
    setInvoker(async (_cmd, args) => {
      calls.push((args as { options: GraphOptions }).options);
      return { ids: ["A.md", "B.md"], kinds: [0, 0], groups: [-1, -1], hops: [0, 1], edges: [0, 1], group_errors: [] };
    });
    const hh = host();
    const panel = new LocalGraphPanel(hh);
    document.body.append(panel.el);
    await panel.refresh();
    expect(calls[0]!.local).toEqual({ path: "A.md", depth: 1, incoming: true, outgoing: true });
    expect(panel.graph!.size.nodes).toBe(2);
    const depth = panel.el.querySelector<HTMLInputElement>("input[type=number]")!;
    depth.value = "9";
    depth.dispatchEvent(new Event("change"));
    await sleep(10);
    expect(depth.value).toBe("6");
    expect(calls.at(-1)!.local!.depth).toBe(6);
    hh.currentPath = () => null;
    await panel.refresh();
    expect(panel.el.querySelector<HTMLElement>(".muted")!.hidden).toBe(false);
    expect(panel.title()).toBe("Local graph");
  });
});
