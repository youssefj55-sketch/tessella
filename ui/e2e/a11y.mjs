// Accessibility of the screens not checked one by one before: the settings
// (every category), the palette, the views of a .tql file (table, cards,
// kanban, calendar), the history, the calendar, a Canvas and the graph.
//
// The theme passes run with mutter on X11; the desktop-setting passes run in
// a GNOME Wayland session without a screen (mutter --headless, as on Ubuntu's
// default session), where GTK and WebKit read the settings a person changes
// in Ubuntu's Settings > Accessibility:
//   1. light and dark theme: axe-core (WCAG 2.1 A and AA: names, roles,
//      contrast) on each screen, and a walk with the Tab key that records, for
//      every control reached, its name and whether its focus can be seen;
//      each screen also gets one keyboard action of its own (arrows, Enter);
//   2. "Reduce animation" (org.gnome.desktop.interface enable-animations off):
//      the page must see prefers-reduced-motion and no element may move for
//      more than 10 ms;
//   3. "Large text" at 200 % (text-scaling-factor 2.0): no text cut or pushed
//      out of sight on any screen.
// GSettings uses its keyfile backend in a throw-away folder, so that the test
// never touches the machine's own settings.
//
//   WD_PORT=4450 dbus-run-session -- xvfb-run -a -s "-screen 0 1280x800x24" \
//     node ui/e2e/a11y.mjs [path/to/tessella] [out-dir]
//
// (Under X11 with gsd-xsettings in this test setup, GTK did not receive
// enable-animations: that path is not covered here.)

import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { KEY, openApp, sleep, startDriver, until } from "./harness.mjs";

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const app = resolve(process.argv[2] ?? join(repo, "target/release/tessella"));
const out = resolve(process.argv[3] ?? join(repo, "target/audit/a11y"));
mkdirSync(out, { recursive: true });
const axeSrc = readFileSync(join(repo, "ui/node_modules/axe-core/axe.min.js"), "utf8");

const base = mkdtempSync(join(tmpdir(), "tessella-a11y-"));
const vault = join(base, "vault");
execFileSync("node", [join(repo, "scripts/rich-vault.mjs"), vault]);
mkdirSync(join(vault, "Suivi"), { recursive: true });
const states = ["à faire", "en cours", "fini"];
const now = new Date();
const ym = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
for (let i = 1; i <= 6; i++) {
  writeFileSync(join(vault, `Suivi/Tâche ${i}.md`), `---\nstatut: ${states[i % 3]}\néchéance: ${ym}-${String(3 + i * 3).padStart(2, "0")}\n---\n# Tâche ${i}\n`);
}
writeFileSync(
  join(vault, "Vues.tql"),
  [
    '// view: table\n// name: Tableau\nTABLE statut, échéance FROM "Suivi"',
    '// view: cards\n// name: Cartes\nTABLE statut, échéance FROM "Suivi"',
    '// view: kanban\n// name: Kanban\n// columns: à faire, en cours, fini\nTABLE échéance FROM "Suivi" GROUP BY statut',
    '// view: calendar\n// name: Calendrier\nTABLE statut, échéance FROM "Suivi"',
  ].join("\n---\n") + "\n",
);

const result = { app, passes: {} };
const fail = [];
const AXE =
  "const done = arguments[arguments.length - 1]; axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'] }, resultTypes: ['violations'] }).then((r) => done(r.violations.map((v) => ({ id: v.id, impact: v.impact, nodes: v.nodes.map((n) => { const d = n.any && n.any[0] && n.any[0].data; return n.target.join(' ') + (d && d.contrastRatio ? ' [' + d.fgColor + ' on ' + d.bgColor + ' = ' + d.contrastRatio + ']' : ''); }).slice(0, 6) }))), (e) => done({ error: String(e) }));";

// In the page: a short, readable description of an element.
const DESC = `const desc = (el) => { if (!el || el === document.body) return 'body'; const n = (el.getAttribute('aria-label') || el.textContent || el.getAttribute('title') || el.getAttribute('placeholder') || '').trim().replace(/\\s+/g, ' ').slice(0, 40); return el.tagName.toLowerCase() + (el.id ? '#' + el.id : '') + (el.className && typeof el.className === 'string' ? '.' + el.className.trim().split(/\\s+/).slice(0, 2).join('.') : '') + (n ? ' «' + n + '»' : ''); };`;

