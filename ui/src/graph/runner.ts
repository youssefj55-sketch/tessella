// Starts the layout in a worker, or on the main thread where workers are not
// available (tests, very old engines).

import { type LayoutFrame, type LayoutMessage, LayoutEngine } from "./engine";

export interface LayoutRunner {
  post(m: LayoutMessage): void;
  onFrame: ((f: LayoutFrame) => void) | null;
  readonly inWorker: boolean;
  destroy(): void;
}

class WorkerRunner implements LayoutRunner {
  onFrame: ((f: LayoutFrame) => void) | null = null;
  readonly inWorker = true;
  constructor(private worker: Worker) {
    worker.onmessage = (e: MessageEvent<LayoutFrame>) => this.onFrame?.(e.data);
  }
  post(m: LayoutMessage): void {
    this.worker.postMessage(m);
  }
  destroy(): void {
    this.worker.terminate();
    this.onFrame = null;
  }
}

export class InlineRunner implements LayoutRunner {
  onFrame: ((f: LayoutFrame) => void) | null = null;
  readonly inWorker = false;
  private engine = new LayoutEngine();
  private timer: ReturnType<typeof setTimeout> | null = null;
  post(m: LayoutMessage): void {
    if (this.engine.handle(m)) this.schedule();
  }
  private schedule(): void {
    if (this.timer !== null) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      // Short slices: this shares the thread with drawing and typing.
      const f = this.engine.step(6);
      if (f) this.onFrame?.(f);
      if (this.engine.running) this.schedule();
    }, 16);
  }
  destroy(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    this.engine.handle({ type: "stop" });
    this.onFrame = null;
  }
}

export function makeRunner(): LayoutRunner {
  try {
    if (typeof Worker !== "undefined") {
      return new WorkerRunner(new Worker(new URL("./layout.worker.ts", import.meta.url), { type: "module" }));
    }
  } catch {
    // Fall through to the main thread.
  }
  return new InlineRunner();
}
