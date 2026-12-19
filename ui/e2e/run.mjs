// End-to-end tests of the real application: the release binary driven through
// tauri-driver and WebKitWebDriver (W3C WebDriver), on a throw-away vault.
//
//   xvfb-run -a node ui/e2e/run.mjs [path/to/tessella]
//
// Screenshots are written to docs/screenshots/.

import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { holdDisplay } from "./harness.mjs";
holdDisplay();

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, "../..");
const app = resolve(process.argv[2] ?? join(repo, "target/release/tessella"));
const shots = join(repo, "docs/screenshots");
mkdirSync(shots, { recursive: true });

const base = mkdtempSync(join(tmpdir(), "tessella-e2e-"));
const vault = join(base, "vault");
for (const d of ["vault/Remplacer", "vault/Suivi", "vault/Modèles", "vault/Projets", "vault/.obsidian", "config", "cache", "data"]) mkdirSync(join(base, d), { recursive: true });
const write = (p, s) => writeFileSync(join(vault, p), s);

/** A small PDF with one line of text on each page, written by hand. */
function tinyPdf(lines) {
  const objs = [];
  const pages = lines.map((_, i) => 3 + i * 2);
  objs.push("<< /Type /Catalog /Pages 2 0 R >>");
  objs.push(`<< /Type /Pages /Kids [${pages.map((n) => `${n} 0 R`).join(" ")}] /Count ${lines.length} >>`);
  const font = 3 + lines.length * 2;
  lines.forEach((line, i) => {
    objs.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 200] /Resources << /Font << /F1 ${font} 0 R >> >> /Contents ${4 + i * 2} 0 R >>`);
    const stream = `BT /F1 18 Tf 30 100 Td (${line}) Tj ET`;
    objs.push(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
  });
  objs.push("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
  let out = "%PDF-1.4\n";
  const offsets = [];
  objs.forEach((o, i) => {
    offsets.push(out.length);
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return out;
}
write(
  "Bienvenue.md",
  `---
tags: [demo, accueil]
statut: en cours
---
# Bienvenue dans Tessella

Tessella garde vos notes en **Markdown**. Voir [[Projets/Roadmap|la feuille de route]] et [[Idées]].

## Tâches

- [x] Installer Tessella
- [ ] Écrire une note #demo
- [ ] Relier des idées ==importantes==

> [!tip] Astuce
> Ctrl+O ouvre une note, Ctrl+P affiche les commandes.

Énergie : $E = mc^2$

\`\`\`rust
fn main() { println!("bonjour"); }
\`\`\`
`,
);
write(
  "Encadrés.md",
  "# Encadrés\n\n> [!warning]- Avant de partir\n> - [ ] fermer le gaz\n> Voir [[Idées]].\n\nEntre les deux.\n\n```mermaid\ngraph LR; A-->B\n```\n\nFin.\n",
);
write("Remplacer/A.md", "Un chat noir.\n");
write("Remplacer/B.md", "Le chat dort. Chat ?\n");
write("Diapos.md", "# Une\n\nPremière.\n\n---\n\n# Deux\n\nSeconde.\n");
write("Idées.md", "# Idées\n\nUne idée liée à [[Bienvenue]]. Tessella est rapide.\n");
write("Projets/Roadmap.md", "# Feuille de route\n\n1. Cœur Rust\n2. Interface\n\nMentionne Bienvenue sans lien.\n");
write("Projets/Plan.md", "# Plan\n\n## Étape un\n\nDétails.\n\nPoint clé ^cle\n");
write("Renvois.md", "Voir [[Plan#Étape un]] et [[Plan#^cle]].\n");
write("Courses.md", "# Courses\n\n- [ ] pain\n- [ ] lait 📅 2026-12-20\n");
write(
  "Tableau.md",
  "# Tableau\n\nIntro.\n\n```tql\nTABLE statut AS \"État\", length(file.tags) AS \"Tags\" FROM #demo\n```\n\n```tql\nTASK FROM \"Courses\" SORT text DESC\n```\n\nFin.\n",
);
write("Modèles/Jour.md", "# {{date:YYYY-MM-DD}}\n\nHumeur : {{choice:Humeur|bien|moyen}}\n\n{{cursor}}\n");
write("Modèles/Réunion.md", "---\ntype: réunion\n---\n## {{title}} — {{prompt:Sujet}}\n{{cursor}}");
write("Suivi/Alpha.md", "---\nstatut: idée\néchéance: 2026-12-20\n---\nA\n");
write("Suivi/Beta.md", "---\nstatut: en cours\n---\nB\n");
write("Suivi.tql", "// view: kanban\n// name: Tableau\n// columns: idée, en cours, fini\nTABLE échéance FROM \"Suivi\" GROUP BY statut\n---\n// name: Liste\nTABLE statut, échéance FROM \"Suivi\" SORT file.name\n");
write("Lectures.base", "filters:\n  and:\n    - file.inFolder(\"Suivi\")\nproperties:\n  statut:\n    displayName: État\nviews:\n  - type: cards\n    name: Cartes\n    order:\n      - file.name\n      - statut\n  - type: table\n    name: Récentes\n    filters: 'file.ctime > now()'\n");
write("Publique.md", "---\npublish: true\n---\n# Page publique\n\nVoir [[Idées]] et [[Bienvenue]].\n");
write("Progrès.md", "# Progrès\n\n```progress\n3/4 Tâches\n1/2 Relire\n```\n\nFin.\n");
write("Latin1.md", Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x0a]));
const latin1 = readFileSync(join(vault, "Latin1.md"));

