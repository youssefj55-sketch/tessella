// JSON Canvas 1.0 (https://jsoncanvas.org): reading, writing and geometry.
// The parsed objects are edited in place, so every key this app does not know
// (from the spec's future versions or from other apps) is written back as it
// was read. A file is written only after the user changes something.

export type Side = "top" | "right" | "bottom" | "left";
export type NodeType = "text" | "file" | "link" | "group";

export interface CNode {
  id: string;
  type: NodeType | string;
  x: number;
  y: number;
  width: number;
  height: number;
  color?: string;
  text?: string;
  file?: string;
  subpath?: string;
  url?: string;
  label?: string;
  background?: string;
  backgroundStyle?: string;
  [key: string]: unknown;
}

export interface CEdge {
  id: string;
  fromNode: string;
  toNode: string;
  fromSide?: Side;
  toSide?: Side;
  fromEnd?: "none" | "arrow";
  toEnd?: "none" | "arrow";
  color?: string;
  label?: string;
  [key: string]: unknown;
}

export interface CanvasDoc {
  nodes: CNode[];
  edges: CEdge[];
  [key: string]: unknown;
}

/** How the file was laid out, so that a save keeps its style. */
export interface Layout {
  indent: string | number | undefined;
  newline: boolean;
}

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface Point {
  x: number;
  y: number;
}

const SIDES: Side[] = ["top", "right", "bottom", "left"];

/** Parses a canvas file. An empty file is an empty canvas; broken JSON throws. */
export function parseCanvas(text: string): { doc: CanvasDoc; layout: Layout } {
  const layout: Layout = { indent: detectIndent(text), newline: text.endsWith("\n") };
  if (!text.trim()) return { doc: { nodes: [], edges: [] }, layout: { indent: "\t", newline: true } };
  const raw: unknown = JSON.parse(text);
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("not a JSON Canvas file: the top level is not an object");
  const doc = raw as CanvasDoc;
  if (doc.nodes === undefined) doc.nodes = [];
  if (doc.edges === undefined) doc.edges = [];
  if (!Array.isArray(doc.nodes) || !Array.isArray(doc.edges)) throw new Error("not a JSON Canvas file: nodes and edges must be lists");
  return { doc, layout };
}

export function serializeCanvas(doc: CanvasDoc, layout: Layout): string {
  return JSON.stringify(doc, null, layout.indent) + (layout.newline ? "\n" : "");
}

function detectIndent(text: string): string | number | undefined {
  const m = /\n([ \t]+)\S/.exec(text);
  if (!m) return text.includes("\n") ? "\t" : undefined;
  return m[1]!.startsWith("\t") ? "\t" : m[1]!.length;
}

/** Whether a node has what is needed to draw it; others are kept but not shown. */
export function drawable(n: unknown): n is CNode {
  if (!n || typeof n !== "object") return false;
  const o = n as Record<string, unknown>;
  return typeof o.id === "string" && typeof o.type === "string" && ["x", "y", "width", "height"].every((k) => typeof o[k] === "number" && Number.isFinite(o[k]));
}

export function validEdge(e: unknown, ids: Set<string>): e is CEdge {
  if (!e || typeof e !== "object") return false;
  const o = e as Record<string, unknown>;
  return typeof o.id === "string" && typeof o.fromNode === "string" && typeof o.toNode === "string" && ids.has(o.fromNode) && ids.has(o.toNode);
}

