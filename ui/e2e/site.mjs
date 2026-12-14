// End-to-end test of an exported site: `tessella publish` writes a site from
// a throw-away vault, then a real browser (WebKitGTK's MiniBrowser, driven by
// WebKitWebDriver) opens it from file:// with no server and no network.
//
//   xvfb-run -a node ui/e2e/site.mjs [path/to/tessella]

import { execFileSync, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, "../..");
const app = resolve(process.argv[2] ?? join(repo, "target/release/tessella"));
const browser = ["/usr/lib/x86_64-linux-gnu/webkit2gtk-4.1/MiniBrowser", "/usr/lib/aarch64-linux-gnu/webkit2gtk-4.1/MiniBrowser"].find(existsSync);
if (!browser) throw new Error("MiniBrowser (webkit2gtk-driver) is not installed");
const shots = join(repo, "docs/screenshots");
mkdirSync(shots, { recursive: true });

const base = mkdtempSync(join(tmpdir(), "tessella-site-"));
const vault = join(base, "vault");
const out = join(base, "site");
mkdirSync(join(vault, "Docs"), { recursive: true });
const write = (p, s) => writeFileSync(join(vault, p), s);
write("Accueil.md", "---\npublish: true\ntags: [guide]\n---\n# Accueil\n\nLire [[Docs/Guide]], [[Brouillon]] et [[Absente]].\n\n> [!tip]- Astuce\n> Pliée au départ.\n\n- [x] fait\n- [ ] à faire\n\n$E = mc^2$\n\n```rust\nfn main() {}\n```\n");
write("Docs/Guide.md", "---\npublish: true\n---\n# Guide\n\n## Installer\n\nRetour à [[Accueil]]. Le mot zéphyr est rare. #guide/avancé\n\n```mermaid\ngraph LR; A-->B\n```\n");
write("Brouillon.md", "# Brouillon\n\nSecret hunter2.\n");

const env = { ...process.env, WEBKIT_DISABLE_COMPOSITING_MODE: "1", LANG: "C.UTF-8" };
const t0 = Date.now();
const log = execFileSync(app, ["publish", "--title", "Site d'essai", "--home", "Accueil", "--lang", "fr", vault, out], { env, encoding: "utf8" });
console.log(`  export: ${log.trim()} (${Date.now() - t0} ms)`);

const port = 4445;
const driver = spawn("WebKitWebDriver", [`--port=${port}`], { env, stdio: ["ignore", "inherit", "inherit"] });
const W = `http://127.0.0.1:${port}`;
const ELEMENT = "element-6066-11e4-a52e-4f735466cecc";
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
const go = (p) => wd("POST", s("/url"), { url: pathToFileURL(join(out, p)).href });
async function until(what, fn, ms = 10000) {
  const end = Date.now() + ms;
  let last;
  while (Date.now() < end) {
    try {
      last = await fn();
      if (last) return last;
    } catch (e) {
      last = e;
    }
    await sleep(100);
  }
  throw new Error(`timed out: ${what} (${last instanceof Error ? last.message : JSON.stringify(last)})`);
}
async function click(css) {
  const v = await wd("POST", s("/element"), { using: "css selector", value: css });
  await wd("POST", s(`/element/${v[ELEMENT] ?? Object.values(v)[0]}/click`), {});
}
async function keys(text) {
  const actions = [];
  for (const ch of text) actions.push({ type: "keyDown", value: ch }, { type: "keyUp", value: ch });
  await wd("POST", s("/actions"), { actions: [{ type: "key", id: "kb", actions }] });
  await wd("DELETE", s("/actions"));
}
const shot = async (name) => writeFileSync(join(shots, `${name}.png`), Buffer.from(await wd("GET", s("/screenshot")), "base64"));
const results = [];
async function test(name, fn) {
  const start = Date.now();
  try {
    await fn();
    results.push({ name, ok: true, ms: Date.now() - start });
    console.log(`  ok   ${name} (${Date.now() - start} ms)`);
  } catch (e) {
    results.push({ name, ok: false, error: String(e) });
    console.log(`  FAIL ${name}\n       ${e instanceof Error ? e.message : e}`);
  }
}

