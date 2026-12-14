// Performance of an exported site in a real browser (WebKitGTK's MiniBrowser
// through WebKitWebDriver), from file://: export time with the command line,
// size of the site, time to show a note, time for the search to open (it
// loads its data on first use) and to answer queries, and the graph page.
//
//   xvfb-run -a -s "-screen 0 1600x1000x24" node ui/e2e/site-bench.mjs VAULT [path/to/tessella]
//
// Results go to bench-results/site-<notes>.json.

import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, "../..");
const vault = resolve(process.argv[2] ?? "");
const app = resolve(process.argv[3] ?? join(repo, "target/release/tessella"));
const manifest = JSON.parse(readFileSync(join(vault, "manifest.json"), "utf8"));
const browser = ["/usr/lib/x86_64-linux-gnu/webkit2gtk-4.1/MiniBrowser", "/usr/lib/aarch64-linux-gnu/webkit2gtk-4.1/MiniBrowser"].find(existsSync);
const base = mkdtempSync(join(tmpdir(), "tessella-site-bench-"));
const out = join(base, "site");
const env = { ...process.env, WEBKIT_DISABLE_COMPOSITING_MODE: "1", LANG: "C.UTF-8" };
const result = { date: new Date().toISOString(), notes: manifest.notes ?? null };

let t = performance.now();
const log = execFileSync(app, ["publish", "--all", vault, out], { env, encoding: "utf8" });
result.cli_export_ms = Math.round(performance.now() - t);
result.cli_report = log.trim();
const size = (p) => statSync(join(out, p)).size;
result.site_bytes = Number(execFileSync("du", ["-sb", out], { encoding: "utf8" }).split("\t")[0]);
result.search_data_bytes = size("_site/search-data.js");
result.nav_data_bytes = size("_site/nav-data.js");
result.graph_data_bytes = size("_site/graph-data.js");
console.log(`  export ${result.cli_export_ms} ms, ${(result.site_bytes / 1e6).toFixed(0)} MB`);

const port = 4446;
const driver = spawn("WebKitWebDriver", [`--port=${port}`], { env, stdio: ["ignore", "ignore", "inherit"] });
const W = `http://127.0.0.1:${port}`;
async function wd(method, path, body) {
  const r = await fetch(`${W}${path}`, { method, headers: { "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json();
  if (!r.ok) throw new Error(`${method} ${path}: ${JSON.stringify(j.value)}`);
  return j.value;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let sid;
const s = (p) => `/session/${sid}${p}`;
const exec = (script, ...args) => wd("POST", s("/execute/sync"), { script, args });
async function until(what, fn, ms = 120000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try {
      const v = await fn();
      if (v) return v;
    } catch {
      /* page loading */
    }
    await sleep(20);
  }
  throw new Error(`timed out: ${what}`);
}
async function keys(text) {
  const actions = [];
  for (const ch of text) actions.push({ type: "keyDown", value: ch }, { type: "keyUp", value: ch });
  await wd("POST", s("/actions"), { actions: [{ type: "key", id: "kb", actions }] });
  await wd("DELETE", s("/actions"));
}
const median = (v) => [...v].sort((a, b) => a - b)[Math.floor(v.length / 2)];

try {
  await until("driver", async () => (await fetch(`${W}/status`)).ok, 15000);
  sid = (await wd("POST", "/session", { capabilities: { alwaysMatch: { browserName: "MiniBrowser", "webkitgtk:browserOptions": { binary: browser, args: ["--automation"] } } } })).sessionId;
  await wd("POST", s("/window/rect"), { width: 1400, height: 900 }).catch(() => undefined);

  // A note page: navigation to load end, as the browser reports it.
  const notePage = execFileSync("find", [out, "-name", "*.html", "-path", "*/d*"], { encoding: "utf8", maxBuffer: 1 << 30 }).split("\n").find(Boolean);
  // The text shows at DOMContentLoaded; the load event also waits for the
  // folder tree's data, which the page starts loading at once.
  const loads = [];
  const ready = [];
  for (let i = 0; i < 5; i++) {
    await wd("POST", s("/url"), { url: pathToFileURL(notePage).href });
    await until("loaded", () => exec("const n = performance.getEntriesByType('navigation')[0]; return document.readyState === 'complete' && n.loadEventEnd > 0"));
    const [dcl, load] = await exec("const n = performance.getEntriesByType('navigation')[0]; return [n.domContentLoadedEventEnd - n.startTime, n.loadEventEnd - n.startTime]");
    ready.push(dcl);
    loads.push(load);
  }
  result.note_page_ready_ms = Math.round(median(ready));
  result.note_page_load_ms = Math.round(median(loads));

  // Search: first opening loads its data, then queries are answered as typed.
  await wd("POST", s("/url"), { url: pathToFileURL(join(out, "index.html")).href });
  await until("loaded", () => exec("return document.readyState === 'complete'"));
  t = performance.now();
  await keys("/");
  await until("search ready", () => exec("return !!window.TESSELLA_SEARCH && document.activeElement?.getAttribute('role') === 'combobox'"));
  result.search_open_ms = Math.round(performance.now() - t);
  // A word in 10, 100 and 1 notes, then a note's name (always searched in
  // full). Each time runs until the result count is shown; it includes
  // typing the word through WebDriver.
  const notePath = notePage.slice(out.length + 1).replace(/\.html$/, "");
  const title = notePath.slice(notePath.lastIndexOf("/") + 1);
  result.search = [];
  for (const word of ["zxqrareten", "zxqrarehundred", "zxqrareone", title]) {
    await exec("const i = document.activeElement; i.value = ''; i.dispatchEvent(new Event('input')); return true;");
    await until("cleared", () => exec("return document.querySelector('.search-status').textContent === ''"));
    t = performance.now();
    await keys(word);
    const status = await until(`results for ${word}`, () =>
      exec("const s = document.querySelector('.search-status').textContent; const v = document.activeElement.value; return v === arguments[0] && s ? s : false", word),
    );
    result.search.push({ query: word, ms: Math.round(performance.now() - t), status });
  }

  // Graph page: until its canvas is drawn.
  t = performance.now();
  await wd("POST", s("/url"), { url: pathToFileURL(join(out, "graph.html")).href });
  await until("graph", () => exec("const c = document.querySelector('.graph-host canvas'); return !!c && c.width > 0 && !!window.TESSELLA_GRAPH"));
  result.graph_page_ms = Math.round(performance.now() - t);
  console.log(JSON.stringify(result, null, 2));
  writeFileSync(join(repo, `bench-results/site-${result.notes ?? "x"}.json`), JSON.stringify(result, null, 2));
} finally {
  if (sid) await wd("DELETE", `/session/${sid}`).catch(() => undefined);
  driver.kill();
  rmSync(base, { recursive: true, force: true });
}
