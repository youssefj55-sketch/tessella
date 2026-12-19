// Where the start-up time goes: the app is launched on a note of a vault, with
// TESSELLA_BENCH=1, and reports each phase on its standard output
// ("tessella-bench <phase> <ms since the epoch>"):
//
//   main     the process runs (program loading, dynamic linking)
//   setup    Tauri, GTK and the window are ready
//   page     WebKit starts loading the page (web process started)
//   script   the interface's script starts running (HTML, CSS and JS loaded)
//   vault-ask    the page asks for the vault
//   vault-index  its index is read from the cache and checked against the disk
//   vault-scope  its folder is allowed for pictures
//   vault-watch  the watch on its files is set
//   vault-open   the page has the answer
//   layout   the interface is built
//   listing  the file list is in
//   notes    the note's editor is made
//   editable two frames later: the note is on screen and can be typed in
//
// Cold runs empty the page cache first (needs root, as app.mjs). A reference
// binary given with --ref (an older build, which may report only "editable")
// is launched in alternation, so that the machine's load weighs on both.
//
//   dbus-run-session -- xvfb-run -a -s "-screen 0 1280x800x24" \
//     node scripts/bench/startup.mjs --app /usr/bin/tessella --vault /tmp/vault-10000 \
//       [--ref /tmp/tessella-0.1.2] [--runs 10] [--warm] > out.json

import { execFileSync, spawn } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { cpus, tmpdir, totalmem } from "node:os";
import { basename, join, resolve } from "node:path";

const arg = (name, def) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : def;
};
const app = resolve(arg("app", "/usr/bin/tessella"));
const ref = arg("ref") ? resolve(arg("ref")) : null;
const vaultSrc = resolve(arg("vault", "/tmp/vault-10000"));
const runs = Number(arg("runs", "10"));
const warm = process.argv.includes("--warm");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const PHASES = ["main", "setup", "page", "script", "vault-ask", "vault-index", "vault-scope", "vault-watch", "vault-open", "layout", "listing", "notes", "editable"];
// The app keeps its index in the vault: it works on a copy.
const base = mkdtempSync(join(tmpdir(), "tessella-startup-"));
const vault = join(base, basename(vaultSrc));
cpSync(vaultSrc, vault, { recursive: true });
const notes = [];
(function walk(dir) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name.startsWith(".")) continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) walk(p);
    else if (e.name.endsWith(".md")) notes.push(p);
  }
})(vault);
notes.sort();
const first = notes[0];
if (!first) throw new Error("no note in the vault");
mkdirSync(join(base, "config", "tessella"), { recursive: true });
writeFileSync(join(base, "config", "tessella", "settings.json"), JSON.stringify({ recentVaults: [{ path: vault, openedAt: Date.now() }] }));
const env = { ...process.env, XDG_CONFIG_HOME: join(base, "config"), XDG_CACHE_HOME: join(base, "cache"), XDG_DATA_HOME: join(base, "data"), LANG: "C.UTF-8", TESSELLA_BENCH: "1" };

const cold = !warm && process.getuid?.() === 0;
const drop = () => execFileSync("sh", ["-c", "sync; echo 3 > /proc/sys/vm/drop_caches"]);

/** One launch: the time of each phase, in ms from the launch. */
function launch(bin, keepMs = 0) {
  return new Promise((done, fail) => {
    const t0 = Date.now();
    const child = spawn(bin, [first], { env, stdio: ["ignore", "pipe", "ignore"] });
    let out = "";
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      fail(new Error(`${bin}: no editable note after 120 s`));
    }, 120_000);
    child.stdout.on("data", async (b) => {
      out += b;
      if (!/tessella-bench editable \d+/.test(out) || timer.done) return;
      timer.done = true;
      clearTimeout(timer);
      const at = {};
      for (const m of out.matchAll(/tessella-bench ([a-z-]+) (\d+)/g)) at[m[1]] ??= Number(m[2]) - t0;
      // The first opening stays a while: the app writes its index cache a few seconds after.
      if (keepMs) await sleep(keepMs);
      child.kill("SIGTERM");
      await new Promise((r) => (child.exitCode !== null ? r() : child.once("exit", r)));
      done(at);
    });
    child.once("error", fail);
  });
}

const median = (xs) => {
  const s = xs.filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
  return s.length ? s[Math.floor(s.length / 2)] : null;
};

// The index is built once, as on a first opening; the runs measure later starts.
await launch(app, 8000);
if (ref) await launch(ref, 8000);
const mine = [];
const theirs = [];
for (let i = 0; i < runs; i++) {
  for (const [bin, list] of ref ? [[app, mine], [ref, theirs]] : [[app, mine]]) {
    if (cold) drop();
    await sleep(500);
    list.push(await launch(bin));
  }
}

// Each phase's own length: from the previous phase reported to this one.
const lengths = (runsList) => {
  const out = {};
  for (let k = 0; k < PHASES.length; k++) {
    const name = PHASES[k];
    const prev = k ? PHASES[k - 1] : null;
    out[prev ? `${prev} → ${name}` : `launch → ${name}`] = median(runsList.map((r) => (prev ? r[name] - r[prev] : r[name])));
  }
  return out;
};
const result = {
  date: new Date().toISOString(),
  machine: { cpu: cpus()[0]?.model, cores: cpus().length, ramGiB: Math.round(totalmem() / 2 ** 30) },
  app,
  vault: vaultSrc,
  note: first.slice(vault.length + 1),
  cold,
  runs,
  editableMs: { median: median(mine.map((r) => r.editable)), raw: mine.map((r) => r.editable) },
  phasesMedianMs: lengths(mine),
  raw: mine,
  reference: ref ? { app: ref, editableMs: { median: median(theirs.map((r) => r.editable)), raw: theirs.map((r) => r.editable) } } : null,
};
process.stdout.write(JSON.stringify(result, null, 2) + "\n");
await sleep(1000);
try {
  rmSync(base, { recursive: true, force: true, maxRetries: 5 });
} catch {
  /* a closing app may still write its cache there */
}
