// Measurements the page takes by itself, for scripts/bench/user-machine.sh,
// which runs the installed app on the user's own computer with no WebDriver.
// Only with TESSELLA_BENCH=1 and TESSELLA_BENCH_RUN=user (the app answers
// null otherwise, and this never starts).
//
// Typing: characters go in through the browser's own editing path
// (execCommand "insertText" in the focused editor, as an input method does),
// 10 a second, in the middle of the open note. A key's time runs from the
// insert to the second animation frame after it, as in scripts/bench/app.mjs;
// the system keyboard's own path is not in it.
// Graph: the whole-vault graph, opened with Ctrl+G; frame rate while its
// layout moves, then while the camera zooms over it (the graph's own probe).

import { EditorView } from "@codemirror/view";
import { api } from "./api";

const frame = () => new Promise<number>((r) => requestAnimationFrame(r));
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

function stats(xs: number[]): { n: number; p50: number; p95: number; p99: number; max: number; mean: number } {
  const s = [...xs].sort((a, b) => a - b);
  const at = (q: number) => s[Math.min(s.length - 1, Math.floor(q * s.length))] ?? 0;
  const r = (x: number) => Math.round(x * 10) / 10;
  return { n: s.length, p50: r(at(0.5)), p95: r(at(0.95)), p99: r(at(0.99)), max: r(s[s.length - 1] ?? 0), mean: r(s.reduce((a, b) => a + b, 0) / (s.length || 1)) };
}

async function until<T>(fn: () => T | null | undefined | false, ms: number): Promise<T> {
  const end = performance.now() + ms;
  for (;;) {
    const v = fn();
    if (v) return v;
    if (performance.now() > end) throw new Error("timed out");
    await sleep(20);
  }
}

async function typing(keys: number): Promise<Record<string, unknown>> {
  const content = await until(() => document.querySelector<HTMLElement>(".note-view:not([hidden]) .cm-content[contenteditable=true]"), 60_000);
  const view = EditorView.findFromDOM(content);
  if (!view) throw new Error("no editor");
  const lines = view.state.doc.lines;
  const mid = view.state.doc.line(Math.max(1, Math.floor(lines / 2)));
  view.focus();
  view.dispatch({ selection: { anchor: mid.to }, scrollIntoView: true });
  await sleep(1000);
  const twoFrames: number[] = [];
  const oneFrame: number[] = [];
  const text = "le chat dort sur le canapé ";
  for (let i = 0; i < keys; i++) {
    const t0 = performance.now();
    document.execCommand("insertText", false, text[i % text.length]);
    oneFrame.push((await frame()) - t0);
    twoFrames.push((await frame()) - t0);
    await sleep(Math.max(0, 100 - (performance.now() - t0)));
  }
  // Leave time for the last save (the vault is a throwaway one in /tmp).
  await sleep(1500);
  return { lines, keystrokes: keys, ms: stats(twoFrames), firstFrameMs: stats(oneFrame), method: "insertText in the editor, 10 per second, mid-note; insert to the second requestAnimationFrame (firstFrameMs: to the first)" };
}

async function graph(): Promise<Record<string, unknown>> {
  const t0 = performance.now();
  document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "g", code: "KeyG", ctrlKey: true, bubbles: true }));
  const canvas = await until(() => {
    const c = document.querySelector<HTMLElement>(".graph-view .graph-canvas");
    return c && /[1-9]/.test(c.getAttribute("aria-label") ?? "") ? c : null;
  }, 120_000);
  await frame();
  await frame();
  const openMs = performance.now() - t0;
  const probe = async (request: string): Promise<unknown> => {
    delete canvas.dataset.probe;
    canvas.dataset.probeRequest = request;
    canvas.dispatchEvent(new Event("tessella-probe"));
    const v = await until(() => canvas.dataset.probe, 600_000);
    return (JSON.parse(v) as { out: unknown }).out;
  };
  const size = ((await probe("stats")) as { size: unknown }).size;
  const moving = await probe("bench:5000");
  // The camera zooms in and out over the graph, as a wheel would.
  const r = canvas.getBoundingClientRect();
  let tick = 0;
  const zoom = setInterval(() => {
    tick++;
    canvas.dispatchEvent(new WheelEvent("wheel", { deltaY: Math.sin(tick / 10) * 40, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2, bubbles: true, cancelable: true }));
  }, 16);
  const camera = await probe("bench:5000");
  clearInterval(zoom);
  const gl = (() => {
    const c = document.createElement("canvas").getContext("webgl2");
    if (!c) return null;
    const d = c.getExtension("WEBGL_debug_renderer_info");
    // WebKit may answer a made-up renderer name here; the script also reads the GPU from the system.
    return { renderer: String(c.getParameter(d ? d.UNMASKED_RENDERER_WEBGL : c.RENDERER)), version: String(c.getParameter(c.VERSION)) };
  })();
  return { openMs: Math.round(openMs), size, moving, camera, gl, renderer: canvas.dataset.renderer ?? null };
}

/** Runs when the app was started for scripts/bench/user-machine.sh. */
export async function benchRun(): Promise<void> {
  const mode = await api.benchRun().catch(() => null);
  if (mode !== "user") return;
  const out: Record<string, unknown> = { window: { width: innerWidth, height: innerHeight, devicePixelRatio }, userAgent: navigator.userAgent };
  try {
    out.typing = await typing(300);
  } catch (e) {
    out.typingError = String(e);
  }
  try {
    out.graph = await graph();
  } catch (e) {
    out.graphError = String(e);
  }
  await api.benchReport(JSON.stringify(out));
}
