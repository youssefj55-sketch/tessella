// An interactive graph on a canvas: the layout runs in a worker, WebGL draws
// the nodes and links, a 2D canvas on top draws the names. Used by the graph
// tab (whole vault) and by the local graph panel (around the current note).
//
// Mouse: drag a node to move it, drag the background to pan, wheel to zoom,
// click a node to open it, double-click the background to fit.
// Keyboard: arrows go from node to linked node, Enter opens, Shift+arrows pan,
// + and - zoom, 0 fits, Escape clears the selection. Every move is announced.

import type { GraphData, GraphPrefs } from "../api";
import { t } from "../i18n";
import { h } from "../ui/dom";
import { hideTip, tipAt } from "../ui/tooltip";
import { type Camera, fit, FIT_LABEL_SPACE, toScreen, toWorld, zoomAt } from "./camera";
import type { LayoutFrame } from "./engine";
import { ALPHA_MIN, type Forces, seedPosition } from "./layout";
import { placeLabels } from "./labels";
import { adjacency, type Direction, nodeAt, step } from "./pick";
import { makeRenderer, NodeState, type Renderer, type Rgba } from "./render";
import { type LayoutRunner, makeRunner } from "./runner";

export const KIND_NOTE = 0;
export const KIND_ATTACHMENT = 1;
export const KIND_UNRESOLVED = 2;
export const KIND_TAG = 3;

export interface GraphCanvasHost {
  /** Opens a node (note, attachment, unresolved link, tag). */
  activate(id: string, kind: number, newTab: boolean): void;
}

export interface GraphCanvasOptions {
  local: boolean;
  renderer?: (canvas: HTMLCanvasElement) => Renderer;
  runner?: () => LayoutRunner;
}

export interface FrameStats {
  frames: number;
  seconds: number;
  fps: number;
  /** CPU+GPU time of one frame (draw, then wait for the GPU), median and 95th percentile, ms. */
  drawP50: number;
  drawP95: number;
  /** Interval between frames, 95th percentile, ms. */
  intervalP95: number;
  /** Of the draw time: nodes and links (WebGL, GPU included), and names (2D canvas), medians, ms. */
  glP50: number;
  labelsP50: number;
  /** Resolution of the links at the end of the measure (1 = full). */
  lineScale: number;
}

/**
 * Resolutions tried for the links while the view moves, from sharp to coarse. The
 * view steps down when frames come slower than about 45 per second, and draws a
 * sharp frame as soon as it stops moving.
 */
const LINE_SCALES = [1, 0.5, 0.35];

/** The label of a node id: a note's name without folder or `.md`. */
export function nodeLabel(id: string, kind: number): string {
  if (kind === KIND_TAG || kind === KIND_UNRESOLVED) return id;
  const name = id.slice(id.lastIndexOf("/") + 1);
  return kind === KIND_NOTE && name.toLowerCase().endsWith(".md") ? name.slice(0, -3) : name;
}

/** Longest label drawn whole, in characters: a longer one is cut, and shown whole in a tooltip. */
export const LABEL_MAX = 30;

/** A label as drawn: cut at a word boundary near LABEL_MAX, with an ellipsis. */
export function shortLabel(label: string): string {
  if (label.length <= LABEL_MAX) return label;
  const cut = label.slice(0, LABEL_MAX - 1);
  const space = cut.lastIndexOf(" ");
  return `${(space >= LABEL_MAX / 2 ? cut.slice(0, space) : cut).trimEnd()}\u2026`;
}

/** Node size in world units: grows with the square root of the number of links. */
export function nodeRadius(kind: number, degree: number, scale: number): number {
  const base = kind === KIND_TAG ? 4.5 : kind === KIND_NOTE ? 4 : 3.2;
  return base * scale * (1 + 0.45 * Math.sqrt(degree));
}

