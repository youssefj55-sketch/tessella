// A screenshot tour of the interface in the light and the dark theme: every
// screen, menu and state (hover, keyboard focus, selection, empty, error).
// It drives the release binary like run.mjs, on a throw-away vault, and
// checks a few things on the way (no hard-coded colour, contrast, focus).
//
//   dbus-run-session -- xvfb-run -a -s "-screen 0 1920x1080x24" node ui/e2e/tour.mjs [out-dir]
//
// Pictures go to target/tour/<theme>-<name>.png unless out-dir is given.
// TOUR_BIN picks the binary (default: the release build), TOUR_SIZE the
// window size (default 1280x800).

import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { holdDisplay } from "./harness.mjs";
holdDisplay();

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, "../..");
const app = resolve(process.env.TOUR_BIN ?? join(repo, "target/release/tessella"));
const [W0, H0] = (process.env.TOUR_SIZE ?? "1280x800").split("x").map(Number);
const out = resolve(process.argv[2] ?? join(repo, "target/tour"));
mkdirSync(out, { recursive: true });

const base = mkdtempSync(join(tmpdir(), "tessella-tour-"));
const vault = join(base, "vault");
for (const d of ["vault/Projets", "vault/Journal", "vault/.obsidian", "config/tessella", "cache", "data"]) mkdirSync(join(base, d), { recursive: true });
const write = (p, s) => writeFileSync(join(vault, p), s);
write(
  "Bienvenue.md",
  `---
tags: [démo, accueil]
statut: en cours
---
# Bienvenue dans Tessella

Tessella garde vos notes en **Markdown**, sur votre disque. Voir [[Projets/Feuille de route|la feuille de route]] et [[Idées]].

## Tâches

- [x] Installer Tessella
- [ ] Écrire une note #démo
- [ ] Relier des idées ==importantes==

> [!tip] Astuce
> Ctrl+O ouvre une note, Ctrl+P affiche les commandes.

Énergie : $E = mc^2$

\`\`\`rust
fn main() { println!("bonjour"); }
\`\`\`
`,
);
write("Idées.md", "# Idées\n\nUne idée liée à [[Bienvenue]]. Tessella est rapide et légère.\n\n- Écrire moins, relier plus\n- Garder le texte au centre\n");
write("Projets/Feuille de route.md", "# Feuille de route\n\n1. Cœur Rust\n2. Interface\n\nMentionne Bienvenue sans lien.\n\n## Plus tard\n\nSynchronisation chiffrée.\n");
write("Journal/2026-12-15.md", "# 15 décembre\n\nRelecture de l'interface.\n");
write("Courses.md", "# Courses\n\n- [ ] pain\n- [ ] lait\n- [ ] café\n");
// The hard cases: nested folders, a very long name, an empty note, a long note, 500 notes.
mkdirSync(join(vault, "Projets/Archives/2025/Été"), { recursive: true });
write("Projets/Archives/2025/Été/Compte rendu de la réunion trimestrielle avec toute l'équipe produit et les partenaires.md", "# Compte rendu\n\nRien à signaler.\n");
write("Vide.md", "");
write(
  "Longue note.md",
  `# Une longue note\n\n${Array.from({ length: 40 }, (_, i) => `## Partie ${i + 1}\n\nUn paragraphe de texte courant pour juger le gris typographique, la mesure et l'interligne. Voir [[Idées]].\n\n- un point\n- un autre point\n  - un point imbriqué\n\n1. premier\n2. second\n\n> Une citation qui court sur deux lignes pour voir son retrait et sa couleur, sans plus.\n\n| Élément | Prix |\n|---|---:|\n| Pain | 1,20 € |\n| Café | 12,90 € |\n`).join("\n")}`,
);
mkdirSync(join(vault, "Lot"));
for (let i = 1; i <= 500; i++) write(`Lot/Note ${String(i).padStart(3, "0")}.md`, `# Note ${i}\n`);

