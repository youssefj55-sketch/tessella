// "Open another vault" through the real folder dialog, as on a desktop: a
// window manager (mutter, in X11 mode) and GVfs run in the test session, the
// command opens GTK's own file chooser, and the folder is chosen in it with the
// keyboard (xdotool sends real X key events to the dialog window).
//
//   dbus-run-session -- xvfb-run -a -s "-screen 0 1280x800x24" \
//     node ui/e2e/opendialog.mjs [path/to/tessella] [out-dir]
//
// Proof written to <out-dir>: result.json, and pictures of the whole screen
// with the dialog open and after the choice.

import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { KEY, openApp, sleep, startDriver, until } from "./harness.mjs";

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const app = resolve(process.argv[2] ?? "/usr/bin/tessella");
const out = resolve(process.argv[3] ?? join(repo, "target/audit/opendialog"));
mkdirSync(out, { recursive: true });
if (!process.env.DISPLAY) throw new Error("needs an X display (xvfb-run)");

const base = mkdtempSync(join(tmpdir(), "tessella-opendialog-"));
const vA = join(base, "Premier coffre");
const vB = join(base, "Second coffre");
for (const [v, n] of [[vA, "Accueil"], [vB, "Bienvenue"]]) {
  mkdirSync(join(v, ".tessella"), { recursive: true });
  writeFileSync(join(v, `${n}.md`), `# ${n}\n\nUne note du coffre ${v.slice(base.length + 1)}.\n`);
}
for (const d of ["config", "cache", "data"]) mkdirSync(join(base, d), { recursive: true });
const env = { ...process.env, XDG_CONFIG_HOME: join(base, "config"), XDG_CACHE_HOME: join(base, "cache"), XDG_DATA_HOME: join(base, "data"), WEBKIT_DISABLE_COMPOSITING_MODE: "1", LANG: "C.UTF-8" };

const run = (cmd, args) => execFileSync(cmd, args, { encoding: "utf8", env }).trim();
const tryRun = (cmd, args) => {
  try {
    return run(cmd, args);
  } catch {
    return "";
  }
};
const shotScreen = (name) => execFileSync("import", ["-window", "root", join(out, name)]);

// The window manager, and GVfs (its daemon is started the way GIO starts it, over D-Bus).
const wm = spawn("mutter", ["--x11", "--replace", "--sm-disable"], { env, stdio: "ignore" });
await until("window manager", () => tryRun("xprop", ["-root", "_NET_SUPPORTING_WM_CHECK"]).includes("window id"), 20000);
const wmName = tryRun("bash", ["-c", "xprop -id $(xprop -root _NET_SUPPORTING_WM_CHECK | awk '{print $5}') _NET_WM_NAME"]);
// This session's own GVfs daemon answers on this session's bus.
const ping = () => run("gdbus", ["call", "--session", "--dest", "org.gtk.vfs.Daemon", "--object-path", "/org/gtk/vfs/Daemon", "--method", "org.freedesktop.DBus.Peer.Ping"]);
await until("GVfs", () => ping() === "()", 15000);
const gvfs = { daemonOnThisSessionBus: ping() === "()", owner: tryRun("gdbus", ["call", "--session", "--dest", "org.freedesktop.DBus", "--object-path", "/org/freedesktop/DBus", "--method", "org.freedesktop.DBus.GetConnectionUnixProcessID", "org.gtk.vfs.Daemon"]), volumes: tryRun("gio", ["mount", "-l"]) || "(none)" };

