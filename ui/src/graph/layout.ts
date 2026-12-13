// Force-directed layout of the graph: nodes push each other apart, links pull
// their ends together, and a weak pull keeps loose parts near the centre.
//
// Repulsion between all pairs is approximated with a quadtree (Barnes–Hut):
// a far-away cell acts as one body at its centre of mass, which makes a tick
// O(n log n). Everything lives in typed arrays so a tick allocates nothing
// once the tree pool has grown to size; this runs in a worker.

export interface Forces {
  /** Repulsion between nodes (multiplier). */
  repel: number;
  /** Rest length of links (multiplier). */
  linkDistance: number;
  /** Pull towards the centre (multiplier). */
  gravity: number;
}

export const DEFAULT_FORCES: Forces = { repel: 1, linkDistance: 1, gravity: 1 };

const CHARGE = -60;
const LINK_LENGTH = 36;
const GRAVITY = 0.03;
const KEEP_VELOCITY = 0.6;
/** Barnes–Hut accuracy: a cell of side s at distance d is one body when s/d < θ. */
const THETA2 = 0.9 * 0.9;
export const ALPHA_MIN = 0.002;
/** About 300 ticks from a cold start to rest. */
const ALPHA_DECAY = 1 - Math.pow(ALPHA_MIN, 1 / 300);
const MAX_DEPTH = 32;

/** Spiral start positions (golden angle) so the first frames already look tidy. */
export function seedPosition(i: number): [number, number] {
  const r = 10 * Math.sqrt(0.5 + i);
  const a = i * Math.PI * (3 - Math.sqrt(5));
  return [r * Math.cos(a), r * Math.sin(a)];
}

/** Undirected links without duplicates or loops, as two parallel arrays. */
export function uniqueLinks(n: number, edges: Uint32Array): [Uint32Array, Uint32Array] {
  const m = edges.length >> 1;
  const keys = new Float64Array(m);
  let k = 0;
  for (let e = 0; e < m; e++) {
    const a = edges[2 * e]!;
    const b = edges[2 * e + 1]!;
    if (a === b || a >= n || b >= n) continue;
    keys[k++] = a < b ? a * n + b : b * n + a;
  }
  const sorted = keys.subarray(0, k).sort();
  const src = new Uint32Array(k);
  const tgt = new Uint32Array(k);
  let u = 0;
  for (let i = 0; i < k; i++) {
    const key = sorted[i]!;
    if (i > 0 && key === sorted[i - 1]) continue;
    src[u] = Math.floor(key / n);
    tgt[u] = key - src[u]! * n;
    u++;
  }
  return [src.slice(0, u), tgt.slice(0, u)];
}

export class Simulation {
  readonly n: number;
  readonly x: Float64Array;
  readonly y: Float64Array;
  readonly vx: Float64Array;
  readonly vy: Float64Array;
  /** 1 where a node is held in place (dragged). */
  readonly fixed: Uint8Array;
  readonly src: Uint32Array;
  readonly tgt: Uint32Array;
  readonly degree: Uint32Array;
  private bias: Float64Array;
  private strength: Float64Array;
  alpha = 1;
  private forces: Forces = { ...DEFAULT_FORCES };
  private seed = 1;

  // Quadtree pool.
  private cap = 0;
  private qChild = new Int32Array(0);
  private qFirst = new Int32Array(0);
  private qLeaf = new Uint8Array(0);
  private qCount = new Float64Array(0);
  private qSx = new Float64Array(0);
  private qSy = new Float64Array(0);
  private qX = new Float64Array(0);
  private qY = new Float64Array(0);
  private qSize = new Float64Array(0);
  private qUsed = 0;
  private next: Int32Array;
  private stack: Int32Array = new Int32Array(1024);

  /** `start` holds interleaved x, y per node; NaN entries get a seed position. */
  constructor(n: number, edges: Uint32Array, start: Float32Array | null = null, forces: Forces = DEFAULT_FORCES) {
    this.n = n;
    this.x = new Float64Array(n);
    this.y = new Float64Array(n);
    this.vx = new Float64Array(n);
    this.vy = new Float64Array(n);
    this.fixed = new Uint8Array(n);
    this.next = new Int32Array(n);
    for (let i = 0; i < n; i++) {
      const sx = start?.[2 * i];
      const sy = start?.[2 * i + 1];
      if (sx !== undefined && sy !== undefined && Number.isFinite(sx) && Number.isFinite(sy)) {
        this.x[i] = sx;
        this.y[i] = sy;
      } else {
        const [px, py] = seedPosition(i);
        this.x[i] = px;
        this.y[i] = py;
      }
    }
    [this.src, this.tgt] = uniqueLinks(n, edges);
    this.degree = new Uint32Array(n);
    for (let e = 0; e < this.src.length; e++) {
      this.degree[this.src[e]!]!++;
      this.degree[this.tgt[e]!]!++;
    }
    const m = this.src.length;
    this.bias = new Float64Array(m);
    this.strength = new Float64Array(m);
    for (let e = 0; e < m; e++) {
      const ds = this.degree[this.src[e]!]!;
      const dt = this.degree[this.tgt[e]!]!;
      this.bias[e] = ds / (ds + dt);
      this.strength[e] = 1 / Math.min(ds, dt);
    }
    this.setForces(forces);
  }