/**
 * A GNOME session with these desktop settings: Wayland without a screen
 * (mutter --headless), or X11 (mutter on the Xvfb display) for the keyboard
 * walks, since a headless Wayland compositor gives no window the keyboard
 * focus and WebKit then matches no :focus style at all.
 */
let wl = 0;
async function session(gsettings) {
  const runtime = mkdtempSync(join(base, "run-"));
  const home = mkdtempSync(join(base, "home-"));
  for (const d of ["config/tessella", "cache", "data"]) mkdirSync(join(home, d), { recursive: true });
  writeFileSync(join(home, "config/tessella/settings.json"), JSON.stringify({ theme: gsettings.theme, language: "fr", recentVaults: [] }));
  const display = `tessella-a11y-${process.pid}-${wl++}`;
  const env = {
    ...process.env,
    XDG_CONFIG_HOME: join(home, "config"),
    XDG_CACHE_HOME: join(home, "cache"),
    XDG_DATA_HOME: join(home, "data"),
    XDG_RUNTIME_DIR: runtime,
    XDG_CURRENT_DESKTOP: "GNOME",
    GSETTINGS_BACKEND: "keyfile",
    LANG: "C.UTF-8",
  };
  if (gsettings.x11) Object.assign(env, { XDG_SESSION_TYPE: "x11", WEBKIT_DISABLE_COMPOSITING_MODE: "1" });
  else {
    Object.assign(env, { XDG_SESSION_TYPE: "wayland", WAYLAND_DISPLAY: display, GDK_BACKEND: "wayland" });
    delete env.DISPLAY;
  }
  for (const [k, v] of Object.entries(gsettings.desktop ?? {})) execFileSync("gsettings", ["set", "org.gnome.desktop.interface", k, v], { env });
  const procs = [
    gsettings.x11
      ? spawn("mutter", ["--x11", "--replace", "--sm-disable"], { env, stdio: "ignore" })
      : spawn("mutter", ["--wayland", "--headless", "--no-x11", "--wayland-display", display, "--virtual-monitor", "1280x800"], { env, stdio: "ignore" }),
  ];
  await sleep(3000);
  const driver = await startDriver(env);
  const a = await openApp(app, [vault], { width: 1280, height: 800, startMs: 60000 });
  await until("vault", () => a.exec("return document.querySelector('.tree') !== null"), 30000);
  const stop = async () => {
    await a.close().catch(() => undefined);
    driver.stop();
    for (const p of procs) p.kill();
    await sleep(500);
  };
  return { a, stop };
}