let probe: HTMLElement | null = null;
/** Any CSS colour as RGBA in 0..1, via the browser's own parser. */
export function parseColor(css: string, fallback: Rgba): Rgba {
  if (!css.trim()) return fallback;
  probe ??= h("span", { style: "display:none" });
  if (!probe.isConnected) document.body.append(probe);
  probe.style.color = "";
  probe.style.color = css;
  if (!probe.style.color) return fallback;
  const v = getComputedStyle(probe).color;
  let m = /rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,/\s]+([\d.]+%?))?\s*\)/.exec(v);
  if (m) {
    const a = m[4] === undefined ? 1 : m[4].endsWith("%") ? parseFloat(m[4]) / 100 : parseFloat(m[4]);
    return [parseFloat(m[1]!) / 255, parseFloat(m[2]!) / 255, parseFloat(m[3]!) / 255, a];
  }
  m = /color\(srgb\s+([\d.e-]+)\s+([\d.e-]+)\s+([\d.e-]+)(?:\s*\/\s*([\d.]+%?))?\)/.exec(v);
  if (m) {
    const a = m[4] === undefined ? 1 : m[4].endsWith("%") ? parseFloat(m[4]) / 100 : parseFloat(m[4]);
    return [parseFloat(m[1]!), parseFloat(m[2]!), parseFloat(m[3]!), a];
  }
  return fallback;
}

interface Theme {
  note: Rgba;
  attachment: Rgba;
  unresolved: Rgba;
  tag: Rgba;
  line: Rgba;
  lineLit: Rgba;
  focus: Rgba;
  text: string;
  halo: string;
  font: string;
}

function readTheme(el: Element): Theme {
  const cs = getComputedStyle(el);
  const v = (name: string) => cs.getPropertyValue(name).trim();
  return {
    note: parseColor(v("--graph-note"), [0.45, 0.45, 0.45, 1]),
    attachment: parseColor(v("--graph-attachment"), [0.75, 0.55, 0.2, 1]),
    unresolved: parseColor(v("--graph-unresolved"), [0.6, 0.6, 0.6, 0.6]),
    tag: parseColor(v("--graph-tag"), [0.3, 0.6, 0.4, 1]),
    line: parseColor(v("--graph-line"), [0.5, 0.5, 0.5, 0.35]),
    lineLit: parseColor(v("--accent"), [0.2, 0.5, 0.9, 1]),
    focus: parseColor(v("--accent"), [0.2, 0.5, 0.9, 1]),
    text: v("--text") || "#222",
    halo: v("--bg") || "#fff",
    font: `12px ${v("--font-ui") || "sans-serif"}`,
  };
}

function percentile(v: number[], p: number): number {
  if (!v.length) return 0;
  const s = [...v].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))]!;
}

export class GraphCanvas {
  readonly el: HTMLElement;
  private canvas: HTMLCanvasElement;
  private overlay: HTMLCanvasElement;
  private live: HTMLElement;
  private empty: HTMLElement;
  private renderer: Renderer;
  private runner: LayoutRunner;
  private resizeObserver: ResizeObserver | null = null;

  // The graph.
  private ids: string[] = [];
  private kinds: Uint8Array = new Uint8Array(0);
  private groupOf: Int32Array = new Int32Array(0);
  private edges: Uint32Array = new Uint32Array(0);
  private neighbours: Uint32Array[] = [];
  private degree: Uint32Array = new Uint32Array(0);
  private radius: Float32Array = new Float32Array(0);
  private order: Uint32Array = new Uint32Array(0);
  private pos: Float32Array = new Float32Array(0);
  private index = new Map<string, number>();
  private gen = 0;
  private groupColors: string[] = [];
  private prefs: GraphPrefs | null = null;
  private labelWidths: Float32Array = new Float32Array(0);
  private theme: Theme;

  // View state.
  private cam: Camera = { x: 0, y: 0, zoom: 1 };
  /** Until the user moves the view, it keeps the whole graph in sight while it settles. */
  private follow = true;
  private hover = -1;
  private selected = -1;
  private center = -1;
  private drag: { i: number; pointer: number; sx: number; sy: number; moved: boolean; cam: Camera; ctrl: boolean } | null = null;
  private frame = 0;
  private alpha = 0;
  private lastTickMs = 0;
  private lastTicks = 0;
  private continuous = false;
  private quality = 0;
  private qualityFrames = 0;
  private intervalAvg = 0;
  private lastDrawAt = 0;
  private lastDrawEnd = -1e9;
  private requestedAt = 0;
  private sharpTimer = 0;
  private sharpNext = false;
  private frameTimes: number[] = [];
  private drawTimes: number[] = [];
  private glTimes: number[] = [];
  private labelTimes: number[] = [];
  private lastFrameAt = 0;
  private destroyed = false;

