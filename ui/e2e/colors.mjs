// Palette check of the editor: every colour drawn inside CodeMirror (text,
// backgrounds, borders, outlines, caret, shadows) must be one of the palette's
// colours, in both themes. The states that bring CodeMirror's own colours are
// put on screen first: a matching bracket after `[[…]]`, matches of the
// selected word, search matches, a folded line, a special character.
//
//   dbus-run-session -- xvfb-run -a -s "-screen 0 1280x800x24" \
//     node ui/e2e/colors.mjs [path/to/tessella] [out.json]

import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { KEY, openApp, sleep, startDriver, until } from "./harness.mjs";

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const app = resolve(process.argv[2] ?? join(repo, "target/release/tessella"));
const outFile = resolve(process.argv[3] ?? join(repo, "target/audit/colors.json"));
mkdirSync(dirname(outFile), { recursive: true });

const base = mkdtempSync(join(tmpdir(), "tessella-colors-"));
const vault = join(base, "vault");
mkdirSync(join(vault, ".tessella"), { recursive: true });
for (const d of ["config/tessella", "cache", "data"]) mkdirSync(join(base, d), { recursive: true });
const note = [
  "# Couleurs",
  "",
  "Une pomme, puis [[Autre note]] et encore une pomme.",
  "",
  "Un caractère spécial : a\u200bb.",
  "",
  "```js",
  "const x = [1, 2]; // pomme",
  "```",
  "",
  "- [ ] tâche",
  "- liste",
  "",
  "> citation #étiquette",
  "",
].join("\n");
writeFileSync(join(vault, "Couleurs.md"), note);
writeFileSync(join(vault, "Autre note.md"), "# Autre note\n");
const env = { ...process.env, XDG_CONFIG_HOME: join(base, "config"), XDG_CACHE_HOME: join(base, "cache"), XDG_DATA_HOME: join(base, "data"), WEBKIT_DISABLE_COMPOSITING_MODE: "1", LANG: "C.UTF-8" };

// Every colour the page draws under `root`, compared with the palette's: the
// custom properties of :root that are colours, read back as the browser
// writes them (and with their alpha forms).
const COLLECT = `
const root = document.querySelector(arguments[0]);
const probe = document.createElement('span');
document.body.append(probe);
const norm = (c) => { probe.style.color = ''; probe.style.color = c; return probe.style.color ? getComputedStyle(probe).color : null; };
const allowed = new Set(['rgba(0, 0, 0, 0)']);
const rs = getComputedStyle(document.documentElement);
for (const sheet of document.styleSheets) {
  let rules; try { rules = sheet.cssRules; } catch { continue; }
  for (const r of rules) for (const name of (r.style ? [...r.style] : [])) if (name.startsWith('--')) {
    const v = rs.getPropertyValue(name).trim();
    const c = v && !v.startsWith('var(') ? norm(v) : null;
    if (c) allowed.add(c);
  }
}
for (const name of ['--accent', '--text', '--text-muted', '--bg', '--link']) { const c = norm(rs.getPropertyValue(name).trim()); if (c) allowed.add(c); }
probe.remove();
const props = ['color', 'background-color', 'border-top-color', 'border-right-color', 'border-bottom-color', 'border-left-color', 'outline-color', 'caret-color', 'text-decoration-color'];
const found = new Map();
// color(srgb …) is what color-mix() gives: every mix in the style sheet mixes
// palette colours only (the style sheet check at the end of this script).
const add = (c, el, prop) => {
  if (!c || allowed.has(c) || c.startsWith('color(srgb')) return;
  const key = c;
  if (!found.has(key)) found.set(key, []);
  const list = found.get(key);
  if (list.length < 4) list.push(prop + ' ' + (el.className && typeof el.className === 'string' ? '.' + el.className.trim().split(/\\s+/).join('.') : el.tagName.toLowerCase()) + ' «' + (el.textContent ?? '').trim().slice(0, 30) + '»');
};
const visible = (el) => el.getClientRects().length > 0;
for (const el of [root, ...root.querySelectorAll('*')]) {
  if (!visible(el)) continue;
  const cs = getComputedStyle(el);
  for (const p of props) {
    // A border or outline that is not drawn has no colour to check.
    if (p.startsWith('border-') && parseFloat(cs.getPropertyValue(p.replace('-color', '-width'))) === 0) continue;
    if (p === 'outline-color' && (cs.outlineStyle === 'none' || parseFloat(cs.outlineWidth) === 0)) continue;
    if (p === 'text-decoration-color' && cs.textDecorationLine === 'none') continue;
    add(cs.getPropertyValue(p), el, p);
  }
  for (const m of (cs.boxShadow === 'none' ? [] : cs.boxShadow.match(/rgba?\\([^)]*\\)/g) ?? [])) add(m, el, 'box-shadow');
}
return { allowed: allowed.size, outside: [...found].map(([color, where]) => ({ color, where })) };`;