const result = { app, wm: wmName, gvfs };
const driver = await startDriver(env);
let a = null;
try {
  a = await openApp(app, [join(vA, "Accueil.md")]);
  await until("vault A", () => a.exec("return document.querySelector('.tab[aria-selected=true] .tab-title')?.textContent === 'Accueil'"), 20000);
  // The command, from the palette, as a user runs it.
  await a.keys("^k");
  await until("palette", () => a.exec("return document.querySelector('.modal.palette input') !== null"));
  await a.keys("Open another vault");
  await until("command listed", () => a.exec("return document.querySelector('.modal.palette [role=option][aria-selected=true] .bar-label')?.textContent === 'Open another vault'"));
  await a.keys(KEY.ENTER);
  // GTK's dialog, a window of its own, managed by mutter.
  // The dialog's own window (mutter draws its frame as another window of the same name).
  const dialogWindow = () => tryRun("xdotool", ["search", "--onlyvisible", "--name", "Open a folder as a vault"]).split("\n").filter(Boolean).find((w) => !tryRun("xprop", ["-id", w, "WM_CLASS"]).includes("mutter-x11-frames")) ?? "";
  let win = "";
  await until("folder dialog", () => (win = dialogWindow()) !== "", 20000);
  result.dialog = { window: win, title: tryRun("xdotool", ["getwindowname", win]), class: tryRun("xprop", ["-id", win, "WM_CLASS"]), type: tryRun("xprop", ["-id", win, "_NET_WM_WINDOW_TYPE"]), transientFor: tryRun("xprop", ["-id", win, "WM_TRANSIENT_FOR"]) };
  await sleep(1500);
  shotScreen("1-dialog-open.png");
  // The folder typed in the dialog's location field, then chosen.
  run("xdotool", ["windowactivate", "--sync", win]);
  await until("dialog focused", () => tryRun("xdotool", ["getwindowfocus"]) === win || tryRun("xdotool", ["getactivewindow"]) === win, 5000);
  run("xdotool", ["key", "--clearmodifiers", "ctrl+l"]);
  await sleep(500);
  run("xdotool", ["type", "--delay", "20", vB]);
  await sleep(1200);
  // GTK completes the path inline with its only sub-folder (".tessella/") and
  // selects the added part: Delete takes that suggestion back out.
  run("xdotool", ["key", "Delete"]);
  await sleep(500);
  shotScreen("2-folder-typed.png");
  run("xdotool", ["key", "Return"]);
  await sleep(1000);
  // If Enter only moved the dialog into the folder, its Open button chooses it.
  if (dialogWindow()) {
    shotScreen("2b-folder-entered.png");
    const info = run("xwininfo", ["-id", win]);
    const num = (label) => Number(new RegExp(`${label}:\\s+(-?\\d+)`).exec(info)?.[1]);
    // The Open button sits in the dialog's bottom-right corner.
    result.openButtonClick = { x: num("Absolute upper-left X") + num("Width") - 50, y: num("Absolute upper-left Y") + num("Height") - 24 };
    run("xdotool", ["mousemove", "--sync", String(result.openButtonClick.x), String(result.openButtonClick.y), "click", "1"]);
  }
  await until("dialog closed", () => dialogWindow() === "", 10000);
  await until("vault B open", () => a.exec("return [...document.querySelectorAll('.tree [role=treeitem], .explorer [role=treeitem]')].some((x) => x.textContent.includes('Bienvenue'))"), 20000);
  await sleep(800);
  shotScreen("3-vault-opened.png");
  result.after = await a.exec("return { title: document.title, files: [...document.querySelectorAll('.explorer [role=treeitem]')].map((x) => x.textContent.trim()).slice(0, 10) }");
  const settings = JSON.parse(run("cat", [join(base, "config/tessella/settings.json")]));
  result.recentVaults = settings.recentVaults?.map((r) => r.path ?? r) ?? [];
  if (!result.recentVaults.some((p) => p === vB)) throw new Error(`the chosen vault is not the open one: ${JSON.stringify(result.recentVaults)}`);
  result.ok = true;
} catch (e) {
  result.ok = false;
  result.error = String(e);
  tryRun("import", ["-window", "root", join(out, "failure.png")]);
} finally {
  if (a) await a.close();
  driver.stop();
  wm.kill();
  writeFileSync(join(out, "result.json"), JSON.stringify(result, null, 2));
  console.log(JSON.stringify(result, null, 2));
  process.exitCode = result.ok ? 0 : 1;
}
