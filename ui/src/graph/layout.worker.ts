// Runs the graph layout off the main thread, so drawing stays smooth while a
// large graph settles.

import { type LayoutMessage, LayoutEngine } from "./engine";

const engine = new LayoutEngine();
let scheduled = false;

function loop(): void {
  scheduled = false;
  const frame = engine.step(12);
  if (frame) (self as unknown as Worker).postMessage(frame, [frame.positions.buffer]);
  if (engine.running) schedule();
}

function schedule(): void {
  if (scheduled) return;
  scheduled = true;
  setTimeout(loop, 0);
}

self.onmessage = (e: MessageEvent<LayoutMessage>) => {
  if (engine.handle(e.data)) schedule();
};