  constructor(
    private host: GraphCanvasHost,
    private opts: GraphCanvasOptions,
  ) {
    this.canvas = h("canvas", { class: "graph-gl", "aria-hidden": "true" });
    this.overlay = h("canvas", { class: "graph-labels", "aria-hidden": "true" });
    this.live = h("div", { class: "sr-only", "aria-live": "polite", role: "status" });
    this.empty = h("p", { class: "graph-empty muted", hidden: true }, t("graph.empty"));
    this.el = h(
      "div",
      {
        class: `graph-canvas${opts.local ? " is-local" : ""}`,
        tabindex: "0",
        role: "application",
        "aria-roledescription": t("graph.role"),
        "aria-label": t("graph.label", { n: 0, m: 0 }),
      },
      this.canvas,
      this.overlay,
      this.empty,
      this.live,
    );
    this.renderer = (opts.renderer ?? makeRenderer)(this.canvas);
    this.el.dataset.renderer = this.renderer.kind;
    // The end-to-end tests run their scripts in another world, where only the
    // DOM is shared: they ask through an attribute and an event, and read the
    // answer back from an attribute.
    this.el.addEventListener("tessella-probe", () => void this.probe(this.el.dataset.probeRequest ?? ""));
    this.runner = (opts.runner ?? makeRunner)();
    this.runner.onFrame = (f) => this.onLayout(f);
    this.theme = readTheme(document.documentElement);
    this.bindEvents();
    if (typeof ResizeObserver !== "undefined") {
      this.resizeObserver = new ResizeObserver(() => this.requestDraw());
      this.resizeObserver.observe(this.el);
    }
  }

  get size(): { nodes: number; links: number } {
    return { nodes: this.ids.length, links: this.edges.length >> 1 };
  }

  /** Positions by node id (tests, keeping a layout across reloads). */
  positionOf(id: string): [number, number] | null {
    const i = this.index.get(id);
    return i === undefined ? null : [this.pos[2 * i]!, this.pos[2 * i + 1]!];
  }

  get selectedId(): string | null {
    return this.selected >= 0 ? this.ids[this.selected]! : null;
  }

  get layoutAlpha(): number {
    return this.alpha;
  }

  /** Puts a new graph on screen, keeping the place of the nodes that were already there. */
  setData(data: GraphData, prefs: GraphPrefs): void {
    const n = data.ids.length;
    const oldIndex = this.index;
    const oldPos = this.pos;
    const oldSelected = this.selectedId;
    const oldCenter = this.center >= 0 ? this.ids[this.center] : undefined;
    this.ids = data.ids;
    this.kinds = Uint8Array.from(data.kinds);
    this.groupOf = Int32Array.from(data.groups);
    this.edges = Uint32Array.from(data.edges);
    // Another graph: learn again how fast it draws.
    this.quality = 0;
    this.qualityFrames = 0;
    this.index = new Map(data.ids.map((id, i) => [id, i]));
    this.neighbours = adjacency(n, this.edges);
    this.degree = Uint32Array.from(this.neighbours, (l) => l.length);
    this.groupColors = prefs.groups.map((g) => g.color);
    this.prefs = prefs;
    // Biggest nodes first: labels for hubs win the space.
    this.order = Uint32Array.from({ length: n }, (_, i) => i).sort((a, b) => this.degree[b]! - this.degree[a]! || a - b);
    this.labelWidths = new Float32Array(n).fill(-1);

    const start = new Float32Array(2 * n).fill(NaN);
    let known = 0;
    for (let i = 0; i < n; i++) {
      const j = oldIndex.get(data.ids[i]!);
      if (j !== undefined && 2 * j + 1 < oldPos.length) {
        start[2 * i] = oldPos[2 * j]!;
        start[2 * i + 1] = oldPos[2 * j + 1]!;
        known++;
      }
    }
    // A new node starts next to a node it is linked to, when there is one.
    if (known > 0) {
      for (let i = 0; i < n; i++) {
        if (!Number.isNaN(start[2 * i])) continue;
        for (const j of this.neighbours[i]!) {
          if (!Number.isNaN(start[2 * j])) {
            const a = (i * 2.399963) % (2 * Math.PI);
            start[2 * i] = start[2 * j]! + 8 * Math.cos(a);
            start[2 * i + 1] = start[2 * j + 1]! + 8 * Math.sin(a);
            break;
          }
        }
      }
    }
    this.pos = Float32Array.from(start, (v, k) => (Number.isNaN(v) ? seedPosition(k >> 1)[k & 1]! : v));
    this.radius = new Float32Array(n);
    this.applySizes();
    this.renderer.setGraph(this.radius, this.colors(), this.edges);
    this.renderer.setPositions(this.pos);
    this.selected = oldSelected ? (this.index.get(oldSelected) ?? -1) : -1;
    this.center = oldCenter ? (this.index.get(oldCenter) ?? -1) : -1;
    this.hover = -1;
    this.gen++;
    const mostlyKnown = n > 0 && known / n > 0.8;
    if (!mostlyKnown) this.follow = true;
    this.runner.post({ type: "start", gen: this.gen, n, edges: this.edges, start: this.pos, forces: forcesOf(prefs), alpha: mostlyKnown ? 0.3 : 1 });
    this.empty.hidden = n > 0;
    this.el.setAttribute("aria-label", t(this.opts.local ? "graph.localLabel" : "graph.label", { n, m: this.edges.length >> 1 }));
    this.updateHighlight();
    if (this.follow) this.fitNow();
    this.requestDraw();
  }

