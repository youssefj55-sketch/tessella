// Captures for the interface polish pass (DESIGN.md, « Contrôle visuel ») :
// every working screen, in both themes, at the window sizes given and at one
// scale factor, on the rich vault (scripts/rich-vault.mjs).
//
//   SHOT_SCALE=1|2 SHOT_SIZES=1280x800,1920x1080 SHOT_ONLY=regex \
//   dbus-run-session -- xvfb-run -a -s "-screen 0 3840x2200x24" \
//     node ui/e2e/polish.mjs [path/to/tessella] [out-dir]
//
// Files: <out-dir>/<theme>-<width>x<height>@<scale>x-<screen>.png
// At scale 2 the picture is taken from the X screen, so it has the real pixels.

import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { KEY, openApp, sleep, startDriver, until, wd } from "./harness.mjs";

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const app = resolve(process.argv[2] ?? join(repo, "target/release/tessella"));
const out = resolve(process.argv[3] ?? join(repo, "target/polish"));
mkdirSync(out, { recursive: true });
const sizes = (process.env.SHOT_SIZES ?? "1280x800,1920x1080").split(",").map((s) => s.split("x").map(Number));
const themes = (process.env.SHOT_THEMES ?? "light,dark").split(",");
const scale = Number(process.env.SHOT_SCALE ?? "1");
const only = process.env.SHOT_ONLY ? new RegExp(process.env.SHOT_ONLY) : null;
// SHOT_AXE=1: each screen is also checked by axe-core (WCAG 2.1 A and AA), in
// both themes; the findings go to bench-results/a11y-screens.json.
const axeOn = process.env.SHOT_AXE === "1";
const axeReport = {};
const overflow = {};
const aliasProof = {};
const AXE = "const done = arguments[arguments.length - 1]; axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'] }, resultTypes: ['violations'] }).then((r) => done(r.violations.map((v) => ({ id: v.id, impact: v.impact, help: v.help, nodes: v.nodes.map((n) => { const d = n.any && n.any[0] && n.any[0].data; return n.target.join(' ') + (d && d.contrastRatio ? ' [' + d.fgColor + ' on ' + d.bgColor + ' = ' + d.contrastRatio + ']' : ''); }).slice(0, 5) }))), (e) => done({ error: String(e) }));";

const base = mkdtempSync(join(tmpdir(), "tessella-polish-"));
const vault = join(base, "vault");
execFileSync("node", [join(repo, "scripts/rich-vault.mjs"), vault]);
for (const d of ["config/tessella", "cache", "data"]) mkdirSync(join(base, d), { recursive: true });
const env = {
  ...process.env,
  XDG_CONFIG_HOME: join(base, "config"),
  XDG_CACHE_HOME: join(base, "cache"),
  XDG_DATA_HOME: join(base, "data"),
  // As installed, the app composites; SHOT_NO_COMPOSITING=1 turns it off.
  ...(process.env.SHOT_NO_COMPOSITING ? { WEBKIT_DISABLE_COMPOSITING_MODE: "1" } : {}),
  LANG: "fr_FR.UTF-8",
  GDK_SCALE: String(scale),
};
const driver = await startDriver(env);
const LONG = "Projets/Archives/2025/Été/Un titre de note vraiment très long qui ne tient pas sur une seule ligne de la liste des fichiers.md";