const env = {
  ...process.env,
  XDG_CONFIG_HOME: join(base, "config"),
  XDG_CACHE_HOME: join(base, "cache"),
  XDG_DATA_HOME: join(base, "data"),
  WEBKIT_DISABLE_COMPOSITING_MODE: "1",
  // WebKit's test microphone, for the audio recorder (there is no sound card here).
  TESSELLA_MOCK_MEDIA: "1",
  LANG: "C.UTF-8",
  // Git: an identity for commits, and none of the host's configuration.
  GIT_CONFIG_GLOBAL: join(base, "gitconfig"),
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "E2E",
  GIT_AUTHOR_EMAIL: "e2e@example.invalid",
  GIT_COMMITTER_NAME: "E2E",
  GIT_COMMITTER_EMAIL: "e2e@example.invalid",
};
writeFileSync(join(base, "gitconfig"), "[init]\n\tdefaultBranch = main\n");
const git = (dir, ...args) => execFileSync("git", ["-C", dir, ...args], { env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
const driver = spawn("tauri-driver", ["--native-driver", "/usr/bin/WebKitWebDriver"], { env, stdio: ["ignore", "inherit", "inherit"] });
const W = "http://127.0.0.1:4444";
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
const find = async (css) => {
  const v = await wd("POST", s("/element"), { using: "css selector", value: css });
  const id = v?.[ELEMENT] ?? v?.ELEMENT ?? Object.values(v ?? {})[0];
  if (typeof id !== "string") throw new Error(`no element for ${css}: ${JSON.stringify(v)}`);
  return id;
};
/** Clicks the element; the tree may be redrawn between finding and clicking. */
async function clickOnce(css) {
  for (let i = 0; ; i++) {
    try {
      return await wd("POST", s(`/element/${await find(css)}/click`), {});
    } catch (e) {
      if (i >= 5 || !/stale element/.test(String(e))) throw e;
      await sleep(100);
    }
  }
}
/** Shows a side panel: from its tab, or from the "…" menu of its sidebar. */
async function openPanel(side, id) {
  if (await exec("return document.getElementById(arguments[0]) !== null", `tab-${id}`)) return clickOnce(`#tab-${id}`);
  await clickOnce(`#more-${side}`);
  await until(`${id} in the menu`, () => exec("return document.querySelector(`.menu [data-id=${arguments[0]}]`) !== null", id));
  await clickOnce(`.menu [data-id=${id}]`);
  await until(`${id} shown`, () => exec("return document.getElementById(arguments[0]) !== null", `panel-${id}`));
}
/** Clicks an element; file-tree rows bring the Files panel back first. */
async function click(css) {
  // The tree may be in the page but hidden behind another panel.
  const treeShown = "const t = document.querySelector('.tree'); return t !== null && t.offsetParent !== null";
  if (css.startsWith(".tree") && !(await exec(treeShown))) {
    await openPanel("left", "files");
    await until("tree", () => exec(treeShown));
  }
  return clickOnce(css);
}
const CTRL = "\uE009";
const ENTER = "\uE007";
async function keys(...seq) {
  const actions = [];
  for (const k of seq) {
    if (k.startsWith("^")) {
      const key = k.slice(1);
      actions.push({ type: "keyDown", value: CTRL }, { type: "keyDown", value: key }, { type: "keyUp", value: key }, { type: "keyUp", value: CTRL });
    } else for (const ch of k) actions.push({ type: "keyDown", value: ch }, { type: "keyUp", value: ch });
  }
  await wd("POST", s("/actions"), { actions: [{ type: "key", id: "kb", actions }] });
  await wd("DELETE", s("/actions"));
}
const ALT = "\uE00A";
const SHIFT = "\uE008";
const LEFT = "\uE012";
const RIGHT = "\uE014";
const DOWN = "\uE015";
const F2 = "\uE032";
/** Presses `key` while holding the modifier keys. */
async function chord(mods, key) {
  const actions = [...mods.map((m) => ({ type: "keyDown", value: m })), { type: "keyDown", value: key }, { type: "keyUp", value: key }, ...mods.reverse().map((m) => ({ type: "keyUp", value: m }))];
  await wd("POST", s("/actions"), { actions: [{ type: "key", id: "kb", actions }] });
  await wd("DELETE", s("/actions"));
}
async function until(what, fn, ms = 8000) {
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
async function shot(name) {
  const png = await wd("GET", s("/screenshot"));
  writeFileSync(join(shots, `${name}.png`), Buffer.from(png, "base64"));
}
const read = (p) => readFileSync(join(vault, p), "utf8");
/** Asks a graph canvas for its state; test scripts only share the DOM with the page. */
async function probe(css, request) {
  await exec("const c = document.querySelector(arguments[0]); delete c.dataset.probe; c.dataset.probeRequest = arguments[1]; c.dispatchEvent(new Event('tessella-probe')); return true;", css, request);
  const answer = await until(`probe ${request}`, () => exec("const v = document.querySelector(arguments[0]).dataset.probe; return v ? JSON.parse(v) : false", css), 60000);
  if (answer.request !== request) throw new Error(`probe answered ${answer.request}`);
  return answer.out;
}
const results = [];
// E2E_ONLY=regex runs the first test (which opens the vault) and the matching ones.
const only = process.env.E2E_ONLY ? new RegExp(process.env.E2E_ONLY) : null;
class Skip extends Error {}
async function test(name, fn) {
  if (only && results.length > 0 && !only.test(name)) return;
  const t0 = Date.now();
  try {
    await fn();
    results.push({ name, ok: true, ms: Date.now() - t0 });
    console.log(`  ok   ${name} (${Date.now() - t0} ms)`);
  } catch (e) {
    if (e instanceof Skip) {
      results.push({ name, ok: true, skipped: e.message });
      console.log(`  skip ${name}\n       ${e.message}`);
      return;
    }
    results.push({ name, ok: false, error: String(e) });
    console.log(`  FAIL ${name}\n       ${e instanceof Error ? e.message : e}`);
    await shot(`../../target/e2e-failure-${name.replace(/\W+/g, "-")}`).catch(() => undefined);
    // A dialog or menu left open by a failed test would make every later test fail.
    for (let i = 0; i < 3; i++) await keys("\uE00C").catch(() => undefined);
  }
}

try {
  await until("tauri-driver", async () => (await fetch(`${W}/status`)).ok, 15000);
  const t0 = Date.now();
  const session = await wd("POST", "/session", { capabilities: { alwaysMatch: { "tauri:options": { application: app, args: [join(vault, "Bienvenue.md")] } } } });
  sid = session.sessionId;
  await wd("POST", s("/window/rect"), { width: 1280, height: 800 }).catch(() => undefined);
  await until("note open", () => exec("return document.querySelector('.tab[aria-selected=true]')?.textContent"), 20000);
  console.log(`  app ready in ${Date.now() - t0} ms (including WebDriver start-up)`);

  await test("opens the vault from a file argument", async () => {
    const tab = await exec("return document.querySelector('.tab[aria-selected=true] .tab-title').textContent");
    if (tab !== "Bienvenue") throw new Error(`tab: ${tab}`);
    const tree = await exec("return [...document.querySelectorAll('[role=treeitem]')].map(x => x.dataset.path)");
    if (!tree.includes("Idées.md") || !tree.includes("Projets")) throw new Error(`tree: ${tree}`);
    // First launch: the right bar is folded; showing it is remembered (the tests below use it).
    if (!(await exec("return document.querySelector('.sidebar.right').hidden"))) throw new Error("right bar shown on first launch");
    await clickOnce(".tabstrip .sidebar-toggle:last-of-type");
    await until("right bar shown", () => exec("return !document.querySelector('.sidebar.right').hidden"));
    const saved = await exec("return localStorage.getItem('tessella.panels')");
    if (!saved || !JSON.parse(saved).right) throw new Error(`panels: ${saved}`);
  });

  await test("the window draws its own top row: buttons, drag areas, one axis", async () => {
    // No title bar: the window's buttons open the row, empty parts move the window.
    const row = await exec("const w = document.querySelector('.window-controls'); return { buttons: [...(w?.querySelectorAll('button') ?? [])].map((b) => b.getAttribute('aria-label')), inHead: !!w?.closest('.sidebar-head'), drag: [...document.querySelectorAll('[data-tauri-drag-region]')].map((e) => e.className) }");
    if (row.buttons.length !== 3 || !row.inHead) throw new Error(`controls: ${JSON.stringify(row)}`);
    if (!row.drag.some((c) => c.includes("tabstrip")) || !row.drag.some((c) => c.includes("sidebar-head"))) throw new Error(`drag regions: ${row.drag}`);
    // "+" sits before "…" in the left bar's row; the other file tools are in "…".
    const order = await exec("return [...document.querySelector('.sidebar.left .sidebar-actions').children].map((b) => b.id)");
    if (order.join() !== "new-note,more-left") throw new Error(`actions: ${order}`);
    await clickOnce("#more-left");
    await until("menu", () => exec("return !!document.querySelector('.menu [data-id=folder-new]') && !!document.querySelector('.menu [data-id=sort]') && !!document.querySelector('.menu [data-id=collapse]')"));
    await keys("\uE00C");
    // Folder names and note names share one edge; a folder's arrow stands on the
    // left edge of the icons above.
    const edges = await exec("const x = (e) => Math.round(e.getBoundingClientRect().left); const label = (p) => { const r = document.createRange(); r.selectNodeContents(document.querySelector(`.tree [data-path='${p}'] .tree-label`)); return Math.round(r.getBoundingClientRect().left); }; return { note: label('Idées.md'), folder: label('Projets'), arrow: x(document.querySelector(\".tree [data-path='Projets'] .chevron svg\")), dots: x(document.querySelector('.window-controls .wc')) }");
    if (edges.note !== edges.folder || Math.abs(edges.arrow - edges.dots) > 1) throw new Error(`edges: ${JSON.stringify(edges)}`);
  });

  await test("Ctrl+K: one bar finds a note, creates one, or runs a command", async () => {
    await keys("^k");
    await until("palette", () => exec("return document.activeElement?.closest('.modal.palette') !== null"));
    await keys("idé");
    await until("note found", () => exec("return document.querySelector('[role=option][aria-selected=true]')?.textContent.includes('Idées')"));
    await keys(ENTER);
    await until("Idées open", () => exec("return document.querySelector('.tab[aria-selected=true] .tab-title')?.textContent === 'Idées'"));
    await keys("^k", "switch between editing");
    await until("command first", () => exec("const o = document.querySelector('[role=option][aria-selected=true]'); return o?.textContent.toLowerCase().includes('reading') && o.closest('.modal.palette')"));
    await keys("\uE00C");
    await keys("^k", "Carnet de bord");
    await until("create line", () => exec("return [...document.querySelectorAll('[role=option]')].some((o) => o.textContent.includes('Carnet de bord'))"));
    await exec("[...document.querySelectorAll('[role=option]')].find((o) => o.textContent.includes('Carnet de bord')).dispatchEvent(new MouseEvent('mousedown', { bubbles: true })); return true;");
    await until("created", () => existsSync(join(vault, "Carnet de bord.md")));
    // Insert link moved to Ctrl+Alt+K.
    await chord([CTRL, ALT], "k");
    await until("link inserted", () => exec("return document.querySelector('.note-view:not([hidden]) .cm-content').textContent.includes('[[]]')"));
    await keys("^z");
  });

  await test("typing fades the frame away; a move of the pointer brings it back", async () => {
    await click(".tree [data-path='Idées.md']");
    await exec("document.querySelector('.note-view:not([hidden]) .cm-content').focus(); return true;");
    await keys("abc");
    await until("focus mode", () => exec("return document.documentElement.classList.contains('focus-typing')"));
    const faded = await exec("return getComputedStyle(document.querySelector('.sidebar.left')).opacity");
    await wd("POST", s("/actions"), { actions: [{ type: "pointer", id: "m", parameters: { pointerType: "mouse" }, actions: [{ type: "pointerMove", duration: 0, origin: "viewport", x: 300, y: 300 }, { type: "pointerMove", duration: 50, origin: "viewport", x: 340, y: 330 }] }] });
    await until("back", () => exec("return !document.documentElement.classList.contains('focus-typing')"));
    await keys("^z");
    if (faded === "1") throw new Error("the side bar did not fade");
    // The tests that follow work on the home note.
    await click(".tree [data-path='Bienvenue.md']");
    await until("home note", () => exec("return document.querySelector('.tab[aria-selected=true] .tab-title')?.textContent === 'Bienvenue'"));
  });

  await test("live preview draws links, tasks, math and properties", async () => {
    await until("katex", () => exec("return document.querySelector('.cm-math .katex') !== null"));
    const info = await exec(`return {
      links: [...document.querySelectorAll('.cm-wikilink')].map(x => x.textContent),
      boxes: document.querySelectorAll('input.cm-task').length,
      props: document.querySelector('.cm-properties')?.textContent ?? '',
      pills: [...document.querySelectorAll('.cm-properties .cm-prop-pill')].map((x) => x.textContent)
    }`);
    if (!info.links.includes("la feuille de route") || info.boxes !== 3 || !info.props.includes("statut")) throw new Error(JSON.stringify(info));
    // Tags show as pills, not as the text "[demo, accueil]"; the file keeps its text.
    if (info.pills.join() !== "#demo,#accueil" || info.props.includes("[")) throw new Error(JSON.stringify(info));
    if (!read("Bienvenue.md").includes("tags: [demo, accueil]")) throw new Error("the file changed");
    await shot("live-preview");
  });

  await test("typing is saved to disk", async () => {
    await click(".note-view:not([hidden]) .cm-content");
    // Put the cursor at the end of the document with Ctrl+End, then type.
    await keys("^\uE010", "\nAjout depuis le test.");
    await until("saved", () => read("Bienvenue.md").includes("Ajout depuis le test."), 6000);
    if (!read("Bienvenue.md").startsWith("---\ntags: [demo, accueil]")) throw new Error("properties block changed");
  });

  await test("ticking a task in live preview edits the file", async () => {
    await click("input.cm-task:not(:checked)");
    await until("task saved", () => read("Bienvenue.md").includes("- [x] Écrire une note"), 6000);
  });

  await test("quick switcher opens a note by fuzzy name (Ctrl+O)", async () => {
    await keys("^o");
    await until("switcher", () => exec("return document.querySelector('.modal-input') !== null"));
    await keys("ide");
    await until("result", () => exec("return document.querySelector('[role=option]')?.textContent.includes('Idées')"));
    await shot("quick-switcher");
    await keys(ENTER);
    await until("Idées open", () => exec("return document.querySelector('.tab[aria-selected=true] .tab-title').textContent === 'Idées'"));
  });

  await test("clicking a wikilink follows it and back returns (Alt+←)", async () => {
    await click(".cm-wikilink");
    await until("Bienvenue open", () => exec("return document.querySelector('.tab[aria-selected=true] .tab-title').textContent === 'Bienvenue'"));
    await chord([ALT], LEFT);
    await until("back on Idées", () => exec("return document.querySelector('.tab[aria-selected=true] .tab-title').textContent === 'Idées'"));
  });

  await test("backlinks and unlinked mentions are listed", async () => {
    await exec("document.querySelectorAll('.tab').forEach(t => { if (t.textContent.startsWith('Idées')) t.click(); }); return true;");
    await click(".tree [data-path='Bienvenue.md']");
    await until("backlinks", () => exec("return document.querySelector('.links-panel')?.textContent.includes('Une idée liée')"));
    await until("unlinked", () => exec("return document.querySelector('.links-panel')?.textContent.includes('Mentionne Bienvenue')"));
    await sleep(500);
    const sections = await exec("return document.querySelectorAll('.links-panel .panel-section').length");
    if (sections !== 3) throw new Error(`${sections} sections, expected 3`);
    // Every mention linked at once (F17), each note saved once.
    write("Mentions.md", "Bienvenue ici, et bienvenue là.\n");
    await until("two mentions", () => exec("return [...document.querySelectorAll('.links-panel button')].some((b) => /\\(3\\)|\\b3\\b/.test(b.textContent))"), 10000);
    await exec("[...document.querySelectorAll('.links-panel button')].find((b) => /\\(3\\)|\\b3\\b/.test(b.textContent)).click(); return true;");
    await until("confirm", () => exec("return document.querySelector('.modal-buttons .primary') !== null"));
    await clickOnce(".modal-buttons .primary");
    await until("linked", () => read("Mentions.md") === "[[Bienvenue]] ici, et [[Bienvenue|bienvenue]] là.\n" && read("Projets/Roadmap.md").includes("Mentionne [[Bienvenue]] sans lien."));
    // The mention is now a link: listed under linked mentions, no longer under unlinked ones.
    await until("panel emptied", () => exec("const p = document.querySelector('.links-panel'); const unlinked = [...(p?.querySelectorAll('.panel-section') ?? [])].find((s) => s.querySelector('h3')?.textContent.startsWith('Unlinked')); return !!p?.textContent.includes('Une idée liée') && !unlinked?.textContent.includes('Mentionne Bienvenue')"));
    // The panel reads as text (DESIGN.md §1): no link syntax, no .md, one entry per file.
    write("Sortants.md", "Voir [[Bienvenue]], [[Bienvenue#Départ]], ![[Bienvenue#^b1]] et [[Pas encore écrite]].\n\n- [[Bienvenue]]\n");
    await until("Sortants listed", () => exec("return document.querySelector(\".tree [data-path='Sortants.md']\") !== null"));
    await click(".tree [data-path='Sortants.md']");
    await until("outgoing", () => exec("return document.querySelectorAll('.links-panel .link-entry').length === 2"));
    const panel = await exec("const p = document.querySelector('.links-panel'); return { text: p.textContent, entries: [...p.querySelectorAll('.link-entry')].map((e) => ({ title: e.querySelector('.link-entry-title').textContent, subs: [...e.querySelectorAll('.link-sub')].map((s) => s.textContent), missing: e.classList.contains('missing') })) };");
    if (/\[\[|\]\]|#\^|\.md\b|!/.test(panel.text)) throw new Error(`raw syntax in the panel: ${panel.text}`);
    if (JSON.stringify(panel.entries) !== JSON.stringify([{ title: "Bienvenue", subs: ["Départ", "Block b1"], missing: false }, { title: "Pas encore écrite", subs: [], missing: true }])) throw new Error(`entries: ${JSON.stringify(panel.entries)}`);
  });

  await test("the properties of the whole vault are listed and searchable (F33)", async () => {
    await click(".tree [data-path='Bienvenue.md']");
    await clickOnce("#tab-properties");
    await until("vault properties", () => exec("return [...document.querySelectorAll('.vault-prop .prop-find')].some((b) => b.textContent.startsWith('tags'))"));
    await exec("[...document.querySelectorAll('.vault-prop .prop-find')].find((b) => b.textContent.startsWith('tags')).click(); return true;");
    await until("search for the property", () => exec("return document.querySelector('.search-panel input, .sidebar input[type=search]')?.value === '[tags]'"));
    await until("results", () => exec("return document.querySelector('.search-panel')?.textContent.includes('Bienvenue')"));
    await clickOnce("#tab-links");
    await clickOnce("#tab-files");
  });

  await test("a broken link is listed and its note created in one click (P30)", async () => {
    write("Esquisse.md", "Voir [[Piste neuve]] demain.\n");
    await openPanel("left", "unresolved");
    await until("listed", () => exec("return [...document.querySelectorAll('.unresolved-target')].some((s) => s.textContent === 'Piste neuve')"));
    await exec("const i = [...document.querySelectorAll('.unresolved-item')].find((li) => li.querySelector('.unresolved-target').textContent === 'Piste neuve'); i.querySelector('.unresolved-create').click(); return true;");
    await until("note created", () => existsSync(join(vault, "Piste neuve.md")));
    await until("no longer listed", () => exec("return ![...document.querySelectorAll('.unresolved-target')].some((s) => s.textContent === 'Piste neuve')"));
    await clickOnce("#tab-files");
    await click(".tree [data-path='Bienvenue.md']");
    rmSync(join(vault, "Esquisse.md"));
    rmSync(join(vault, "Piste neuve.md"));
    await until("removed from the tree", () => exec("return !document.querySelector(\".tree [data-path='Piste neuve.md']\")"));
  });

  await test("search finds text and shows the count", async () => {
    await chord([CTRL, SHIFT], "f");
    await until("search panel", () => exec("return document.activeElement?.type === 'search'"));
    await keys("rapide");
    await until("hit", () => exec("return document.querySelector('.search-panel .result-file')?.textContent.startsWith('Idées')"));
    const summary = await exec("return document.querySelector('.panel-summary').textContent");
    if (summary !== "1 note") throw new Error(summary);
    await shot("search");
    // The query in words (F80), from the options menu.
    const explain = async () => {
      await click(".search-panel .panel-toolbar button[aria-haspopup=menu]");
      await until("options menu", () => exec("return document.querySelector('.menu [data-id=search-explain]') !== null"));
      await click(".menu [data-id=search-explain]");
    };
    await explain();
    await until("explained", () => exec("const p = document.querySelector('.search-explain'); return !p.hidden && /rapide/.test(p.textContent)"));
    await explain();
    await until("explanation hidden", () => exec("return document.querySelector('.search-explain').hidden"));
  });

  await test("renaming a note (F2) updates links in other notes", async () => {
    await click(".tree [data-path='Idées.md']");
    await until("Idées active", () => exec("return document.querySelector('.tab[aria-selected=true] .tab-title')?.textContent === 'Idées'"));
    await keys(F2);
    await until("rename prompt", () => exec("return document.activeElement?.classList.contains('modal-input') && document.activeElement.value === 'Idées'"));
    await keys("^a", "Idées vives", ENTER);
    await until("renamed on disk", () => existsSync(join(vault, "Idées vives.md")) && !existsSync(join(vault, "Idées.md")));
    await until("link rewritten", () => read("Bienvenue.md").includes("[[Idées vives]]"));
    await until("tab title", () => exec("return document.querySelector('.tab[aria-selected=true] .tab-title').textContent === 'Idées vives'"));
  });

  await test("changes made by another program appear in the open note", async () => {
    await click(".tree [data-path='Projets']");
    await click(".tree [data-path='Projets/Roadmap.md']");
    await until("Roadmap active", () => exec("return document.querySelector('.tab[aria-selected=true] .tab-title')?.textContent === 'Roadmap'"));
    write("Projets/Roadmap.md", "# Feuille de route\n\n1. Cœur Rust\n2. Interface\n3. Ajouté ailleurs\n\nMentionne Bienvenue sans lien.\n");
    await until("editor updated", () => exec("return document.querySelector('.note-view:not([hidden]) .cm-content').textContent.includes('Ajouté ailleurs')"), 8000);
  });

  await test("an edit made while another program changed the file is merged", async () => {
    await exec("document.querySelector('.note-view:not([hidden]) .cm-content').focus(); return true;");
    await keys("^\uE011", "Début. ");
    write("Projets/Roadmap.md", "# Feuille de route\n\n1. Cœur Rust\n2. Interface\n3. Ajouté ailleurs\n\nMentionne Bienvenue sans lien.\nFin ajoutée dehors.\n");
    await until("merged", () => {
      const t = read("Projets/Roadmap.md");
      return t.startsWith("Début. # Feuille") && t.includes("Fin ajoutée dehors.");
    }, 8000);
  });

  await test("reading view renders math, callouts and code (Ctrl+E)", async () => {
    await click(".tree [data-path='Bienvenue.md']");
    await until("Bienvenue", () => exec("return document.querySelector('.tab[aria-selected=true] .tab-title')?.textContent === 'Bienvenue'"));
    await keys("^e");
    await until("reading", () => exec("const r = document.querySelector('.note-view:not([hidden]) .reading'); return r && !r.hidden && r.querySelector('.katex') && r.querySelector('.callout') && r.querySelector('code .tok-keyword')"));
    await shot("reading-view");
    await keys("^e");
  });

  await test("a file that is not UTF-8 opens read-only and is never rewritten", async () => {
    await click(".tree [data-path='Latin1.md']");
    await until("banner", () => exec("return document.querySelector('.note-view:not([hidden]) .banner') !== null"));
    const ro = await exec("return document.querySelector('.note-view:not([hidden]) .cm-content').getAttribute('contenteditable')");
    if (ro !== "false") throw new Error(`contenteditable=${ro}`);
    if (!readFileSync(join(vault, "Latin1.md")).equals(latin1)) throw new Error("bytes changed");
  });

  await test("new note (Ctrl+N) and delete to the trash", async () => {
    await click(".tree [data-path='Bienvenue.md']");
    await until("Bienvenue", () => exec("return document.querySelector('.tab[aria-selected=true] .tab-title')?.textContent === 'Bienvenue'"));
    await keys("^n");
    await until("Untitled created", () => existsSync(join(vault, "Untitled.md"))).catch(async (e) => {
      const ctx = await exec("return [document.activeElement?.outerHTML.slice(0, 120), document.querySelector('.notices')?.textContent]");
      throw new Error(`${e.message} files=${readdirSync(vault)} ctx=${JSON.stringify(ctx)}`);
    });
    await until("name asked", () => exec("return document.activeElement?.classList.contains('modal-input') && document.activeElement.value === 'Untitled'"));
    await keys("^a", "Brouillon", ENTER);
    await until("editor focused", () => exec("return document.activeElement?.classList.contains('cm-content')"));
    await until("renamed", () => existsSync(join(vault, "Brouillon.md")));
    await keys("Texte du brouillon.");
    await until("saved", () => existsSync(join(vault, "Brouillon.md")) && read("Brouillon.md").includes("Texte du brouillon."));
    await keys("^p");
    await keys("delete the note");
    await until("command", () => exec("return document.querySelector('[role=option][aria-selected=true]')?.textContent.includes('Delete the note')"));
    await keys(ENTER);
    await until("confirm", () => exec("return document.querySelector('button.danger') !== null"));
    await click("button.danger");
    await until("gone", () => !existsSync(join(vault, "Brouillon.md")));
    const trash = join(base, "data/Trash/files");
    if (!existsSync(trash) || !readdirSync(trash).some((f) => f.startsWith("Brouillon"))) throw new Error("not in the trash");
  });

  await test("history keeps versions outside the vault", async () => {
    await click(".tree [data-path='Bienvenue.md']");
    await keys("^p", "history");
    await keys(ENTER);
    await until("versions", () => exec("return document.querySelectorAll('.history-panel .plain-list li').length >= 1"));
    // Any two texts can be compared (P17).
    await exec("document.querySelector('.history-panel .plain-list .result-line').click(); return true;");
    await until("compare", () => exec("const s = document.querySelector('.history-compare select'); return !!s && s.options.length >= 1 && document.querySelector('.history-detail pre') !== null"));
    if (existsSync(join(vault, ".tessella"))) throw new Error("wrote into the vault");
    const inVault = readdirSync(vault);
    if (inVault.some((f) => /tessella|\.tmp/i.test(f))) throw new Error(`stray files: ${inVault}`);
  });

  /** Runs a command from the palette by its exact name. */
  const command = async (name) => {
    await keys("^p", name);
    await until(`command ${name}`, () => exec("return document.querySelector('[role=option][aria-selected=true]')?.textContent.includes(arguments[0])", name));
    await keys(ENTER);
  };
  // CodeMirror ignores Enter for 75 ms after its suggestion list opens, so a
  // fast typist does not pick by accident; a person is never that quick.
  const settle = () => sleep(120);
  const activeTitle = () => exec("return document.querySelector('.tab[aria-selected=true] .tab-title')?.textContent");

  await test("typing [[ suggests notes and aliases, and links them", async () => {
    write("Alias.md", "---\naliases: [Point fixe]\n---\n# Alias\n\nUne note qui a un alias.\n");
    await until("Alias listed", () => exec("return !!document.querySelector(\".tree [data-path='Alias.md']\")"));
    await keys("^n");
    await until("name asked", () => exec("return document.activeElement?.classList.contains('modal-input')"));
    await keys("^a", "Liens", ENTER);
    await until("editor focused", () => exec("return document.activeElement?.classList.contains('cm-content')"));
    await keys("Voir [[Roadm");
    await until("note suggested", () => exec("return [...document.querySelectorAll('.cm-tooltip-autocomplete li')].some((li) => li.textContent.includes('Roadmap'))"));
    await settle();
    await keys(ENTER, " et [[Point fi");
    await until("alias suggested", () => exec("return document.querySelector('.cm-tooltip-autocomplete li[aria-selected=true]')?.textContent.includes('Point fixe')"));
    await settle();
    await keys(ENTER, ".", ENTER);
    await until("saved", () => existsSync(join(vault, "Liens.md")) && read("Liens.md").trim() === "Voir [[Roadmap]] et [[Alias|Point fixe]].", 6000).catch((e) => {
      throw new Error(`${e.message}: ${JSON.stringify(existsSync(join(vault, "Liens.md")) ? read("Liens.md") : null)}`);
    });
  });

  await test("a link shows the note's name, its path in the tooltip, the file unchanged", async () => {
    mkdirSync(join(vault, "Projets/Atlas"), { recursive: true });
    write("Projets/Atlas/Plan Atlas.md", "# Plan Atlas\n\n## Jalons\n\nMars.\n");
    const text = "# Chemins\n\nVoir [[Projets/Atlas/Plan Atlas#Jalons]] et [[Projets/Atlas/Plan Atlas]], puis [[Nulle part]].\n\n![[Projets/Atlas/Plan Atlas#Jalons]]\n\nFin.\n";
    write("Chemins.md", text);
    await until("Chemins listed", () => exec("return !!document.querySelector(\".tree [data-path='Chemins.md']\")"));
    await click(".tree [data-path='Chemins.md']");
    await until("Chemins", () => exec("return document.querySelector('.tab[aria-selected=true] .tab-title')?.textContent === 'Chemins'"));
    await click(".note-view:not([hidden]) .cm-content");
    await keys("^\uE010");
    const live = await until("links drawn", () => exec("const l = [...document.querySelectorAll('.note-view:not([hidden]) .cm-wikilink')]; return l.length === 3 && l.map((x) => [x.textContent, x.dataset.tip ?? '', x.classList.contains('cm-wikilink-missing')])"));
    const want = [["Plan Atlas › Jalons", "Projets/Atlas/Plan Atlas › Jalons", false], ["Plan Atlas", "Projets/Atlas/Plan Atlas", false], ["Nulle part", "", true]];
    if (JSON.stringify(live) !== JSON.stringify(want)) throw new Error(`live preview: ${JSON.stringify(live)}`);
    // Dashed underline for the missing note, in live preview as in reading.
    const style = await exec("return getComputedStyle(document.querySelector('.note-view:not([hidden]) .cm-wikilink-missing')).textDecorationStyle");
    if (style !== "dashed") throw new Error(`underline ${style}`);
    // A note embedded alone on its line is drawn whole, as in reading.
    await until("embed drawn", () => exec("return document.querySelector('.note-view:not([hidden]) .cm-block-embed')?.textContent.includes('Mars.')"));
    await keys("^e");
    const reading = await until("reading", () => exec("const r = document.querySelector('.note-view:not([hidden]) .reading'); const l = r && !r.hidden ? [...r.querySelectorAll('a.internal-link')].filter((x) => !x.closest('.embed')) : []; return l.length === 3 && l.map((x) => [x.textContent, x.getAttribute('title') ?? x.dataset.tip ?? '', getComputedStyle(x).textDecorationStyle])"));
    if (reading[0][0] !== "Plan Atlas › Jalons" || reading[1][0] !== "Plan Atlas" || reading[1][1] !== "Projets/Atlas/Plan Atlas" || reading[2][2] !== "dashed") throw new Error(`reading: ${JSON.stringify(reading)}`);
    await keys("^e");
    if (read("Chemins.md") !== text) throw new Error("the file changed");
  });

  await test("moving a note to a folder keeps the links to it working", async () => {
    await click(".tree [data-path='Alias.md']");
    await until("Alias active", async () => (await activeTitle()) === "Alias");
    await command("Move the note to a folder");
    await until("folder asked", () => exec("return document.activeElement?.classList.contains('modal-input')"));
    await keys("Projets");
    await until("folder listed", () => exec("return document.querySelector('[role=option][aria-selected=true]')?.textContent === 'Projets'"));
    await keys(ENTER);
    await until("moved on disk", () => existsSync(join(vault, "Projets/Alias.md")) && !existsSync(join(vault, "Alias.md")));
    await click(".tree [data-path='Liens.md']");
    await until("Liens active", async () => (await activeTitle()) === "Liens");
    // Off the link's line, so the link is drawn rather than shown as markup.
    await chord([CTRL], "\uE010");
    // The link still leads to the moved note.
    await until("link drawn", () => exec("return [...document.querySelectorAll('.note-view:not([hidden]) .cm-wikilink')].some((a) => a.textContent === 'Point fixe')"));
    await exec("[...document.querySelectorAll('.note-view:not([hidden]) .cm-wikilink')].find((a) => a.textContent === 'Point fixe').scrollIntoView(); return true;");
    await exec("const a = [...document.querySelectorAll('.note-view:not([hidden]) .cm-wikilink')].find((x) => x.textContent === 'Point fixe'); a.id = 'e2e-target'; return true;");
    await click("#e2e-target");
    await until("followed", async () => (await activeTitle()) === "Alias");
    await chord([ALT], LEFT);
    await until("back on Liens", async () => (await activeTitle()) === "Liens");
  });

  await test("nested tags are listed under their parent, and a tag is searched", async () => {
    write("Étiquettes.md", "# Étiquettes\n\nAvec #projet/atlas et aussi #projet.\n");
    await command("Show tags");
    await until("nested tag", () => exec("const b = [...document.querySelectorAll('.tag-item')].find((x) => x.firstChild.textContent === '#projet/atlas'); return !!b && b.style.getPropertyValue('--level') === '1'"), 10000);
    await exec("[...document.querySelectorAll('.tag-item')].find((x) => x.firstChild.textContent === '#projet/atlas').id = 'e2e-tag'; return true;");
    await click("#e2e-tag");
    await until("found", () => exec("return [...document.querySelectorAll('.panel-results .result-file')].some((x) => x.textContent.startsWith('Étiquettes'))"), 10000);
  });

  await test("slash commands insert blocks", async () => {
    await click(".tree [data-path='Liens.md']");
    await until("Liens active", async () => (await activeTitle()) === "Liens");
    await exec("document.querySelector('.note-view:not([hidden]) .cm-content').focus(); return true;");
    await chord([CTRL], "");
    await keys(ENTER, ENTER, "/callo");
    await until("menu", () => exec("return document.querySelector('.cm-tooltip-autocomplete li[aria-selected=true]')?.textContent.includes('Callout')"));
    await settle();
    await keys(ENTER, "Titre");
    await until("inserted", () => read("Liens.md").includes("\n> [!note] Titre\n> "), 6000).catch((e) => {
      throw new Error(`${e.message}: ${JSON.stringify(read("Liens.md"))}`);
    });
  });

  await test("a version from the history is restored", async () => {
    const before = read("Liens.md");
    await command("Show the note's history");
    await until("versions", () => exec("return document.querySelectorAll('.history-panel .plain-list .result-line').length >= 1"));
    // The oldest version is the last line.
    await exec("const l = document.querySelectorAll('.history-panel .plain-list .result-line'); l[l.length - 1].id = 'e2e-version'; return true;");
    await click("#e2e-version");
    await until("detail", () => exec("return !!document.querySelector('.history-detail button.primary')"));
    await click(".history-detail button.primary");
    await until("confirm", () => exec("return !!document.querySelector('.modal-buttons button.primary')"));
    await click(".modal-buttons button.primary");
    await until("restored on disk", () => read("Liens.md") !== before, 6000);
    await until("notice", () => exec("return [...document.querySelectorAll('.notices .notice')].some((n) => n.textContent.includes('Version restored'))"));
    // The replaced text is kept as a version too: nothing is lost.
    await until("kept", () => exec("return document.querySelectorAll('.history-panel .plain-list .result-line').length >= 2"));
  });

  await test("Vim key bindings work when switched on", async () => {
    write("Vim.md", "un\ndeux\ntrois\n");
    await until("listed", () => exec("return !!document.querySelector(\".tree [data-path='Vim.md']\")"));
    await click(".tree [data-path='Vim.md']");
    await until("Vim active", async () => (await activeTitle()) === "Vim");
    const setVim = async (on) => {
      await command("Settings");
      await until("settings", () => exec("return !!document.querySelector('.settings')"));
      await exec("const r = [...document.querySelectorAll('.settings .setting')].find((x) => x.querySelector('label').textContent.startsWith('Vim key bindings')); const i = r.querySelector('input'); if (i.checked !== arguments[0]) i.click(); return true;", on);
      await keys("");
      await until("closed", () => exec("return !document.querySelector('.settings')"));
    };
    await setVim(true);
    await until("vim on", () => exec("return !!document.querySelector('.note-view:not([hidden]) .cm-vimMode, .note-view:not([hidden]) .cm-vim-panel')"));
    await exec("document.querySelector('.note-view:not([hidden]) .cm-content').focus(); return true;");
    await keys("", "gg", "dd");
    await until("line deleted", () => read("Vim.md") === "deux\ntrois\n", 6000).catch((e) => {
      throw new Error(`${e.message}: ${JSON.stringify(read("Vim.md"))}`);
    });
    await keys("u");
    await until("undone", () => read("Vim.md") === "un\ndeux\ntrois\n", 6000);
    await setVim(false);
  });


  const END = "";
  const UP = "";

  await test("properties are edited in place, and a property is renamed in every note", async () => {
    write("Props1.md", "---\njalon: brouillon\ntags: [a, b]\n---\n# P1\n\nTexte.\n");
    write("Props2.md", "---\njalon: fini\n---\n# P2\n");
    await until("listed", () => exec("return !!document.querySelector(\".tree [data-path='Props2.md']\")"));
    await click(".tree [data-path='Props1.md']");
    await until("P1 active", async () => (await activeTitle()) === "Props1");
    await until("pills", () => exec("return [...document.querySelectorAll('.note-view:not([hidden]) .cm-properties .cm-prop-pill')].map((x) => x.textContent).join(',') === '#a,#b'"));
    await click(".note-view:not([hidden]) .cm-properties");
    await until("source shown", () => exec("return !document.querySelector('.note-view:not([hidden]) .cm-properties') && document.querySelector('.note-view:not([hidden]) .cm-content').textContent.includes('jalon: brouillon')"));
    await keys(END, " v2");
    await until("saved", () => read("Props1.md").startsWith("---\njalon: brouillon v2\n"), 6000);
    await chord([CTRL], END);
    await until("grid back", () => exec("return [...document.querySelectorAll('.note-view:not([hidden]) .cm-properties .cm-prop-value')].some((x) => x.textContent === 'brouillon v2')"));
    await command("Rename a property in every note");
    await until("property picker", () => exec("return document.activeElement?.classList.contains('modal-input')"));
    await keys("jalon");
    await until("property listed", () => exec("return document.querySelector('[role=option][aria-selected=true]')?.textContent.startsWith('jalon (2)')"));
    await keys(ENTER);
    await until("new name asked", () => exec("return document.activeElement?.classList.contains('modal-input') && document.activeElement.value === 'jalon'"));
    await keys("^a", "état", ENTER);
    await until("renamed in both", () => read("Props1.md").startsWith("---\nétat: brouillon v2\n") && read("Props2.md").startsWith("---\nétat: fini\n"), 6000).catch((e) => {
      throw new Error(`${e.message}: ${JSON.stringify([read("Props1.md"), read("Props2.md")])}`);
    });
    await until("notice", () => exec("return [...document.querySelectorAll('.notices .notice')].some((n) => n.textContent.includes('Property renamed in 2 notes'))"));
  });

  await test("a selection moves to a new note, and a note is merged into another", async () => {
    write("Composeur.md", "# Composeur\n\nGarder ceci.\n\nDéplacer ceci.\n");
    write("Cible.md", "# Cible\n\nDébut.\n");
    await until("listed", () => exec("return !!document.querySelector(\".tree [data-path='Cible.md']\")"));
    await click(".tree [data-path='Composeur.md']");
    await until("Composeur active", async () => (await activeTitle()) === "Composeur");
    await exec("document.querySelector('.note-view:not([hidden]) .cm-content').focus(); return true;");
    await chord([CTRL], END);
    await keys(UP);
    await chord([SHIFT], END);
    await command("Move the selection to a new note");
    await until("name asked", () => exec("return document.activeElement?.classList.contains('modal-input')"));
    await keys("^a", "Extrait", ENTER);
    await until("extracted", () => existsSync(join(vault, "Extrait.md")) && read("Extrait.md") === "Déplacer ceci.\n" && read("Composeur.md") === "# Composeur\n\nGarder ceci.\n\n[[Extrait]]\n", 6000).catch((e) => {
      throw new Error(`${e.message}: ${JSON.stringify([existsSync(join(vault, "Extrait.md")) && read("Extrait.md"), read("Composeur.md")])}`);
    });
    await until("extract notice", () => exec("return [...document.querySelectorAll('.notices .notice')].some((n) => n.textContent.includes('Moved to Extrait'))"));
    await click(".tree [data-path='Extrait.md']");
    await until("Extrait active", async () => (await activeTitle()) === "Extrait");
    await command("Merge this note into another…");
    await until("target asked", () => exec("return document.activeElement?.classList.contains('modal-input')"));
    await keys("Cible");
    await until("target listed", () => exec("return document.querySelector('[role=option][aria-selected=true]')?.textContent.startsWith('Cible')"));
    await keys(ENTER);
    await until("confirm", () => exec("return !!document.querySelector('.modal-buttons button.primary')"));
    await click(".modal-buttons button.primary");
    await until("merged", () => !existsSync(join(vault, "Extrait.md")) && read("Cible.md").includes("Début.") && read("Cible.md").includes("Déplacer ceci.") && read("Composeur.md").includes("[[Cible"), 6000).catch((e) => {
      throw new Error(`${e.message}: ${JSON.stringify([read("Cible.md"), read("Composeur.md")])}`);
    });
    await until("Cible open", async () => (await activeTitle()) === "Cible");
  });

  await test("tables, footnotes, highlights and comments are drawn, and hidden markup stays in the file", async () => {
    const text = "# Formats\n\nUn mot ==surligné== et une note[^1]. %%caché%%\n\n| A | B |\n|---|---|\n| 1 | 2 |\n\nFin.\n\n[^1]: La note.\n";
    write("Formats.md", text);
    await until("listed", () => exec("return !!document.querySelector(\".tree [data-path='Formats.md']\")"));
    await click(".tree [data-path='Formats.md']");
    await until("Formats active", async () => (await activeTitle()) === "Formats");
    await exec("document.querySelector('.note-view:not([hidden]) .cm-content').focus(); return true;");
    await chord([CTRL], END);
    const V = ".note-view:not([hidden])";
    await until("live preview", () =>
      exec(
        "const c = document.querySelector(arguments[0] + ' .cm-content'); const t = c.textContent; return !!c.querySelector('.cm-block-table table') && t.includes('surligné') && !t.includes('==surligné') && !t.includes('caché')",
        V,
      ),
    );
    await keys("^e");
    await until("reading", () =>
      exec(
        "const r = document.querySelector(arguments[0] + ' .reading'); return r && !r.hidden && r.querySelector('mark')?.textContent === 'surligné' && !!r.querySelector('table') && !!r.querySelector('sup.footnote-ref a') && !!r.querySelector('.footnote-definition') && !r.textContent.includes('caché')",
        V,
      ),
    );
    await keys("^e");
    if (read("Formats.md") !== text) throw new Error("the file changed");
  });

  await test("a bookmark is added with a visible notice and listed", async () => {
    await click(".tree [data-path='Formats.md']");
    await until("Formats active", async () => (await activeTitle()) === "Formats");
    await command("Bookmark this note (or remove its bookmark)");
    await until("notice", () => exec("return [...document.querySelectorAll('.notices .notice')].some((n) => n.textContent === 'Bookmarked')"));
    await command("Show bookmarks");
    await until("listed", () => exec("return [...document.querySelectorAll('.bookmark-list .bookmark-label')].some((x) => x.textContent.includes('Formats'))"));
  });
  await test("renaming a heading or a block id updates the links to it", async () => {
    await keys("^o");
    await until("switcher", () => exec("return document.querySelector('.modal-input') !== null"));
    await keys("plan");
    await until("result", () => exec("return document.querySelector('[role=option]')?.textContent.includes('Plan')"));
    await keys(ENTER);
    await until("Plan open", () => exec("return document.querySelector('.tab[aria-selected=true] .tab-title').textContent === 'Plan'"));
    await clickOnce("#tab-outline");
    await until("outline", () => exec("return [...document.querySelectorAll('.outline button')].some(b => b.textContent === 'Étape un')"));
    await exec("[...document.querySelectorAll('.outline button')].find(b => b.textContent === 'Étape un').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true })); return true;");
    await until("prompt", () => exec("return document.querySelector('.modal input')?.value === 'Étape un'"));
    await keys("^a", "Première étape", ENTER);
    await until("heading renamed", () => read("Projets/Plan.md").includes("## Première étape"));
    await until("heading link", () => read("Renvois.md").includes("[[Plan#Première étape]]"));
    // Block id: the cursor goes to the last line, then the command.
    await clickOnce(".note-view:not([hidden]) .cm-content");
    await keys("^\uE010", "\uE013");
    await keys("^p", "rename block");
    await until("palette", () => exec("return document.querySelector('[role=option]')?.textContent.includes('block id')"));
    await keys(ENTER);
    await until("block prompt", () => exec("return document.querySelector('.modal input')?.value === 'cle'"));
    await keys("^a", "point-cle", ENTER);
    await until("block renamed", () => read("Projets/Plan.md").includes("Point clé ^point-cle"));
    await until("block link", () => read("Renvois.md").includes("[[Plan#^point-cle]]"));
    await until("editor shows it", () => exec("return document.querySelector('.note-view:not([hidden]) .cm-content').textContent.includes('^point-cle')"));
  });

  await test("git: create a repository, commit, and synchronise with another clone", async () => {
    await openPanel("left", "git");
    // What the panel and the notices show, for a failure report.
    await exec("window.__gitlog = []; const t = () => Math.round(performance.now()); document.addEventListener('click', (e) => window.__gitlog.push(`click ${e.target.textContent} ${t()}`), true); new MutationObserver(() => { const bs = [...document.querySelectorAll('.git-actions button')]; window.__gitlog.push(`render ${bs.map((b) => `${b.textContent}${b.disabled ? ' off' : ' on'}`).join(', ') || 'no buttons'} ${t()}`); }).observe(document.querySelector('.git-panel'), { childList: true }); new MutationObserver((ms) => { for (const m of ms) for (const n of m.addedNodes) if (n.classList?.contains('notice')) window.__gitlog.push(`notice ${n.textContent} ${t()}`); }).observe(document.body, { childList: true, subtree: true }); globalThis.__tessellaTrace = []; return true;");
    await until("init button", () => exec("return [...document.querySelectorAll('.git-panel button')].some(b => b.textContent === 'Create a Git repository')"));
    await exec("[...document.querySelectorAll('.git-panel button')].find(b => b.textContent === 'Create a Git repository').click(); return true;");
    await until("confirm", () => exec("return document.querySelector('.modal-buttons .primary') !== null"));
    await clickOnce(".modal-buttons .primary");
    await until("changes listed", () => exec("return document.querySelectorAll('.git-panel .result-line').length >= 3"));
    await exec("const m = document.querySelector('.git-panel textarea'); m.value = 'Premier commit'; m.dispatchEvent(new Event('input')); return true;");
    // The changes are listed while the repository is still being created, with
    // Commit disabled until that ends: a click then does nothing.
    await until("commit enabled", () => exec("const b = document.querySelector('.git-actions .primary'); return b !== null && !b.disabled"));
    await clickOnce(".git-actions .primary");
    try {
      await until("committed", () => git(vault, "log", "--format=%s").trim() === "Premier commit");
    } catch (e) {
      // Wait to see whether the panel comes back late, or never.
      await sleep(20000);
      // Does a fresh call to the app still get an answer?
      const fresh = await wd("POST", s("/execute/async"), {
        script: "const done = arguments[arguments.length - 1]; const t0 = performance.now(); window.__TAURI_INTERNALS__.invoke('git_state').then((r) => done(`answered in ${Math.round(performance.now() - t0)} ms: ${JSON.stringify(r).slice(0, 80)}`), (e) => done(`failed: ${e}`)); setTimeout(() => done('no answer in 5 s'), 5000);",
        args: [],
      }).catch((err) => `? ${err.message}`);
      console.error(`fresh git_state: ${JSON.stringify(fresh)}`);
      // Where the app's threads are, if it is stuck (E2E_STACKS=1).
      if (process.env.E2E_STACKS) {
        try {
          const pid = execFileSync("pgrep", ["-f", `^${app} `], { encoding: "utf8" }).trim().split("\n")[0];
          writeFileSync(`/tmp/e2e-stacks-${pid}.txt`, execFileSync("gdb", ["-p", pid, "-batch", "-ex", "thread apply all bt 30"], { encoding: "utf8", maxBuffer: 64 << 20, timeout: 120000 }));
        } catch (err) {
          console.error(`stacks: ${err.message}`);
        }
      }
      const seen = await exec("return JSON.stringify({ now: Math.round(performance.now()), log: window.__gitlog, calls: (globalThis.__tessellaTrace || []).filter((x) => x[0].startsWith('git_') || x[0].startsWith('save')).map((x) => `${x[0]} ${Math.round(x[1])}-${Math.round(x[2])}`), panel: document.querySelector('.git-panel')?.innerText })").catch(() => "?");
      throw new Error(`${e.message}; app showed ${seen}`, { cause: e });
    }
    if (git(vault, "status", "--porcelain").trim() !== "") throw new Error("uncommitted files left");
    // Another computer: a bare remote and a second clone.
    const remote = join(base, "remote.git");
    const other = join(base, "other");
    execFileSync("git", ["init", "--quiet", "--bare", remote], { env, stdio: "ignore" });
    git(vault, "remote", "add", "origin", remote);
    git(vault, "push", "--quiet", "-u", "origin", "main");
    execFileSync("git", ["clone", "--quiet", remote, other], { env, stdio: "ignore" });
    writeFileSync(join(other, "Bienvenue.md"), readFileSync(join(other, "Bienvenue.md"), "utf8") + "\nAjout depuis l'autre ordinateur\n");
    git(other, "commit", "--quiet", "-am", "autre");
    git(other, "push", "--quiet");
    write("Projets/Roadmap.md", read("Projets/Roadmap.md") + "\nAjout local\n");
    await click(".tree [data-path='Bienvenue.md']");
    await until("Bienvenue open", () => exec("return document.querySelector('.tab[aria-selected=true] .tab-title').textContent === 'Bienvenue'"));
    await openPanel("left", "git");
    // Wait until the panel has seen the local change, so that it is not redrawn under the click.
    await until("local change listed", () => exec("return [...document.querySelectorAll('.git-panel .result-line')].some((l) => l.textContent.includes('Roadmap'))"));
    await until("sync enabled", () => exec("const b = [...document.querySelectorAll('.git-actions button')][1]; return b && !b.disabled"));
    await exec("[...document.querySelectorAll('.git-actions button')][1].click(); return true;");
    try {
      await until("pulled", () => read("Bienvenue.md").includes("Ajout depuis l'autre ordinateur"), 15000);
    } catch (e) {
      // Say what the app showed, to tell the app's fault from the test's.
      const seen = await exec("return JSON.stringify({ log: window.__gitlog, panels: document.querySelectorAll('.git-panel').length, actions: document.querySelectorAll('.git-actions').length, inDom: [...document.querySelectorAll('.git-panel')].map((p) => p.isConnected && p.offsetParent !== null), buttons: [...document.querySelectorAll('.git-actions button')].map((b) => b.textContent + (b.disabled ? ' (disabled)' : '')), panel: document.querySelector('.git-panel')?.innerText, notices: [...document.querySelectorAll('.notice, [role=alert], [role=status]')].map((n) => n.textContent) })").catch(() => "?");
      const head = git(vault, "log", "--oneline", "-3").trim();
      // Later, or never: a slow sync or a lost click.
      let later = "never in 30 s more";
      const t0 = Date.now();
      while (Date.now() - t0 < 30000) {
        if (read("Bienvenue.md").includes("Ajout depuis l'autre ordinateur")) { later = `${Date.now() - t0} ms later`; break; }
        await new Promise((r) => setTimeout(r, 250));
      }
      throw new Error(`${e.message}; head ${head}; app showed ${seen}; pulled ${later}`, { cause: e });
    }
    // The open note shows what arrived.
    await until("editor updated", () => exec("return document.querySelector('.note-view:not([hidden]) .cm-content').textContent.includes('Ajout depuis')"));
    // The push follows the merge; the other clone gets the local change.
    await until("pushed", () => {
      git(other, "pull", "--quiet");
      return readFileSync(join(other, "Projets/Roadmap.md"), "utf8").includes("Ajout local");
    }, 15000);
    await until("clean", () => exec("return document.querySelector('.git-panel')?.textContent.includes('No changes since the last commit.')"));
    await shot("git-panel");
    await clickOnce("#tab-files");
  });

  await test("sync: end-to-end encrypted sync through a server with a second device", async () => {
    const port = 20000 + Math.floor(Math.random() * 20000);
    const srvData = join(base, "sync-server");
    const server = spawn(join(repo, "target/release/tessella-sync-server"), ["--data", srvData, "--listen", `127.0.0.1:${port}`], {
      env: { ...env, TESSELLA_INVITE: "e2e-invite" },
      stdio: "ignore",
    });
    try {
      await until("sync server", async () => (await fetch(`http://127.0.0.1:${port}/v1/health`).catch(() => null))?.ok === true, 15000);
      await openPanel("left", "sync");
      await until("set-up button", () => exec("return [...document.querySelectorAll('.sync-panel button')].some(b => b.textContent === 'Set up sync for this vault')"));
      await exec("[...document.querySelectorAll('.sync-panel button')].find(b => b.textContent === 'Set up sync for this vault').click(); return true;");
      await until("form", () => exec("return document.querySelector('.sync-form') !== null"));
      const pass = await exec("return document.querySelectorAll('.sync-form input')[1].value");
      if (pass.length < 24) throw new Error(`proposed passphrase: ${pass}`);
      await exec(
        "const f = document.querySelector('.sync-form'); const i = f.querySelectorAll('input'); i[2].value = arguments[0]; i[3].value = 'e2e-invite'; f.querySelector('input[type=checkbox]').checked = false; return true;",
        `http://127.0.0.1:${port}`,
      );
      await shot("sync-setup");
      await clickOnce(".sync-form .primary");
      await until("first sync", () => exec("return document.querySelector('.sync-panel .sync-state')?.textContent.startsWith('Synced')"), 30000);
      const code = await exec("return document.querySelector('.sync-panel textarea').value");
      if (!code.startsWith("TSL1-")) throw new Error(code);
      // The server holds only ciphertext: no file name or text in the clear.
      let stored = "";
      try {
        stored = execFileSync("grep", ["-rl", "-e", "Bienvenue", "-e", "Tessella garde", srvData], { encoding: "utf8" });
      } catch {
        // grep exits with 1 when nothing matches.
      }
      if (stored) throw new Error(`plain text on the server: ${stored}`);
      // A second device, without a window.
      const other = join(base, "device2");
      mkdirSync(other);
      const env2 = { ...env, XDG_DATA_HOME: join(base, "data2"), XDG_CACHE_HOME: join(base, "cache2"), TESSELLA_PASSPHRASE: pass };
      const cli = (...a) => execFileSync(app, ["sync", ...a], { env: env2, encoding: "utf8" });
      cli("join", other, "--code", code, "--device", "second");
      const first = cli("now", other);
      if (!first.startsWith("Synced:")) throw new Error(first);
      if (readFileSync(join(other, "Bienvenue.md"), "utf8") !== read("Bienvenue.md")) throw new Error("Bienvenue.md differs on the second device");
      if (!readFileSync(join(other, "Latin1.md")).equals(latin1)) throw new Error("bytes of Latin1.md changed");
      if (existsSync(join(other, ".git"))) throw new Error("hidden folders were synced");
      // A change made on the second device reaches the open note.
      writeFileSync(join(other, "Idées vives.md"), readFileSync(join(other, "Idées vives.md"), "utf8") + "\nDepuis le second appareil\n");
      cli("now", other);
      await click(".tree [data-path='Idées vives.md']");
      await until("note open", () => exec("return document.querySelector('.tab[aria-selected=true] .tab-title').textContent === 'Idées vives'"));
      await openPanel("left", "sync");
      await until("sync now", () => exec("return [...document.querySelectorAll('.sync-panel button')].some(b => b.textContent === 'Sync now' && !b.disabled)"));
      await exec("[...document.querySelectorAll('.sync-panel button')].find(b => b.textContent === 'Sync now').click(); return true;");
      await until("arrived", () => read("Idées vives.md").includes("Depuis le second appareil"), 30000);
      await until("editor updated", () => exec("return document.querySelector('.note-view:not([hidden]) .cm-content').textContent.includes('Depuis le second appareil')"));
      // A change made here is sent shortly after, without pressing anything.
      write("Projets/Plan.md", read("Projets/Plan.md") + "\nAjout pour la synchro\n");
      await until(
        "reached the second device",
        () => {
          cli("now", other);
          return readFileSync(join(other, "Projets/Plan.md"), "utf8").includes("Ajout pour la synchro");
        },
        30000,
      );
      // The status bar speaks of the sync only when it fails.
      await until("synced", () => exec("return document.querySelector('.sync-panel .sync-state')?.textContent.startsWith('Synced') && !document.querySelector('.statusbar .sync-indicator')"));
      await shot("sync-panel");
      await clickOnce("#tab-files");
    } finally {
      server.kill();
    }
  });

  await test("query blocks show live results and tick tasks in other notes", async () => {
    await click(".tree [data-path='Tableau.md']");
    await until("Tableau", () => exec("return document.querySelector('.tab[aria-selected=true] .tab-title')?.textContent === 'Tableau'"));
    const table = () => exec("const t = document.querySelector('.note-view:not([hidden]) .cm-query table'); return t && [...t.querySelectorAll('tr')].map((r) => [...r.children].map((c) => c.textContent).join('|')).join(';')");
    const rows = await until("table", table);
    if (rows !== "Note|État|Tags;Bienvenue|en cours|2") throw new Error(`table: ${rows}`);
    const tasks = () => exec("return [...document.querySelectorAll('.note-view:not([hidden]) .cm-query .tql-task')].map((li) => (li.querySelector('input').checked ? 'x ' : '  ') + li.querySelector('.tql-task-text').textContent).join(';')");
    const before = await until("tasks", tasks);
    if (before !== "  pain;  lait 📅 2026-12-20") throw new Error(`tasks: ${before}`);
    await shot("query-blocks");
    await clickOnce(".note-view:not([hidden]) .cm-query .tql-task:nth-child(2) input");
    await until("Courses.md ticked", () => /^- \[x\] lait 📅 2026-12-20 ✅ \d{4}-\d{2}-\d{2}$/m.test(read("Courses.md")));
    if (!read("Courses.md").includes("- [ ] pain\n")) throw new Error(read("Courses.md"));
    await until("widget refreshed", async () => (await tasks()).startsWith("  pain;x lait"));
    // Reading view runs the same blocks.
    await keys("^e");
    await until("reading table", () => exec("const r = document.querySelector('.note-view:not([hidden]) .reading'); return r && !r.hidden && r.querySelectorAll('.tql-result').length === 2 && r.querySelector('td a')?.textContent === 'Bienvenue'"));
    await keys("^e");
    // Clicking a result opens the note.
    await clickOnce(".note-view:not([hidden]) .cm-query td a");
    await until("Bienvenue opened", () => exec("return document.querySelector('.tab[aria-selected=true] .tab-title')?.textContent === 'Bienvenue'"));
  });

  await test("daily notes, calendar and templates", async () => {
    const pad = (n) => String(n).padStart(2, "0");
    const now = new Date();
    const today = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
    // Vault settings: daily notes in Journal with a template, weekly notes on, templates folder.
    await keys("^,");
    await until("vault settings", () => exec("return document.querySelectorAll('.settings-vault fieldset').length === 5"));
    await exec(`
      const set = (el, v) => { if (el.type === 'checkbox') el.checked = v; else el.value = v; el.dispatchEvent(new Event('change')); };
      const fs = document.querySelectorAll('.settings-vault fieldset');
      const day = fs[0].querySelectorAll('input[type=text]');
      set(day[0], 'Journal'); set(day[2], 'Modèles/Jour.md');
      set(fs[1].querySelector('input[role=switch]'), true);
      set(fs[1].querySelectorAll('input[type=text]')[0], 'Journal');
      const all = document.querySelectorAll('.settings-vault > .setting input[type=text]');
      set(all[0], 'Modèles');
      return true;`);
    await until("preview", () => exec("return /\\d{4}-\\d{2}-\\d{2}/.test(document.querySelector('.settings-vault .setting-preview')?.textContent ?? '')"));
    await sleep(300);
    await keys("\uE00C");
    await until("settings closed", () => exec("return document.querySelector('.settings-vault') === null"));
    // Alt+D: the template asks its question, then the note opens with the cursor.
    await chord([ALT], "d");
    await until("template question", () => exec("return document.querySelector('form.template-prompts select') !== null"));
    await exec("const s = document.querySelector('form.template-prompts select'); s.value = 'moyen'; return true;");
    await clickOnce("form.template-prompts button[type=submit]");
    const daily = `Journal/${today}.md`;
    await until("daily note", () => exec(`return document.querySelector('.tab[aria-selected=true] .tab-title')?.textContent === '${today}'`));
    if (read(daily) !== `# ${today}\n\nHumeur : moyen\n\n\n`) throw new Error(JSON.stringify(read(daily)));
    await keys("écrit");
    await until("typed at the cursor", () => read(daily) === `# ${today}\n\nHumeur : moyen\n\nécrit\n`);
    // Calendar: today has a note; the week number opens the weekly note.
    await openPanel("right", "calendar");
    await until("calendar", () => exec(`return document.querySelector('[data-date="${today}"]')?.classList.contains('has-note')`));
    await exec("document.querySelectorAll('.notices .notice').forEach((n) => n.remove()); return true;");
    await shot("calendar");
    await clickOnce(`tr:has([data-date="${today}"]) button.calendar-week`);
    await until("weekly note", () => exec("return /^\\d{4}-W\\d{2}$/.test(document.querySelector('.tab[aria-selected=true] .tab-title')?.textContent ?? '')"));
    // Alt+T inserts a template: properties merged into the note, body at the cursor.
    await chord([ALT], "t");
    await until("template list", () => exec("return [...document.querySelectorAll('.modal-list li')].map((li) => li.textContent).join(',').includes('Réunion')"));
    await keys("réu", ENTER);
    await until("question", () => exec("return document.querySelector('form.template-prompts input') !== null"));
    await exec("const i = document.querySelector('form.template-prompts input'); i.value = 'budget'; return true;");
    await clickOnce("form.template-prompts button[type=submit]");
    const week = await exec("return document.querySelector('.tab[aria-selected=true] .tab-title')?.textContent");
    await until("template inserted", () => {
      try {
        return read(`Journal/${week}.md`) === `---\ntype: réunion\n---\n## ${week} — budget\n`;
      } catch {
        return false;
      }
    });
    // Alt+D again opens the existing daily note without asking anything.
    await chord([ALT], "d");
    await until("daily again", () => exec(`return document.querySelector('.tab[aria-selected=true] .tab-title')?.textContent === '${today}'`));
  });

  await test("views: kanban moves, table edits and Bases files", async () => {
    await click(".tree [data-path='Suivi.tql']");
    await until("kanban", () => exec("return document.querySelectorAll('.view-kanban-column').length === 3"));
    // Alt+→ on a card moves it to the next column by changing its property.
    await exec("document.querySelector(\".view-card[data-path='Suivi/Alpha.md'] .view-card-title\").focus(); return true;");
    await chord([ALT], RIGHT);
    await until("property changed", () => read("Suivi/Alpha.md") === "---\nstatut: en cours\néchéance: 2026-12-20\n---\nA\n");
    await until("board refreshed", () => exec("return document.querySelectorAll(\".view-kanban-column[data-column='en cours'] .view-card\").length === 2"));
    // The board takes the pane's whole width, not that of its first column.
    const fits = await exec("const b = document.querySelector('.view-file .view-kanban'); return b.clientWidth >= document.querySelector('.view-file-body').clientWidth - 1;");
    if (!fits) throw new Error("the kanban board is narrower than its columns");
    await exec("document.querySelectorAll('.notices .notice').forEach((n) => n.remove()); return true;");
    await shot("views-kanban");
    // Second view: a table whose property cells can be edited in place.
    await click(".view-tabs button:nth-child(2)");
    await until("table", () => exec("return document.querySelectorAll('.view-file tbody tr').length === 2"));
    await exec("const td = document.querySelectorAll('.view-file tbody tr')[1].querySelectorAll('td')[2]; td.focus(); return true;");
    await keys(ENTER);
    await until("cell input", () => exec("return document.activeElement?.classList.contains('view-cell-input')"));
    await keys("2026-12-31", ENTER);
    await until("new property", () => read("Suivi/Beta.md") === "---\nstatut: en cours\néchéance: 2026-12-31\n---\nB\n");
    // A Bases file: cards, a view it cannot translate, and saving it as a .tql view.
    await click(".tree [data-path='Lectures.base']");
    await until("cards", () => exec("return document.querySelectorAll('.view-file .view-card').length === 2"));
    if (!(await exec("return document.querySelector('.view-file .view-card dt')?.textContent === 'État'"))) throw new Error("displayName not used");
    await click(".view-tabs button:nth-child(2)");
    await until("error shown", () => exec("return document.querySelector('.view-file [role=alert]')?.textContent.includes('file.ctime')"));
    await click(".view-file-tools button");
    await until("converted", () => existsSync(join(vault, "Lectures.tql")));
    if (!read("Lectures.tql").includes("// view: cards")) throw new Error(read("Lectures.tql"));
    await until("opened", () => exec("return document.querySelectorAll('.view-file .view-card').length === 2"));
  });

  await test("pasted and dropped files are saved in the vault and linked", async () => {
    // A 1×1 PNG, pasted the way a screenshot tool puts it on the clipboard.
    const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
    await click(".tree [data-path='Courses.md']");
    await until("note", () => exec("return document.querySelector('.tab[aria-selected=true] .tab-title')?.textContent === 'Courses'"));
    await click(".note-view:not([hidden]) .cm-content");
    await keys("^\uE010", ENTER);
    const fire = (type, file, mime) => exec(`
      const bytes = Uint8Array.from(atob(arguments[0]), (c) => c.charCodeAt(0));
      const file = new File([bytes], ${JSON.stringify(file)}, { type: ${JSON.stringify(mime)} });
      const content = document.querySelector('.note-view:not([hidden]) .cm-content');
      const r = content.getBoundingClientRect();
      const ev = new Event(${JSON.stringify(type)}, { bubbles: true, cancelable: true });
      const data = { files: [file], types: ['Files'], getData: () => '' };
      Object.defineProperty(ev, ${JSON.stringify(type)} === 'paste' ? 'clipboardData' : 'dataTransfer', { value: data });
      Object.defineProperty(ev, 'clientX', { value: r.left + 5 });
      Object.defineProperty(ev, 'clientY', { value: r.bottom - 5 });
      content.dispatchEvent(ev);
      return ev.defaultPrevented;`, png);
    if (!(await fire("paste", "image.png", "image/png"))) throw new Error("paste not handled");
    await until("image saved", () => readdirSync(vault).some((f) => /^Image \d{4}-\d\d-\d\d \d{6}\.png$/.test(f)));
    const name = readdirSync(vault).find((f) => /^Image .*\.png$/.test(f));
    if (!readFileSync(join(vault, name)).equals(Buffer.from(png, "base64"))) throw new Error("bytes differ");
    await until("link saved", () => read("Courses.md").includes(`![[${name}]]`), 6000);
    // Dropped from the file manager: the file keeps its own name.
    if (!(await fire("drop", "Devis [v2].pdf", "application/pdf"))) throw new Error("drop not handled");
    await until("pdf saved", () => existsSync(join(vault, "Devis -v2-.pdf")));
    await until("pdf linked", () => read("Courses.md").includes("![[Devis -v2-.pdf]]"), 6000);
    await keys(ENTER);
    await until("image shown", () => exec("const i = document.querySelector('.note-view:not([hidden]) img.cm-image'); return !!i && i.complete && i.naturalWidth === 1"));
    await until("listed", () => exec(`return !!document.querySelector(".tree [data-path='${name}']")`));
  });

  await test("callouts and diagrams are drawn in live preview", async () => {
    // An earlier test renamed "Idées": the link here was updated with it.
    const before = read("Encadrés.md");
    await click(".tree [data-path='Encadrés.md']");
    const V = ".note-view:not([hidden])";
    await until("callout drawn", () => exec("return document.querySelectorAll(arguments[0] + ' .cm-line.cm-callout').length === 3 && !!document.querySelector(arguments[0] + ' .cm-callout-title')", V));
    await until("diagram drawn", () => exec("return !!document.querySelector(arguments[0] + ' .cm-block-mermaid svg')", V));
    // Away from the cursor its "[!warning]-" and ">" are hidden; the card is on the text column.
    const card = await exec(
      "const v = arguments[0]; const l = document.querySelector(v + ' .cm-line.cm-callout-first'); const p = [...document.querySelectorAll(v + ' .cm-line')].find((x) => x.textContent === 'Entre les deux.'); const r = document.createRange(); r.selectNodeContents(p); return { text: l.textContent, marker: !!document.querySelector(v + ' .cm-callout-marker'), card: l.getBoundingClientRect().left, column: r.getClientRects()[0].left, top: l.getBoundingClientRect().top, after: p.getBoundingClientRect().top };",
      V,
    );
    if (card.text !== "Avant de partir" || card.marker) throw new Error(`callout head: ${JSON.stringify(card)}`);
    if (Math.abs(card.card - card.column) > 1) throw new Error(`callout off the text column: ${JSON.stringify(card)}`);
    await exec("document.querySelectorAll('.notices .notice').forEach((n) => n.remove()); return true;");
    await shot("live-callouts");
    // Putting the cursor in it shows its marks, and nothing moves up or down.
    await click(`${V} .cm-callout-title`);
    await until("marker shown", () => exec("return document.querySelector(arguments[0] + ' .cm-callout-marker')?.textContent === '[!warning]- '", V));
    const moved = await exec(
      "const v = arguments[0]; const l = document.querySelector(v + ' .cm-line.cm-callout-first'); const p = [...document.querySelectorAll(v + ' .cm-line')].find((x) => x.textContent === 'Entre les deux.'); return { top: l.getBoundingClientRect().top, after: p.getBoundingClientRect().top };",
      V,
    );
    if (Math.abs(moved.top - card.top) > 0.5 || Math.abs(moved.after - card.after) > 0.5) throw new Error(`text jumped: ${JSON.stringify({ card, moved })}`);
    // Its task box ticks the line in the note, and nothing else changes.
    await click(`${V} .cm-callout input.cm-task`);
    await until("ticked", () => read("Encadrés.md").includes("> - [x] fermer le gaz"), 6000);
    const after = read("Encadrés.md");
    if (after.replace("[x]", "[ ]") !== before) throw new Error(`other bytes changed: ${JSON.stringify(after)}`);
    // The diagram's edit button shows its source under the cursor.
    await click(`${V} .cm-block-mermaid .cm-query-edit`);
    await until("source", () => exec("return !document.querySelector(arguments[0] + ' .cm-block-mermaid') && document.querySelector(arguments[0] + ' .cm-content').textContent.includes('graph LR')", V));
    // The callout's link is followed.
    await click(`${V} .cm-callout .cm-wikilink`);
    await until("followed", () => exec("return document.querySelector('.tab[aria-selected=true] .tab-title')?.textContent === 'Idées vives'"));
  });

  await test("graph: WebGL view of the vault, keyboard moves and the local graph", async () => {
    const G = ".graph-view .graph-canvas";
    await keys("^g");
    await until("graph tab", () => exec("return document.querySelector('.tab[aria-selected=true] .tab-title')?.textContent === 'Graph'"));
    const kind = await until("renderer", () => exec("return document.querySelector(arguments[0])?.dataset.renderer", G));
    if (kind !== "webgl2") throw new Error(`renderer: ${kind}`);
    const first = await until("nodes", async () => {
      const st = await probe(G, "stats");
      return st.size.nodes > 5 && st;
    });
    if (first.size.links < 4) throw new Error(JSON.stringify(first.size));
    // The layout runs in a worker and settles.
    const settled = await until("settled", async () => {
      const st = await probe(G, "stats");
      return st.alpha < 0.01 && st;
    }, 15000);
    if (!settled.layout.inWorker) throw new Error("layout not in a worker");
    // Notes get positions of their own.
    const a = await probe(G, "position:Bienvenue.md");
    const b = await probe(G, "position:Idées vives.md");
    if (!a || !b || Math.hypot(a[0] - b[0], a[1] - b[1]) < 1) throw new Error(`positions: ${a} ${b}`);
    await exec("document.querySelectorAll('.notices .notice').forEach((n) => n.remove()); return true;");
    await shot("graph");
    // Keyboard: focus the canvas, move to a node; every move is announced; Enter opens.
    await exec("document.querySelector(arguments[0]).focus(); return true;", G);
    await keys(RIGHT);
    const said = await until("announced", () => exec("return document.querySelector(arguments[0] + ' [aria-live]').textContent", G));
    await keys(RIGHT, DOWN, LEFT);
    const chosen = (await probe(G, "stats")).selected;
    if (!chosen || !said) throw new Error(`selection: ${chosen} ${said}`);
    await keys(ENTER);
    if (chosen.endsWith(".md")) {
      const name = chosen.replace(/^.*\//, "").replace(/\.md$/, "");
      await until("opened", () => exec("return document.querySelector('.tab[aria-selected=true] .tab-title')?.textContent === arguments[0]", name));
    } else await sleep(300);
    // The local graph of the open note, in the right sidebar.
    await keys("^o");
    await keys("Bienvenue");
    await keys(ENTER);
    await until("note", () => exec("return document.querySelector('.tab[aria-selected=true] .tab-title')?.textContent === 'Bienvenue'"));
    await chord([CTRL, SHIFT], "g");
    const L = ".local-graph-panel .graph-canvas";
    await until("local graph", async () => {
      if (!(await exec("const c = document.querySelector(arguments[0]); return !!c && c.offsetWidth > 0", L))) return false;
      return (await probe(L, "stats")).size.nodes > 1;
    });
    if (!(await probe(L, "position:Bienvenue.md"))) throw new Error("local graph without its note");
    // The shortcut belongs to the graph, not to the editor's search.
    if (await exec("return !!document.querySelector('.note-view:not([hidden]) .find-panel')")) throw new Error("the editor's search opened too");
    await sleep(800);
    await exec("document.querySelectorAll('.notices .notice').forEach((n) => n.remove()); return true;");
    await shot("local-graph");
  });

  await test("publishing exports only the published notes as a site", async () => {
    const out = join(base, "site");
    await keys("^p", "static site");
    await until("palette", () => exec("return document.querySelector('[role=option]')?.textContent.includes('static site')"));
    await keys(ENTER);
    await until("plan", () => exec("return /^1 note will be published/.test(document.querySelector('.publish-preview')?.textContent ?? '')"));
    await exec("const i = document.querySelector('.publish-form input[id$=dir]'); i.value = arguments[0]; i.dispatchEvent(new Event('input')); return true;", out);
    await until("enabled", () => exec("return document.querySelector('.publish-form .primary')?.disabled === false"));
    await shot("publish");
    await clickOnce(".publish-form .primary");
    await until("report", () => exec("return /^Published 1 note/.test(document.querySelector('.publish-result')?.textContent ?? '')"), 20000);
    for (const f of ["index.html", "Publique.html", ".tessella-site", "_site/site.js", "_site/search-data.js"]) if (!existsSync(join(out, f))) throw new Error(`missing ${f}`);
    if (existsSync(join(out, "Idées.html")) || existsSync(join(out, "Bienvenue.html"))) throw new Error("an unpublished note was exported");
    const page = readFileSync(join(out, "Publique.html"), "utf8");
    if (page.includes("Idées.html") || !page.includes("Idées")) throw new Error("the private link is not plain text");
    const unnamed = await exec(`return [...document.querySelectorAll('.publish-form button, .publish-form input, .publish-form select')].filter((el) => !(el.getAttribute('aria-label') || el.textContent.trim() || (el.id && document.querySelector('label[for="' + el.id + '"]')))).map((el) => el.outerHTML.slice(0, 80));`);
    if (unnamed.length) throw new Error(unnamed.join("\n"));
    const saved = await exec("return document.querySelector('.publish-form input[id$=dir]').value");
    if (saved !== out) throw new Error(saved);
    await keys("\uE00C");
    await until("closed", () => exec("return document.querySelector('.publish-form') === null"));
  });

  await test("extensions: install with consent, sandbox, commands, code blocks, a hung one is stopped", async () => {
    // Three plugins outside the vault: the progress example, a probe of the sandbox, one that hangs.
    const src = join(base, "plugins-src");
    const plugin = (id, permissions, main) => {
      mkdirSync(join(src, id), { recursive: true });
      writeFileSync(join(src, id, "manifest.json"), JSON.stringify({ id, name: id[0].toUpperCase() + id.slice(1), version: "1.0.0", api: 1, permissions }));
      writeFileSync(join(src, id, "main.js"), main);
    };
    plugin("progress", [], readFileSync(join(repo, "examples/plugins/progress/main.js"), "utf8"));
    plugin(
      "probe",
      ["vault:read"],
      `tessella.commands.add({ id: "probe", name: "Probe the sandbox", run: async () => {
        tessella.statusBar.set("probing");
        const out = {};
        for (const n of ["fetch", "XMLHttpRequest", "WebSocket", "EventSource", "importScripts", "indexedDB", "caches", "Worker", "BroadcastChannel"]) out[n] = typeof self[n];
        try { await tessella.net.fetch("https://example.org/"); out.net = "allowed"; } catch (e) { out.net = e.message; }
        try { await tessella.vault.read(".obsidian/app.json"); out.hidden = "allowed"; } catch (e) { out.hidden = e.message; }
        try { await tessella.vault.write("x.md", "x"); out.write = "allowed"; } catch (e) { out.write = e.message; }
        try { (0, eval)("1"); out.eval = "allowed"; } catch (e) { out.eval = "blocked"; }
        out.read = (await tessella.vault.read("Projets/Plan.md")).length;
        const bad = Object.keys(out).filter((k) => out[k] !== "undefined" && !["net", "hidden", "write", "eval", "read"].includes(k));
        if (!/no permission network:example.org/.test(out.net)) bad.push("net");
        if (!/Not a path/.test(out.hidden)) bad.push("hidden");
        if (!/no permission vault:write/.test(out.write)) bad.push("write");
        if (out.eval !== "blocked") bad.push("eval");
        if (!(out.read > 10)) bad.push("read");
        tessella.statusBar.set(bad.length ? "probe FAIL " + bad.join(",") : "probe ok");
        if (bad.length) tessella.notice(JSON.stringify(out));
      }});`,
    );
    plugin("hang", [], `tessella.commands.add({ id: "hang", name: "Hang forever", run() { for (;;) {} } });`);
    const install = async (id, consent) => {
      await keys("^,");
      await until("settings", () => exec("return document.querySelector('.settings-plugins input[type=text]') !== null"));
      // Extensions have their own category in the settings, as a user picks it.
      await clickOnce("[id^=set-tab-plugins-]");
      await exec("const i = document.querySelector('.settings-plugins input[type=text]'); i.value = arguments[0]; return true;", join(src, id));
      await clickOnce(".settings-plugins .primary");
      const text = await until("consent", () => exec("const q = document.querySelector('.plugin-consent'); return q && !q.hidden && q.textContent"));
      if (!consent.test(text)) throw new Error(`consent: ${text}`);
      await shot(`plugin-consent-${id}`);
      await clickOnce(".plugin-consent .primary");
      const state = await until(`${id} on`, () => exec("const t = document.querySelector(arguments[0])?.textContent; return /started in [0-9.]+ ms/.test(t) ? t : JSON.stringify({ t, notices: [...document.querySelectorAll('.notice')].map((n) => n.textContent) }) + '#'", `.plugin-row[data-plugin=${id}] .plugin-state`).then((v) => (v.endsWith("#") ? Promise.reject(new Error(v)) : v)), 15000);
      await keys("\uE00C");
      await until("closed", () => exec("return document.querySelector('.settings') === null"));
      return Number(/started in ([0-9.]+) ms/.exec(state)[1]);
    };
    const runCommand = async (name) => {
      await keys("^p", name);
      await until("palette", () => exec("return document.querySelector('[role=option]')?.textContent.includes(arguments[0])", name));
      await keys(ENTER);
    };
    const startMs = [await install("progress", /No access to your notes or to the network/), await install("probe", /Read every note of the vault/)];
    for (const id of ["progress", "probe"]) if (!existsSync(join(base, "data/tessella/plugins", id, "manifest.json"))) throw new Error(`${id} not installed globally`);
    if (readdirSync(vault).some((f) => /plugin/i.test(f))) throw new Error("plugin files were written in the vault");

    // The sandbox: no network, no storage, no hidden files, no permission it was not given.
    await runCommand("Probe the sandbox");
    const probe = await until("probe", () => exec("const t = [...document.querySelectorAll('.plugin-status')].map((e) => e.textContent).find((t) => t.startsWith('probe ')); return t || JSON.stringify({ status: document.querySelector('.statusbar').textContent, notices: [...document.querySelectorAll('.notice')].map((n) => n.textContent) }) + '#'").then((v) => (v.endsWith("#") ? Promise.reject(new Error(v)) : v)));
    if (probe !== "probe ok") throw new Error(`${probe}: ${await exec("return [...document.querySelectorAll('.notice')].map((n) => n.textContent).join(' | ')")}`);
    if (existsSync(join(vault, "x.md"))) throw new Error("the probe wrote a note");

    // A code block drawn by the plugin, in live preview and in the reading view.
    await click(".tree [data-path='Progrès.md']");
    await until("Progrès", () => exec("return document.querySelector('.tab[aria-selected=true] .tab-title')?.textContent === 'Progrès'"));
    const drawn = (css) => exec("return [...document.querySelectorAll(arguments[0])].map((e) => e.textContent).join(';')", css);
    await until("live block", async () => {
      if (/75 %.*Tâches.*50 %.*Relire/s.test(await drawn(".note-view:not([hidden]) .cm-query .plugin-block-body"))) return true;
      throw new Error(await exec("return document.querySelector('.note-view:not([hidden]) .cm-content')?.innerHTML.slice(0, 600)"));
    });
    await shot("plugin-block");
    await keys("^e");
    await until("reading block", async () => /75 %.*Tâches/.test(await drawn(".note-view:not([hidden]) .reading .plugin-block-body")));
    await keys("^e");

    // A plugin stuck in a loop is stopped; the interface keeps working.
    await install("hang", /No access/);
    await runCommand("Hang forever");
    await until("hang stopped", () => exec("return [...document.querySelectorAll('.notices .notice')].some((n) => /Hang stopped answering/.test(n.textContent))"), 30000);
    await keys("^o", "Courses");
    await until("switcher", () => exec("return document.querySelector('[role=option]')?.textContent.includes('Courses')"));
    await keys(ENTER);
    await until("Courses", () => exec("return document.querySelector('.tab[aria-selected=true] .tab-title')?.textContent === 'Courses'"));
    await keys("^,");
    await until("settings", () => exec("return /stopped answering/.test(document.querySelector('.plugin-row[data-plugin=hang] .plugin-state')?.textContent)"));
    await shot("extensions");
    await keys("\uE00C");
    writeFileSync(join(repo, "bench-results/plugins.json"), JSON.stringify({ date: new Date().toISOString(), startMs }, null, 2));
    await exec("document.querySelectorAll('.notices .notice').forEach((n) => n.remove()); return true;");
  });


  // ---------- M10: features added for parity ----------
  const palette = async (name) => {
    await keys("^p", name);
    try {
      await until(`palette ${name}`, () => exec("const o = document.querySelector('[role=option][aria-selected=true]') ?? document.querySelector('[role=option]'); return o?.textContent.includes(arguments[0])", name));
    } catch (e) {
      // What was on screen instead, to tell the app's fault from the test's.
      const seen = await exec("return JSON.stringify({ focus: document.hasFocus(), active: document.activeElement?.outerHTML.slice(0, 120), input: document.querySelector('.modal input')?.value, options: [...document.querySelectorAll('[role=option]')].slice(0, 5).map((o) => o.textContent.slice(0, 60)), modals: document.querySelectorAll('.modal').length, tab: document.querySelector('.tab[aria-selected=true] .tab-title')?.textContent })").catch(() => "?");
      throw new Error(`${e.message}; screen ${seen}`, { cause: e });
    }
    await keys(ENTER);
  };
  const openNote = async (name) => {
    await keys("^o", name);
    await until(`switcher ${name}`, () => exec("return document.querySelector('[role=option]')?.textContent.includes(arguments[0])", name));
    await keys(ENTER);
    await until(`open ${name}`, () => exec("return document.querySelector('.tab[aria-selected=true] .tab-title')?.textContent === arguments[0]", name));
  };

  await test("a PDF shows its text, and a highlight goes to its companion note (P07)", async () => {
    write("Article.pdf", tinyPdf(["Premiere page du document", "Seconde page avec une idee forte"]));
    await until("in the tree", () => exec("return !!document.querySelector(\".tree [data-path='Article.pdf']\")"));
    await click(".tree [data-path='Article.pdf']");
    await until("pages", () => exec("return document.querySelectorAll('.pdf-page').length === 2"));
    await exec("document.querySelector('.pdf-page[data-page=\"2\"]').scrollIntoView(); return true;");
    await until("text layer of page 2", () => exec("return [...document.querySelectorAll('.pdf-page[data-page=\"2\"] .pdf-text span')].some((s) => s.textContent.includes('idee forte'))"));
    await shot("pdf");
    // Select the words as a reader would, then highlight them.
    await exec(`
      const span = [...document.querySelectorAll('.pdf-page[data-page="2"] .pdf-text span')].find((s) => s.textContent.includes('idee forte'));
      const r = document.createRange(); r.selectNodeContents(span);
      const sel = document.getSelection(); sel.removeAllRanges(); sel.addRange(r);
      return true;`);
    await until("button on", () => exec("return !document.querySelector('.pdf-mark-button').disabled"));
    await exec("document.querySelector('.pdf-mark-button').click(); return true;");
    await until("comment asked", () => exec("return document.querySelector('.modal input') !== null"));
    await keys("A relire", ENTER);
    await until("companion note", () => existsSync(join(vault, "Article.annotations.md")) && read("Article.annotations.md").includes("## Page 2"));
    const note = read("Article.annotations.md");
    if (!note.includes("> Seconde page avec une idee forte") || !note.includes("A relire") || !note.includes('annotation-target: "[[Article.pdf]]"')) throw new Error(note);
    await until("marked", () => exec("return document.querySelector('.pdf-page[data-page=\"2\"] .pdf-mark') !== null"));
    // The PDF itself is untouched.
    if (readFileSync(join(vault, "Article.pdf"), "latin1") !== tinyPdf(["Premiere page du document", "Seconde page avec une idee forte"])) throw new Error("PDF changed");
    await click(".tree [data-path='Bienvenue.md']");
  });

  await test("unused attachments go to the system trash (P29)", async () => {
    write("orpheline.png", "not really a picture");
    await until("indexed", () => exec("return !!document.querySelector(\".tree [data-path='orpheline.png']\")"));
    await palette("Unused attachments");
    await until("listed", () => exec("return [...document.querySelectorAll('.unused-list .link-button')].some((b) => b.textContent === 'orpheline.png')"));
    // Untick everything but the new file, so the fixture's files stay.
    await exec("for (const li of document.querySelectorAll('.unused-list li')) { const b = li.querySelector('input'); if (li.querySelector('.link-button').textContent !== 'orpheline.png' && b.checked) b.click(); } return true;");
    await until("one ticked", () => exec("return /Move 1 file/.test(document.querySelector('.unused-attachments button.danger')?.textContent ?? '')"));
    await exec("document.querySelector('.unused-attachments button.danger').click(); return true;");
    await until("asked", () => exec("return [...document.querySelectorAll('.modal button.danger')].some((b) => b.textContent === 'Move to the trash')"));
    await exec("[...document.querySelectorAll('.modal button.danger')].find((b) => b.textContent === 'Move to the trash').click(); return true;");
    await until("gone from the vault", () => !existsSync(join(vault, "orpheline.png")));
    await keys("\uE00C");
  });
  const noModal = () => until("dialog closed", () => exec("return document.querySelector('.modal') === null"));

  await test("find and replace in all notes, with preview and undo", async () => {
    await palette("Find and replace in all notes");
    await until("dialog", () => exec("return document.querySelector('.replace-form') !== null"));
    await exec("const [f, r] = document.querySelectorAll('.replace-form .modal-input'); f.value = 'chat'; r.value = 'chien'; f.dispatchEvent(new Event('input')); r.dispatchEvent(new Event('input')); const c = document.querySelectorAll('.replace-options input[type=checkbox]')[1]; c.checked = true; c.dispatchEvent(new Event('change')); return true;");
    await clickOnce(".replace-form .primary");
    const files = await until("preview", () => exec("const l = [...document.querySelectorAll('.replace-files > li > strong')].map((e) => e.textContent); return l.length ? l : false"));
    if (files.join() !== "Remplacer/A.md,Remplacer/B.md") throw new Error(files.join());
    if (read("Remplacer/A.md") !== "Un chat noir.\n") throw new Error("changed before confirming");
    await shot("replace-preview");
    await clickOnce(".replace-form .danger");
    await until("replaced", () => read("Remplacer/A.md") === "Un chien noir.\n" && read("Remplacer/B.md") === "Le chien dort. Chat ?\n");
    await noModal();
    await palette("Undo the last replace in all notes");
    await until("undone", () => read("Remplacer/A.md") === "Un chat noir.\n" && read("Remplacer/B.md") === "Le chat dort. Chat ?\n");
  });

  await test("a CSS snippet applies when switched on, and reloads when edited", async () => {
    const dir = join(base, "config/tessella/snippets");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "e2e.css"), "body { --e2e-snippet: one; }\n");
    await keys("^,");
    const box = await until("snippet row", () => exec("const l = [...document.querySelectorAll('.snippet label')].find((x) => x.textContent.includes('e2e')); return l ? true : (document.querySelector('.settings-snippets .small:nth-of-type(2)')?.click(), false)"), 10000);
    if (!box) throw new Error("no snippet row");
    await exec("const l = [...document.querySelectorAll('.snippet label')].find((x) => x.textContent.includes('e2e')); l.querySelector('input').click(); return true;");
    await until("applied", () => exec("return getComputedStyle(document.body).getPropertyValue('--e2e-snippet').trim() === 'one'"));
    await keys("");
    writeFileSync(join(dir, "e2e.css"), "body { --e2e-snippet: two; }\n");
    await until("reloaded", () => exec("return getComputedStyle(document.body).getPropertyValue('--e2e-snippet').trim() === 'two'"), 10000);
    if (readdirSync(vault).some((f) => f.endsWith(".css"))) throw new Error("snippet written in the vault");
  });

  await test("a new canvas takes a text card and saves JSON Canvas", async () => {
    await palette("New canvas");
    await until("canvas", () => exec("return document.querySelector('.canvas-view:not([hidden]) .canvas-bar') !== null"));
    await exec("[...document.querySelectorAll('.canvas-bar button')].find((b) => b.getAttribute('aria-label') === 'Add a text card' || b.title === 'Add a text card').click(); return true;");
    const file = await until("saved", () => {
      const f = readdirSync(vault).find((x) => x.endsWith(".canvas"));
      if (!f) return false;
      const j = JSON.parse(read(f));
      return j.nodes.length === 1 && j.nodes[0].type === "text" ? f : false;
    }, 10000);
    await keys("");
    await shot("canvas");
    const j = JSON.parse(read(file));
    if (!/^[0-9a-f]{16}$/.test(j.nodes[0].id)) throw new Error(JSON.stringify(j));
  });

  await test("a note is presented as slides", async () => {
    await openNote("Diapos");
    await palette("Present the note as slides");
    await until("slides", () => exec("return document.querySelector('.presentation') !== null"));
    const first = await exec("return document.querySelector('.presentation h1')?.textContent");
    await keys(RIGHT);
    await until("second slide", () => exec("return document.querySelector('.presentation h1')?.textContent === 'Deux'"));
    await shot("slides");
    await keys("");
    await until("closed", () => exec("return document.querySelector('.presentation') === null"));
    if (first !== "Une") throw new Error(first);
  });

  await test("the side pane mirrors the note being edited", async () => {
    await openNote("Idées vives");
    await palette("Open note to the side");
    await until("side pane", () => exec("return document.querySelector('.pane-side .mirror-view') !== null"));
    await click(".note-view:not([hidden]) .cm-content");
    await keys("^", " Miroir");
    await until("mirror updated", () => exec("return document.querySelector('.pane-side .mirror-view').textContent.includes('Miroir')"), 5000);
    await shot("side-pane");
    await palette("Close the side pane");
    await until("closed", () => exec("return document.querySelector('.pane-side') === null"));
    await until("saved", () => read("Idées vives.md").includes("Miroir"));
  });

  await test("a second window opens on the same vault", async () => {
    const before = await wd("GET", s("/window/handles"));
    const main = await wd("GET", s("/window"));
    await palette("Open a new window");
    const handles = await until("window", async () => {
      const h = await wd("GET", s("/window/handles"));
      return h.length > before.length ? h : false;
    }, 15000);
    const other = handles.find((h) => !before.includes(h));
    await wd("POST", s("/window"), { handle: other });
    await until("listing", () => exec("return document.querySelector('.tree [data-path=\"Idées vives.md\"]') !== null"), 15000);
    await wd("DELETE", s("/window"));
    await wd("POST", s("/window"), { handle: main });
    await until("main back", () => exec("return document.querySelector('.tree') !== null || document.querySelector('.sidebar') !== null"));
  });

  await test("a shortcut can be rebound, and reset", async () => {
    await palette("Customize keyboard shortcuts");
    await until("editor", () => exec("return document.querySelector('.keys-editor') !== null"));
    await exec("const i = document.querySelector('.keys-editor input[type=search]'); i.value = 'slides'; i.dispatchEvent(new Event('input')); return true;");
    await until("row", () => exec("return document.querySelectorAll('.keys-row').length === 1"));
    await clickOnce(".keys-row .keys-add");
    await chord([ALT, SHIFT], "y");
    await until("bound", () => exec("return document.querySelector('.keys-row kbd')?.textContent === 'Alt+Shift+Y'"));
    const saved = JSON.parse(readFileSync(join(base, "config/tessella/settings.json"), "utf8"));
    if (JSON.stringify(saved.keys) !== '{"note:slides":["Alt+Shift+Y"]}') throw new Error(JSON.stringify(saved.keys));
    await shot("shortcuts");
    await keys("");
    await openNote("Diapos");
    await chord([ALT, SHIFT], "y");
    await until("slides by the new key", () => exec("return document.querySelector('.presentation') !== null"));
    await keys("");
    await palette("Customize keyboard shortcuts");
    await until("editor", () => exec("return document.querySelector('.keys-editor') !== null"));
    await exec("[...document.querySelectorAll('.keys-tools button')].find((b) => b.classList.contains('danger')).click(); return true;");
    await until("reset", () => JSON.parse(readFileSync(join(base, "config/tessella/settings.json"), "utf8")).keys && Object.keys(JSON.parse(readFileSync(join(base, "config/tessella/settings.json"), "utf8")).keys).length === 0);
    await keys("");
  });

  await test("the side bars are resized by dragging their border, and keep the width", async () => {
    const width = (side) => exec(`return Math.round(document.querySelector('.sidebar.${side}').getBoundingClientRect().width)`);
    const drag = async (side, dx) => {
      const r = await exec(`const r = document.querySelector('.splitter.${side}').getBoundingClientRect(); return [Math.round(r.left + r.width / 2), Math.round(r.top + r.height / 2)]`);
      await wd("POST", s("/actions"), { actions: [{ type: "pointer", id: "mouse", parameters: { pointerType: "mouse" }, actions: [
        { type: "pointerMove", duration: 0, x: r[0], y: r[1] },
        { type: "pointerDown", button: 0 },
        { type: "pointerMove", duration: 200, x: r[0] + Math.round(dx / 2), y: r[1] },
        { type: "pointerMove", duration: 200, x: r[0] + dx, y: r[1] },
        { type: "pointerUp", button: 0 },
      ] }] });
      await wd("DELETE", s("/actions"));
    };
    const left0 = await width("left");
    const right0 = await width("right");
    await drag("left", 100);
    await until("left bar wider", async () => Math.abs((await width("left")) - (left0 + 100)) <= 3);
    await drag("right", -80);
    await until("right bar wider", async () => Math.abs((await width("right")) - (right0 + 80)) <= 3);
    const saved = await exec("return [localStorage.getItem('tessella.sidebar.left'), localStorage.getItem('tessella.sidebar.right')]");
    if (Math.abs(Number(saved[0]) - (left0 + 100)) > 3 || Math.abs(Number(saved[1]) - (right0 + 80)) > 3) throw new Error(`saved ${saved}`);
    // Keyboard: the border is a separator that the arrow keys move.
    await exec("document.querySelector('.splitter.left').focus(); return true;");
    await keys("\uE012");
    await until("left bar narrower by a step", async () => Math.abs((await width("left")) - (left0 + 100 - 16)) <= 3);
    // Double-click puts the default width back, for the tests that follow.
    for (const side of ["left", "right"]) await exec(`document.querySelector('.splitter.${side}').dispatchEvent(new MouseEvent('dblclick', { bubbles: true })); return true;`);
    await until("default widths", async () => (await width("left")) === left0 && (await width("right")) === right0);
    // No resize grip is drawn in the corner of the bars any more.
    const grip = await exec("return getComputedStyle(document.querySelector('.sidebar.left')).resize");
    if (grip !== "none") throw new Error(`resize: ${grip}`);
  });

  await test("a named layout brings tabs back", async () => {
    await openNote("Courses");
    await keys("^o", "Diapos");
    await until("switcher Diapos", () => exec("return document.querySelector('[role=option]')?.textContent.includes('Diapos')"));
    await chord([CTRL], ENTER);
    await until("two tabs", () => exec("return document.querySelectorAll('.tabbar [role=tab]').length >= 2"));
    const want = await exec("return [...document.querySelectorAll('.tabbar [role=tab]')].map((t) => t.textContent.trim())");
    await palette("Save layout as");
    await until("prompt", () => exec("return document.querySelector('.modal .modal-input') !== null"));
    await exec("document.querySelector('.modal .modal-input').value = 'Écriture'; return true;");
    await clickOnce(".modal .primary");
    await noModal();
    await until("closed tabs", async () => {
      const n = await exec("return document.querySelectorAll('.tabbar [role=tab]').length");
      if (n > 0) await keys("^w");
      return n === 0;
    });
    await palette("Open a saved layout");
    await until("list", () => exec("return document.querySelector('[role=option]')?.textContent.includes('Écriture')"));
    await keys(ENTER);
    await until("restored", async () => JSON.stringify(await exec("return [...document.querySelectorAll('.tabbar [role=tab]')].map((t) => t.textContent.trim())")) === JSON.stringify(want));
  });

  await test("tessella:// links reach the running window", async () => {
    if (!process.env.DBUS_SESSION_BUS_ADDRESS) throw new Error("no D-Bus session: run under dbus-run-session");
    const launch = (link) => execFileSync(app, [link], { env, timeout: 20000, stdio: "ignore" });
    launch("tessella://search?vault=vault&query=chat");
    await until("search", () => exec("return document.querySelector('.search-panel input, .sidebar input[type=search]')?.value === 'chat'"), 10000);
    launch("tessella://new?vault=vault&name=Liens/Depuis%20un%20lien&content=Bonjour+%5B%5BId%C3%A9es%5D%5D");
    const body = await until("asks first", () => exec("return document.querySelector('.modal-body')?.textContent"), 10000);
    if (!body.includes("Liens/Depuis un lien.md") || existsSync(join(vault, "Liens"))) throw new Error(body);
    await shot("uri-confirm");
    await clickOnce(".modal .primary");
    await until("created", () => existsSync(join(vault, "Liens/Depuis un lien.md")) && read("Liens/Depuis un lien.md") === "Bonjour [[Idées]]");
    launch("tessella://open?vault=/nowhere&file=a.md");
    await until("refused", () => exec("return [...document.querySelectorAll('.notice')].some((n) => /did not follow the link/.test(n.textContent))"), 10000);
  });

  await test("the audio recorder saves a recording and links it", async () => {
    await openNote("Courses");
    // An earlier test embeds a PDF in this note: a click in the middle of the
    // text can land in it, and keys typed in an embedded PDF stay there.
    await exec("document.querySelector('.note-view:not([hidden]) .cm-content').focus(); return true;");
    await keys("^");
    const encoders = await exec("return (typeof MediaRecorder !== 'undefined' && ['audio/webm;codecs=opus', 'audio/ogg;codecs=opus', 'audio/webm', 'audio/ogg', 'audio/mp4'].some((t) => MediaRecorder.isTypeSupported(t))) || (typeof AudioContext !== 'undefined' && typeof AudioContext.prototype.createScriptProcessor === 'function')");
    await exec("window.__seen = []; new MutationObserver(() => document.querySelectorAll('.notice').forEach((n) => window.__seen.push(n.textContent))).observe(document.body, { subtree: true, childList: true }); return true;");
    await palette("Record audio into this note");
    if (!encoders) {
      // This WebKit build has no audio encoder: the app must say so plainly.
      await until("explains", () => exec("return window.__seen.some((t) => /cannot record audio/.test(t))"), 10000);
      throw new Skip("WebKit here has no audio encoder: the recorder said so; recording itself not exercised");
    }
    await until("recording", () => exec("return document.querySelector('.recorder') !== null || [...new Set(window.__seen)].join('|') + '#'").then((v) => (typeof v === "string" ? Promise.reject(new Error(v)) : v)), 10000);
    await sleep(2500);
    await shot("recorder");
    await clickOnce(".recorder .primary");
    const name = await until("linked", () => /Recording [0-9-]+ [0-9]+\.(webm|ogg|m4a|wav)/.exec(read("Courses.md"))?.[0], 15000);
    const found = execFileSync("find", [vault, "-name", name], { encoding: "utf8" }).trim();
    if (!found) throw new Error(`${name} not in the vault`);
    const size = readFileSync(found).length;
    if (size < 1000) throw new Error(`${name}: ${size} bytes`);
  });


  await test("automated accessibility check (axe-core, WCAG 2.1 A and AA)", async () => {
    await exec(readFileSync(join(repo, "ui/node_modules/axe-core/axe.min.js"), "utf8") + "; return true;");
    const report = {};
    const check = async (name) => {
      // What a person sees: after the opening animations (150 to 220 ms).
      await sleep(400);
      const res = await wd("POST", s("/execute/async"), {
        script: "const done = arguments[arguments.length - 1]; axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'] }, resultTypes: ['violations'] }).then((r) => done(r.violations.map((v) => ({ id: v.id, impact: v.impact, help: v.help, nodes: v.nodes.map((n) => { const d = n.any && n.any[0] && n.any[0].data; return n.target.join(' ') + (d && d.contrastRatio ? ' [' + d.fgColor + ' on ' + d.bgColor + ' = ' + d.contrastRatio + ']' : ''); }).slice(0, 5) }))), (e) => done({ error: String(e) }));",
        args: [],
      });
      if (!Array.isArray(res)) throw new Error(`${name}: ${JSON.stringify(res)}`);
      report[name] = res;
    };
    await openNote("Bienvenue");
    await check("note, live preview");
    await keys("^e");
    await sleep(500);
    await check("note, reading view");
    await keys("^e");
    await keys("^,");
    await until("settings", () => exec("return document.querySelector('.settings') !== null"));
    await check("settings");
    await keys("");
    await palette("Customize keyboard shortcuts");
    await until("editor", () => exec("return document.querySelector('.keys-editor') !== null"));
    await check("shortcut editor");
    await keys("");
    await openNote("Encadrés");
    await check("callouts and diagram");
    writeFileSync(join(repo, "bench-results/a11y.json"), JSON.stringify({ date: new Date().toISOString(), axe: "4.14.1", report }, null, 2));
    const bad = Object.entries(report).flatMap(([where, list]) => list.filter((v) => v.impact === "serious" || v.impact === "critical").map((v) => `${where}: ${v.id} (${v.impact}) ${v.nodes.join(", ")}`));
    if (bad.length) throw new Error(bad.join("\n"));
  });

  await test("settings switch the language and the theme", async () => {
    await keys("^,");
    await until("settings", () => exec("return document.querySelector('.settings') !== null"));
    await exec("const s = document.querySelectorAll('.settings select'); s[0].value = 'fr'; s[0].dispatchEvent(new Event('change')); return true;");
    await until("french", () => exec("return document.querySelector('.sidebar.left [role=tab]')?.getAttribute('aria-label') === 'Fichiers'"));
    await keys("^,");
    await until("settings", () => exec("return document.querySelector('.settings') !== null"));
    await exec("const s = document.querySelectorAll('.settings select'); s[1].value = 'dark'; s[1].dispatchEvent(new Event('change')); return true;");
    await until("dark", () => exec("return document.documentElement.dataset.theme === 'dark'"));
    await keys("\uE00C");
    await sleep(300);
    await shot("dark-french");
    const saved = JSON.parse(readFileSync(join(base, "config/tessella/settings.json"), "utf8"));
    if (saved.language !== "fr" || saved.theme !== "dark") throw new Error(JSON.stringify(saved));
  });

  await test("every control can be reached with the keyboard and has a name", async () => {
    const unnamed = await exec(`
      const bad = [];
      for (const el of document.querySelectorAll('button, input, select, [role=tab], [role=treeitem], [tabindex="0"]')) {
        if (el.closest('[hidden]')) continue;
        const name = el.getAttribute('aria-label') || el.textContent.trim() || el.getAttribute('title') || (el.id && document.querySelector('label[for="' + el.id + '"]')?.textContent);
        if (!name) bad.push(el.outerHTML.slice(0, 80));
      }
      return bad;`);
    if (unnamed.length) throw new Error(unnamed.join("\n"));
  });
} finally {
  if (sid) await wd("DELETE", `/session/${sid}`).catch(() => undefined);
  driver.kill();
  const failed = results.filter((r) => !r.ok);
  writeFileSync(join(repo, "bench-results/e2e.json"), JSON.stringify({ date: new Date().toISOString(), results }, null, 2));
  const skipped = results.filter((r) => r.skipped).length;
  console.log(`\n${results.length - failed.length - skipped}/${results.length} end-to-end tests passed${skipped ? `, ${skipped} skipped` : ""}`);
  // The app writes its history and settings as it closes: wait for it to be
  // gone before removing its folders (removing them under it failed once in
  // 100 runs, ENOTEMPTY).
  if (driver.exitCode === null && driver.signalCode === null) await new Promise((r) => driver.once("exit", r));
  for (let i = 0; i < 100 && appRunning(); i++) await sleep(100);
  // WebKit's helper processes (and session services) can still be writing in
  // the data folder just after the app is gone: try again for 10 s, then say
  // what was left. The tests' result does not depend on this clean-up.
  for (let i = 0; ; i++) {
    try {
      rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
      break;
    } catch (e) {
      if (i >= 10) {
        console.error(`clean-up of ${base} failed: ${e.message}`);
        break;
      }
      await sleep(1000);
    }
  }
  process.exitCode = failed.length ? 1 : 0;
}

function appRunning() {
  try {
    execFileSync("pgrep", ["-f", base], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}
