// The app on Wayland, in compositors without a screen, GDK_BACKEND=wayland
// and no X display at all.
//
// Part 1, GNOME's compositor (mutter --headless): keys and pointer go through
// the compositor (mutter's remote-desktop service, ui/e2e/mutter-input.py),
// as a user's would: typing (accents included), the palette, a context menu
// opened with the right button, a note dragged onto a folder in the file
// list, the Wayland clipboard both ways (wl-copy / wl-paste), a second window.
// Part 2, weston --scale=2: the page runs at 200 % (devicePixelRatio 2),
// nothing overflows the window, text stays inside its boxes.
//
// Not covered: accented keys typed on Wayland (see the typing step), and a
// file dragged in from another application.
//
//   dbus-run-session -- node ui/e2e/wayland.mjs [path/to/tessella] [out-dir]

import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createInterface } from "node:readline";
import { openApp, sleep, startDriver, until, wd } from "./harness.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, "../..");
const app = resolve(process.argv[2] ?? join(repo, "target/release/tessella"));
const out = resolve(process.argv[3] ?? join(repo, "target/audit/wayland"));
mkdirSync(out, { recursive: true });

const base = mkdtempSync(join(tmpdir(), "tessella-wayland-"));
const runtime = join(base, "runtime");
mkdirSync(runtime, { mode: 0o700 });
const vault = join(base, "vault");
for (const d of [".tessella", "Dossier"]) mkdirSync(join(vault, d), { recursive: true });
for (const d of ["config/tessella", "cache", "data"]) mkdirSync(join(base, d), { recursive: true });
writeFileSync(join(vault, "Accueil.md"), "# Accueil\n\nPremière ligne.\n");
writeFileSync(join(vault, "Déplacer.md"), "# Déplacer\n\nÀ glisser dans Dossier.\n");
writeFileSync(join(vault, "Dossier", "Dedans.md"), "# Dedans\n");
writeFileSync(join(base, "config/tessella/settings.json"), JSON.stringify({ theme: "light", language: "fr", recentVaults: [] }));

const baseEnv = { ...process.env, XDG_RUNTIME_DIR: runtime, XDG_CONFIG_HOME: join(base, "config"), XDG_CACHE_HOME: join(base, "cache"), XDG_DATA_HOME: join(base, "data"), GDK_BACKEND: "wayland", LANG: "C.UTF-8" };
delete baseEnv.DISPLAY;
const result = { app, parts: {} };
const fail = [];
const check = (part, name, ok, details = {}) => {
  (result.parts[part] ??= {})[name] = { ok, ...details };
  if (!ok) fail.push(`${part}: ${name}`);
  console.log(`${ok ? "ok  " : "FAIL"} ${part}: ${name}`);
};
const waitSocket = (name) => until(`socket ${name}`, () => existsSync(join(runtime, name)), 20000);
const noteText = (a) => a.exec("return document.querySelector('.note-view:not([hidden]) .cm-content')?.textContent ?? ''");

