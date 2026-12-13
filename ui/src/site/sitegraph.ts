// The graph of the published site, drawn on a 2D canvas: around the current
// note in the side column, or the whole site on graph.html. It reuses the
// layout, camera and keyboard picking of the application's graph view.

import { Simulation, ALPHA_MIN } from "../graph/layout";
import { fit, toScreen, toWorld, zoomAt, type Camera } from "../graph/camera";
import { adjacency, nodeAt, step, type Direction } from "../graph/pick";
import { loadScript, siteRoot } from "./load";
import { strings } from "./strings";

export interface SiteGraph {
  urls: string[];
  titles: string[];
  edges: Uint32Array;
  /** Index of the current note, or -1. */
  current: number;
}

/** The notes within `depth` links of `center`, renumbered from 0. */
export function neighbourhood(n: [string, string][], e: number[], center: number, depth: number): SiteGraph {
  const adj = adjacency(n.length, Uint32Array.from(e));
  const keep = new Map<number, number>([[center, 0]]);
  let frontier = [center];
  for (let d = 0; d < depth; d++) {
    const next: number[] = [];
    for (const i of frontier) {
      for (const j of adj[i]!) {
        if (!keep.has(j)) {
          keep.set(j, keep.size);
          next.push(j);
        }
      }
    }
    frontier = next;
  }
  const edges: number[] = [];
  for (let k = 0; k < e.length; k += 2) {
    const a = keep.get(e[k]!);
    const b = keep.get(e[k + 1]!);
    if (a !== undefined && b !== undefined) edges.push(a, b);
  }
  const urls: string[] = [];
  const titles: string[] = [];
  for (const [old, i] of keep) {
    urls[i] = n[old]![0];
    titles[i] = n[old]![1];
  }
  return { urls, titles, edges: Uint32Array.from(edges), current: 0 };
}

function cssColor(el: HTMLElement, name: string, fallback: string): string {
  return getComputedStyle(el).getPropertyValue(name).trim() || fallback;
}

export class GraphWidget {
  readonly canvas: HTMLCanvasElement;
  private readonly live: HTMLElement;
  private sim: Simulation;
  private pos: Float32Array;
  private radius: Float32Array;
  private adj: Uint32Array[];
  private cam: Camera = { x: 0, y: 0, zoom: 1 };
  private selected: number;
  private hover = -1;
  private frame = 0;
  private fitted = false;
  private userMoved = false;
  private drag: { x: number; y: number; cam: Camera } | null = null;

  constructor(
    readonly host: HTMLElement,
    readonly g: SiteGraph,
    label: string,
  ) {
    this.canvas = document.createElement("canvas");
    this.canvas.className = "site-graph-canvas";
    this.canvas.tabIndex = 0;
    this.canvas.setAttribute("role", "application");
    this.canvas.setAttribute("aria-roledescription", "graph");
    this.canvas.setAttribute("aria-label", label);
    this.live = document.createElement("p");
    this.live.className = "sr-only";
    this.live.setAttribute("aria-live", "polite");
    host.append(this.canvas, this.live);
    const n = g.urls.length;
    this.sim = new Simulation(n, g.edges);
    this.pos = new Float32Array(2 * n);
    this.radius = new Float32Array(n);
    this.adj = adjacency(n, g.edges);
    for (let i = 0; i < n; i++) this.radius[i] = 3 + Math.min(9, Math.sqrt(this.adj[i]!.length) * 1.6);
    this.selected = g.current;
    // Small graphs are laid out before the first frame: no wobble in the side column.
    const budget = performance.now() + 30;
    while (!this.sim.settled && n <= 400 && performance.now() < budget) this.sim.tick();
    this.sim.writePositions(this.pos);
    this.bind();
    this.schedule();
  }

  private size(): [number, number] {
    const r = this.canvas.getBoundingClientRect();
    return [Math.max(1, r.width), Math.max(1, r.height)];
  }

  private schedule(): void {
    if (!this.frame) this.frame = requestAnimationFrame(() => this.draw());
  }