/** Opens each screen in turn; `visit(name, rootSelector)` runs on each. */
async function screens(a, visit) {
  const closeAll = async () => {
    for (let i = 0; i < 3 && (await a.exec("return document.querySelector('.modal, .menu') !== null")); i++) {
      await a.keys(KEY.ESCAPE);
      await sleep(250);
    }
  };
  const command = async (text) => {
    await a.exec("document.activeElement?.blur(); return true;");
    await a.keys("^k");
    await until("palette", () => a.exec("return document.querySelector('.modal input') !== null"));
    await a.keys(text);
    await until("option", () => a.exec("return document.querySelector('.modal [role=option][aria-selected=true]') !== null"));
    await sleep(200);
    await a.keys(KEY.ENTER);
    await until("palette closed", () => a.exec("return document.querySelector('.modal') === null"), 8000).catch(() => undefined);
    await sleep(500);
  };
  const open = async (name) => {
    await a.exec("document.activeElement?.blur(); return true;");
    await a.keys("^o");
    await until("switcher", () => a.exec("return document.querySelector('.modal input') !== null"));
    await a.keys(name);
    await until("option", () => a.exec("return document.querySelector('.modal [role=option][aria-selected=true]') !== null"));
    await sleep(200);
    await a.keys(KEY.ENTER);
    await until("opened", () => a.exec("return document.querySelector('.modal') === null"), 10000);
    await sleep(800);
  };
  const right = (on) => a.exec("const b = [...document.querySelectorAll('.tabstrip .sidebar-toggle')].pop(); if (b && (b.getAttribute('aria-pressed') === 'true') !== arguments[0]) b.click(); return true;", on);

  await open("Accueil");
  // Settings: every category.
  await a.exec("document.activeElement?.blur(); return true;");
  await a.chord([KEY.CTRL], ",");
  await until("settings", () => a.exec("return document.querySelector('.settings-nav [role=tab]') !== null"));
  const cats = await a.exec("return [...document.querySelectorAll('.settings-nav [role=tab]')].map((t) => t.textContent.trim())");
  for (let i = 0; i < cats.length; i++) {
    await a.exec("document.querySelectorAll('.settings-nav [role=tab]')[arguments[0]].click(); return true;", i);
    await sleep(300);
    await visit(`settings-${i + 1}-${cats[i]}`, ".modal");
  }
  await closeAll();
  // Palette.
  await a.exec("document.activeElement?.blur(); return true;");
  await a.keys("^k");
  await until("palette", () => a.exec("return document.querySelector('.modal input') !== null"));
  await a.keys("ouv");
  await sleep(400);
  await visit("palette", ".modal");
  await closeAll();
  // Views.
  await open("Vues");
  await until("view tabs", () => a.exec("return document.querySelectorAll('.view-tabs [role=tab]').length > 0"), 10000).catch(() => undefined);
  const views = await a.exec("return [...document.querySelectorAll('.view-tabs [role=tab]')].map((t) => t.textContent.trim())");
  if (!views.length) await visit("vues-sans-onglets", "body");
  for (let i = 0; i < views.length; i++) {
    await a.exec("document.querySelectorAll('.view-tabs [role=tab]')[arguments[0]].click(); return true;", i);
    await sleep(600);
    await visit(`vue-${views[i]}`, ".view-file");
  }
  // The note's editor: Tab indents, Escape then Tab leaves it.
  await open("Accueil");
  await visit("editeur", ".note-view:not([hidden])");
  // History and calendar, in the right panel.
  await right(true);
  await a.exec("document.getElementById('tab-history')?.click(); return true;");
  await until("history", () => a.exec("return !!document.querySelector('#panel-history:not([hidden])')"));
  await sleep(600);
  await visit("historique", "#panel-history");
  await command("calendrier");
  await until("calendar", () => a.exec("return !!document.querySelector('#panel-calendar:not([hidden])')"), 8000).catch(() => undefined);
  await sleep(500);
  await visit("calendrier", "#panel-calendar");
  await right(false);
  // Canvas.
  await open("Tableau blanc");
  await visit("canvas", ".note-view:not([hidden]), .canvas-view");
  // Graph.
  await a.exec("document.activeElement?.blur(); return true;");
  await a.keys("^g");
  await sleep(3500);
  await visit("graphe", ".graph-view, .note-view:not([hidden])");
}

