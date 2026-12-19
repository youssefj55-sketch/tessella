// Whole-application measurements of Tessella, as BENCHMARK_PROTOCOL.md §3
// describes them: start-up to the first editable note (cold and warm), memory
// at rest and under load (PSS of every process of the app, WebKit included),
// and typing latency (key event to the second painted frame).
//
//   xvfb-run -a node scripts/bench/app.mjs --vault /tmp/vault-10000 [--runs 10] [--idle 60]
//
// Needs the release build (target/release/tessella), tauri-driver and
// WebKitWebDriver for the typing and load parts. Cold starts empty the page
// cache, which needs root (directly or through sudo without a password);
// without it they are skipped and the result says so. Results go to
// bench-results/app-<notes>.json, raw numbers included.

import { execFileSync, spawn } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { cpus, release, tmpdir, totalmem } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { holdDisplay } from "../../ui/e2e/harness.mjs";
holdDisplay();

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : fallback;
};
const vaultSrc = resolve(arg("vault", "/tmp/vault-10000"));
const runs = Number(arg("runs", "10"));
const idleSeconds = Number(arg("idle", "60"));
const app = resolve(arg("app", join(repo, "target/release/tessella")));
const keystrokes = Number(arg("keys", "1000"));
// The long note of the typing test: 10 000 lines, as the project's goal says.
const longLines = Number(arg("lines", "10000"));
const outArg = arg("out", "");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

if (!existsSync(join(vaultSrc, "manifest.json"))) throw new Error(`${vaultSrc} is not a vault made by tessella-bench gen`);
const manifest = JSON.parse(readFileSync(join(vaultSrc, "manifest.json"), "utf8"));

// The benchmark types into a note, so it works on a copy of the vault.
const base = mkdtempSync(join(tmpdir(), "tessella-bench-app-"));
const vault = join(base, basename(vaultSrc));
cpSync(vaultSrc, vault, { recursive: true });
const notes = [];
(function walk(dir) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name.startsWith(".")) continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) walk(p);
    else if (e.name.endsWith(".md")) notes.push(p);
  }
})(vault);
notes.sort();
const first = notes[0];
// A long note for the typing test (10 000 lines by default).
const long = join(vault, "Bench long note.md");
writeFileSync(long, Array.from({ length: longLines }, (_, i) => (i % 25 === 0 ? `## Section ${i / 25}` : `Line ${i}: the quick brown fox jumps over the lazy dog, [[${basename(notes[i % notes.length], ".md")}]].`)).join("\n") + "\n");

// The vault is one the user has opened before, as a real user's would be:
// without it, a note opened from the file manager in a vault with no marker
// folder opens its own folder alone, and the run would measure that folder.
mkdirSync(join(base, "config", "tessella"), { recursive: true });
writeFileSync(join(base, "config", "tessella", "settings.json"), JSON.stringify({ recentVaults: [{ path: vault, openedAt: Date.now() }] }));

const env = {
  ...process.env,
  XDG_CONFIG_HOME: join(base, "config"),
  XDG_CACHE_HOME: join(base, "cache"),
  XDG_DATA_HOME: join(base, "data"),
  LANG: "C.UTF-8",
  TESSELLA_BENCH: "1",
};

// ---------- statistics ----------
function stats(xs) {
  const s = [...xs].sort((a, b) => a - b);
  if (!s.length) return null;
  const q = (p) => s[Math.min(s.length - 1, Math.floor(p * s.length))];
  const mean = s.reduce((a, b) => a + b, 0) / s.length;
  const sd = Math.sqrt(s.reduce((a, b) => a + (b - mean) ** 2, 0) / s.length);
  const median = s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
  const r = (x) => Math.round(x * 100) / 100;
  return { n: s.length, median: r(median), min: r(s[0]), max: r(s[s.length - 1]), mean: r(mean), sd: r(sd), p95: r(q(0.95)), p99: r(q(0.99)) };
}