  /** New forces, sizes or colours without changing the graph. */
  setPrefs(prefs: GraphPrefs): void {
    const before = this.prefs;
    this.prefs = prefs;
    this.groupColors = prefs.groups.map((g) => g.color);
    if (!before || before.repel !== prefs.repel || before.linkDistance !== prefs.linkDistance || before.gravity !== prefs.gravity) {
      this.runner.post({ type: "forces", gen: this.gen, forces: forcesOf(prefs) });
    }
    this.applySizes();
    this.renderer.setRadius(this.radius);
    this.renderer.setColors(this.colors());
    this.requestDraw();
  }

  /** Re-reads the theme colours (after a theme or accent change). */
  restyle(): void {
    this.theme = readTheme(document.documentElement);
    this.labelWidths.fill(-1);
    this.renderer.setColors(this.colors());
    this.requestDraw();
  }

  /** The note the local graph is about: drawn with a ring and kept in view. */
  setCenter(id: string | null): void {
    this.center = id === null ? -1 : (this.index.get(id) ?? -1);
    this.updateHighlight();
    this.requestDraw();
  }

  /** Selects a node (as if reached with the keyboard) and announces it. */
  select(id: string): boolean {
    const i = this.index.get(id);
    if (i === undefined) return false;
    this.selectIndex(i);
    return true;
  }

  fitNow(): void {
    const { w, h: hh } = this.box();
    this.cam = fit(this.pos, w, hh, this.opts.local ? 24 : 48, undefined, FIT_LABEL_SPACE);
    this.requestDraw();
  }

  /** Fits the view and keeps it fitted while the layout settles. */
  refit(): void {
    this.follow = true;
    this.fitNow();
  }

  reheat(): void {
    this.runner.post({ type: "reheat", gen: this.gen, alpha: 1 });
  }

  /**
   * Draws continuously for `ms` and measures each frame, the GPU included
   * (benchmarks). The layout keeps running meanwhile if it has not settled.
   */
  async bench(ms: number): Promise<FrameStats> {
    this.continuous = true;
    this.frameTimes = [];
    this.drawTimes = [];
    this.glTimes = [];
    this.labelTimes = [];
    this.lastFrameAt = 0;
    this.requestDraw();
    const t0 = performance.now();
    await new Promise((r) => setTimeout(r, ms));
    this.continuous = false;
    const seconds = (performance.now() - t0) / 1000;
    const frames = this.drawTimes.length;
    return {
      frames,
      seconds,
      fps: frames / seconds,
      drawP50: percentile(this.drawTimes, 50),
      drawP95: percentile(this.drawTimes, 95),
      intervalP95: percentile(this.frameTimes, 95),
      glP50: percentile(this.glTimes, 50),
      labelsP50: percentile(this.labelTimes, 50),
      lineScale: LINE_SCALES[this.quality]!,
    };
  }

  /** Answers a test probe: "stats", "bench:<ms>" or "position:<id>". */
  private async probe(request: string): Promise<void> {
    const colon = request.indexOf(":");
    const what = colon < 0 ? request : request.slice(0, colon);
    const arg = colon < 0 ? "" : request.slice(colon + 1);
    let out: unknown = null;
    if (what === "stats") out = { size: this.size, selected: this.selectedId, alpha: this.alpha, layout: this.layoutStats(), renderer: this.renderer.kind, links: this.renderer.counters?.() ?? null };
    else if (what === "bench") out = await this.bench(Number(arg) || 1000);
    else if (what === "position") out = this.positionOf(arg);
    this.el.dataset.probe = JSON.stringify({ request, out });
  }