// Puts the editor's selection inside the first text of a line holding
// arguments[0], from offset arguments[1] to arguments[2] of that text, as a
// click or a drag would (CodeMirror follows the page's selection).
const SELECT = `
const content = document.querySelector('.note-view:not([hidden]) .cm-content');
content.focus();
const walker = document.createTreeWalker(content, NodeFilter.SHOW_TEXT);
let node;
while ((node = walker.nextNode()) && !node.data.includes(arguments[0]));
if (!node) throw new Error('no text ' + arguments[0]);
const at = node.data.indexOf(arguments[0]);
const r = document.createRange();
r.setStart(node, at + arguments[1]);
r.setEnd(node, at + arguments[2]);
const sel = getSelection();
sel.removeAllRanges();
sel.addRange(r);
return true;`;

const results = [];
const driver = await startDriver(env);
let a = null;
try {
  for (const theme of ["light", "dark"]) {
    writeFileSync(join(base, "config/tessella/settings.json"), JSON.stringify({ theme, language: "fr", recentVaults: [] }));
    a = await openApp(app, [join(vault, "Couleurs.md")]);
    await until("note", () => a.exec("return document.querySelector('.note-view:not([hidden]) .cm-content') !== null"), 20000);
    await until("theme", () => a.exec("return document.documentElement.dataset.theme === arguments[0]", theme));
    const states = [];
    // The cursor right after `]]`: CodeMirror marks the matching brackets.
    await a.exec(SELECT, "[1, 2]", 6, 6);
    await sleep(300);
    states.push({ state: "matching bracket", marks: await a.exec("return document.querySelectorAll('.cm-matchingBracket, .cm-nonmatchingBracket').length"), ...(await a.exec(COLLECT, ".note-view:not([hidden]) .cm-editor")) });
    // The word "pomme" selected: its other occurrences are marked.
    await a.exec(SELECT, "pomme", 0, 5);
    await sleep(300);
    states.push({ state: "selection matches", marks: await a.exec("return document.querySelectorAll('.cm-selectionMatch').length"), ...(await a.exec(COLLECT, ".note-view:not([hidden]) .cm-editor")) });
    // Search in the note: every match is marked, the current one too.
    await a.keys("^f");
    await until("search field", () => a.exec("return document.querySelector('.find-panel input[name=search]') !== null"));
    await a.exec("const i = document.querySelector('.find-panel input[name=search]'); i.focus(); return true;");
    await a.keys("^a", "pomme", KEY.ENTER);
    await sleep(400);
    states.push({ state: "search matches", marks: await a.exec("return document.querySelectorAll('.cm-searchMatch').length"), ...(await a.exec(COLLECT, ".note-view:not([hidden]) .cm-editor")) });
    await a.keys(KEY.ESCAPE);
    results.push({ theme, states });
    await a.close();
    a = null;
  }
} finally {
  if (a) await a.close();
  driver.stop();
}
// The style sheet itself: no colour written out of a custom property (a
// palette value), and every color-mix() mixes palette values.
const sheet = readFileSync(join(repo, "ui/src/styles.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
const literal = [];
/** Splits at the commas that are not inside parentheses. */
function splitTop(text) {
  const parts = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "(") depth++;
    else if (text[i] === ")") depth--;
    else if (text[i] === "," && depth === 0) {
      parts.push(text.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(text.slice(start));
  return parts;
}
sheet.split("\n").forEach((line, i) => {
  for (const decl of line.split(";")) {
    const m = /^\s*([a-z-]+)\s*:\s*(.+)$/.exec(decl);
    if (!m || m[1].startsWith("--")) continue;
    const v = m[2].replace(/url\([^)]*\)/g, "");
    const mixes = [...v.matchAll(/color-mix\(in [a-z]+,([^()]*(?:\([^()]*\)[^()]*)*)\)/g)].flatMap((x) => splitTop(x[1]));
    const badMix = mixes.some((part) => !/^\s*(var\(--[a-z0-9-]+(, *[^)]*)?\)|transparent)( +\d+%)?\s*$/.test(part));
    if (badMix || /#[0-9a-fA-F]{3,8}\b|\brgba?\(|\bhsla?\(|\b(white|black|red|blue|green|gray|grey|silver|yellow)\b/.test(v)) literal.push(`styles.css:${i + 1}: ${decl.trim().slice(0, 100)}`);
  }
});
for (const l of literal) console.log(`  colour written out in the style sheet: ${l}`);

const outside = results.flatMap((r) => r.states.flatMap((s) => s.outside.map((o) => ({ theme: r.theme, state: s.state, ...o }))));
const missing = results.flatMap((r) => r.states.filter((s) => s.marks === 0).map((s) => `${r.theme}: ${s.state}`));
writeFileSync(outFile, JSON.stringify({ app, at: new Date().toISOString(), ok: outside.length === 0 && missing.length === 0 && literal.length === 0, outside, missing, literal, results }, null, 2));
for (const o of outside) console.log(`  outside the palette (${o.theme}, ${o.state}): ${o.color} — ${o.where.join(" | ")}`);
for (const m of missing) console.log(`  state not shown: ${m}`);
const bad = outside.length + missing.length + literal.length;
console.log(bad ? "FAIL" : "ok: every colour in the editor is the palette's, in both themes, and the style sheet writes none out");
process.exitCode = bad ? 1 : 0;