// ---------- memory ----------
function children() {
  const map = new Map();
  for (const d of readdirSync("/proc")) {
    if (!/^\d+$/.test(d)) continue;
    try {
      const stat = readFileSync(`/proc/${d}/stat`, "utf8");
      const ppid = Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[1]);
      if (!map.has(ppid)) map.set(ppid, []);
      map.get(ppid).push(Number(d));
    } catch {
      /* gone */
    }
  }
  return map;
}
function tree(pid) {
  const map = children();
  const out = [];
  const todo = [pid];
  while (todo.length) {
    const p = todo.pop();
    out.push(p);
    todo.push(...(map.get(p) ?? []));
  }
  return out;
}
/** Sum of the proportional set size of `pid` and all its descendants, in MiB. */
function pss(pid) {
  let kb = 0;
  const procs = [];
  for (const p of tree(pid)) {
    try {
      const m = /^Pss:\s+(\d+) kB/m.exec(readFileSync(`/proc/${p}/smaps_rollup`, "utf8"));
      if (!m) continue;
      kb += Number(m[1]);
      procs.push({ pid: p, name: readFileSync(`/proc/${p}/comm`, "utf8").trim(), pssMiB: Math.round(Number(m[1]) / 10.24) / 100 });
    } catch {
      /* gone, or a kernel thread */
    }
  }
  return { mib: Math.round(kb / 10.24) / 100, procs };
}

// ---------- start-up ----------
let root = process.getuid?.() === 0;
if (!root) {
  try {
    execFileSync("sudo", ["-n", "true"], { stdio: "ignore" });
    root = "sudo";
  } catch {
    root = false;
  }
}
function dropCaches() {
  const cmd = "sync; echo 3 > /proc/sys/vm/drop_caches";
  if (root === true) execFileSync("sh", ["-c", cmd]);
  else execFileSync("sudo", ["-n", "sh", "-c", cmd]);
}

/** Launches the app on `file`; resolves when it reports an editable note. */
function launch(file, keepFor = 0) {
  return new Promise((resolveRun, reject) => {
    const t0 = Date.now();
    const child = spawn(app, [file], { env, stdio: ["ignore", "pipe", "ignore"] });
    let out = "";
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error("no editable note after 120 s"));
    }, 120_000);
    child.stdout.on("data", async (b) => {
      out += b;
      const m = /tessella-bench editable (\d+)/.exec(out);
      if (!m || timer._done) return;
      timer._done = true;
      clearTimeout(timer);
      const ms = Number(m[1]) - t0;
      let memory = null;
      if (keepFor) {
        await sleep(keepFor * 1000);
        memory = pss(child.pid);
      }
      child.kill("SIGTERM");
      await new Promise((r) => (child.exitCode !== null ? r() : child.once("exit", r)));
      resolveRun({ ms, memory });
    });
    child.once("error", reject);
  });
}

const result = {
  date: new Date().toISOString(),
  commit: execFileSync("git", ["-C", repo, "rev-parse", "--short", "HEAD"], { encoding: "utf8" }).trim(),
  machine: { cpu: cpus()[0]?.model, cores: cpus().length, ramGiB: Math.round(totalmem() / 2 ** 30), kernel: release(), display: process.env.DISPLAY ? (process.env.WAYLAND_DISPLAY ? "wayland" : "x11") : "none" },
  vault: { notes: manifest.notes ?? notes.length, links: manifest.links, bytes: manifest.bytes },
  runs,
};

console.log(`vault: ${notes.length} notes; ${runs} runs`);
// First launch: builds the index, as a user's first opening does, and stays
// open long enough for the app to write it to disk (3 s after opening).
const firstOpen = await launch(first, 10);
result.firstOpenMs = firstOpen.ms;
console.log(`first opening (index built): ${firstOpen.ms} ms`);
// Proof that the whole vault was opened, not a folder of it: one vault in the
// cache, and its index holds every note.
{
  const dir = join(base, "cache", "tessella", "vaults");
  const ids = existsSync(dir) ? readdirSync(dir) : [];
  const file = ids.length === 1 ? join(dir, ids[0], "index.bin") : null;
  result.indexCacheBytes = file && existsSync(file) ? statSync(file).size : null;
  if (ids.length !== 1 || !result.indexCacheBytes) throw new Error(`expected one vault index in the cache, found ${ids.length}`);
  console.log(`index cache: ${result.indexCacheBytes} bytes`);
}

