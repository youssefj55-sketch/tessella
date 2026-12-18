// Shared WebDriver helpers for the scripts that drive the real application
// (tauri-driver + WebKitWebDriver): start the driver, open a session on the
// binary, send keys, wait for conditions and take screenshots.

import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";

// WD_PORT picks another port, so that two scripts (each with its own display
// and session bus) can run at once; the native driver gets the next port.
const PORT = Number(process.env.WD_PORT || 4444);
export const W = `http://127.0.0.1:${PORT}`;
const ELEMENT = "element-6066-11e4-a52e-4f735466cecc";
export const KEY = {
  CTRL: "",
  ALT: "",
  SHIFT: "",
  ENTER: "",
  ESCAPE: "",
  TAB: "",
  LEFT: "",
  UP: "",
  RIGHT: "",
  DOWN: "",
  BACKSPACE: "",
  F2: "",
};
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function wd(method, path, body, timeoutMs) {
  const signal = timeoutMs ? AbortSignal.timeout(timeoutMs) : undefined;
  const r = await fetch(`${W}${path}`, { method, headers: { "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined, signal });
  const j = await r.json();
  if (!r.ok) throw new Error(`${method} ${path}: ${JSON.stringify(j.value)}`);
  return j.value;
}

export async function until(what, fn, ms = 8000) {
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

/** Starts tauri-driver with `env`; call stop() when done. */
let keeper = null;
/**
 * Keeps one connection to the X server open while the script runs. Xvfb resets
 * itself when its last client leaves (xvfb-run starts it without -noreset), and
 * refuses a client that connects during that reset: GTK then stops with
 * "Failed to initialize GTK" (ui/e2e/xreset-probe.sh shows it). When a script
 * ends one start of the app and begins the next, the app is often the only
 * client, so the next start could fall into that window. A real desktop always
 * has other clients (its shell), so this makes the test display behave like one.
 * It retries nothing and waits for nothing.
 */
export function holdDisplay() {
  if (keeper || !process.env.DISPLAY) return;
  keeper = spawn("xdotool", ["search", "--sync", "--name", `tessella-display-keeper-${process.pid}`], { stdio: "ignore" });
  keeper.unref();
  process.on("exit", () => keeper?.kill());
}

export async function startDriver(env) {
  holdDisplay();
  // Another script's driver on the port would silently serve this one, with
  // that script's display and session bus: refuse to share it.
  const taken = await fetch(`${W}/status`).then(() => true, () => false);
  if (taken) throw new Error(`${W} is already in use by another WebDriver: run one script at a time`);
  const driver = spawn("tauri-driver", ["--port", String(PORT), "--native-port", String(PORT + 1), "--native-driver", "/usr/bin/WebKitWebDriver"], { env, stdio: ["ignore", "inherit", "inherit"] });
  await until("tauri-driver", async () => (await fetch(`${W}/status`)).ok, 15000);
  return { stop: () => driver.kill() };
}

/** A WebDriver session on the application, with the helpers bound to it. */
export async function openApp(app, args, { width = 1280, height = 800, startMs } = {}) {
  const session = await wd("POST", "/session", { capabilities: { alwaysMatch: { "tauri:options": { application: app, args } } } }, startMs);
  const sid = session.sessionId;
  const s = (p) => `/session/${sid}${p}`;
  const exec = (script, ...a) => wd("POST", s("/execute/sync"), { script, args: a });
  const execAsync = (script, ...a) => wd("POST", s("/execute/async"), { script, args: a });
  const find = async (css) => {
    const v = await wd("POST", s("/element"), { using: "css selector", value: css });
    const id = v?.[ELEMENT] ?? v?.ELEMENT ?? Object.values(v ?? {})[0];
    if (typeof id !== "string") throw new Error(`no element for ${css}: ${JSON.stringify(v)}`);
    return id;
  };
  const click = async (css) => {
    for (let i = 0; ; i++) {
      try {
        return await wd("POST", s(`/element/${await find(css)}/click`), {});
      } catch (e) {
        if (i >= 5 || !/stale element/.test(String(e))) throw e;
        await sleep(100);
      }
    }
  };
  /** Types text; "^x" presses Ctrl+x. */
  const keys = async (...seq) => {
    const actions = [];
    for (const k of seq) {
      if (k.length > 1 && k.startsWith("^")) {
        const key = k.slice(1);
        actions.push({ type: "keyDown", value: KEY.CTRL }, { type: "keyDown", value: key }, { type: "keyUp", value: key }, { type: "keyUp", value: KEY.CTRL });
      } else for (const ch of k) actions.push({ type: "keyDown", value: ch }, { type: "keyUp", value: ch });
    }
    await wd("POST", s("/actions"), { actions: [{ type: "key", id: "kb", actions }] });
    await wd("DELETE", s("/actions"));
  };
  /** Presses `key` while holding the modifier keys. */
  const chord = async (mods, key) => {
    const actions = [...mods.map((m) => ({ type: "keyDown", value: m })), { type: "keyDown", value: key }, { type: "keyUp", value: key }, ...[...mods].reverse().map((m) => ({ type: "keyUp", value: m }))];
    await wd("POST", s("/actions"), { actions: [{ type: "key", id: "kb", actions }] });
    await wd("DELETE", s("/actions"));
  };
  const shot = async (file) => {
    const png = await wd("GET", s("/screenshot"));
    writeFileSync(file, Buffer.from(png, "base64"));
  };
  const resize = (w, h) => wd("POST", s("/window/rect"), { width: w, height: h }).catch(() => undefined);
  await resize(width, height);
  return { sid, s, exec, execAsync, find, click, keys, chord, shot, resize, close: () => wd("DELETE", `/session/${sid}`).catch(() => undefined) };
}