// ---------- Part 1: mutter ----------
async function partMutter() {
  const P = "mutter";
  const env = { ...baseEnv, WAYLAND_DISPLAY: "tessella-wl" };
  const mutter = spawn("mutter", ["--wayland", "--headless", "--no-x11", "--wayland-display", "tessella-wl", "--virtual-monitor", "1280x800"], { env, stdio: ["ignore", "ignore", "pipe"] });
  let mutterLog = "";
  mutter.stderr.on("data", (d) => (mutterLog += d));
  let driver = null;
  let a = null;
  let input = null;
  try {
    await waitSocket("tessella-wl");
    input = spawn("/usr/bin/python3.12", [join(here, "mutter-input.py")], { env, stdio: ["pipe", "pipe", "inherit"] });
    const lines = createInterface({ input: input.stdout });
    const answers = [];
    let waiter = null;
    lines.on("line", (l) => (waiter ? (waiter(l), (waiter = null)) : answers.push(l)));
    const send = (cmd) =>
      new Promise((res, rej) => {
        const done = (l) => (l === "ok" ? res() : rej(new Error(`${cmd}: ${l}`)));
        waiter = done;
        input.stdin.write(`${cmd}\n`);
      });
    driver = await startDriver(env);
    a = await openApp(app, [join(vault, "Accueil.md")], { startMs: 60000 });
    await until("note", () => a.exec("return document.querySelector('.note-view:not([hidden]) .cm-content') !== null"), 30000);
    const pid = execFileSync("pgrep", ["-n", "-f", `^${app}`]).toString().trim();
    const appEnv = readFileSync(`/proc/${pid}/environ`, "utf8").split("\0");
    // With GDK_BACKEND=wayland and no DISPLAY, GTK can only start on Wayland.
    check(P, "starts on Wayland, with no X display", appEnv.includes("GDK_BACKEND=wayland") && appEnv.includes("WAYLAND_DISPLAY=tessella-wl") && !appEnv.some((e) => e.startsWith("DISPLAY=")), { pid });
    await a.shot(join(out, "mutter-1-open.png"));

    // Pointer: calibrate the compositor's coordinates against the page's.
    await a.exec("window.__pt = null; document.addEventListener('mousemove', (e) => (window.__pt = [e.clientX, e.clientY]), true); return true;");
    await send("home");
    await send("move 640 400");
    const pt = await until("pointer seen by the page", () => a.exec("return window.__pt"), 5000);
    const off = [640 - pt[0], 400 - pt[1]];
    const pointAt = async (x, y) => {
      await send("home");
      await send(`move ${Math.round(x + off[0])} ${Math.round(y + off[1])}`);
    };
    const centre = (css) => a.exec("const r = document.querySelector(arguments[0]).getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]", css);
    check(P, "pointer reaches the page", Array.isArray(pt), { compositorToPage: off });

    // Typing through the compositor. Plain mutter (without GNOME Shell) keeps
    // a US keyboard: it has no key for "é" and drops it ("No keycode found
    // for keyval e9"), so accented letters come through the clipboard below.
    const [ex, ey] = await centre(".note-view:not([hidden]) .cm-content");
    await pointAt(ex, ey);
    await send("click 1");
    await send("chord control End");
    await send("key Return");
    await send("text Ecrit sous Wayland : ca marche (100 %), ou ? [[lien]]");
    await sleep(500);
    const typed = await noteText(a);
    check(P, "typing through the compositor", typed.includes("Ecrit sous Wayland : ca marche (100 %), ou ? [[lien]]"), { tail: typed.slice(-60) });

    // The palette with Ctrl+K, closed with Escape.
    await send("chord control k");
    const palette = await until("palette", () => a.exec("return !!document.querySelector('.modal.palette')"), 5000).catch(() => false);
    await a.shot(join(out, "mutter-2-palette.png"));
    await send("key Escape");
    const paletteClosed = await until("palette closed", () => a.exec("return !document.querySelector('.modal.palette')"), 5000).catch(() => false);
    check(P, "palette opens with Ctrl+K and closes with Escape", palette && paletteClosed);

    // A context menu from the right button on a note of the file list.
    const [mx, my] = await centre(".explorer [data-path='Accueil.md']");
    await pointAt(mx, my);
    await send("click 3");
    const menu = await until("context menu", () => a.exec("const m = document.querySelector('.menu[role=menu]'); return m && m.getClientRects().length ? m.querySelectorAll('[role=menuitem]').length : 0"), 5000).catch(() => 0);
    await a.shot(join(out, "mutter-3-menu.png"));
    await send("key Escape");
    const menuClosed = await until("menu closed", () => a.exec("return !document.querySelector('.menu[role=menu]')"), 5000).catch(() => false);
    check(P, "right-click menu opens and closes", menu > 0 && menuClosed, { items: menu });

    // Drag and drop with the compositor's pointer: a note onto a folder.
    const [fx, fy] = await centre(".explorer [data-path='Déplacer.md']");
    const [tx, ty] = await centre(".explorer [data-path='Dossier']");
    await a.exec("window.__dnd = []; for (const t of ['dragstart', 'dragenter', 'dragover', 'drop', 'dragend']) document.addEventListener(t, (e) => { if (window.__dnd.length < 40 && (t !== 'dragover' || !window.__dnd.includes('dragover'))) window.__dnd.push(t); }, true); return true;");
    await pointAt(fx, fy);
    await send("down 1");
    await sleep(150);
    for (let i = 1; i <= 20; i++) {
      await send(`move ${(tx - fx) / 20} ${(ty - fy) / 20}`);
      await sleep(30);
    }
    await sleep(400);
    await send("up 1");
    const moved = await until("note moved", () => existsSync(join(vault, "Dossier", "Déplacer.md")) && !existsSync(join(vault, "Déplacer.md")), 8000).catch(() => false);
    await a.shot(join(out, "mutter-4-dragged.png"));
    check(P, "drag and drop a note onto a folder", moved, { events: await a.exec("return window.__dnd") });

    // Clipboard: copy from the app, read with wl-paste; wl-copy, paste in the app.
    await pointAt(ex, ey);
    await send("click 1");
    await send("chord control End");
    await send("key Return");
    await send("text copie-wayland-42");
    await send("chord shift Home");
    await send("chord control c");
    await sleep(300);
    const pasted = execFileSync("wl-paste", ["-n"], { env, timeout: 5000 }).toString();
    check(P, "copy in the app, read by wl-paste", pasted === "copie-wayland-42", { got: pasted });
    const wlCopy = spawn("wl-copy", ["texte venu de wl-copy : déjà été, ça, où"], { env, stdio: "ignore" });
    await sleep(500);
    await send("key End");
    await send("key Return");
    await send("chord control v");
    await sleep(500);
    const afterPaste = await noteText(a);
    wlCopy.kill();
    check(P, "wl-copy, then paste in the app", afterPaste.includes("texte venu de wl-copy : déjà été, ça, où"), { tail: afterPaste.slice(-60) });

    // A second window (Ctrl+Shift+N).
    const before = await wd("GET", a.s("/window/handles"));
    await send("chord control shift n");
    const handles = await until("second window", async () => {
      const h = await wd("GET", a.s("/window/handles"));
      return h.length > before.length ? h : null;
    }, 15000).catch(() => null);
    let second = null;
    if (handles) {
      const main = await wd("GET", a.s("/window"));
      const other = handles.find((h) => h !== main);
      await wd("POST", a.s("/window"), { handle: other });
      second = await until("second window's note", () => a.exec("return document.querySelector('.note-view:not([hidden]) .cm-content') ? document.title || 'ok' : null"), 20000).catch(() => null);
      await a.shot(join(out, "mutter-5-second-window.png"));
      await wd("DELETE", a.s("/window")).catch(() => undefined);
      await wd("POST", a.s("/window"), { handle: main });
    }
    check(P, "second window opens on the same vault", !!second, { windows: handles?.length ?? before.length });
    const disk = readFileSync(join(vault, "Accueil.md"), "utf8");
    check(P, "what was typed is on disk", disk.includes("Ecrit sous Wayland : ca marche (100 %), ou ? [[lien]]") && disk.includes("texte venu de wl-copy : déjà été, ça, où"));
  } finally {
    if (a) await a.close();
    driver?.stop();
    input?.stdin.end("quit\n");
    mutter.kill();
    await sleep(1000);
    result.parts[P] ??= {};
    result.parts[P].compositorLog = mutterLog.split("\n").filter((l) => /CRITICAL|ERROR|keycode|keyval|keymap/i.test(l)).slice(0, 10);
  }
}

