// System notifications, checked against a real notification daemon:
// GNOME's notification-daemon (the freedesktop server, not a fake) runs in the
// test session with a window manager (mutter, X11). The app syncs a vault with
// a real tessella-sync-server; the server is then stopped, another window takes
// the focus and a sync runs. The failed cycle must reach the daemon as one
// Notify call (seen on the bus with dbus-monitor, answered with an id) and
// show as a popup on screen. With the app focused, nothing may be sent.
//
//   WD_PORT=4450 dbus-run-session -- xvfb-run -a -s "-screen 0 1280x800x24" \
//     node ui/e2e/notify.mjs [path/to/tessella] [out-dir]

import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openApp, sleep, startDriver, until } from "./harness.mjs";

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const app = resolve(process.argv[2] ?? join(repo, "target/release/tessella"));
const out = resolve(process.argv[3] ?? join(repo, "target/audit/notify"));
const serverBin = process.env.SYNC_SERVER ?? join(repo, "target/release/tessella-sync-server");
const daemonBin = "/usr/lib/notification-daemon/notification-daemon";
for (const f of [serverBin, daemonBin]) if (!existsSync(f)) throw new Error(`missing ${f}`);
mkdirSync(out, { recursive: true });

const base = mkdtempSync(join(tmpdir(), "tessella-notify-"));
const vault = join(base, "vault");
mkdirSync(join(vault, ".tessella"), { recursive: true });
for (const d of ["config/tessella", "cache", "data"]) mkdirSync(join(base, d), { recursive: true });
writeFileSync(join(vault, "Accueil.md"), "# Accueil\n\nUne note à synchroniser.\n");
writeFileSync(join(base, "config/tessella/settings.json"), JSON.stringify({ theme: "light", language: "en", recentVaults: [] }));
const env = { ...process.env, XDG_CONFIG_HOME: join(base, "config"), XDG_CACHE_HOME: join(base, "cache"), XDG_DATA_HOME: join(base, "data"), WEBKIT_DISABLE_COMPOSITING_MODE: "1", LANG: "C.UTF-8" };
const run = (cmd, args) => execFileSync(cmd, args, { env, encoding: "utf8", timeout: 15000 }).trim();
const tryRun = (cmd, args) => {
  try {
    return run(cmd, args);
  } catch {
    return "";
  }
};

const result = { app, checks: {} };
const fail = [];
const check = (name, ok, details) => {
  result.checks[name] = { ok, ...details };
  if (!ok) fail.push(name);
};

const children = [];
const start = (cmd, args, opts = {}) => {
  const p = spawn(cmd, args, { env, stdio: "ignore", ...opts });
  children.push(p);
  return p;
};
start("mutter", ["--x11", "--replace", "--sm-disable"]);
await sleep(2000);
start(daemonBin, []);
await until("notification daemon", () => tryRun("gdbus", ["call", "--session", "--dest", "org.freedesktop.Notifications", "--object-path", "/org/freedesktop/Notifications", "--method", "org.freedesktop.Notifications.GetServerInformation"]).length > 0, 15000);
const info = run("gdbus", ["call", "--session", "--dest", "org.freedesktop.Notifications", "--object-path", "/org/freedesktop/Notifications", "--method", "org.freedesktop.Notifications.GetServerInformation"]);
const owner = run("gdbus", ["call", "--session", "--dest", "org.freedesktop.DBus", "--object-path", "/org/freedesktop/DBus", "--method", "org.freedesktop.DBus.GetConnectionUnixProcessID", "org.freedesktop.Notifications"]);
const ownerPid = Number(/uint32 (\d+)/.exec(owner)?.[1]);
const ownerCmd = tryRun("cat", [`/proc/${ownerPid}/cmdline`]).split("\0")[0];
check("real daemon owns the name", ownerCmd === daemonBin, { serverInformation: info, ownerPid, ownerCmd });

// Every Notify call and its reply, as seen on the bus.
let bus = "";
const monitor = start("dbus-monitor", ["--session", "interface='org.freedesktop.Notifications'", "type='method_return'"], { stdio: ["ignore", "pipe", "ignore"] });
monitor.stdout.on("data", (d) => (bus += d));
await sleep(500);
const notifyCalls = () => bus.split(/\n(?=method call|method return|signal|error)/).filter((b) => b.startsWith("method call") && b.includes("member=Notify"));

const port = 20000 + Math.floor(Math.random() * 20000);
const data = join(base, "sync-server");
let server = start(serverBin, ["--data", data, "--listen", `127.0.0.1:${port}`], { env: { ...env, TESSELLA_INVITE: "invite" } });
const health = async () => (await fetch(`http://127.0.0.1:${port}/v1/health`).catch(() => null))?.ok === true;