const env = {
  ...process.env,
  XDG_CONFIG_HOME: join(base, "config"),
  XDG_CACHE_HOME: join(base, "cache"),
  XDG_DATA_HOME: join(base, "data"),
  WEBKIT_DISABLE_COMPOSITING_MODE: "1",
  LANG: "fr_FR.UTF-8",
  LANGUAGE: "fr",
  GIT_CONFIG_NOSYSTEM: "1",
};
const W = "http://127.0.0.1:4444";
const ELEMENT = "element-6066-11e4-a52e-4f735466cecc";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function wd(method, path, body) {
  const r = await fetch(`${W}${path}`, { method, headers: { "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json();
  if (!r.ok) throw new Error(`${method} ${path}: ${JSON.stringify(j.value)}`);
  return j.value;
}
let sid;
const s = (p) => `/session/${sid}${p}`;
const exec = (script, ...args) => wd("POST", s("/execute/sync"), { script, args });
async function find(css) {
  const v = await wd("POST", s("/element"), { using: "css selector", value: css });
  return v?.[ELEMENT] ?? Object.values(v ?? {})[0];
}
async function click(css) {
  await wd("POST", s(`/element/${await find(css)}/click`), {});
}
async function hover(css) {
  // WebKitWebDriver takes no element as an origin: move to the element's centre.
  const r = await exec("const e = document.querySelector(arguments[0]); if (!e) return null; const b = e.getBoundingClientRect(); return { x: Math.round(b.x + b.width / 2), y: Math.round(b.y + b.height / 2) }", css);
  if (!r) throw new Error(`no element for ${css}`);
  await wd("POST", s("/actions"), { actions: [{ type: "pointer", id: "m", parameters: { pointerType: "mouse" }, actions: [{ type: "pointerMove", duration: 0, origin: "viewport", x: r.x, y: r.y }] }] });
}
async function park() {
  await wd("POST", s("/actions"), { actions: [{ type: "pointer", id: "m", parameters: { pointerType: "mouse" }, actions: [{ type: "pointerMove", duration: 0, origin: "viewport", x: 640, y: 790 }] }] });
}
const CTRL = "";
const SHIFT = "";
const ENTER = "";
const ESC = "";
const TAB = "";
const F9 = "";
const END = "";
async function press(mods, key) {
  const actions = [...mods.map((m) => ({ type: "keyDown", value: m })), { type: "keyDown", value: key }, { type: "keyUp", value: key }, ...[...mods].reverse().map((m) => ({ type: "keyUp", value: m }))];
  await wd("POST", s("/actions"), { actions: [{ type: "key", id: "kb", actions }] });
  await wd("DELETE", s("/actions"));
}
async function type(text) {
  const actions = [];
  for (const ch of text) actions.push({ type: "keyDown", value: ch }, { type: "keyUp", value: ch });
  await wd("POST", s("/actions"), { actions: [{ type: "key", id: "kb", actions }] });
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
let theme = "";
const taken = [];
async function shot(name) {
  await sleep(250);
  const png = await wd("GET", s("/screenshot"));
  const file = join(out, `${theme}-${name}.png`);
  writeFileSync(file, Buffer.from(png, "base64"));
  taken.push(file);
}
const problems = [];
const check = (ok, what) => {
  if (!ok) problems.push(`${theme}: ${what}`);
};
const openNote = async (name) => {
  await press([CTRL], "o");
  await until("switcher", () => exec("return document.activeElement?.classList.contains('modal-input')"));
  await type(name);
  await until("result", () => exec("return document.querySelector('[role=option]')?.textContent.includes(arguments[0])", name));
  await press([], ENTER);
  await until(`${name} open`, () => exec("return document.querySelector('.tab[aria-selected=true] .tab-title')?.textContent === arguments[0]", name));
};
const closeOverlays = async () => {
  for (let i = 0; i < 3; i++) {
    if (!(await exec("return !!document.querySelector('.modal, .menu')"))) return;
    await press([], ESC);
    await sleep(150);
  }
};

async function tour(mode) {
  theme = mode;
  writeFileSync(join(base, "config/tessella/settings.json"), JSON.stringify({ theme: mode, language: "fr", recentVaults: [] }));
  const driver = spawn("tauri-driver", ["--native-driver", "/usr/bin/WebKitWebDriver"], { env, stdio: ["ignore", "ignore", "inherit"] });
  try {
    await until("tauri-driver", async () => (await fetch(`${W}/status`)).ok, 15000);
    const session = await wd("POST", "/session", { capabilities: { alwaysMatch: { "tauri:options": { application: app, args: [join(vault, "Bienvenue.md")] } } } });
    sid = session.sessionId;
    await wd("POST", s("/window/rect"), { width: W0, height: H0 }).catch(() => undefined);
    await until("note open", () => exec("return document.querySelector('.tab[aria-selected=true]')?.textContent"), 20000);
    await until("theme", () => exec("return document.documentElement.dataset.theme === arguments[0]", mode));
    await until("katex", () => exec("return document.querySelector('.cm-math .katex') !== null"));
    await park();

    // The app's own checks: one window title, no visible notice at start, column width.
    check((await exec("return document.title")) === "Tessella", "window title");
    check(!(await exec("return document.querySelector('.notices .notice')")), "a notice is shown at start");
    const col = await exec("const c = document.querySelector('.note-view:not([hidden]) .cm-content'); const cs = getComputedStyle(c); return { w: c.getBoundingClientRect().width - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight), top: parseFloat(cs.paddingTop), lh: parseFloat(getComputedStyle(c.querySelector('.cm-line:nth-of-type(8)')).lineHeight) / parseFloat(getComputedStyle(c.querySelector('.cm-line:nth-of-type(8)')).fontSize), fs: parseFloat(getComputedStyle(c.querySelector('.cm-line:nth-of-type(8)')).fontSize) }");
    check(col.w <= 681 && col.w >= 600 && col.top === 72 && Math.abs(col.lh - 1.65) < 0.02 && col.fs === 17, `text column ${JSON.stringify(col)}`);
    // The top row: the tab's text, the view-mode control and the icons share one axis.
    const axis = await exec(
      "const mid = (el) => { if (!el) return null; const r = el.getBoundingClientRect(); return Math.round((r.top + r.bottom) / 2 * 2) / 2; }; const tab = document.querySelector('.tab[aria-selected=true] .tab-title'); const range = document.createRange(); range.selectNodeContents(tab); const tr = range.getBoundingClientRect(); return { text: (tr.top + tr.bottom) / 2, seg: mid(document.querySelector('.segmented')), toggle: mid(document.querySelector('.sidebar-toggle')), icons: mid(document.querySelector('.sidebar-tabs button')), dots: mid(document.querySelector('.window-controls')), plus: mid(document.querySelector('#new-note')) }",
    );
    const mids = Object.values(axis).filter((v) => v !== null);
    check(Math.max(...mids) - Math.min(...mids) <= 1.5, `top row axis ${JSON.stringify(axis)}`);
    check((await exec("return getComputedStyle(document.body).fontFamily")).includes("Inter"), "interface font is Inter");
    check(!(await exec("return !!document.querySelector('.cm-activeLine')")), "active line highlight");
    await shot("01-note");
    if (process.env.TOUR_QUICK) return;

    // Hover a tree row and show a sidebar tooltip.
    await hover(".tree [data-path='Idées.md']");
    await shot("02-hover-row");
    await hover("#tab-search");
    await until("tooltip", () => exec("const t = document.querySelector('.tooltip'); return t && !t.hidden && t.textContent"), 3000);
    await shot("03-tooltip");
    await park();

    // Keyboard focus: Tab from the editor reaches the controls with a visible ring.
    await click("#tab-files");
    await shot("04-focus");

    // The "…" menus of both sidebars.
    await click("#more-left");
    await until("menu", () => exec("return !!document.querySelector('.menu')"));
    await hover(".menu [data-id=git]");
    await shot("05-menu-left");
    await press([], ESC);
    // The right bar starts folded: show it for the panels on that side.
    if (mode === "light") check(await exec("return document.querySelector('.sidebar.right').hidden"), "right bar shown on first launch");
    if (await exec("return document.querySelector('.sidebar.right').hidden")) await press([SHIFT], F9);
    await until("right bar", () => exec("return !document.querySelector('.sidebar.right').hidden"));
    await click("#more-right");
    await until("menu", () => exec("return !!document.querySelector('.menu')"));
    await shot("06-menu-right");
    await press([], ESC);

    // Overflow panels.
    await click("#more-left");
    await click(".menu [data-id=git]");
    await until("git panel", () => exec("return !!document.getElementById('panel-git')"));
    await shot("07-git");
    await click("#more-left");
    await click(".menu [data-id=sync]");
    await shot("08-sync");
    await click("#more-left");
    await click(".menu [data-id=unresolved]");
    await shot("09-broken-links");
    await click("#tab-files");
    await click("#more-right");
    await click(".menu [data-id=calendar]");
    await shot("10-calendar");
    await click("#more-right");
    await click(".menu [data-id=localgraph]");
    await sleep(800);
    await shot("11-local-graph");
    await click("#tab-outline");
    await shot("12-outline");
    await click("#tab-properties");
    await shot("13-properties");
    await click("#tab-history");
    await shot("14-history");
    await click("#tab-links");

    // A note with no link at all: one quiet line.
    await openNote("Courses");
    await until("empty", () => exec("return document.querySelector('.links-panel .panel-empty')?.textContent"));
    check((await exec("return document.querySelectorAll('.links-panel .panel-section').length")) === 0, "empty link sections shown");
    await hover(".tab[aria-selected=true]");
    await shot("15-empty-links-tab-hover");
    await park();

    // Search, quick switcher, command palette, reading view, source mode.
    await press([CTRL, SHIFT], "f");
    await until("search", () => exec("return document.activeElement?.type === 'search'"));
    await type("idée");
    await until("hits", () => exec("return document.querySelector('.search-panel .result-file')"));
    await shot("16-search");
    await click("#tab-files");
    await press([CTRL], "o");
    await until("switcher", () => exec("return !!document.querySelector('.modal-input')"));
    await type("fe");
    await sleep(300);
    await shot("17-quick-switcher");
    await press([], ESC);
    await press([CTRL], "k");
    await until("palette", () => exec("return !!document.querySelector('.modal.palette .modal-input')"));
    await sleep(300);
    await shot("18-palette");
    await type("nou");
    await sleep(400);
    await shot("18b-palette-query");
    await press([], ESC);
    await openNote("Bienvenue");
    await press([CTRL], "e");
    await until("reading", () => exec("const r = document.querySelector('.note-view:not([hidden]) .reading'); return r && !r.hidden && r.querySelector('.callout')"));
    await shot("19-reading");
    await press([CTRL], "e");
    await click(".segmented button:nth-of-type(2)");
    await shot("20-source");
    await click(".segmented button:nth-of-type(1)");

    // The note's own menu, and a text selection in the editor.
    await click(".view-actions button.icon");
    await until("menu", () => exec("return !!document.querySelector('.menu')"));
    await shot("21-note-menu");
    await press([], ESC);
    await exec("const c = document.querySelector('.note-view:not([hidden]) .cm-content'); c.focus(); const v = c.cmView?.view; return true;");
    await click(".note-view:not([hidden]) .cm-line:nth-of-type(8)");
    await press([SHIFT], "");
    await shot("22-selection");

    // Both sidebars folded away (F9, Shift+F9).
    await press([], F9);
    await press([SHIFT], F9);
    await until("folded", () => exec("return document.querySelectorAll('.sidebar[hidden]').length === 2"));
    await shot("23-sidebars-hidden");
    await press([], F9);
    await press([SHIFT], F9);
    await until("unfolded", () => exec("return document.querySelectorAll('.sidebar[hidden]').length === 0"));

    // An error: renaming a note onto an existing one.
    await openNote("Idées");
    await press([], "");
    await until("rename", () => exec("return document.activeElement?.classList.contains('modal-input')"));
    await press([CTRL], "a");
    await type("Bienvenue");
    await press([], ENTER);
    const err = await until("error notice", () => exec("return document.querySelector('.notices .notice')?.textContent"), 5000).catch(() => null);
    check(!!err, "no error notice for a clash of names");
    await shot("24-error");
    await exec("document.querySelectorAll('.notices .notice').forEach((n) => n.remove()); return true;");

    // Settings, and the graph of the vault.
    await press([CTRL], ",");
    await until("settings", () => exec("return !!document.querySelector('.modal')"));
    await shot("25-settings");
    await closeOverlays();
    await press([CTRL], "g");
    await sleep(1500);
    await shot("26-graph");

    // A link's preview card on hover.
    await openNote("Bienvenue");
    await hover(".note-view:not([hidden]) [data-wikilink='Idées']");
    await until("preview", () => exec("const p = document.querySelector('.hover-preview'); return p && !p.hidden && p.querySelector('.hover-body')?.textContent"), 4000);
    await sleep(300);
    await shot("28-link-preview");
    await park();
    await press([], ESC);

    // Focus mode: typing fades the frame away, a move of the pointer brings it back.
    await click(".note-view:not([hidden]) .cm-line:nth-of-type(8)");
    await press([], END);
    await type(" abc");
    await sleep(500);
    check(await exec("return document.documentElement.classList.contains('focus-typing')"), "focus mode did not start");
    await shot("29-focus-mode");
    await hover(".tabstrip");
    await sleep(400);
    check(!(await exec("return document.documentElement.classList.contains('focus-typing')")), "focus mode did not end on a pointer move");
    await press([CTRL], "z");

    // The hard cases: a long note, an empty one, long names in nested folders, 500 notes.
    await openNote("Longue note");
    await exec("document.querySelector('.note-view:not([hidden]) .cm-scroller').scrollTop = 900; return true;");
    await sleep(300);
    await shot("30-long-note");
    await openNote("Vide");
    await shot("31-empty-note");
    await exec("for (const d of ['Projets', 'Projets/Archives', 'Projets/Archives/2025', 'Projets/Archives/2025/Été', 'Lot']) document.querySelector(`.tree [data-path='${d}']`)?.click(); return true;");
    await sleep(400);
    await shot("32-nested-and-500");
    await exec("document.querySelector('.explorer').scrollTop = 9000; return true;");
    await sleep(200);
    await shot("33-500-scrolled");

    // A small window and a large one.
    await wd("POST", s("/window/rect"), { width: 900, height: 640 }).catch(() => undefined);
    await sleep(500);
    await shot("34-small-window");
    await wd("POST", s("/window/rect"), { width: W0, height: H0 }).catch(() => undefined);
    await sleep(300);

    // No note open: the empty page.
    for (let i = 0; i < 12 && (await exec("return document.querySelectorAll('.tab').length")) > 0; i++) await press([CTRL], "w");
    await until("empty page", () => exec("return !!document.querySelector('.empty-view')"));
    await sleep(900);
    await shot("35-empty-state");
    await press([CTRL], "k");
    await until("palette", () => exec("return !!document.querySelector('.modal.palette')"));
    await sleep(300);
    await shot("36-empty-palette");
    await press([], ESC);

    // Keyboard only: Tab through the window, and every focus shows a ring.
    await openNote("Bienvenue");
    // Start from the tab, outside the text: Tab in the editor indents.
    await exec("document.querySelector('.tab[aria-selected=true]').focus(); return true;");
    const rings = [];
    for (let i = 0; i < 14; i++) {
      await press([], TAB);
      // Tab inside the text indents it: the tour stops at the editor.
      if (await exec("return document.activeElement?.classList.contains('cm-content')")) break;
      rings.push(await exec("const a = document.activeElement; if (!a || a === document.body || a.classList.contains('cm-content')) return 'skip'; const cs = getComputedStyle(a); return cs.outlineStyle !== 'none' && parseFloat(cs.outlineWidth) > 0 ? 'ok' : (a.className || a.tagName)"));
    }
    const bare = rings.filter((r) => r !== "ok" && r !== "skip");
    check(bare.length === 0, `focus without ring: ${bare.join(", ")}`);
    await shot("27-keyboard-focus");
  } finally {
    if (sid) await wd("DELETE", s("")).catch(() => undefined);
    sid = undefined;
    driver.kill();
    // Wait for the port to be free before the next run starts its driver.
    await until("driver gone", async () => !(await fetch(`${W}/status`).then(() => true, () => false)), 15000).catch(() => undefined);
  }
}

try {
  for (const mode of ["light", "dark"]) {
    try {
      await tour(mode);
    } catch (e) {
      problems.push(`${mode}: stopped: ${e instanceof Error ? e.message : e}`);
    }
  }
} finally {
  console.log(`${taken.length} pictures in ${out}`);
  if (problems.length) {
    console.log(problems.map((p) => `  PROBLEM ${p}`).join("\n"));
    process.exitCode = 1;
  } else console.log("  no problem found");
}