// ---------- Part 2: weston at 200 % ----------
async function partWeston() {
  const P = "weston 200 %";
  const env = { ...baseEnv, WAYLAND_DISPLAY: "tessella-wl2" };
  const weston = spawn("weston", ["--backend=headless", "--renderer=pixman", "--width=1280", "--height=800", "--scale=2", "--socket=tessella-wl2", "--shell=kiosk", "--idle-time=0"], { env, stdio: "ignore" });
  let driver = null;
  let a = null;
  try {
    await waitSocket("tessella-wl2");
    driver = await startDriver(env);
    a = await openApp(app, [join(vault, "Accueil.md")], { startMs: 60000 });
    await until("note", () => a.exec("return document.querySelector('.note-view:not([hidden]) .cm-content') !== null"), 30000);
    await sleep(1500);
    const page = await a.exec(`
      const over = [...document.querySelectorAll('button, .tab, [role=treeitem], .status-bar *, h1')].filter((e) => e.getClientRects().length && (e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).overflow === 'visible')).map((e) => e.className || e.tagName).slice(0, 10);
      return { dpr: devicePixelRatio, inner: [innerWidth, innerHeight], overflowX: document.documentElement.scrollWidth > innerWidth, overflowY: document.documentElement.scrollHeight > innerHeight, over };`);
    await a.shot(join(out, "weston-200-1-editor.png"));
    check(P, "page at 200 % (devicePixelRatio 2)", page.dpr === 2, page);
    check(P, "nothing wider or taller than the window", !page.overflowX && !page.overflowY, page);
    // The graph draws at the screen's density.
    await a.exec("document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'g', code: 'KeyG', ctrlKey: true, bubbles: true })); return true;");
    await until("graph", () => a.exec("return !!document.querySelector('.graph-view canvas')"), 20000).catch(() => null);
    await sleep(2000);
    const graph = await a.exec("return [...document.querySelectorAll('.graph-view canvas')].filter((c) => c.clientWidth).map((c) => ({ cls: c.className, css: c.clientWidth, px: c.width }))");
    await a.shot(join(out, "weston-200-2-graph.png"));
    check(P, "graph drawn at full density", graph.length > 0 && graph.every((g) => Math.abs(g.px - g.css * 2) <= 2), { graph });
  } finally {
    if (a) await a.close();
    driver?.stop();
    weston.kill();
  }
}

try {
  await partMutter();
} catch (e) {
  fail.push(`mutter: ${e}`);
  result.mutterError = String(e);
}
try {
  await partWeston();
} catch (e) {
  fail.push(`weston: ${e}`);
  result.westonError = String(e);
}
result.ok = fail.length === 0;
result.failed = fail;
writeFileSync(join(out, "result.json"), JSON.stringify(result, null, 2));
console.log(JSON.stringify({ ok: result.ok, failed: fail }, null, 2));
process.exitCode = result.ok ? 0 : 1;