  setForces(f: Forces): void {
    this.forces = { ...f };
  }

  get settled(): boolean {
    return this.alpha < ALPHA_MIN;
  }

  /** Wakes the layout up (after a change or a drag). */
  reheat(alpha = 0.3): void {
    this.alpha = Math.max(this.alpha, alpha);
  }

  pin(i: number, x: number, y: number): void {
    if (i < 0 || i >= this.n) return;
    this.fixed[i] = 1;
    this.x[i] = x;
    this.y[i] = y;
    this.vx[i] = 0;
    this.vy[i] = 0;
  }

  unpin(i: number): void {
    if (i >= 0 && i < this.n) this.fixed[i] = 0;
  }

  /** Copies positions as interleaved x, y. */
  writePositions(out: Float32Array): void {
    for (let i = 0; i < this.n; i++) {
      out[2 * i] = this.x[i]!;
      out[2 * i + 1] = this.y[i]!;
    }
  }

  /** A small deterministic jitter so coincident nodes can separate. */
  private jiggle(): number {
    this.seed = (this.seed * 1664525 + 1013904223) >>> 0;
    return (this.seed / 4294967296 - 0.5) * 1e-6;
  }

  tick(): void {
    const { n, x, y, vx, vy, fixed } = this;
    const alpha = this.alpha;
    this.links(alpha);
    this.repulsion(alpha);
    const g = GRAVITY * this.forces.gravity * alpha;
    for (let i = 0; i < n; i++) {
      if (fixed[i]) {
        vx[i] = 0;
        vy[i] = 0;
        continue;
      }
      vx[i] = (vx[i]! - x[i]! * g) * KEEP_VELOCITY;
      vy[i] = (vy[i]! - y[i]! * g) * KEEP_VELOCITY;
      x[i]! += vx[i]!;
      y[i]! += vy[i]!;
    }
    this.alpha += (0 - this.alpha) * ALPHA_DECAY;
  }

  private links(alpha: number): void {
    const { x, y, vx, vy, src, tgt, bias, strength } = this;
    const length = LINK_LENGTH * this.forces.linkDistance;
    for (let e = 0; e < src.length; e++) {
      const s = src[e]!;
      const t = tgt[e]!;
      let dx = x[t]! + vx[t]! - x[s]! - vx[s]!;
      let dy = y[t]! + vy[t]! - y[s]! - vy[s]!;
      if (dx === 0 && dy === 0) {
        dx = this.jiggle();
        dy = this.jiggle();
      }
      const d = Math.sqrt(dx * dx + dy * dy);
      const k = ((d - length) / d) * alpha * strength[e]!;
      dx *= k;
      dy *= k;
      const b = bias[e]!;
      vx[t]! -= dx * b;
      vy[t]! -= dy * b;
      vx[s]! += dx * (1 - b);
      vy[s]! += dy * (1 - b);
    }
  }

  private grow(min: number): void {
    let cap = Math.max(64, this.cap);
    while (cap < min) cap *= 2;
    const keep = this.qUsed;
    const copyI = (a: Int32Array, size: number) => {
      const b = new Int32Array(size);
      b.set(a.subarray(0, Math.min(a.length, size)));
      return b;
    };
    const copyF = (a: Float64Array, size: number) => {
      const b = new Float64Array(size);
      b.set(a.subarray(0, Math.min(a.length, size)));
      return b;
    };
    const leaf = new Uint8Array(cap);
    leaf.set(this.qLeaf.subarray(0, keep));
    this.qChild = copyI(this.qChild, cap * 4);
    this.qFirst = copyI(this.qFirst, cap);
    this.qLeaf = leaf;
    this.qCount = copyF(this.qCount, cap);
    this.qSx = copyF(this.qSx, cap);
    this.qSy = copyF(this.qSy, cap);
    this.qX = copyF(this.qX, cap);
    this.qY = copyF(this.qY, cap);
    this.qSize = copyF(this.qSize, cap);
    this.cap = cap;
  }

  private newCell(x0: number, y0: number, size: number): number {
    if (this.qUsed >= this.cap) this.grow(this.qUsed + 1);
    const k = this.qUsed++;
    this.qChild.fill(-1, 4 * k, 4 * k + 4);
    this.qFirst[k] = -1;
    this.qLeaf[k] = 1;
    this.qX[k] = x0;
    this.qY[k] = y0;
    this.qSize[k] = size;
    return k;
  }