/** A new id, 16 hex digits, unique in `taken`. */
export function newId(taken: Set<string> = new Set()): string {
  for (;;) {
    const b = new Uint8Array(8);
    crypto.getRandomValues(b);
    const id = [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
    if (!taken.has(id)) return id;
  }
}

export function ids(doc: CanvasDoc): Set<string> {
  return new Set([...doc.nodes.map((n) => n.id), ...doc.edges.map((e) => e.id)]);
}

/** The CSS colour of a canvas colour: a preset "1" to "6" or a hex colour. */
export function cssColor(c: unknown): string | null {
  if (typeof c !== "string") return null;
  if (/^[1-6]$/.test(c)) return `var(--canvas-color-${c})`;
  if (/^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i.test(c)) return c;
  return null;
}

export function anchor(r: Rect, side: Side): Point {
  switch (side) {
    case "top":
      return { x: r.x + r.width / 2, y: r.y };
    case "bottom":
      return { x: r.x + r.width / 2, y: r.y + r.height };
    case "left":
      return { x: r.x, y: r.y + r.height / 2 };
    case "right":
      return { x: r.x + r.width, y: r.y + r.height / 2 };
  }
}

const NORMAL: Record<Side, Point> = { top: { x: 0, y: -1 }, bottom: { x: 0, y: 1 }, left: { x: -1, y: 0 }, right: { x: 1, y: 0 } };

/** The side of `r` that faces `p` most. */
export function sideToward(r: Rect, p: Point): Side {
  const cx = r.x + r.width / 2;
  const cy = r.y + r.height / 2;
  const dx = (p.x - cx) / Math.max(1, r.width);
  const dy = (p.y - cy) / Math.max(1, r.height);
  if (Math.abs(dx) > Math.abs(dy)) return dx > 0 ? "right" : "left";
  return dy > 0 ? "bottom" : "top";
}

export function center(r: Rect): Point {
  return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
}

/** The sides an edge leaves and reaches, as written or as they face. */
export function edgeSides(e: CEdge, from: Rect, to: Rect): [Side, Side] {
  const fs = SIDES.includes(e.fromSide as Side) ? e.fromSide! : sideToward(from, center(to));
  const ts = SIDES.includes(e.toSide as Side) ? e.toSide! : sideToward(to, center(from));
  return [fs, ts];
}

/** SVG path of an edge, with its middle point for the label. */
export function edgePath(from: Rect, fs: Side, to: Rect, ts: Side): { d: string; mid: Point; start: Point; startDir: Point; end: Point; endDir: Point } {
  const a = anchor(from, fs);
  const b = anchor(to, ts);
  const dist = Math.hypot(b.x - a.x, b.y - a.y);
  const k = Math.max(30, Math.min(150, dist / 2));
  const c1 = { x: a.x + NORMAL[fs].x * k, y: a.y + NORMAL[fs].y * k };
  const c2 = { x: b.x + NORMAL[ts].x * k, y: b.y + NORMAL[ts].y * k };
  const mid = { x: (a.x + 3 * c1.x + 3 * c2.x + b.x) / 8, y: (a.y + 3 * c1.y + 3 * c2.y + b.y) / 8 };
  return { d: `M${r(a.x)},${r(a.y)} C${r(c1.x)},${r(c1.y)} ${r(c2.x)},${r(c2.y)} ${r(b.x)},${r(b.y)}`, mid, start: a, startDir: { x: -NORMAL[fs].x, y: -NORMAL[fs].y }, end: b, endDir: { x: -NORMAL[ts].x, y: -NORMAL[ts].y } };
}

/**
 * An arrowhead as its own filled path, its point at `tip`, pointing along
 * `dir`. Drawn with the edge's colour (an SVG marker can't take it).
 */
export function arrowHead(tip: Point, dir: Point, size = 11): string {
  const len = Math.hypot(dir.x, dir.y) || 1;
  const ux = dir.x / len;
  const uy = dir.y / len;
  const bx = tip.x - ux * size;
  const by = tip.y - uy * size;
  const w = size * 0.45;
  return `M${r(tip.x)},${r(tip.y)} L${r(bx - uy * w)},${r(by + ux * w)} L${r(bx + uy * w)},${r(by - ux * w)} Z`;
}

const r = (n: number) => Math.round(n * 10) / 10;

/** The smallest rectangle holding all of `rects`. */
export function bounds(rects: Rect[]): Rect | null {
  if (!rects.length) return null;
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const n of rects) {
    x0 = Math.min(x0, n.x);
    y0 = Math.min(y0, n.y);
    x1 = Math.max(x1, n.x + n.width);
    y1 = Math.max(y1, n.y + n.height);
  }
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
}

export function contains(outer: Rect, inner: Rect): boolean {
  return inner.x >= outer.x && inner.y >= outer.y && inner.x + inner.width <= outer.x + outer.width && inner.y + inner.height <= outer.y + outer.height;
}

/** The nodes inside a group, which move with it. */
export function groupMembers(doc: CanvasDoc, group: CNode): CNode[] {
  return doc.nodes.filter((n) => n !== group && drawable(n) && contains(group, n));
}

/** Removes nodes and every edge that touches them; returns what was removed. */
export function removeNodes(doc: CanvasDoc, idsToGo: Set<string>): { nodes: CNode[]; edges: CEdge[] } {
  const nodes = doc.nodes.filter((n) => idsToGo.has(n.id));
  const edges = doc.edges.filter((e) => idsToGo.has(e.fromNode) || idsToGo.has(e.toNode) || idsToGo.has(e.id));
  doc.nodes = doc.nodes.filter((n) => !idsToGo.has(n.id));
  doc.edges = doc.edges.filter((e) => !edges.includes(e));
  return { nodes, edges };
}

/** Drawing order: groups first (behind), then the rest in file order. */
export function paintOrder(nodes: CNode[]): CNode[] {
  return [...nodes.filter((n) => n.type === "group"), ...nodes.filter((n) => n.type !== "group")];
}

/** Reading order for the keyboard: top to bottom, then left to right. */
export function readingOrder(nodes: CNode[]): CNode[] {
  return [...nodes].sort((a, b) => (Math.abs(a.y - b.y) < 20 ? a.x - b.x : a.y - b.y));
}

/** Snaps a value to the grid. */
export function snap(v: number, grid = 20): number {
  return Math.round(v / grid) * grid;
}

/** The text of a note's first heading (after its properties), or null. */
export function firstHeading(text: string): string | null {
  let body = text;
  const fm = /^---\r?\n[\s\S]*?\r?\n(?:---|\.\.\.)\s*(?:\r?\n|$)/.exec(body);
  if (fm) body = body.slice(fm[0].length);
  let fence = false;
  for (const line of body.split(/\r?\n/)) {
    if (/^\s{0,3}(```|~~~)/.test(line)) fence = !fence;
    if (fence) continue;
    const m = /^\s{0,3}#{1,6}\s+(.*?)(?:\s+#+)?\s*$/.exec(line);
    if (m) return m[1]!.trim();
  }
  return null;
}
