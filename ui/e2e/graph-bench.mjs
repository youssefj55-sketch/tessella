// Graph performance in the real application: opens a generated vault in the
// release binary (tauri-driver + WebKitWebDriver), shows the graph tab and
// measures how long the graph takes to appear and to settle, and the frame
// rate while it moves and while the camera moves.
//
//   xvfb-run -a -s "-screen 0 1600x1000x24" node ui/e2e/graph-bench.mjs VAULT [path/to/tessella]
//
// Results go to bench-results/graph-<notes>.json. Under Xvfb the GPU is
// Mesa's software rasteriser: frame rates on a real GPU are higher.

import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { holdDisplay } from "./harness.mjs";
holdDisplay();

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, "../..");
const vault = resolve(process.argv[2] ?? "");
const app = resolve(process.argv[3] ?? join(repo, "target/release/tessella"));
const manifest = JSON.parse(readFileSync(join(vault, "manifest.json"), "utf8"));
const base = mkdtempSync(join(tmpdir(), "tessella-graph-bench-"));
for (const d of ["config", "cache", "data"]) mkdirSync(join(base, d), { recursive: true });
const env = {
  ...process.env,
  XDG_CONFIG_HOME: join(base, "config"),
  XDG_CACHE_HOME: join(base, "cache"),
  XDG_DATA_HOME: join(base, "data"),
  // WebKit's own setting by default, as installed; GRAPH_NO_COMPOSITING=1 turns
  // accelerated compositing off like the end-to-end tests do.
  ...(process.env.GRAPH_NO_COMPOSITING ? { WEBKIT_DISABLE_COMPOSITING_MODE: "1" } : {}),
  LANG: "C.UTF-8",
};
const driver = spawn("tauri-driver", ["--native-driver", "/usr/bin/WebKitWebDriver"], { env, stdio: ["ignore", "inherit", "inherit"] });
const W = "http://127.0.0.1:4444";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let sid;
async function wd(method, path, body) {
  const r = await fetch(`${W}${path}`, { method, headers: { "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json();
  if (!r.ok) throw new Error(`${method} ${path}: ${JSON.stringify(j.value)}`);
  return j.value;
}
const s = (p) => `/session/${sid}${p}`;
const exec = (script, ...args) => wd("POST", s("/execute/sync"), { script, args });
const run = (script, ...args) => wd("POST", s("/execute/async"), { script, args });
async function until(what, fn, ms) {
  const end = Date.now() + ms;
  let last;
  while (Date.now() < end) {
    try {
      last = await fn();
      if (last) return last;
    } catch (e) {
      last = e;
    }
    await sleep(50);
  }
  throw new Error(`timed out: ${what} (${last instanceof Error ? last.message : JSON.stringify(last)})`);
}
const G = ".graph-view .graph-canvas";
async function probe(request) {
  await exec("const c = document.querySelector(arguments[0]); delete c.dataset.probe; c.dataset.probeRequest = arguments[1]; c.dispatchEvent(new Event('tessella-probe')); return true;", G, request);
  const answer = await until(`probe ${request}`, () => exec("const v = document.querySelector(arguments[0]).dataset.probe; return v ? JSON.parse(v) : false", G), 600000);
  return answer.out;
}

try {
  await until("tauri-driver", async () => (await fetch(`${W}/status`)).ok, 15000);
  const session = await wd("POST", "/session", { capabilities: { alwaysMatch: { "tauri:options": { application: app, args: [vault] } } } });
  sid = session.sessionId;
  await wd("POST", s("/window/rect"), { width: 1600, height: 1000 }).catch(() => undefined);
  await until("vault open", () => exec("return document.querySelector('[role=treeitem]') !== null"), 120000);
  await wd("POST", s("/timeouts"), { script: 600000 });
  // GRAPH_CSS: extra style rules, to find what the frame rate depends on.
  if (process.env.GRAPH_CSS) await exec("const st = document.createElement('style'); st.textContent = arguments[0]; document.head.append(st); return true;", process.env.GRAPH_CSS);
  const gl = await exec(`const c = document.createElement('canvas').getContext('webgl2'); if (!c) return null;
    const d = c.getExtension('WEBGL_debug_renderer_info'); return { renderer: c.getParameter(d ? d.UNMASKED_RENDERER_WEBGL : c.RENDERER), version: c.getParameter(c.VERSION) };`);
  // Open the graph and time it until the first frame that holds every node.
  const open = await run(`const done = arguments[arguments.length - 1];
    const t0 = performance.now();
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'g', code: 'KeyG', ctrlKey: true, bubbles: true }));
    const poll = () => {
      const c = document.querySelector('.graph-view .graph-canvas');
      const l = c && c.getAttribute('aria-label');
      if (l && /[1-9]/.test(l)) requestAnimationFrame(() => requestAnimationFrame(() => done({ ms: performance.now() - t0, label: l, renderer: c.dataset.renderer })));
      else setTimeout(poll, 5);
    };
    poll();`);
  const size = (await probe("stats")).size;
  const canvasBox = await exec("const c = document.querySelector('.graph-view .graph-canvas'); const r = c.getBoundingClientRect(); return { w: Math.round(r.width), h: Math.round(r.height), dpr: devicePixelRatio, inner: innerWidth + 'x' + innerHeight };");
  console.log(`graph shown: ${size.nodes} nodes, ${size.links} links in ${open.ms.toFixed(0)} ms (${open.renderer})`);
  // Frame rate while the layout still moves every node.
  const moving = await probe("bench:5000");
  const layout = (await probe("stats")).layout;
  console.log(`while laying out: ${moving.fps.toFixed(1)} fps, draw p50 ${moving.drawP50.toFixed(1)} ms (WebGL ${moving.glP50.toFixed(1)}, names ${moving.labelsP50.toFixed(1)}), p95 ${moving.drawP95.toFixed(1)} ms, links at ${moving.lineScale}×; layout ${layout.ms.toFixed(1)} ms for ${layout.ticks} ticks, worker ${layout.inWorker}`);
  // Time until the layout settles.
  const t1 = Date.now();
  const settle = await until("settled", async () => {
    const st = await probe("stats");
    return st.alpha < 0.002 && st;
  }, 300000).catch(async () => probe("stats"));
  console.log(`after settling: ${JSON.stringify((await probe("stats")).links)}`);
  const settledAfter = open.ms + moving.seconds * 1000 + (Date.now() - t1);
  console.log(`settled ${(settledAfter / 1000).toFixed(1)} s after opening (alpha ${settle.alpha.toFixed(4)})`);
  // Frame rate while the camera zooms over the settled graph.
  await exec(`const c = document.querySelector(arguments[0]); const r = c.getBoundingClientRect(); let t = 0;
    window.__zoom = setInterval(() => { t++; c.dispatchEvent(new WheelEvent('wheel', { deltaY: Math.sin(t / 10) * 40, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2, bubbles: true, cancelable: true })); }, 16); return true;`, G);
  const camera = await probe("bench:5000");
  await exec("clearInterval(window.__zoom); return true;");
  console.log(`links drawn so far: ${JSON.stringify((await probe("stats")).links)}`);
  console.log(`zooming a settled graph: ${camera.fps.toFixed(1)} fps, draw p50 ${camera.drawP50.toFixed(1)} ms (WebGL ${camera.glP50.toFixed(1)}, names ${camera.labelsP50.toFixed(1)}), p95 ${camera.drawP95.toFixed(1)} ms, links at ${camera.lineScale}×`);
  // Selecting a node with the keyboard highlights its links and neighbours.
  const select = await run(`const done = arguments[arguments.length - 1]; const c = document.querySelector('.graph-view .graph-canvas'); c.focus();
    const t0 = performance.now(); c.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    requestAnimationFrame(() => requestAnimationFrame(() => done({ ms: performance.now() - t0 })));`);
  console.log(`keyboard selection drawn in ${select.ms.toFixed(1)} ms`);
  const out = { date: new Date().toISOString(), vault: manifest, gl, compositing: !process.env.GRAPH_NO_COMPOSITING, window: "1600x1000", canvas: canvasBox, size, open, moving, layout, settledAfterMs: settledAfter, camera, select };
  mkdirSync(join(repo, "bench-results"), { recursive: true });
  writeFileSync(join(repo, `bench-results/graph-${manifest.notes}${process.env.GRAPH_NO_COMPOSITING ? "-nocompositing" : ""}.json`), JSON.stringify(out, null, 2));
} finally {
  if (sid) await wd("DELETE", `/session/${sid}`).catch(() => undefined);
  driver.kill();
  rmSync(base, { recursive: true, force: true });
}