try {
  await test("the site holds the published notes and nothing else", async () => {
    for (const f of ["index.html", "Accueil.html", "Docs/Guide.html", "notes.html", "graph.html", "tags/guide.html", "tags/guide/avance.html", "404.html", "_site/LICENSES.txt"]) if (!existsSync(join(out, f))) throw new Error(`missing ${f}`);
    if (existsSync(join(out, "Brouillon.html"))) throw new Error("draft exported");
    const leak = spawnSync("grep", ["-rl", "hunter2", out], { encoding: "utf8" }).stdout.trim();
    if (leak) throw new Error(`secret leaked in ${leak}`);
  });

  await until("driver", async () => (await fetch(`${W}/status`)).ok, 15000);
  const session = await wd("POST", "/session", {
    capabilities: { alwaysMatch: { browserName: "MiniBrowser", "webkitgtk:browserOptions": { binary: browser, args: ["--automation"] } } },
  });
  sid = session.sessionId;
  await wd("POST", s("/window/rect"), { width: 1280, height: 800 }).catch(() => undefined);

  await test("pages open from file:// with links, callouts, math and code", async () => {
    await go("index.html");
    await until("home", () => exec("return document.querySelector('h1')?.textContent === 'Accueil'"));
    const links = await exec("return [...document.querySelectorAll('main a')].map((a) => a.getAttribute('href'))");
    if (!links.includes("./Docs/Guide.html")) throw new Error(JSON.stringify(links));
    if (await exec("return [...document.querySelectorAll('main a')].some((a) => /Brouillon|Absente/.test(a.textContent))")) throw new Error("a link to an unpublished note");
    if ((await exec("return document.querySelectorAll('h1').length")) !== 1) throw new Error("two titles");
    await until("callout folded", () => exec("const c = document.querySelector('.callout'); return c.classList.contains('is-collapsed') && c.querySelector('.callout-title').getAttribute('aria-expanded') === 'false'"));
    await click(".callout-title");
    await until("callout opened", () => exec("return !document.querySelector('.callout').classList.contains('is-collapsed')"));
    await until("math", () => exec("return !!document.querySelector('.katex')"));
    await until("code", () => exec("return !!document.querySelector('pre code .tok-keyword')"));
    await shot("site-home");
    await click("main a[href='./Docs/Guide.html']");
    await until("guide", () => exec("return document.querySelector('h1')?.textContent === 'Guide'"));
    await until("mermaid", () => exec("return !!document.querySelector('svg[id^=mermaid], .mermaid svg')"), 20000);
    if (!(await exec("return [...document.querySelectorAll('.site-aside a')].some((a) => a.getAttribute('href') === '../Accueil.html')"))) throw new Error("no backlink");
  });

  await test("search finds a word in the text and opens the note", async () => {
    await go("index.html");
    await until("loaded", () => exec("return document.readyState === 'complete'"));
    await keys("/");
    await until("search box", () => exec("return document.activeElement?.getAttribute('role') === 'combobox'"));
    await keys("zephyr");
    await until("result", () => exec("return [...document.querySelectorAll('[role=option]')].some((o) => o.textContent.includes('Guide'))"));
    await shot("site-search");
    await keys("");
    await until("opened", () => exec("return document.querySelector('h1')?.textContent === 'Guide'"));
  });

  await test("the graph page draws the published notes", async () => {
    await go("graph.html");
    await until("canvas", () => exec("const c = document.querySelector('.graph-host canvas'); return !!c && c.width > 0"));
    const label = await until("live region", () => exec("return document.querySelector('.graph-host [aria-live]')?.textContent || document.querySelector('.graph-host canvas')?.getAttribute('aria-label')"));
    if (!/2/.test(label)) throw new Error(label);
    await sleep(800);
    await shot("site-graph");
  });

  await test("the site makes no request outside its folder", async () => {
    await go("Docs/Guide.html");
    await until("loaded", () => exec("return document.readyState === 'complete'"));
    await sleep(1500);
    const urls = await exec("return performance.getEntriesByType('resource').map((e) => e.name)");
    const outside = urls.filter((u) => !u.startsWith(pathToFileURL(out).href));
    if (outside.length) throw new Error(outside.join(" "));
  });
} finally {
  if (sid) await wd("DELETE", `/session/${sid}`).catch(() => undefined);
  driver.kill();
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} site tests passed`);
  if (!failed.length) rmSync(base, { recursive: true, force: true });
  else console.log(`  site kept in ${out}`);
  process.exitCode = failed.length ? 1 : 0;
}