/** Tab through the page: name and visible focus of each control reached. */
async function tabWalk(a, root, steps = 30) {
  const started = await a.exec(
    `const r = document.querySelector(arguments[0]); const f = r && (r.contains(document.activeElement) && document.activeElement !== r ? document.activeElement : [...r.querySelectorAll('button, [href], input, select, textarea, [tabindex]')].find((e) => e.tabIndex >= 0 && e.offsetParent !== null)); if (f) f.focus(); window.__walkPrev = null; return !!f;`,
    root,
  );
  if (!started) return { reached: 0, noName: [], focusNotVisible: [], lostToBody: 0, noControl: true };
  const seen = [];
  for (let i = 0; i <= steps; i++) {
    if (i) await a.keys(KEY.TAB);
    await sleep(60);
    const r = await a.exec(
      `${DESC}
      const el = document.activeElement;
      const cs = getComputedStyle(el);
      const snap = { outline: cs.outlineStyle !== 'none' && parseFloat(cs.outlineWidth) > 0 ? cs.outlineColor + ' ' + cs.outlineWidth : '', shadow: cs.boxShadow, bg: cs.backgroundColor, border: cs.borderColor };
      const prev = window.__walkPrev;
      // Visible focus: an outline, or a look that differs from the same element without focus.
      let visible = !!snap.outline && !/rgba\\(0, 0, 0, 0\\)|transparent/.test(snap.outline);
      // A text field shows its blinking caret where the typing goes.
      const typing = el.isContentEditable || el.tagName === 'TEXTAREA' || (el.tagName === 'INPUT' && /^(text|search|url|email|password|number|)$/.test(el.type));
      if (typing && !/rgba\\(0, 0, 0, 0\\)|transparent/.test(cs.caretColor)) visible = true;
      // CodeMirror draws its own caret over the text.
      const cmCursor = el.classList.contains('cm-content') && [...(el.closest('.cm-editor')?.querySelectorAll('.cm-cursor') ?? [])].some((c) => c.getBoundingClientRect().height > 0);
      if (cmCursor) visible = true;
      const name = (el.getAttribute('aria-label') || el.getAttribute('aria-labelledby') && document.getElementById(el.getAttribute('aria-labelledby'))?.textContent || el.textContent || el.getAttribute('title') || el.getAttribute('placeholder') || (el.labels && el.labels[0]?.textContent) || el.getAttribute('alt') || '').trim();
      window.__walkPrev = { el, snap };
      if (prev && prev.el !== el && prev.el.isConnected) {
        const c = getComputedStyle(prev.el);
        const after = { shadow: c.boxShadow, bg: c.backgroundColor, border: c.borderColor };
        prev.differs = after.shadow !== prev.snap.shadow || after.bg !== prev.snap.bg || after.border !== prev.snap.border;
      }
      const inRoot = !!document.querySelector(arguments[0])?.contains(el);
      return { desc: desc(el), name: name.slice(0, 40), visible, inRoot, body: el === document.body, editor: !!el.closest('.cm-content'), prevDiffers: prev ? !!prev.differs : null };`,
      root,
    );
    if (seen.length) seen[seen.length - 1].visible ||= r.prevDiffers === true;
    seen.push(r);
    // In a note, Tab indents the line (Escape then Tab leaves the editor):
    // the walk ends there, so that it changes no note.
    if (r.editor) break;
  }
  // The last one: compare after moving focus away.
  await a.exec("document.activeElement?.blur(); return true;");
  const last = await a.exec(
    "const p = window.__walkPrev; if (!p || !p.el.isConnected) return false; const c = getComputedStyle(p.el); return c.boxShadow !== p.snap.shadow || c.backgroundColor !== p.snap.bg || c.borderColor !== p.snap.border;",
  );
  if (seen.length) seen[seen.length - 1].visible ||= last;
  const inside = seen.filter((s) => s.inRoot && !s.body);
  return {
    reached: new Set(inside.map((s) => s.desc)).size,
    noName: [...new Set(inside.filter((s) => !s.name).map((s) => s.desc))],
    focusNotVisible: [...new Set(inside.filter((s) => !s.visible).map((s) => s.desc))],
    lostToBody: seen.filter((s) => s.body).length,
  };
}