  private draw(): void {
    this.frame = 0;
    if (!this.sim.settled) {
      const end = performance.now() + 10;
      do this.sim.tick();
      while (!this.sim.settled && performance.now() < end);
      this.sim.writePositions(this.pos);
    }
    const [w, h] = this.size();
    if (!this.userMoved && (!this.fitted || !this.sim.settled)) {
      this.cam = fit(this.pos, w, h, 24);
      this.fitted = true;
    }
    const dpr = window.devicePixelRatio || 1;
    const cw = Math.round(w * dpr);
    const ch = Math.round(h * dpr);
    if (this.canvas.width !== cw || this.canvas.height !== ch) {
      this.canvas.width = cw;
      this.canvas.height = ch;
    }
    const ctx = this.canvas.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const line = cssColor(this.host, "--graph-line", "rgba(120,120,120,0.35)");
    const node = cssColor(this.host, "--graph-node", "#777");
    const accent = cssColor(this.host, "--graph-current", "#3b6fd8");
    const text = cssColor(this.host, "--text", "#222");
    const lit = new Set<number>();
    const focus = this.hover >= 0 ? this.hover : this.selected;
    if (focus >= 0) for (const j of this.adj[focus]!) lit.add(j);
    const e = this.g.edges;
    ctx.lineWidth = 1;
    ctx.strokeStyle = line;
    ctx.beginPath();
    for (let k = 0; k < e.length; k += 2) {
      const [ax, ay] = toScreen(this.cam, w, h, this.pos[2 * e[k]!]!, this.pos[2 * e[k]! + 1]!);
      const [bx, by] = toScreen(this.cam, w, h, this.pos[2 * e[k + 1]!]!, this.pos[2 * e[k + 1]! + 1]!);
      ctx.moveTo(ax, ay);
      ctx.lineTo(bx, by);
    }
    ctx.stroke();
    const n = this.g.urls.length;
    const scale = Math.min(2, Math.max(0.5, this.cam.zoom));
    for (let i = 0; i < n; i++) {
      const [x, y] = toScreen(this.cam, w, h, this.pos[2 * i]!, this.pos[2 * i + 1]!);
      if (x < -20 || y < -20 || x > w + 20 || y > h + 20) continue;
      ctx.fillStyle = i === this.g.current || i === focus ? accent : node;
      ctx.globalAlpha = focus < 0 || i === focus || lit.has(i) ? 1 : 0.45;
      ctx.beginPath();
      ctx.arc(x, y, this.radius[i]! * scale, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
    ctx.fillStyle = text;
    ctx.font = "12px system-ui, sans-serif";
    ctx.textAlign = "center";
    const labels = n <= 60 || this.cam.zoom > 1.2;
    for (let i = 0; i < n; i++) {
      if (!(labels || i === focus || lit.has(i) || i === this.g.current)) continue;
      const [x, y] = toScreen(this.cam, w, h, this.pos[2 * i]!, this.pos[2 * i + 1]!);
      if (x < 0 || y < 0 || x > w || y > h) continue;
      ctx.fillText(this.g.titles[i]!, x, y + this.radius[i]! * scale + 13);
    }
    if (focus >= 0 && document.activeElement === this.canvas) {
      const [x, y] = toScreen(this.cam, w, h, this.pos[2 * focus]!, this.pos[2 * focus + 1]!);
      ctx.strokeStyle = accent;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(x, y, this.radius[focus]! * scale + 4, 0, Math.PI * 2);
      ctx.stroke();
    }
    if (!this.sim.settled) this.schedule();
  }

  private open(i: number): void {
    const url = this.g.urls[i];
    if (url !== undefined) window.location.href = siteRoot() + url.split("/").map(encodeURIComponent).join("/");
  }

  private at(ev: MouseEvent): number {
    const r = this.canvas.getBoundingClientRect();
    const [w, h] = this.size();
    const [wx, wy] = toWorld(this.cam, w, h, ev.clientX - r.left, ev.clientY - r.top);
    return nodeAt(this.pos, this.radius, wx, wy, 6 / this.cam.zoom);
  }

  private announce(i: number): void {
    this.live.textContent = strings().node(this.g.titles[i] ?? "", this.adj[i]?.length ?? 0);
  }

  private bind(): void {
    const c = this.canvas;
    c.addEventListener("mousemove", (ev) => {
      if (this.drag) {
        const [w, h] = this.size();
        const [ax, ay] = toWorld(this.drag.cam, w, h, this.drag.x, this.drag.y);
        const [bx, by] = toWorld(this.drag.cam, w, h, ev.clientX, ev.clientY);
        this.cam = { ...this.drag.cam, x: this.drag.cam.x - (bx - ax), y: this.drag.cam.y - (by - ay) };
        this.userMoved = true;
      } else {
        const i = this.at(ev);
        if (i !== this.hover) {
          this.hover = i;
          c.style.cursor = i >= 0 ? "pointer" : "grab";
          c.title = i >= 0 ? this.g.titles[i]! : "";
        }
      }
      this.schedule();
    });
    c.addEventListener("mouseleave", () => {
      this.hover = -1;
      this.drag = null;
      this.schedule();
    });
    c.addEventListener("mousedown", (ev) => {
      if (this.at(ev) < 0) this.drag = { x: ev.clientX, y: ev.clientY, cam: this.cam };
    });
    c.addEventListener("mouseup", (ev) => {
      const moved = this.drag && Math.hypot(ev.clientX - this.drag.x, ev.clientY - this.drag.y) > 3;
      this.drag = null;
      if (moved) return;
      const i = this.at(ev);
      if (i >= 0) this.open(i);
    });
    c.addEventListener(
      "wheel",
      (ev) => {
        ev.preventDefault();
        const r = c.getBoundingClientRect();
        const [w, h] = this.size();
        this.cam = zoomAt(this.cam, w, h, ev.clientX - r.left, ev.clientY - r.top, Math.exp(-ev.deltaY * 0.0015));
        this.userMoved = true;
        this.schedule();
      },
      { passive: false },
    );
    c.addEventListener("focus", () => {
      if (this.selected < 0 && this.g.urls.length) this.selected = 0;
      if (this.selected >= 0) this.announce(this.selected);
      this.schedule();
    });
    c.addEventListener("blur", () => this.schedule());
    c.addEventListener("keydown", (ev) => {
      if (ev.altKey || ev.ctrlKey || ev.metaKey) return;
      const dirs: Record<string, Direction> = { ArrowLeft: "left", ArrowRight: "right", ArrowUp: "up", ArrowDown: "down" };
      const dir = dirs[ev.key];
      if (dir && this.selected >= 0) {
        ev.preventDefault();
        const next = step(this.selected, dir, this.pos, this.adj[this.selected]!, this.g.urls.length);
        if (next >= 0) {
          this.selected = next;
          this.announce(next);
          const [w, h] = this.size();
          const [sx, sy] = toScreen(this.cam, w, h, this.pos[2 * next]!, this.pos[2 * next + 1]!);
          if (sx < 20 || sy < 20 || sx > w - 20 || sy > h - 20) {
            this.cam = { ...this.cam, x: this.pos[2 * next]!, y: this.pos[2 * next + 1]! };
            this.userMoved = true;
          }
          this.schedule();
        }
      } else if (ev.key === "Enter" && this.selected >= 0) {
        ev.preventDefault();
        this.open(this.selected);
      } else if (ev.key === "+" || ev.key === "-") {
        const [w, h] = this.size();
        this.cam = zoomAt(this.cam, w, h, w / 2, h / 2, ev.key === "+" ? 1.25 : 0.8);
        this.userMoved = true;
        this.schedule();
      } else if (ev.key === "0") {
        this.userMoved = false;
        this.fitted = false;
        this.schedule();
      }
    });
    if (typeof ResizeObserver !== "undefined") new ResizeObserver(() => this.schedule()).observe(c);
  }

  /** For tests: is the layout at rest. */
  get settled(): boolean {
    return this.sim.alpha < ALPHA_MIN;
  }
}

export async function setupGraphs(): Promise<void> {
  if (document.body.dataset.graph === "false") return;
  const local = document.querySelector<HTMLElement>(".aside-graph");
  const global = document.querySelector<HTMLElement>(".graph-host[data-global]");
  if (!local && !global) return;
  try {
    await loadScript("graph-data.js");
  } catch {
    return;
  }
  const data = window.TESSELLA_GRAPH;
  if (!data) return;
  const s = strings();
  if (global) {
    const g: SiteGraph = {
      urls: data.n.map((x) => x[0]),
      titles: data.n.map((x) => x[1]),
      edges: Uint32Array.from(data.e),
      current: -1,
    };
    new GraphWidget(global, g, s.globalGraphLabel(g.urls.length));
  }
  if (local) {
    const page = local.dataset.page ?? "";
    const center = data.n.findIndex((x) => x[0] === page);
    if (center < 0) return;
    const g = neighbourhood(data.n, data.e, center, 1);
    if (g.urls.length < 2) return;
    const box = document.createElement("div");
    box.className = "graph-host graph-local";
    local.querySelector("h2")?.after(box);
    new GraphWidget(box, g, s.graphLabel(g.titles[0]!, g.urls.length));
  }
}