  /** Layout cost of the last frame received: ticks and milliseconds. */
  layoutStats(): { ticks: number; ms: number; alpha: number; inWorker: boolean } {
    return { ticks: this.lastTicks, ms: this.lastTickMs, alpha: this.alpha, inWorker: this.runner.inWorker };
  }

  focus(): void {
    this.el.focus();
  }

  destroy(): void {
    this.destroyed = true;
    if (this.tipShown) hideTip();
    clearTimeout(this.sharpTimer);
    if (this.frame) cancelAnimationFrame(this.frame);
    this.resizeObserver?.disconnect();
    this.runner.destroy();
    this.renderer.destroy();
    this.el.remove();
  }

  // ---------- internals ----------

  private box(): { w: number; h: number } {
    return { w: Math.max(1, this.el.clientWidth), h: Math.max(1, this.el.clientHeight) };
  }

  private applySizes(): void {
    const scale = this.prefs?.nodeSize ?? 1;
    for (let i = 0; i < this.ids.length; i++) this.radius[i] = nodeRadius(this.kinds[i]!, this.degree[i]!, scale);
  }

  private colors(): Uint8Array {
    const n = this.ids.length;
    const out = new Uint8Array(4 * n);
    const groups = this.groupColors.map((c) => parseColor(c, this.theme.note));
    for (let i = 0; i < n; i++) {
      const k = this.kinds[i]!;
      const g = this.groupOf[i]!;
      const c = g >= 0 && groups[g] ? groups[g] : k === KIND_ATTACHMENT ? this.theme.attachment : k === KIND_UNRESOLVED ? this.theme.unresolved : k === KIND_TAG ? this.theme.tag : this.theme.note;
      out[4 * i] = Math.round(c[0] * 255);
      out[4 * i + 1] = Math.round(c[1] * 255);
      out[4 * i + 2] = Math.round(c[2] * 255);
      out[4 * i + 3] = Math.round(c[3] * 255);
    }
    return out;
  }

  private onLayout(f: LayoutFrame): void {
    if (f.gen !== this.gen || this.destroyed || f.positions.length !== this.pos.length) return;
    this.pos = f.positions;
    if (this.drag && this.drag.i >= 0 && this.drag.moved) {
      // Keep the dragged node under the pointer whatever the layout says.
      const [wx, wy] = this.dragWorld;
      this.pos[2 * this.drag.i] = wx;
      this.pos[2 * this.drag.i + 1] = wy;
    }
    if (this.alpha >= ALPHA_MIN && f.alpha < ALPHA_MIN) this.sharpNext = true;
    this.alpha = f.alpha;
    this.lastTicks = f.ticks;
    this.lastTickMs = f.ms;
    this.renderer.setPositions(this.pos);
    if (this.follow) {
      const { w, h: hh } = this.box();
      const target = fit(this.pos, w, hh, this.opts.local ? 24 : 48, undefined, FIT_LABEL_SPACE);
      // Ease towards the fitted view so the camera does not jump; once the
      // layout has settled, land exactly on it (easing alone stops short).
      this.cam = f.alpha < ALPHA_MIN ? target : { x: this.cam.x + (target.x - this.cam.x) * 0.25, y: this.cam.y + (target.y - this.cam.y) * 0.25, zoom: this.cam.zoom * Math.pow(target.zoom / this.cam.zoom, 0.25) };
    }
    this.requestDraw();
  }

  private dragWorld: [number, number] = [0, 0];

  requestDraw(): void {
    if (this.frame || this.destroyed) return;
    this.requestedAt = performance.now();
    this.frame = requestAnimationFrame((now) => {
      this.frame = 0;
      this.draw(now);
      if (this.continuous) this.requestDraw();
    });
  }

