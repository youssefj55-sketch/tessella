// The layout loop, the same in a worker and (as a fallback) on the main
// thread: messages in, positions out. Each message carries the generation of
// the graph it is about, so answers for an older graph are dropped.

import { type Forces, Simulation } from "./layout";

export type LayoutMessage =
  | { type: "start"; gen: number; n: number; edges: Uint32Array; start: Float32Array | null; forces: Forces; alpha: number }
  | { type: "drag"; gen: number; i: number; x: number; y: number }
  | { type: "release"; gen: number; i: number }
  | { type: "forces"; gen: number; forces: Forces }
  | { type: "reheat"; gen: number; alpha: number }
  | { type: "stop" };

export interface LayoutFrame {
  type: "positions";
  gen: number;
  positions: Float32Array;
  alpha: number;
  /** Ticks run since the last frame, and the time they took (ms). */
  ticks: number;
  ms: number;
}

export class LayoutEngine {
  private sim: Simulation | null = null;
  private gen = -1;

  /** Applies a message; returns true when the loop should (keep) running. */
  handle(m: LayoutMessage): boolean {
    if (m.type === "stop") {
      this.sim = null;
      return false;
    }
    if (m.type === "start") {
      this.gen = m.gen;
      this.sim = new Simulation(m.n, m.edges, m.start, m.forces);
      this.sim.alpha = m.alpha;
      return true;
    }
    const sim = this.sim;
    if (!sim || m.gen !== this.gen) return false;
    if (m.type === "drag") {
      sim.pin(m.i, m.x, m.y);
      sim.reheat(0.3);
    } else if (m.type === "release") {
      sim.unpin(m.i);
    } else if (m.type === "forces") {
      sim.setForces(m.forces);
      sim.reheat(0.5);
    } else {
      sim.reheat(m.alpha);
    }
    return true;
  }

  get running(): boolean {
    return this.sim !== null && !this.sim.settled;
  }

  /** Runs ticks for about `budgetMs` (at least one) and returns the new positions. */
  step(budgetMs: number, now: () => number = () => performance.now()): LayoutFrame | null {
    const sim = this.sim;
    if (!sim) return null;
    const t0 = now();
    let ticks = 0;
    do {
      if (sim.settled) break;
      sim.tick();
      ticks++;
    } while (now() - t0 < budgetMs);
    const positions = new Float32Array(sim.n * 2);
    sim.writePositions(positions);
    return { type: "positions", gen: this.gen, positions, alpha: sim.alpha, ticks, ms: now() - t0 };
  }
}
