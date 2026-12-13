// Finding nodes: under the pointer, and the next one in a direction for
// keyboard navigation.

/** Index of the node whose disc contains (wx, wy) — the nearest centre wins — or -1. */
export function nodeAt(pos: Float32Array, radius: Float32Array, wx: number, wy: number, slack: number): number {
  let best = -1;
  let bestD = Infinity;
  const n = radius.length;
  for (let i = 0; i < n; i++) {
    const dx = pos[2 * i]! - wx;
    const dy = pos[2 * i + 1]! - wy;
    const d = dx * dx + dy * dy;
    const r = radius[i]! + slack;
    if (d <= r * r && d < bestD) {
      best = i;
      bestD = d;
    }
  }
  return best;
}

/** Neighbour lists (both directions) from interleaved edges. */
export function adjacency(n: number, edges: Uint32Array): Uint32Array[] {
  const deg = new Uint32Array(n);
  for (let e = 0; e < edges.length; e += 2) {
    const a = edges[e]!;
    const b = edges[e + 1]!;
    if (a === b || a >= n || b >= n) continue;
    deg[a]!++;
    deg[b]!++;
  }
  const out = Array.from({ length: n }, (_, i) => new Uint32Array(deg[i]!));
  const fill = new Uint32Array(n);
  for (let e = 0; e < edges.length; e += 2) {
    const a = edges[e]!;
    const b = edges[e + 1]!;
    if (a === b || a >= n || b >= n) continue;
    out[a]![fill[a]!++] = b;
    out[b]![fill[b]!++] = a;
  }
  return out.map((l) => Uint32Array.from(new Set(l)));
}

export type Direction = "left" | "right" | "up" | "down";
const ANGLE: Record<Direction, number> = { right: 0, down: Math.PI / 2, left: Math.PI, up: -Math.PI / 2 };

/**
 * The node to move to from `from` when an arrow key is pressed: a linked node
 * in that direction if there is one (closest in angle, then distance), else
 * the nearest node of the whole graph in that direction. -1 when none.
 */
export function step(from: number, dir: Direction, pos: Float32Array, neighbours: ArrayLike<number>, n: number): number {
  const fx = pos[2 * from]!;
  const fy = pos[2 * from + 1]!;
  const want = ANGLE[dir];
  const score = (i: number, cone: number): number => {
    const dx = pos[2 * i]! - fx;
    const dy = pos[2 * i + 1]! - fy;
    const d = Math.hypot(dx, dy);
    if (d === 0) return Infinity;
    let diff = Math.abs(Math.atan2(dy, dx) - want);
    if (diff > Math.PI) diff = 2 * Math.PI - diff;
    if (diff > cone) return Infinity;
    return d * (1 + 2 * diff);
  };
  let best = -1;
  let bestS = Infinity;
  for (let k = 0; k < neighbours.length; k++) {
    const i = neighbours[k]!;
    const s = score(i, (Math.PI * 4) / 9);
    if (s < bestS) {
      best = i;
      bestS = s;
    }
  }
  if (best !== -1) return best;
  for (let i = 0; i < n; i++) {
    if (i === from) continue;
    const s = score(i, Math.PI / 4);
    if (s < bestS) {
      best = i;
      bestS = s;
    }
  }
  return best;
}