  private draw(now: number): void {
    const { w, h: hh } = this.box();
    if (!this.el.isConnected || w < 2 || hh < 2) return;
    const dpr = window.devicePixelRatio || 1;
    const t0 = performance.now();
    const highlighting = this.hover >= 0 || this.selected >= 0;
    const { lineScale, moving } = this.adaptQuality(now);
    this.renderer.draw(this.cam, w, hh, dpr, { line: this.theme.line, lineLit: this.theme.lineLit, focus: this.theme.focus, dim: 0.25, highlighting, lineScale, moving, maxLinks: this.quality >= 2 ? 60_000 : Infinity });
    let t1 = 0;
    if (this.continuous) {
      this.renderer.finish();
      t1 = performance.now();
    }
    this.drawLabels(w, hh, dpr);
    if (this.continuous) {
      const t2 = performance.now();
      this.glTimes.push(t1 - t0);
      this.labelTimes.push(t2 - t1);
      this.drawTimes.push(t2 - t0);
      if (this.lastFrameAt) this.frameTimes.push(now - this.lastFrameAt);
      this.lastFrameAt = now;
    }
    this.lastDrawEnd = performance.now();
    if (moving && this.alpha < ALPHA_MIN) {
      // The renderer may draw approximately while moving: an exact frame follows
      // once no other frame has been asked for (counted from the end of this one).
      // While the layout runs, its last frame is the exact one (see onLayout).
      clearTimeout(this.sharpTimer);
      this.sharpTimer = window.setTimeout(() => {
        this.sharpNext = true;
        this.requestDraw();
      }, 120);
    }
  }

  /**
   * The links' resolution for this frame. A frame is part of a movement while the
   * layout runs, or when it was asked for right after the previous one ended (drag,
   * zoom); frame intervals are measured during movements only.
   */
  private adaptQuality(now: number): { lineScale: number; moving: boolean } {
    const moving = !this.sharpNext && (this.alpha >= ALPHA_MIN || this.requestedAt - this.lastDrawEnd < 40);
    this.sharpNext = false;
    if (moving && this.lastDrawAt > 0 && this.edges.length > 4000) {
      const interval = now - this.lastDrawAt;
      this.intervalAvg = this.qualityFrames ? this.intervalAvg * 0.8 + interval * 0.2 : interval;
      this.qualityFrames++;
      // Very slow frames step down sooner: waiting six of them would take seconds.
      if (this.qualityFrames >= (this.intervalAvg > 80 ? 2 : 6) && this.intervalAvg > 22 && this.quality < LINE_SCALES.length - 1) {
        this.quality++;
        this.qualityFrames = 0;
      }
    } else if (!moving) this.qualityFrames = 0;
    this.lastDrawAt = now;
    return { lineScale: moving ? LINE_SCALES[this.quality]! : 1, moving };
  }

  private textWidth(ctx: CanvasRenderingContext2D, i: number): number {
    let w = this.labelWidths[i]!;
    if (w < 0) {
      w = ctx.measureText(shortLabel(nodeLabel(this.ids[i]!, this.kinds[i]!))).width;
      this.labelWidths[i] = w;
    }
    return w;
  }