/** One keyboard action proper to the screen; null when the screen has none here. */
async function keyAction(a, name, root) {
  const q = (s) => a.exec(s, root);
  if (name.startsWith("settings-1")) {
    await q("document.querySelector('.settings-nav [role=tab][aria-selected=true]').focus(); return true;");
    const before = await q("return document.querySelector('.settings-nav [role=tab][aria-selected=true]').textContent");
    await a.keys(KEY.DOWN);
    await sleep(200);
    const after = await q("return document.querySelector('.settings-nav [role=tab][aria-selected=true]').textContent");
    // Back to the first category for the next captures.
    await a.keys("\uE011");
    return { what: "flèche bas : catégorie suivante", ok: before !== after, before, after };
  }
  if (name === "palette") {
    const before = await q("return document.querySelector('.modal [role=option][aria-selected=true]')?.textContent");
    await a.keys(KEY.DOWN);
    await sleep(150);
    const after = await q("return document.querySelector('.modal [role=option][aria-selected=true]')?.textContent");
    await a.keys(KEY.UP);
    return { what: "flèche bas : commande suivante", ok: before !== after };
  }
  if (name.startsWith("vue-")) {
    await q("document.querySelector('.view-tabs [role=tab][aria-selected=true]').focus(); return true;");
    const before = await q("return document.querySelector('.view-tabs [role=tab][aria-selected=true]').textContent");
    await a.keys(KEY.RIGHT);
    await sleep(500);
    const after = await q("return document.querySelector('.view-tabs [role=tab][aria-selected=true]')?.textContent");
    await a.keys(KEY.LEFT);
    await sleep(500);
    return { what: "flèche droite : vue suivante", ok: before !== after, before, after };
  }
  if (name === "editeur") {
    const file = join(vault, "Accueil.md");
    const before = readFileSync(file, "utf8");
    await a.exec("document.querySelector('.note-view:not([hidden]) .cm-content').focus(); return true;");
    await sleep(200);
    await a.keys(KEY.ESCAPE);
    await a.keys(KEY.TAB);
    await sleep(300);
    const first = await a.exec(`${DESC} return { onText: document.activeElement.classList.contains('cm-content'), focused: desc(document.activeElement) };`);
    // Then on through the links the note shows, until the keyboard is out of the note.
    let tabs = 1;
    while (tabs < 80 && (await a.exec("return !!document.activeElement.closest('.cm-content')"))) {
      await a.keys(KEY.TAB);
      tabs++;
    }
    await sleep(1500);
    const out = await a.exec(`${DESC} return { inEditor: !!document.activeElement.closest('.cm-content'), focused: desc(document.activeElement) };`);
    const same = readFileSync(file, "utf8") === before;
    return { what: "Échap puis Tab : sortir de la note sans la modifier", ok: !first.onText && !out.inEditor && same, afterEscapeTab: first.focused, outAfterTabs: tabs, outOn: out.focused, noteUnchanged: same };
  }
  if (name === "graphe") {
    await a.exec("document.querySelector('[role=application]')?.focus(); return true;");
    await sleep(300);
    const before = await a.exec("return document.querySelector('.graph-view [role=status], [role=application] ~ [role=status], .sr-only[role=status]')?.textContent ?? ''");
    await a.keys(KEY.RIGHT);
    await sleep(400);
    const after = await a.exec("return document.querySelector('.graph-view [role=status], [role=application] ~ [role=status], .sr-only[role=status]')?.textContent ?? ''");
    return { what: "flèche droite : nœud voisin annoncé", ok: !!after && before !== after, before, after };
  }
  if (name === "canvas") {
    const r = await a.exec("const c = document.querySelector('.canvas-view [tabindex], .canvas [tabindex]'); if (!c) return null; c.focus(); return document.activeElement === c;");
    if (r === null) return { what: "carte du Canvas atteignable", ok: false };
    await a.keys(KEY.TAB);
    await sleep(200);
    const sel = await a.exec(`${DESC} return desc(document.activeElement);`);
    return { what: "Tab : carte du Canvas", ok: !/^body/.test(sel), focused: sel };
  }
  return null;
}

const motion = `${DESC}
  const moving = [];
  for (const el of document.querySelectorAll('*')) {
    const cs = getComputedStyle(el);
    const t = Math.max(...cs.transitionDuration.split(',').map((x) => parseFloat(x) * (x.includes('ms') ? 1 : 1000)));
    const an = cs.animationName !== 'none' ? Math.max(...cs.animationDuration.split(',').map((x) => parseFloat(x) * (x.includes('ms') ? 1 : 1000))) : 0;
    if (t > 10 || an > 10) moving.push(desc(el) + ' ' + (t > 10 ? 'transition ' + t + 'ms' : '') + (an > 10 ? ' animation ' + cs.animationName + ' ' + an + 'ms' : ''));
  }
  const running = document.getAnimations().filter((x) => (x.effect?.getTiming().duration ?? 0) > 10).length;
  return { reduce: matchMedia('(prefers-reduced-motion: reduce)').matches, moving: [...new Set(moving)].slice(0, 20), count: moving.length, running };`;

const clipping = `${DESC}
  const root = document.querySelector(arguments[0]) ?? document.body;
  const cut = [], truncated = [], outside = [];
  const W = innerWidth, H = innerHeight;
  const scrolls = (el) => { for (let p = el.parentElement; p; p = p.parentElement) { const c = getComputedStyle(p); if (/(auto|scroll)/.test(c.overflowX + c.overflowY)) return true; } return false; };
  for (const el of root.querySelectorAll('*')) {
    if (el.closest('.cm-content, canvas, svg, .sr-only')) continue;
    const text = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
    if (!text) continue;
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height) continue;
    const cs = getComputedStyle(el);
    if (cs.visibility === 'hidden') continue;
    const ox = cs.overflowX, oy = cs.overflowY;
    if (el.scrollWidth > el.clientWidth + 1 && !/(auto|scroll)/.test(ox) && ox !== 'visible') (cs.textOverflow === 'ellipsis' ? truncated : cut).push(desc(el) + (el.title ? ' (titre)' : ''));
    else if (el.scrollHeight > el.clientHeight + 2 && !/(auto|scroll)/.test(oy) && oy !== 'visible') cut.push(desc(el) + ' (hauteur)');
    if ((r.right > W + 1 || r.left < -1) && !scrolls(el)) outside.push(desc(el));
  }
  const page = document.querySelector('main.center')?.clientWidth ?? 0;
  return { viewport: W + 'x' + H, dpr: devicePixelRatio, page, cut: [...new Set(cut)].slice(0, 15), truncated: [...new Set(truncated)].slice(0, 15), outside: [...new Set(outside)].slice(0, 15) };`;

