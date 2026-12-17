// Closes the app the way a user does (the window's close button) and starts
// it again at once, N times; the second start must show its own note. With a
// big vault the first app takes a moment to end (it saves its index), so the
// second one starts while the first is still running.
//
//   dbus-run-session -- xvfb-run -a -s "-screen 0 1280x800x24" \
//     node ui/e2e/reopen.mjs <app> <big vault folder> [N]
//
// No test driver: the app runs as a user runs it. Ready means the app reports
// its note editable (TESSELLA_BENCH=1) and its window is on screen.

import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { holdDisplay, sleep } from "./harness.mjs";
holdDisplay();

const [app, big, nArg] = process.argv.slice(2);
const n = Number(nArg ?? 10);
const base = mkdtempSync(join(tmpdir(), "tessella-reopen-"));
const env = { ...process.env, XDG_CONFIG_HOME: join(base, "config"), XDG_CACHE_HOME: join(base, "cache"), XDG_DATA_HOME: join(base, "data"), WEBKIT_DISABLE_COMPOSITING_MODE: "1", LANG: "C.UTF-8", TESSELLA_BENCH: "1" };
for (const d of ["config", "cache", "data", "vault"]) mkdirSync(join(base, d), { recursive: true });
const note = join(base, "vault", "Départ.md");
writeFileSync(note, "# Départ\n\nUne note.\n");
const bigNote = join(big, String(readdirSync(big, { recursive: true }).find((f) => String(f).endsWith(".md"))));
const wmclose = join(dirname(fileURLToPath(import.meta.url)), "wmclose.py");

const windows = (pid) => {
  try {
    return execFileSync("xdotool", ["search", "--onlyvisible", "--pid", String(pid)], { encoding: "utf8" }).trim().split("\n").filter(Boolean);
  } catch {
    return [];
  }
};
/** Starts the app on `file`; resolves when its note is editable and its window shows, or rejects. */
function start(file, ms) {
  const child = spawn(app, [file], { env, stdio: ["ignore", "pipe", "pipe"] });
  let out = "";
  let err = "";
  child.stdout.on("data", (d) => (out += d));
  child.stderr.on("data", (d) => (err += d));
  const ready = (async () => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (child.exitCode !== null) throw new Error(`exited with ${child.exitCode} before showing its note${/panicked[^\n]*\n[^\n]*/.exec(err)?.[0] ? `: ${/panicked[^\n]*\n[^\n]*/.exec(err)[0]}` : ""}`);
      if (out.includes("tessella-bench editable") && windows(child.pid).length) return;
      await sleep(50);
    }
    throw new Error(`no editable note within ${ms} ms`);
  })();
  return { child, ready };
}
const exited = (child) => (child.exitCode !== null || child.signalCode !== null ? Promise.resolve() : new Promise((r) => child.once("exit", r)));

const failures = [];
const overlaps = [];
for (let i = 1; i <= n; i++) {
  const first = start(bigNote, 180000);
  let second = null;
  try {
    await first.ready;
    // Let it settle (index saved once), as after a little use.
    await sleep(4000);
    for (const w of windows(first.child.pid)) execFileSync("python3", [wmclose, w]);
    // At once: no pause between closing and starting again.
    const t0 = Date.now();
    second = start(note, 30000);
    const stillRunning = first.child.exitCode === null;
    await second.ready;
    overlaps.push(stillRunning);
    console.log(`reopen ${i}: ok ${Date.now() - t0} ms (first app ${stillRunning ? "still closing" : "already gone"})`);
  } catch (e) {
    const detail = e instanceof Error ? e.message : String(e);
    failures.push({ i, detail });
    console.log(`reopen ${i}: FAILED ${detail}`);
  } finally {
    for (const p of [first, second]) if (p && p.child.exitCode === null) p.child.kill("SIGKILL");
    await exited(first.child);
    if (second) await exited(second.child);
  }
}
console.log(JSON.stringify({ app, big, reopens: n, failed: failures.length, secondStartedWhileFirstClosing: overlaps.filter(Boolean).length, failures }));
process.exit(failures.length ? 1 : 0);