  private drawLabels(w: number, hh: number, dpr: number): void {
    const pw = Math.round(w * dpr);
    const ph = Math.round(hh * dpr);
    if (this.overlay.width !== pw || this.overlay.height !== ph) {
      this.overlay.width = pw;
      this.overlay.height = ph;
    }
    const ctx = this.overlay.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, pw, ph);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.font = this.theme.font;
    const always: number[] = [];
    for (const i of [this.selected, this.hover, this.center]) if (i >= 0 && !always.includes(i)) always.push(i);
    const focusNode = this.hover >= 0 ? this.hover : this.selected;
    if (focusNode >= 0) for (const j of this.neighbours[focusNode] ?? []) if (always.length < 60) always.push(j);
    const placed = placeLabels({
      pos: this.pos,
      radius: this.radius,
      order: this.order,
      cam: this.cam,
      w,
      h: hh,
      minZoom: this.prefs?.labelZoom ?? 1.2,
      always,
      max: this.opts.local ? 80 : 250,
      lineHeight: 14,
      textWidth: (i) => this.textWidth(ctx, i),
    });
    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    ctx.lineJoin = "round";
    ctx.lineWidth = 3;
    ctx.strokeStyle = this.theme.halo;
    ctx.fillStyle = this.theme.text;
    for (const l of placed) {
      const label = shortLabel(nodeLabel(this.ids[l.i]!, this.kinds[l.i]!));
      ctx.strokeText(label, l.x, l.y);
      ctx.fillText(label, l.x, l.y);
    }
  }

  /** Node states and lit links for the hovered or selected node (or the local centre). */
  private updateHighlight(): void {
    const n = this.ids.length;
    const states = new Uint8Array(n);
    const focus = this.hover >= 0 ? this.hover : this.selected;
    const lit: number[] = [];
    if (focus >= 0) {
      states.fill(NodeState.Dim);
      states[focus] = NodeState.Focus;
      for (const j of this.neighbours[focus] ?? []) {
        states[j] = NodeState.Lit;
        lit.push(focus, j);
      }
    }
    // The open note keeps its own mark, filled with the accent, whatever is lit.
    if (this.center >= 0) states[this.center] = NodeState.Current;
    if (this.selected >= 0 && this.selected !== focus) states[this.selected] = NodeState.Focus;
    this.renderer.setHighlight(states, Uint32Array.from(lit));
  }

  private pointer(e: PointerEvent | WheelEvent | MouseEvent): [number, number] {
    const r = this.el.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  }

  private hit(sx: number, sy: number): number {
    const { w, h: hh } = this.box();
    const [wx, wy] = toWorld(this.cam, w, hh, sx, sy);
    return nodeAt(this.pos, this.radius, wx, wy, 4 / this.cam.zoom);
  }

  private setHover(i: number): void {
    if (i === this.hover) return;
    this.hover = i;
    this.canvas.style.cursor = i >= 0 ? "pointer" : "";
    this.overlay.style.cursor = this.canvas.style.cursor;
    this.showFullName(i);
    this.updateHighlight();
    this.requestDraw();
  }

  private tipShown = false;

  /** A cut label is shown whole in a tooltip while its node is pointed at. */
  private showFullName(i: number): void {
    const label = i >= 0 ? nodeLabel(this.ids[i]!, this.kinds[i]!) : "";
    if (label.length <= LABEL_MAX) {
      if (this.tipShown) hideTip();
      this.tipShown = false;
      return;
    }
    const { w, h: hh } = this.box();
    const [sx, sy] = toScreen(this.cam, w, hh, this.pos[2 * i]!, this.pos[2 * i + 1]!);
    const r = this.el.getBoundingClientRect();
    tipAt(label, r.left + sx, r.top + sy + this.radius[i]! * this.cam.zoom);
    this.tipShown = true;
  }

  private bindEvents(): void {
    const el = this.el;
    el.addEventListener("pointerdown", (e) => {
      if (e.button !== 0 && e.button !== 1) return;
      const [sx, sy] = this.pointer(e);
      const i = this.hit(sx, sy);
      this.drag = { i, pointer: e.pointerId, sx, sy, moved: false, cam: { ...this.cam }, ctrl: e.ctrlKey || e.metaKey || e.button === 1 };
      try {
        el.setPointerCapture(e.pointerId);
      } catch {
        // Synthetic events in tests have no active pointer.
      }
      el.focus({ preventScroll: true });
      e.preventDefault();
    });
    el.addEventListener("pointermove", (e) => {
      const [sx, sy] = this.pointer(e);
      const d = this.drag;
      if (!d) {
        this.setHover(this.hit(sx, sy));
        return;
      }
      if (!d.moved && Math.hypot(sx - d.sx, sy - d.sy) < 4) return;
      d.moved = true;
      const { w, h: hh } = this.box();
      if (d.i >= 0) {
        const [wx, wy] = toWorld(this.cam, w, hh, sx, sy);
        this.dragWorld = [wx, wy];
        this.pos[2 * d.i] = wx;
        this.pos[2 * d.i + 1] = wy;
        this.renderer.setPositions(this.pos);
        this.runner.post({ type: "drag", gen: this.gen, i: d.i, x: wx, y: wy });
      } else {
        this.follow = false;
        this.cam = { ...d.cam, x: d.cam.x - (sx - d.sx) / d.cam.zoom, y: d.cam.y - (sy - d.sy) / d.cam.zoom };
      }
      this.requestDraw();
    });
    const end = (e: PointerEvent, cancelled: boolean) => {
      const d = this.drag;
      if (!d || d.pointer !== e.pointerId) return;
      this.drag = null;
      if (d.i >= 0 && d.moved) this.runner.post({ type: "release", gen: this.gen, i: d.i });
      else if (d.i >= 0 && !cancelled) {
        this.selectIndex(d.i, false);
        this.host.activate(this.ids[d.i]!, this.kinds[d.i]!, d.ctrl);
      }
    };
    el.addEventListener("pointerup", (e) => end(e, false));
    el.addEventListener("pointercancel", (e) => end(e, true));
    el.addEventListener("pointerleave", () => {
      if (!this.drag) this.setHover(-1);
    });
    el.addEventListener("auxclick", (e) => e.preventDefault());
    el.addEventListener(
      "wheel",
      (e) => {
        e.preventDefault();
        const [sx, sy] = this.pointer(e);
        const { w, h: hh } = this.box();
        const factor = Math.exp(-e.deltaY * (e.deltaMode === 1 ? 0.05 : 0.0015));
        this.follow = false;
        this.cam = zoomAt(this.cam, w, hh, sx, sy, factor);
        this.requestDraw();
      },
      { passive: false },
    );
    el.addEventListener("dblclick", (e) => {
      const [sx, sy] = this.pointer(e);
      if (this.hit(sx, sy) < 0) this.refit();
    });
    el.addEventListener("keydown", (e) => this.onKey(e));
    el.addEventListener("focus", () => {
      if (this.selected < 0 && this.ids.length) {
        const start = this.center >= 0 ? this.center : this.order[0]!;
        this.selectIndex(start);
      }
    });
  }

  private onKey(e: KeyboardEvent): void {
    // Shortcuts with a modifier belong to the application (Ctrl+Enter opens in a new tab).
    if (e.altKey || ((e.ctrlKey || e.metaKey) && e.key !== "Enter")) return;
    const { w, h: hh } = this.box();
    const arrows: Record<string, Direction> = { ArrowLeft: "left", ArrowRight: "right", ArrowUp: "up", ArrowDown: "down" };
    const dir = arrows[e.key];
    if (dir && e.shiftKey) {
      const d = 60 / this.cam.zoom;
      const dx = dir === "left" ? -d : dir === "right" ? d : 0;
      const dy = dir === "up" ? -d : dir === "down" ? d : 0;
      this.follow = false;
      this.cam = { ...this.cam, x: this.cam.x + dx, y: this.cam.y + dy };
    } else if (dir) {
      if (!this.ids.length) return;
      if (this.selected < 0) this.selectIndex(this.center >= 0 ? this.center : this.order[0]!);
      else {
        const next = step(this.selected, dir, this.pos, this.neighbours[this.selected]!, this.ids.length);
        if (next >= 0) this.selectIndex(next);
        else this.say(t("graph.noFurther"));
      }
    } else if (e.key === "Enter" && this.selected >= 0) {
      this.host.activate(this.ids[this.selected]!, this.kinds[this.selected]!, e.ctrlKey || e.metaKey);
    } else if (e.key === "+" || e.key === "=") {
      this.follow = false;
      this.cam = zoomAt(this.cam, w, hh, w / 2, hh / 2, 1.25);
    } else if (e.key === "-" || e.key === "_") {
      this.follow = false;
      this.cam = zoomAt(this.cam, w, hh, w / 2, hh / 2, 0.8);
    } else if (e.key === "0") {
      this.refit();
    } else if (e.key === "Escape" && this.selected >= 0) {
      this.selected = -1;
      this.updateHighlight();
      this.say(t("graph.cleared"));
    } else return;
    e.preventDefault();
    e.stopPropagation();
    this.requestDraw();
  }

  private selectIndex(i: number, announce = true): void {
    this.selected = i;
    this.updateHighlight();
    // Keep the selection on screen.
    const { w, h: hh } = this.box();
    const sx = (this.pos[2 * i]! - this.cam.x) * this.cam.zoom + w / 2;
    const sy = (this.pos[2 * i + 1]! - this.cam.y) * this.cam.zoom + hh / 2;
    if (sx < 30 || sy < 30 || sx > w - 30 || sy > hh - 30) {
      this.follow = false;
      this.cam = { ...this.cam, x: this.pos[2 * i]!, y: this.pos[2 * i + 1]! };
    }
    if (announce) this.say(this.describe(i));
    this.requestDraw();
  }

  /** What a screen reader says about a node: name, kind, number of links and the first neighbours. */
  describe(i: number): string {
    const kind = this.kinds[i]!;
    const names = [...(this.neighbours[i] ?? [])].slice(0, 5).map((j) => nodeLabel(this.ids[j]!, this.kinds[j]!));
    const kindName = kind === KIND_NOTE ? "" : `${t(`graph.kind${kind}`)}, `;
    const more = (this.neighbours[i]?.length ?? 0) > names.length ? ", …" : "";
    const list = names.length ? `: ${names.join(", ")}${more}` : "";
    return t("graph.describe", { name: nodeLabel(this.ids[i]!, kind), kind: kindName, n: this.degree[i]!, list });
  }

  private say(text: string): void {
    // Re-set even when unchanged so it is read again.
    this.live.textContent = "";
    this.live.textContent = text;
  }
}

function forcesOf(p: GraphPrefs): Forces {
  return { repel: p.repel, linkDistance: p.linkDistance, gravity: p.gravity };
}
