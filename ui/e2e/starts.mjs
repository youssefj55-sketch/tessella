// Starts the application N times in a row, cold, and reports every start
// that does not show its window with the note within the time limit.
//
//   dbus-run-session -- xvfb-run -a -s "-screen 0 1280x800x24" \
//     node ui/e2e/starts.mjs <app> [N] [--driver] [--kill]
//
// Without --driver each start is the binary run as a user would (no test
// tool in between): ready means the app reports its note editable
// (TESSELLA_BENCH=1 makes it print that line, as for the benchmarks) and its
// window is on screen. Each start is cold: the system's file caches are
// dropped first (needs root). With --driver each start goes through tauri-driver and
// WebKitWebDriver, as the journeys do. --kill ends each run with SIGKILL
// instead of closing the window.

import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { holdDisplay, openApp, sleep, startDriver, until } from "./harness.mjs";
holdDisplay();

const [app, nArg] = process.argv.slice(2).filter((a) => !a.startsWith("--"));
const n = Number(nArg ?? 50);
const viaDriver = process.argv.includes("--driver");
const kill = process.argv.includes("--kill");
const base = mkdtempSync(join(tmpdir(), "tessella-starts-"));
// --compositing keeps WebKit's GPU compositing on, as the captures do;
// --lang=xx_XX.UTF-8 sets the locale (the captures use fr_FR.UTF-8).
const compositing = process.argv.includes("--compositing");
const lang = process.argv.find((a) => a.startsWith("--lang="))?.slice(7) ?? "C.UTF-8";
const env = { ...process.env, XDG_CONFIG_HOME: join(base, "config"), XDG_CACHE_HOME: join(base, "cache"), XDG_DATA_HOME: join(base, "data"), ...(compositing ? {} : { WEBKIT_DISABLE_COMPOSITING_MODE: "1" }), LANG: lang, TESSELLA_BENCH: "1" };
for (const d of ["config", "cache", "data", "vault"]) mkdirSync(join(base, d), { recursive: true });
const note = join(base, "vault", "Départ.md");
writeFileSync(note, "# Départ\n\nUne note.\n");

const windows = (pid) => {
  try {
    return execFileSync("xdotool", ["search", "--onlyvisible", "--pid", String(pid)], { encoding: "utf8" }).trim().split("\n").filter(Boolean);
  } catch {
    return [];
  }
};
const results = [];
const driver = viaDriver ? await startDriver(env) : null;
for (let i = 1; i <= n; i++) {
  const t0 = Date.now();
  let ok = false;
  let detail = "";
  if (viaDriver) {
    let a = null;
    try {
      a = await openApp(app, [note], { startMs: 30000 });
      await until("note shown", () => a.exec("return document.querySelector('.tab[aria-selected=true] .tab-title')?.textContent === 'Départ'"), 30000);
      ok = true;
      if (kill) {
        const pids = execFileSync("pgrep", ["-f", `${app} ${join(base, "vault")}`], { encoding: "utf8" }).trim().split("\n").filter(Boolean);
        if (!pids.length) throw new Error("no app process to kill");
        for (const pid of pids) process.kill(Number(pid), "SIGKILL");
      }
    } catch (e) {
      ok = false;
      detail = e instanceof Error ? e.message : String(e);
    } finally {
      // The session ends in every case, so one failure never blocks the next start.
      if (a) await a.close().catch(() => {});
    }
  } else {
    execFileSync("sh", ["-c", "sync; echo 3 > /proc/sys/vm/drop_caches"]);
    const child = spawn(app, [note], { env, stdio: ["ignore", "pipe", "pipe"] });
    let err = "";
    let out = "";
    child.stderr.on("data", (d) => (err += d));
    child.stdout.on("data", (d) => (out += d));
    let exited = false;
    child.on("exit", () => (exited = true));
    while (Date.now() - t0 < 30000 && !exited) {
      if (/tessella-bench editable/.test(out) && windows(child.pid).length) {
        ok = true;
        break;
      }
      await sleep(20);
    }
    if (!ok) detail = exited ? `exited: ${err.split("\n").filter((l) => /panic|error|fail/i.test(l)).slice(0, 3).join(" | ")}` : "no window after 30 s";
    child.kill(kill ? "SIGKILL" : "SIGTERM");
    await new Promise((r) => (exited ? r() : child.on("exit", r)));
  }
  const ms = Date.now() - t0;
  results.push({ i, ok, ms, detail });
  console.log(`start ${i}: ${ok ? "ok" : "FAILED"} ${ms} ms ${detail}`);
  await sleep(200);
}
driver?.stop();
const failed = results.filter((r) => !r.ok);
const times = results.filter((r) => r.ok).map((r) => r.ms).sort((x, y) => x - y);
const pick = (q) => times[Math.min(times.length - 1, Math.floor(q * times.length))];
console.log(JSON.stringify({ app, starts: n, viaDriver, kill, failed: failed.length, medianMs: pick(0.5), p95Ms: pick(0.95), maxMs: times.at(-1), failures: failed }));
process.exitCode = failed.length ? 1 : 0;
