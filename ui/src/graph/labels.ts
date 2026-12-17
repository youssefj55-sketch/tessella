// Which names to draw: the important nodes first (most links), only those on
// screen and large enough, never two labels on top of each other, and never a
// label over another node's dot.

import { type Camera, toScreen } from "./camera";

/** On-screen radius (px) from which a node keeps its name at any zoom. */
const BIG = 12;
/** Dots kept clear of labels, at most: past that the view is zoomed out and few labels show. */
const MAX_DOTS = 4000;

export interface PlacedLabel {
  i: number;
  x: number;
  y: number;
  w: number;
}

export interface LabelInput {
  pos: Float32Array;
  radius: Float32Array;
  /** Node indices, most important first. */
  order: Uint32Array;
  cam: Camera;
  w: number;
  h: number;
  /** Zoom from which ordinary labels appear. */
  minZoom: number;
  /** Nodes always labelled when on screen (focus, hover, their neighbours), drawn first. */
  always: ArrayLike<number>;
  max: number;
  lineHeight: number;
  textWidth(i: number): number;
}

export function placeLabels(o: LabelInput): PlacedLabel[] {
  const out: PlacedLabel[] = [];
  const taken: [number, number, number, number][] = [];
  const cell = 64;
  const grid = new Map<number, number[]>();
  const key = (cx: number, cy: number) => cx * 65536 + cy;
  const free = (x0: number, y0: number, x1: number, y1: number): boolean => {
    for (let cx = Math.floor(x0 / cell); cx <= Math.floor(x1 / cell); cx++)
      for (let cy = Math.floor(y0 / cell); cy <= Math.floor(y1 / cell); cy++)
        for (const t of grid.get(key(cx, cy)) ?? []) {
          const b = taken[t]!;
          if (x0 < b[2] && x1 > b[0] && y0 < b[3] && y1 > b[1]) return false;
        }
    return true;
  };
  const take = (x0: number, y0: number, x1: number, y1: number): void => {
    const id = taken.length;
    taken.push([x0, y0, x1, y1]);
    for (let cx = Math.floor(x0 / cell); cx <= Math.floor(x1 / cell); cx++)
      for (let cy = Math.floor(y0 / cell); cy <= Math.floor(y1 / cell); cy++) {
        const k = key(cx, cy);
        const l = grid.get(k);
        if (l) l.push(id);
        else grid.set(k, [id]);
      }
  };
  // The dots on screen are taken first, so an ordinary label never covers one.
  const n = o.radius.length;
  let dots = 0;
  for (let i = 0; i < n && dots < MAX_DOTS; i++) {
    const [sx, sy] = toScreen(o.cam, o.w, o.h, o.pos[2 * i]!, o.pos[2 * i + 1]!);
    const r = o.radius[i]! * o.cam.zoom;
    if (r < 1 || sx + r < 0 || sx - r > o.w || sy + r < 0 || sy - r > o.h) continue;
    take(sx - r, sy - r, sx + r, sy + r);
    dots++;
  }
  const seen = new Set<number>();
  const tryPlace = (i: number, force: boolean): void => {
    if (seen.has(i) || out.length >= o.max) return;
    const [sx, sy] = toScreen(o.cam, o.w, o.h, o.pos[2 * i]!, o.pos[2 * i + 1]!);
    const r = o.radius[i]! * o.cam.zoom;
    if (sx < -200 || sx > o.w + 200 || sy < -50 || sy > o.h + 50) return;
    const tw = o.textWidth(i);
    const x0 = sx - tw / 2 - 2;
    const x1 = sx + tw / 2 + 2;
    // Under the dot, or over it when something already sits under.
    let y0 = sy + r + 2;
    if (!force && !free(x0, y0, x1, y0 + o.lineHeight)) y0 = sy - r - 2 - o.lineHeight;
    const y1 = y0 + o.lineHeight;
    if (x1 < 0 || x0 > o.w || y0 > o.h || y1 < 0) return;
    if (!force && !free(x0, y0, x1, y1)) return;
    seen.add(i);
    take(x0, y0, x1, y1);
    out.push({ i, x: sx, y: y0, w: tw });
  };
  for (let k = 0; k < o.always.length; k++) tryPlace(o.always[k]!, true);
  const zoomedIn = o.cam.zoom >= o.minZoom;
  for (let k = 0; k < o.order.length && out.length < o.max; k++) {
    const i = o.order[k]!;
    // Zoomed out, only the big hubs keep their names; `order` is by size, so stop at the first small one.
    if (!zoomedIn && o.radius[i]! * o.cam.zoom < BIG) break;
    tryPlace(i, false);
  }
  return out;
}