const warm = [];
for (let i = 0; i < runs; i++) warm.push((await launch(first)).ms);
result.startWarmMs = { ...stats(warm), raw: warm };
console.log("warm start:", result.startWarmMs);

if (root) {
  const cold = [];
  const idle = [];
  for (let i = 0; i < runs; i++) {
    dropCaches();
    const r = await launch(first, idleSeconds);
    cold.push(r.ms);
    idle.push(r.memory.mib);
    if (i === 0) result.idleProcesses = r.memory.procs;
  }
  result.startColdMs = { ...stats(cold), raw: cold };
  result.idlePssMiB = { ...stats(idle), raw: idle, afterSeconds: idleSeconds };
  console.log("cold start:", result.startColdMs);
  console.log(`memory at rest after ${idleSeconds} s:`, result.idlePssMiB);
} else {
  result.startColdMs = { skipped: "emptying the page cache needs root" };
  const idle = [];
  for (let i = 0; i < runs; i++) idle.push((await launch(first, idleSeconds)).memory.mib);
  result.idlePssMiB = { ...stats(idle), raw: idle, afterSeconds: idleSeconds };
}

// ---------- typing latency and memory under load (WebDriver) ----------
const driver = spawn("tauri-driver", ["--native-driver", "/usr/bin/WebKitWebDriver"], { env, stdio: ["ignore", "ignore", "ignore"] });
const W = "http://127.0.0.1:4444";
async function wd(method, path, body) {
  const r = await fetch(`${W}${path}`, { method, headers: { "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json();
  if (!r.ok) throw new Error(`${method} ${path}: ${JSON.stringify(j.value)}`);
  return j.value;
}
async function until(what, fn, ms = 30000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try {
      const v = await fn();
      if (v) return v;
    } catch {
      /* not yet */
    }
    await sleep(100);
  }
  throw new Error(`timed out: ${what}`);
}
let sid;
const s = (p) => `/session/${sid}${p}`;
const exec = (script, ...args) => wd("POST", s("/execute/sync"), { script, args });
const CTRL = "";
const ENTER = "";
async function actions(list) {
  await wd("POST", s("/actions"), { actions: [{ type: "key", id: "kb", actions: list }] });
  await wd("DELETE", s("/actions"));
}
const text = (str) => [...str].flatMap((ch) => [{ type: "keyDown", value: ch }, { type: "keyUp", value: ch }]);
const ctrl = (k) => [{ type: "keyDown", value: CTRL }, { type: "keyDown", value: k }, { type: "keyUp", value: k }, { type: "keyUp", value: CTRL }];

try {
  await until("tauri-driver", async () => (await fetch(`${W}/status`)).ok, 15000);
  sid = (await wd("POST", "/session", { capabilities: { alwaysMatch: { "tauri:options": { application: app, args: [process.env.BENCH_NOTE === "short" ? first : long] } } } })).sessionId;
  await wd("POST", s("/window/rect"), { width: 1280, height: 800 }).catch(() => undefined);
  await until("long note", () => exec("return document.querySelector('.note-view:not([hidden]) .cm-content') !== null && (arguments[0] || document.querySelector('.tab[aria-selected=true] .tab-title')?.textContent === 'Bench long note')", process.env.BENCH_NOTE === "short"));
  // Cursor in the middle of the note.
  await exec("const c = document.querySelector('.note-view:not([hidden]) .cm-content'); c.focus(); return true;");
  await actions(ctrl("\uE011"));
  for (let i = 0; i < 2500; i += 100) await actions(Array.from({ length: 100 }, () => [{ type: "keyDown", value: "" }, { type: "keyUp", value: "" }]).flat());
  await actions([{ type: "keyDown", value: "" }, { type: "keyUp", value: "" }]);
  // Key event to the second frame after it: an upper bound for when the character shows.
  await exec(`
    window.__lat = [];
    window.__parts = [];
    document.addEventListener("keydown", (e) => {
      const t = e.timeStamp;
      const seen = performance.now();
      requestAnimationFrame((f1) => {
        const r1 = performance.now();
        requestAnimationFrame(() => {
          const r2 = performance.now();
          window.__lat.push(r2 - t);
          window.__parts.push([seen - t, r1 - t, r2 - t]);
        });
      });
    }, true);
    return true;`);
  if (process.env.BENCH_IPC) {
    // Which commands the page sends to the Rust side while typing, and when:
    // to tell slow keys that wait on a command from the others.
    await exec(`
      window.__ipc = []; window.__keys = [];
      document.addEventListener("keydown", (e) => window.__keys.push(e.timeStamp), true);
      window.__tessellaTrace = window.__ipc;
      return true;`);
  }
  if (process.env.BENCH_DIAG) {
    if (process.env.BENCH_MODE === "blank") await exec("document.activeElement.blur(); const d = document.createElement('div'); d.tabIndex = 0; document.body.append(d); d.focus(); return true;");
    else if (process.env.BENCH_MODE) await exec("[...document.querySelectorAll('.note-view:not([hidden]) button, .view-header button')].find((b) => b.textContent === arguments[0])?.click(); return true;", process.env.BENCH_MODE);
    await sleep(500);
    await exec(`
      const v = document.querySelector('.note-view:not([hidden]) .cm-content')?.cmTile?.root?.view;
      window.__upd = [];
      window.__st = []; window.__pl = {};
      if (v) {
        const u = v.update.bind(v);
        v.update = (trs) => { const t = performance.now(); for (const tr of trs) tr.state; const t1 = performance.now(); u(trs); window.__st.push(t1 - t); window.__upd.push(performance.now() - t); window.__kinds = window.__kinds || []; window.__kinds.push([trs.some((x) => x.docChanged) ? "doc" : trs.some((x) => x.selection) ? "sel" : "other", Math.round(t1 - t), Math.round(performance.now() - t1)]); };
        for (const pi of v.plugins ?? []) {
          const val = pi.value; if (!val || typeof val.update !== "function") continue;
          const name = (val.constructor?.name || "anon") + ":" + (pi.spec?.id ?? "");
          const f = val.update.bind(val);
          val.update = (up) => { const t = performance.now(); f(up); (window.__pl[name] ??= []).push(performance.now() - t); };
        }
      }
      window.__hasView = !!v;
      // How fast this page runs plain JavaScript, to compare with Node on the same machine.
      let t0 = performance.now(), acc = 0;
      for (let i = 0; i < 5e6; i++) acc = (acc + i * 7) % 1000003;
      window.__probe = { loopMs: performance.now() - t0, acc };
      // Cost of computing the next state alone (no drawing), 20 times.
      if (v) {
        const xs = [];
        for (let i = 0; i < 20; i++) { const s = v.state, p = s.selection.main.head; t0 = performance.now(); void s.update({ changes: { from: p, insert: "x" } }).state; xs.push(performance.now() - t0); }
        window.__probe.stateOnly = xs;
        // CodeMirror internals, read by name: how far the syntax tree reaches.
        const ls = (v.state.values ?? []).find((x) => x && x.context && typeof x.context.treeLen === "number");
        window.__probe.tree = ls ? [ls.context.treeLen, v.state.doc.length, v.viewport.from, v.viewport.to] : null;
        // Time each state slot (fields and computed facets) on its own; the
        // value held in a slot tells which extension it is.
        const cfg = v.state.config, per = {};
        (cfg.dynamicSlots ?? []).forEach((o, k) => {
          const up = o && o.update; if (typeof up !== "function") return;
          o.update = (st, tr) => { const a = performance.now(); const r = up.call(o, st, tr); (per[k] ??= []).push(performance.now() - a); return r; };
        });
        for (let i = 0; i < 10; i++) { const s = v.state, p = s.selection.main.head; void s.update({ changes: { from: p, insert: "x" } }).state; }
        window.__probe.per = Object.entries(per)
          .map(([k, xs]) => { const x = v.state.values[k]; return [xs.reduce((a, b) => a + b, 0) / xs.length, k, x && typeof x === "object" ? Object.keys(x).slice(0, 4).join(",") : typeof x]; })
          .filter(([m]) => m > 0.3);
      }
      return true;`);
  }
  const sample = "the quick brown fox jumps over the lazy dog ";
  // About ten characters a second, like a fast typist: each key is measured alone.
  if (process.env.BENCH_XDOTOOL) {
    // Keys from the X server (XTEST), as a keyboard sends them, in place of
    // WebDriver's automation: to tell the app's cost from the test tool's.
    // The app's own process on this test display: another Tessella may run on
    // another display (an endurance run), and the binary's name may differ.
    const pid = execFileSync("pgrep", ["-f", `^${app}`], { encoding: "utf8" }).trim().split("\n")
      .filter((p) => { try { return readFileSync(`/proc/${p}/environ`, "latin1").split("\0").includes(`DISPLAY=${process.env.DISPLAY}`); } catch { return false; } })
      .sort((a, b) => Number(a) - Number(b)).pop();
    if (!pid) throw new Error(`no ${app} process on display ${process.env.DISPLAY}`);
    const win = execFileSync("xdotool", ["search", "--onlyvisible", "--pid", pid], { encoding: "utf8" }).trim().split("\n").pop();
    execFileSync("xdotool", ["windowfocus", "--sync", win]);
    await sleep(300);
    const all = sample.repeat(Math.ceil(keystrokes / sample.length)).slice(0, keystrokes);
    execFileSync("xdotool", ["type", "--delay", "100", all], { timeout: (keystrokes / 5 + 60) * 1000 });
  } else
    for (let i = 0; i < keystrokes; i += 50) {
      const chunk = [...sample.repeat(3)].slice(0, Math.min(50, keystrokes - i));
      await actions(chunk.flatMap((ch) => [{ type: "keyDown", value: ch }, { type: "keyUp", value: ch }, { type: "pause", duration: 100 }]));
    }
  await sleep(500);
  const lat = await exec("return window.__lat");
  result.typingMs = { ...stats(lat), keystrokes: lat.length, method: `keydown event timeStamp to the second requestAnimationFrame, in the page; keys sent by ${process.env.BENCH_XDOTOOL ? "xdotool (XTEST)" : "WebDriver"} at 10 per second into a ${longLines}-line note` };
  result.typingRaw = lat.map((x) => Math.round(x * 100) / 100);
  console.log("typing:", result.typingMs);
  // The frame that runs right after the key: the browser draws the character
  // in it unless the work overruns. The second frame above is an upper bound.
  const firstFrame = (await exec("return window.__parts")).map((p) => p[1]);
  result.typingFirstFrameMs = { ...stats(firstFrame), keystrokes: firstFrame.length, method: "keydown event timeStamp to the first requestAnimationFrame after it, same keys" };
  console.log("typing, first frame:", result.typingFirstFrameMs);
  if (process.env.BENCH_IPC) {
    result.ipc = await exec("return window.__ipc");
    result.keys = await exec("return window.__keys");
    result.parts = await exec("return window.__parts");
    result.timeOrigin = await exec("return performance.timeOrigin");
  }
  // Scrolling the same long note: the page moves 40 px a frame for 300
  // frames, and each frame's interval is kept. 16.7 ms is a frame at 60 Hz.
  await exec(`
    const sc = document.querySelector('.note-view:not([hidden]) .cm-scroller');
    window.__scroll = null;
    if (!sc) return false;
    sc.scrollTop = 0;
    const gaps = []; let last = 0, n = 0;
    const step = (t) => {
      if (last) gaps.push(t - last);
      last = t;
      sc.scrollTop += 40;
      if (++n <= 300) requestAnimationFrame(step); else window.__scroll = gaps;
    };
    requestAnimationFrame(step);
    return true;`);
  await until("scroll done", () => exec("return Array.isArray(window.__scroll)"), 60000);
  const gaps = await exec("return window.__scroll");
  result.scrollFrameMs = { ...stats(gaps), frames: gaps.length, over33: gaps.filter((g) => g > 33.4).length, method: `interval between requestAnimationFrame callbacks while the ${longLines}-line note scrolls 40 px a frame` };
  console.log("scroll:", result.scrollFrameMs);
  if (process.env.BENCH_DIAG) {
    const parts = await exec("return window.__parts");
    const probe = await exec("return window.__probe");
    console.log("probe loop", probe.loopMs.toFixed(1), "ms; state only", probe.stateOnly ? JSON.stringify(stats(probe.stateOnly)) : "-", "syntax tree [length, doc, viewport]", JSON.stringify(probe.tree));
    for (const [m, k, what] of probe.per ?? []) console.log("slot", k, m.toFixed(2), "ms", what);
    console.log("view", await exec("return window.__hasView"), "update", stats(await exec("return window.__upd")), "state", stats(await exec("return window.__st")));
    const kinds = await exec("return window.__kinds");
    for (const k of ["doc", "sel", "other"]) { const xs = kinds.filter((x) => x[0] === k); console.log("KIND", k, xs.length, "state", JSON.stringify(stats(xs.map((x) => x[1]))), "rest", JSON.stringify(stats(xs.map((x) => x[2])))); }
    const pl = await exec("return window.__pl");
    for (const [k, xs] of Object.entries(pl)) { const st = stats(xs); if (st.median > 0.3) console.log("plugin", k, st.median, st.p95); }
    console.log("queue", stats(parts.map((p) => p[0])), "frame1", stats(parts.map((p) => p[1])), "frame2", stats(parts.map((p) => p[2])));
    driver.kill();
    process.exit(0);
  }

  // Load: 20 notes in tabs, a search, the global graph.
  for (const p of notes.slice(1, 21)) {
    const name = basename(p, ".md");
    await actions(ctrl("o"));
    await actions(text(name));
    await until(`switcher ${name}`, () => exec("return document.querySelector('[role=option]')?.textContent.includes(arguments[0])", name));
    await actions([{ type: "keyDown", value: CTRL }, { type: "keyDown", value: ENTER }, { type: "keyUp", value: ENTER }, { type: "keyUp", value: CTRL }]);
    await sleep(150);
  }
  const tabs = await exec("return document.querySelectorAll('.tabbar [role=tab]').length");
  const palette = async (name) => {
    await actions(ctrl("p"));
    await actions(text(name));
    await until(`palette ${name}`, () => exec("return document.querySelector('[role=option]')?.textContent.includes(arguments[0])", name));
    await actions([{ type: "keyDown", value: ENTER }, { type: "keyUp", value: ENTER }]);
  };
  await palette("Search the vault");
  await sleep(300);
  await actions(text("fox"));
  await sleep(1500);
  await palette("Open the graph");
  await until("graph", () => exec("return document.querySelector('canvas') !== null"));
  await sleep(10_000);
  const pid = Number(execFileSync("pgrep", ["-n", "-f", `^${app}`], { encoding: "utf8" }).trim());
  const load = pss(pid);
  result.loadPssMiB = { mib: load.mib, tabs, actions: "20 notes opened in tabs, a search, the global graph; measured 10 s later", processes: load.procs };
  console.log("memory under load:", load.mib, "MiB");
} finally {
  if (sid) await wd("DELETE", `/session/${sid}`).catch(() => undefined);
  driver.kill();
  const out = outArg ? resolve(outArg) : join(repo, `bench-results/app-${result.vault.notes}.json`);
  writeFileSync(out, JSON.stringify(result, null, 2) + "\n");
  console.log(`written: ${out}`);
  try {
    rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  } catch {
    /* a WebKit helper may still be writing its cache: leave the temporary folder */
  }
}