const passes = [
  { name: "clair", theme: "light", desktop: {}, x11: true },
  { name: "sombre", theme: "dark", desktop: {}, x11: true },
  { name: "animations-reduites", theme: "light", desktop: { "enable-animations": "false" } },
  { name: "texte-200", theme: "light", desktop: { "text-scaling-factor": "2.0" } },
];
const only = process.env.A11Y_PASSES ? process.env.A11Y_PASSES.split(",") : null;
for (const pass of passes) {
  if (only && !only.includes(pass.name)) continue;
  const rec = (result.passes[pass.name] = {});
  let s = null;
  try {
    s = await session(pass);
    const { a } = s;
    if (pass.name === "texte-200") rec.page = await a.exec("return { inner: innerWidth + 'x' + innerHeight, dpr: devicePixelRatio }");
    if (pass.name === "animations-reduites") rec.page = await a.exec("return { reduce: matchMedia('(prefers-reduced-motion: reduce)').matches }");
    if (!(await a.exec("return typeof axe !== 'undefined'"))) await a.exec(axeSrc + "; return true;");
    await screens(a, async (name, root) => {
      const r = {};
      if (pass.name === "clair" || pass.name === "sombre") {
        r.axe = await a.execAsync(AXE);
        if (Array.isArray(r.axe) && r.axe.length) fail.push(`${pass.name} ${name}: axe ${r.axe.map((v) => v.id).join(", ")}`);
        if (pass.name === "clair") {
          r.key = await keyAction(a, name, root);
          if (r.key && !r.key.ok) fail.push(`${pass.name} ${name}: ${r.key.what}`);
          r.tab = await tabWalk(a, root);
          if (!r.tab.reached && !r.tab.noControl) fail.push(`${pass.name} ${name}: nothing reached with Tab`);
          if (r.tab.noName.length) fail.push(`${pass.name} ${name}: no name: ${r.tab.noName.join(" | ")}`);
          if (r.tab.focusNotVisible.length) fail.push(`${pass.name} ${name}: focus not visible: ${r.tab.focusNotVisible.join(" | ")}`);
          if (r.tab.lostToBody) fail.push(`${pass.name} ${name}: focus lost ${r.tab.lostToBody} times`);
        }
      }
      if (pass.name === "animations-reduites") {
        r.motion = await a.exec(motion);
        if (!r.motion.reduce || r.motion.count || r.motion.running) fail.push(`${pass.name} ${name}: ${r.motion.reduce ? "" : "media query off; "}${r.motion.moving.join(" | ")}`);
      }
      if (pass.name === "texte-200") {
        r.clip = await a.exec(clipping, root);
        if (r.clip.cut.length || r.clip.outside.length) fail.push(`${pass.name} ${name}: cut ${r.clip.cut.join(" | ")} outside ${r.clip.outside.join(" | ")}`);
        if (r.clip.page < 360) fail.push(`${pass.name} ${name}: page only ${r.clip.page} px wide`);
      }
      await a.shot(join(out, `${pass.name}-${name.replace(/[^\p{L}\p{N}-]+/gu, "_")}.png`));
      rec[name] = r;
    });
  } catch (e) {
    fail.push(`${pass.name}: error ${e.message}`);
    rec.error = String(e.stack ?? e);
    await s?.a.shot(join(out, `${pass.name}-ERROR.png`)).catch(() => undefined);
  } finally {
    await s?.stop();
  }
}
result.failed = fail;
writeFileSync(join(out, "result.json"), JSON.stringify(result, null, 2));
console.log(fail.length ? fail.join("\n") : "PASS");
console.log(fail.length ? `FAIL (${fail.length})` : "PASS");
process.exit(fail.length ? 1 : 0);