try {
  for (const theme of themes) {
    for (const [w, h] of sizes) {
      writeFileSync(join(base, "config/tessella/settings.json"), JSON.stringify({ theme, language: "fr", recentVaults: [] }));
      const a = await openApp(app, [join(vault, "Accueil.md")], { width: w, height: h });
      let painted = false;
      const shot = async (name, { keepFocus = false } = {}) => {
        if (only && !only.test(name)) return;
        // The first shot of a window waits longer: X may not have drawn it yet.
        await sleep(painted ? 700 : 2500);
        painted = true;
        await a.exec("if (!arguments[0]) document.activeElement?.blur?.(); document.querySelectorAll('.notices .notice').forEach((n) => n.remove()); return true;", keepFocus);
        // Let the page repaint after the blur: the X screen is read as it stands,
        // and a window at 200 % takes longer to draw.
        await sleep(scale === 1 ? 250 : 900);
        const file = join(out, `${theme}-${w}x${h}@${scale}x-${name}.png`);
        if (scale === 1) await a.shot(file);
        else execFileSync("import", ["-window", "root", "-crop", `${w * scale}x${h * scale}+0+0`, "+repage", file]);
        // A scroll bar that should not be there: a box that scrolls sideways.
        const wide = await a.exec("return [...document.querySelectorAll('*')].filter((e) => { const o = getComputedStyle(e).overflowX; return (o === 'auto' || o === 'scroll') && e.clientWidth > 0 && e.scrollWidth > e.clientWidth + 1; }).map((e) => { const c = [...e.querySelectorAll('*')].filter((k) => k.getBoundingClientRect().right > e.getBoundingClientRect().right + 1 && getComputedStyle(k).position !== 'fixed').slice(0, 3).map((k) => k.tagName.toLowerCase() + '.' + [...k.classList].join('.') + ' ' + Math.round(k.getBoundingClientRect().right - e.getBoundingClientRect().right) + 'px'); return e.tagName.toLowerCase() + '.' + [...e.classList].join('.') + ' +' + (e.scrollWidth - e.clientWidth) + 'px <- ' + c.join(', '); })");
        if (wide.length) overflow[`${theme} ${w}x${h} ${name}`] = wide;
        if (axeOn) {
          if (!(await a.exec("return typeof axe !== 'undefined'"))) await a.exec(readFileSync(join(repo, "ui/node_modules/axe-core/axe.min.js"), "utf8") + "; return true;");
          axeReport[`${theme} ${w}x${h} ${name}`] = await a.execAsync(AXE);
        }
      };
      // Closes whatever floats (menu, dialog), so that no screen shows the last one's.
      const escape = async () => {
        await a.keys(KEY.ESCAPE);
        await sleep(150);
        if (await a.exec("return document.querySelector('.menu, .modal') !== null")) {
          await a.exec("document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })); return true;");
          await a.keys(KEY.ESCAPE);
        }
        await until("closed", () => a.exec("return document.querySelector('.menu, .modal') === null"), 5000).catch(() => undefined);
      };
      const command = async (name) => {
        await a.keys("^k");
        await until("palette", () => a.exec("return document.querySelector('.modal input') !== null"));
        await a.keys(name);
        await until("option", () => a.exec("return document.querySelector('.modal [role=option][aria-selected=true]') !== null"));
        await sleep(150);
        await a.keys(KEY.ENTER);
      };
      const open = async (path) => {
        // A tree row left focused by the clicks above keeps the keys: start from the page.
        await a.exec("document.activeElement?.blur(); return true;");
        await a.keys("^o");
        await until("switcher", () => a.exec("return document.querySelector('.modal input') !== null"));
        await a.keys(path.replace(/\.[a-z]+$/, "").split("/").pop().slice(0, 40));
        await until("option", () => a.exec("return document.querySelector('.modal [role=option][aria-selected=true]') !== null"));
        await sleep(150);
        await a.keys(KEY.ENTER);
        await until("opened", () => a.exec("return document.querySelector('.modal') === null"), 10000);
        await sleep(400);
      };
      const rightPanel = async (on) => {
        await a.exec("const b = [...document.querySelectorAll('.tabstrip .sidebar-toggle')].pop(); if (b && (b.getAttribute('aria-pressed') === 'true') !== arguments[0]) b.click(); return true;", on);
      };
      try {
        await until("note", () => a.exec("return document.querySelector('.tab[aria-selected=true] .tab-title')?.textContent === 'Accueil'"), 30000);
        await until("theme", () => a.exec("return document.documentElement.dataset.theme === arguments[0]", theme));
        await rightPanel(false);
        await shot("rich-closed");
        await command("liens vers cette note");
        await shot("rich-links");
        await open("Quarante liens.md");
        await shot("forty-links");
        await command("afficher le plan");
        await shot("forty-outline");
        await open("Sans titre.md");
        await shot("empty");
        await open(LONG);
        await shot("long");
        for (let i = 0; i < 6; i++) await a.exec("document.querySelectorAll('.tree [aria-expanded=false]').forEach((x) => x.click()); return true;");
        await shot("tree");
        // Opened from the tree, as a user would after unfolding it, then its history tab.
        await a.exec("document.querySelector(\".tree [data-path='Accueil.md']\").click(); return true;");
        await until("accueil", () => a.exec("return document.querySelector('.tab[aria-selected=true]')?.textContent.includes('Accueil') ?? false"));
        await rightPanel(true);
        await a.exec("document.getElementById('tab-history')?.click(); return true;");
        await until("history", () => a.exec("return document.querySelector('#panel-history') !== null && !document.querySelector('#panel-history').hidden"));
        await sleep(400);
        await shot("history");
        await command("calendrier");
        await shot("calendar");
        await rightPanel(false);
        await a.keys("^e");
        await shot("reading");
        await a.keys("^e");
        await a.keys("^k");
        await a.keys("ouv");
        await shot("palette");
        await escape();
        await a.exec("document.querySelector('#more-left')?.click(); return true;");
        await shot("menu");
        await escape();
        await a.exec("const i = document.querySelector('.search-panel input, .sidebar input[type=search]'); return true;");
        await a.chord([KEY.CTRL, KEY.SHIFT ?? ""], "f");
        await a.keys("atlas");
        await shot("search");
        await escape();
        // Back to the file tree, so that the next captures show the same side bar.
        await a.exec("document.getElementById('tab-files')?.click(); return true;");
        await a.chord([KEY.CTRL], ",");
        await shot("settings");
        await escape();
        await a.keys("^g");
        // The layout settles before the picture.
        await sleep(4000);
        await shot("graph");
        await open("Tableau blanc.canvas");
        await shot("canvas");
        await open("Suivi.base");
        await shot("base");
        // An image in a tab and in the right panel: its name, its type in a badge.
        await open("Images/carte.png");
        await shot("image");
        // A link's preview card on hover, in the note shown in the other captures.
        const pointer = async (x, y) => wd("POST", a.s("/actions"), { actions: [{ type: "pointer", id: "m", parameters: { pointerType: "mouse" }, actions: [{ type: "pointerMove", duration: 0, origin: "viewport", x, y }] }] });
        await open("Accueil.md");
        const at = await a.exec("const e = document.querySelector('.note-view:not([hidden]) .cm-content [data-wikilink]'); if (!e) return null; const b = e.getBoundingClientRect(); return { x: Math.round(b.x + b.width / 2), y: Math.round(b.y + b.height / 2) }");
        if (at) {
          await pointer(at.x, at.y);
          await until("preview", () => a.exec("const p = document.querySelector('.hover-preview'); return !!p && !p.hidden && !!p.querySelector('.hover-body')?.textContent"), 6000);
          await shot("hover");
          await pointer(w / 2, h - 10);
          await sleep(300);
        }
        // Focus mode: typing fades the frame away.
        // Typed at the end of the note's first paragraph, then taken out again.
        const typeAt = async (text) => {
          // The caret goes after the paragraph's last character through the page's own selection,
          // since a click lands wherever the line's middle happens to be.
          const ok = await a.exec(`const c = document.querySelector('.note-view:not([hidden]) .cm-content');
            const l = [...c.querySelectorAll(':scope > .cm-line')].find((x) => x.textContent.startsWith("Point d'entrée"));
            if (!l) return false;
            const w = document.createTreeWalker(l, NodeFilter.SHOW_TEXT); let t = null; while (w.nextNode()) t = w.currentNode;
            c.focus(); const s = getSelection(); s.removeAllRanges(); const r = document.createRange(); r.setStart(t, t.length); s.addRange(r);
            return true;`);
          if (!ok) throw new Error("focus: first paragraph not found");
          await a.keys(text);
        };
        await typeAt(" Une phrase de plus.");
        await until("focus", () => a.exec("return document.documentElement.classList.contains('focus-typing')"), 4000);
        await shot("focus");
        await typeAt("\uE003".repeat(" Une phrase de plus.".length));
        await pointer(w / 2, h / 2);
        // Link autocompletion offers a note's alias and writes [[Note|alias]]; the note is put back afterwards.
        {
          const file = join(vault, "Sans titre.md");
          const before = readFileSync(file, "utf8");
          await open("Sans titre.md");
          await a.click(".note-view:not([hidden]) .cm-content");
          await a.keys("Voir [[Hom");
          await until("alias offered", () => a.exec("return document.querySelector('.cm-tooltip-autocomplete li[aria-selected=true]')?.textContent.includes('Home') ?? false"), 8000);
          // The list closes when the editor loses focus, so this one keeps it.
          await shot("alias", { keepFocus: true });
          await a.keys(KEY.ENTER);
          let written = "";
          await until("alias written", () => (written = readFileSync(file, "utf8")).includes("[[Accueil|Home]]"), 8000).catch(() => undefined);
          aliasProof[theme] = { offered: true, written: written.trim() };
          writeFileSync(file, before);
          await sleep(800);
        }
        // Nothing open: the empty state.
        for (let i = 0; i < 12 && (await a.exec("return document.querySelectorAll('.tab').length")) > 0; i++) await a.keys("^w");
        await shot("nothing-open");
      } catch (e) {
        console.error(`${theme} ${w}x${h}: ${e}`);
        await a.shot(join(out, `${theme}-${w}x${h}@${scale}x-FAILED.png`)).catch(() => undefined);
      } finally {
        await a.close();
      }
    }
  }
} finally {
  driver.stop();
  rmSync(base, { recursive: true, force: true });
}
console.log(`captures in ${out}`);
writeFileSync(join(out, "overflow.json"), JSON.stringify(overflow, null, 2) + "\n");
writeFileSync(join(out, "alias.json"), JSON.stringify(aliasProof, null, 2) + "\n");
console.log(Object.keys(overflow).length ? "sideways scroll:\n" + Object.entries(overflow).map(([k, v]) => `${k}: ${v.join(" | ")}`).join("\n") : "no box scrolls sideways");
if (axeOn) {
  writeFileSync(join(repo, "bench-results/a11y-screens.json"), JSON.stringify({ date: new Date().toISOString(), axe: "4.14.1", report: axeReport }, null, 2) + "\n");
  const bad = Object.entries(axeReport).flatMap(([where, list]) => (Array.isArray(list) ? list : [list]).map((v) => `${where}: ${v.id ?? "error"} (${v.impact ?? ""}) ${(v.nodes ?? [v.error]).join(", ")}`));
  console.log(bad.length ? bad.join("\n") : "axe: no violation on any screen");
}