const driver = await startDriver(env);
let a = null;
try {
  await until("server", health, 15000);
  a = await openApp(app, [join(vault, "Accueil.md")]);
  await until("note open", () => a.exec("return document.querySelector('.note-view:not([hidden]) .cm-content') !== null"), 20000);
  if (!(await a.exec("return document.getElementById('tab-sync') !== null"))) {
    await a.click("#more-left");
    await until("sync in the menu", () => a.exec("return document.querySelector('.menu [data-id=sync]') !== null"));
    await a.click(".menu [data-id=sync]");
  } else await a.click("#tab-sync");
  await until("set-up button", () => a.exec("return [...document.querySelectorAll('.sync-panel button')].some(b => b.textContent === 'Set up sync for this vault')"));
  await a.exec("[...document.querySelectorAll('.sync-panel button')].find(b => b.textContent === 'Set up sync for this vault').click(); return true;");
  await until("form", () => a.exec("return document.querySelector('.sync-form') !== null"));
  await a.exec("const f = document.querySelector('.sync-form'); const i = f.querySelectorAll('input'); i[2].value = arguments[0]; i[3].value = 'invite'; f.querySelector('input[type=checkbox]').checked = false; return true;", `http://127.0.0.1:${port}`);
  await a.click(".sync-form .primary");
  await until("first sync", () => a.exec("return document.querySelector('.sync-panel .sync-state')?.textContent.startsWith('Synced')"), 60000);
  check("first sync sends nothing", notifyCalls().length === 0, { calls: notifyCalls().length });

  server.kill();
  await until("server down", async () => !(await health()));
  const syncNow = () => a.exec("window.__TAURI_INTERNALS__.invoke('sync_now').catch(() => null); return true;");
  const lastState = () => a.exec("return document.querySelector('.sync-panel .sync-state')?.textContent ?? ''");

  // a. App focused: a failed cycle shows in the app, not as a notification.
  const appWin = tryRun("xdotool", ["search", "--onlyvisible", "--name", "Tessella"]).split("\n").filter(Boolean).find((w) => !tryRun("xprop", ["-id", w, "WM_CLASS"]).includes("mutter-x11-frames"));
  if (appWin) tryRun("xdotool", ["windowactivate", "--sync", appWin]);
  await sleep(800);
  const focusedBefore = await a.exec("return document.hasFocus()");
  await syncNow();
  await until("failed cycle (focused)", async () => !(await lastState()).startsWith("Synced"), 60000).catch(() => undefined);
  await sleep(2000);
  check("focused: no notification", focusedBefore === true && notifyCalls().length === 0, { hasFocus: focusedBefore, state: await lastState(), calls: notifyCalls().length });

  // b. Another window has the focus: one Notify call reaches the daemon.
  start("xmessage", ["-geometry", "+60+60", "Une autre application a le focus."]);
  await sleep(1500);
  const other = tryRun("xdotool", ["search", "--onlyvisible", "--class", "Xmessage"]).split("\n").filter(Boolean)[0];
  if (other) tryRun("xdotool", ["windowactivate", "--sync", other]);
  await sleep(1000);
  const focusedAfter = await a.exec("return document.hasFocus()");
  await syncNow();
  await until("Notify on the bus", () => notifyCalls().length > 0, 60000).catch(() => undefined);
  await sleep(1500);
  const call = notifyCalls()[0] ?? "";
  const serial = /serial=(\d+)/.exec(call)?.[1];
  const caller = /sender=(\S+)/.exec(call)?.[1];
  await until("reply from the daemon", () => bus.split(/\n(?=method call|method return|signal|error)/).some((b) => b.startsWith("method return") && b.includes(`destination=${caller} `) && b.includes(`reply_serial=${serial}`) && /uint32 \d+/.test(b)), 10000).catch(() => undefined);
  const reply = serial ? bus.split(/\n(?=method call|method return|signal|error)/).find((b) => b.startsWith("method return") && b.includes(`destination=${caller} `) && b.includes(`reply_serial=${serial}`)) : undefined;
  const id = reply ? Number(/uint32 (\d+)/.exec(reply)?.[1]) : null;
  const strings = [...call.matchAll(/string "([^"]*)"/g)].map((m) => m[1]);
  const popup = tryRun("xdotool", ["search", "--onlyvisible", "--class", "notification-daemon"]).split("\n").filter(Boolean);
  run("import", ["-window", "root", join(out, "notification.png")]);
  check("unfocused: one notification, answered by the daemon", focusedAfter === false && notifyCalls().length === 1 && !!id && strings[0] === "Tessella" && strings.includes("Tessella could not sync this vault"), {
    hasFocus: focusedAfter,
    calls: notifyCalls().length,
    appName: strings[0],
    strings,
    replyId: id,
    popupWindows: popup.length,
  });
  check("popup on screen", popup.length > 0, { popupWindows: popup.length });

  writeFileSync(join(out, "bus.log"), bus);
} catch (e) {
  fail.push(`error: ${e.message}`);
  result.error = String(e.stack ?? e);
  if (a) await a.shot(join(out, "error.png")).catch(() => undefined);
} finally {
  if (a) await a.close().catch(() => undefined);
  driver.stop();
  for (const c of children) c.kill();
  writeFileSync(join(out, "result.json"), JSON.stringify(result, null, 2));
  console.log(JSON.stringify(result, null, 2));
  console.log(fail.length ? `FAIL: ${fail.join(", ")}` : "PASS");
  process.exit(fail.length ? 1 : 0);
}
