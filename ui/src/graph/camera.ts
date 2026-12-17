// The view onto the graph: the world point at the centre of the canvas and
// the zoom (CSS pixels per world unit).

export interface Camera {
  x: number;
  y: number;
  zoom: number;
}

export const MIN_ZOOM = 0.002;
export const MAX_ZOOM = 40;

export function clampZoom(z: number): number {
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, z));
}

export function toScreen(c: Camera, w: number, h: number, x: number, y: number): [number, number] {
  return [(x - c.x) * c.zoom + w / 2, (y - c.y) * c.zoom + h / 2];
}

export function toWorld(c: Camera, w: number, h: number, sx: number, sy: number): [number, number] {
  return [(sx - w / 2) / c.zoom + c.x, (sy - h / 2) / c.zoom + c.y];
}

/** Zooms by `factor` keeping the world point under (sx, sy) where it is. */
export function zoomAt(c: Camera, w: number, h: number, sx: number, sy: number, factor: number): Camera {
  const [wx, wy] = toWorld(c, w, h, sx, sy);
  const zoom = clampZoom(c.zoom * factor);
  return { zoom, x: wx - (sx - w / 2) / zoom, y: wy - (sy - h / 2) / zoom };
}

/** The fitted view never zooms in further than this: a few notes stay a readable size. */
export const FIT_MAX_ZOOM = 3;
/** Room kept under the lowest node for its name (pixels). */
export const FIT_LABEL_SPACE = 20;

/** A camera showing every position (interleaved x, y), with a margin in pixels
 * and room for the names under the lowest nodes. */
export function fit(pos: Float32Array, w: number, h: number, margin = 40, only?: ArrayLike<number>, labelSpace = 0): Camera {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  const count = only ? only.length : pos.length >> 1;
  for (let k = 0; k < count; k++) {
    const i = only ? only[k]! : k;
    const x = pos[2 * i]!;
    const y = pos[2 * i + 1]!;
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    if (x < x0) x0 = x;
    if (x > x1) x1 = x;
    if (y < y0) y0 = y;
    if (y > y1) y1 = y;
  }
  if (x0 === Infinity) return { x: 0, y: 0, zoom: 1 };
  const bw = Math.max(x1 - x0, 1);
  const bh = Math.max(y1 - y0, 1);
  const zoom = clampZoom(Math.min(Math.max(w - 2 * margin, 10) / bw, Math.max(h - 2 * margin - labelSpace, 10) / bh, FIT_MAX_ZOOM));
  return { x: (x0 + x1) / 2, y: (y0 + y1) / 2 + labelSpace / 2 / zoom, zoom };
}