  /** Builds the quadtree and accumulates each cell's mass and centre. */
  private buildTree(): void {
    const { n, x, y, next } = this;
    let x0 = Infinity;
    let y0 = Infinity;
    let x1 = -Infinity;
    let y1 = -Infinity;
    for (let i = 0; i < n; i++) {
      if (x[i]! < x0) x0 = x[i]!;
      if (x[i]! > x1) x1 = x[i]!;
      if (y[i]! < y0) y0 = y[i]!;
      if (y[i]! > y1) y1 = y[i]!;
    }
    const size = Math.max(x1 - x0, y1 - y0, 1) * 1.0001 + 1e-9;
    this.qUsed = 0;
    if (this.cap < 2 * n + 1) this.grow(2 * n + 1);
    this.newCell(x0, y0, size);
    for (let p = 0; p < n; p++) {
      let k = 0;
      let depth = 0;
      const px = x[p]!;
      const py = y[p]!;
      for (;;) {
        if (this.qLeaf[k]) {
          const q = this.qFirst[k]!;
          if (q === -1) {
            this.qFirst[k] = p;
            next[p] = -1;
            break;
          }
          if (depth >= MAX_DEPTH || (x[q] === px && y[q] === py)) {
            next[p] = q;
            this.qFirst[k] = p;
            break;
          }
          // Split: the points already here move down one level.
          this.qFirst[k] = -1;
          this.qLeaf[k] = 0;
          const half = this.qSize[k]! / 2;
          const qx = x[q]! >= this.qX[k]! + half ? 1 : 0;
          const qy = y[q]! >= this.qY[k]! + half ? 1 : 0;
          const c = this.newCell(this.qX[k]! + qx * half, this.qY[k]! + qy * half, half);
          this.qChild[4 * k + qy * 2 + qx] = c;
          this.qFirst[c] = q;
          continue;
        }
        const half = this.qSize[k]! / 2;
        const qx = px >= this.qX[k]! + half ? 1 : 0;
        const qy = py >= this.qY[k]! + half ? 1 : 0;
        const slot = 4 * k + qy * 2 + qx;
        const c = this.qChild[slot]!;
        if (c === -1) {
          const nc = this.newCell(this.qX[k]! + qx * half, this.qY[k]! + qy * half, half);
          this.qChild[slot] = nc;
          this.qFirst[nc] = p;
          next[p] = -1;
          break;
        }
        k = c;
        depth++;
      }
    }
    // Children are created after their parent, so a backwards pass sums bottom-up.
    for (let k = this.qUsed - 1; k >= 0; k--) {
      let count = 0;
      let sx = 0;
      let sy = 0;
      if (this.qLeaf[k]) {
        for (let p = this.qFirst[k]!; p !== -1; p = next[p]!) {
          count++;
          sx += x[p]!;
          sy += y[p]!;
        }
      } else {
        for (let j = 0; j < 4; j++) {
          const c = this.qChild[4 * k + j]!;
          if (c === -1) continue;
          count += this.qCount[c]!;
          sx += this.qSx[c]!;
          sy += this.qSy[c]!;
        }
      }
      this.qCount[k] = count;
      this.qSx[k] = sx;
      this.qSy[k] = sy;
    }
  }

  private repulsion(alpha: number): void {
    if (this.n < 2) return;
    this.buildTree();
    const { n, x, y, vx, vy, next } = this;
    const charge = CHARGE * this.forces.repel * alpha;
    for (let i = 0; i < n; i++) {
      const xi = x[i]!;
      const yi = y[i]!;
      let fx = 0;
      let fy = 0;
      let top = 0;
      this.stack[top++] = 0;
      while (top > 0) {
        const k = this.stack[--top]!;
        const count = this.qCount[k]!;
        if (count === 0) continue;
        if (this.qLeaf[k]) {
          for (let j = this.qFirst[k]!; j !== -1; j = next[j]!) {
            if (j === i) continue;
            let dx = x[j]! - xi;
            let dy = y[j]! - yi;
            if (dx === 0 && dy === 0) {
              dx = this.jiggle();
              dy = this.jiggle();
            }
            let l = dx * dx + dy * dy;
            if (l < 1) l = Math.sqrt(l);
            const w = charge / l;
            fx += dx * w;
            fy += dy * w;
          }
          continue;
        }
        const s = this.qSize[k]!;
        const dx = this.qSx[k]! / count - xi;
        const dy = this.qSy[k]! / count - yi;
        let l = dx * dx + dy * dy;
        const inside = xi >= this.qX[k]! && xi < this.qX[k]! + s && yi >= this.qY[k]! && yi < this.qY[k]! + s;
        if (!inside && s * s < THETA2 * l) {
          if (l < 1) l = Math.sqrt(l);
          const w = (charge * count) / l;
          fx += dx * w;
          fy += dy * w;
          continue;
        }
        if (top + 4 > this.stack.length) {
          const bigger = new Int32Array(this.stack.length * 2);
          bigger.set(this.stack);
          this.stack = bigger;
        }
        for (let j = 0; j < 4; j++) {
          const c = this.qChild[4 * k + j]!;
          if (c !== -1) this.stack[top++] = c;
        }
      }
      vx[i]! += fx;
      vy[i]! += fy;
    }
  }

  /** Mean distance between linked nodes, and the mean link length divided by it (tests, benchmarks). */
  meanLinkLength(): number {
    let sum = 0;
    for (let e = 0; e < this.src.length; e++) {
      const s = this.src[e]!;
      const t = this.tgt[e]!;
      sum += Math.hypot(this.x[t]! - this.x[s]!, this.y[t]! - this.y[s]!);
    }
    return this.src.length ? sum / this.src.length : 0;
  }
}
