/* global clearTimeout */
// Endurance test of note integrity: hours of random work on two devices, with
// the app killed (SIGKILL) at random moments, then a check that no byte that
// reached a disk was lost or overwritten.
//
//   Device A: the application itself, driven through WebDriver: typing in
//     notes, renames and moves from its own commands, and its own sync loop.
//     Other programs also write to A's files while it runs (external edits,
//     external renames and moves).
//   Device B: the same binary's sync engine (`tessella sync now`), run every
//     so often and sometimes killed in the middle of a cycle, while other
//     programs edit, rename and move B's files.
//
// Every edit adds one line that carries a unique token: `ENDURE-<n> …`. The
// journal (one JSON line per operation) keeps each token's line and its
// SHA-256. At the end both devices sync until they hold the same files, and
// every journal line must be found, byte for byte, on both devices. The one
// allowed loss is typing done less than 1 s before the app was killed (the
// app saves at least once a second): such lines are counted apart, with how
// long before the kill their last key went.
//
//   timeout 30000 dbus-run-session -- xvfb-run -a -s "-screen 0 1280x800x24" \
//     node ui/e2e/endurance.mjs [path/to/tessella] [out-dir]
//
// DURATION_MIN (default 480) sets the length (touch OUT/STOP to end sooner); WD_PORT another WebDriver port;
// SYNC_SERVER the tessella-sync-server binary; SEED the random seed.

import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { KEY, openApp, sleep, startDriver, until } from "./harness.mjs";

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const app = resolve(process.argv[2] ?? join(repo, "target/release/tessella"));
const out = resolve(process.argv[3] ?? join(repo, "target/audit/endurance"));
mkdirSync(out, { recursive: true });
const durationMs = Number(process.env.DURATION_MIN ?? 480) * 60_000;
const serverBin = process.env.SYNC_SERVER ?? join(repo, "target/release/tessella-sync-server");
if (!existsSync(serverBin)) throw new Error(`no sync server at ${serverBin}`);

// A small seeded generator, so that a failing run can be replayed.
let seed = Number(process.env.SEED ?? Date.now() % 1_000_000_007);
const seed0 = seed;
function rand() {
  seed = (seed * 48271) % 2147483647;
  return seed / 2147483647;
}
const pick = (xs) => xs[Math.floor(rand() * xs.length)];
const between = (lo, hi) => lo + Math.floor(rand() * (hi - lo));

const base = mkdtempSync(join(tmpdir(), "tessella-endurance-"));
const journalFile = join(out, "journal.jsonl");
writeFileSync(journalFile, "");
const t0 = Date.now();
const journal = (e) => appendFileSync(journalFile, `${JSON.stringify({ t: Date.now() - t0, ...e })}\n`);
const log = (...x) => console.log(`[${((Date.now() - t0) / 60000).toFixed(1)} min]`, ...x);
const sha = (s) => createHash("sha256").update(s).digest("hex");

const envFor = (name, extra = {}) => {
  const e = {
    ...process.env,
    XDG_CONFIG_HOME: join(base, name, "config"),
    XDG_CACHE_HOME: join(base, name, "cache"),
    XDG_DATA_HOME: join(base, name, "data"),
    WEBKIT_DISABLE_COMPOSITING_MODE: "1",
    LANG: "C.UTF-8",
    ...extra,
  };
  for (const d of ["config", "cache", "data"]) mkdirSync(join(base, name, d), { recursive: true });
  return e;
};
const envA = envFor("a");

// ── The vault ─────────────────────────────────────────────────────────────
const vA = join(base, "vault-a");
const vB = join(base, "vault-b");
const folders = ["", "Projets", "Journal", "Lectures", "Archives/2026"];
const words = "le la un une note idée projet carnet lecture été ß 漢字 plan liste matin soir semaine travail jardin voyage café livre".split(" ");
const phrase = (n) => Array.from({ length: n }, () => pick(words)).join(" ");
for (const f of folders) mkdirSync(join(vA, f), { recursive: true });
// The app is started on a note deep in the vault (as from the file manager):
// the vault's own folder marks where the vault begins, as it does once the
// app has opened the vault once.
mkdirSync(join(vA, ".tessella"));
for (let i = 0; i < 40; i++) {
  const f = folders[i % folders.length];
  const lines = [`# Note ${i}`, "", ...Array.from({ length: between(3, 30) }, () => phrase(between(3, 12))), ""];
  if (i > 0) lines.splice(2, 0, `Voir [[Note ${i - 1}]].`, "");
  writeFileSync(join(vA, f, `Note ${i}.md`), lines.join("\n"));
}

/** Path → content of every note (`.md`) under `dir`, hidden folders left out. */
function notes(dir) {
  const res = {};
  (function walk(d) {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      if (e.name.startsWith(".")) continue;
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith(".md") && statSync(p).isFile()) res[relative(dir, p)] = readFileSync(p);
    }
  })(dir);
  return res;
}
function allFiles(dir) {
  const res = [];
  (function walk(d) {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      if (e.name.startsWith(".") && d === dir) continue;
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p);
      else res.push(relative(dir, p));
    }
  })(dir);
  return res;
}

// ── Tokens ────────────────────────────────────────────────────────────────
let nextToken = 0;
const tokens = new Map(); // token → {line, sha, src, ...}
function newLine(src) {
  const token = `ENDURE-${String(nextToken++).padStart(6, "0")}`;
  const line = `${token} ${src} ${phrase(between(3, 9))}`;
  tokens.set(token, { line, sha: sha(line), src });
  return { token, line };
}

/** Another program inserts a line at a line boundary of a random note of `dir`. */
function externalEdit(dir, device, avoid) {
  const list = Object.keys(notes(dir)).filter((p) => p !== avoid);
  if (!list.length) return;
  const p = pick(list);
  const file = join(dir, p);
  const { token, line } = newLine(`ext-${device}`);
  const before = readFileSync(file, "utf8");
  const rows = before.split("\n");
  const at = between(1, rows.length);
  rows.splice(at, 0, line);
  const atomic = rand() < 0.5;
  // The read and the write are microseconds apart; check that nothing else
  // wrote in between, so that a loss can never come from this test itself.
  if (readFileSync(file, "utf8") !== before) return journal({ op: "ext-edit-skipped", device, path: p });
  if (atomic) {
    const tmp = join(dirname(file), `.endure-${token}.tmp`);
    writeFileSync(tmp, rows.join("\n"));
    renameSync(tmp, file);
  } else writeFileSync(file, rows.join("\n"));
  journal({ op: "ext-edit", device, path: p, token, sha: tokens.get(token).sha, atomic });
}

let renames = 0;
/** Another program renames or moves a note of `dir`. */
function externalMove(dir, device, avoid) {
  const list = Object.keys(notes(dir)).filter((p) => p !== avoid);
  if (!list.length) return;
  const p = pick(list);
  const name = rand() < 0.5 ? `${basename(p, ".md")} m${renames++}` : basename(p, ".md");
  const folder = rand() < 0.5 ? dirname(p) : pick(folders);
  const to = join(folder === "." ? "" : folder, `${name}.md`);
  if (to === p || existsSync(join(dir, to))) return;
  mkdirSync(dirname(join(dir, to)), { recursive: true });
  renameSync(join(dir, p), join(dir, to));
  journal({ op: "ext-move", device, from: p, to });
}

// ── Device B: the sync engine from the command line ──────────────────────
let envB;
function syncB(killAfterMs) {
  return new Promise((done) => {
    const t = Date.now();
    const p = spawn(app, ["sync", "now", vB], { env: envB, stdio: ["ignore", "pipe", "pipe"] });
    let err = "";
    p.stderr.on("data", (d) => (err += d));
    const timer = killAfterMs ? setTimeout(() => p.kill("SIGKILL"), killAfterMs) : setTimeout(() => p.kill("SIGKILL"), 120_000);
    p.on("exit", (code, signal) => {
      clearTimeout(timer);
      journal({ op: "sync-b", killAfterMs: killAfterMs ?? null, code, signal, ms: Date.now() - t, err: err.trim().slice(-300) || undefined });
      done({ code, signal, err });
    });
  });
}

// ── Device A: the application ─────────────────────────────────────────────
let a = null;
let killedAt = [];
let lastTyped = []; // {token, line, endAt} typed in A since the last kill
const active = () => a.exec("return document.querySelector('.tab[aria-selected=true] .tab-title')?.textContent ?? null");
function appPids() {
  try {
    return execFileSync("pgrep", ["-f", `${app} ${vA}`], { encoding: "utf8" }).trim().split("\n").filter(Boolean).map(Number);
  } catch {
    return [];
  }
}
async function launchA() {
  for (let attempt = 1; ; attempt++) {
    try {
      const first = Object.keys(notes(vA))[0];
      a = await openApp(app, [join(vA, first)], { startMs: 60000 });
      await until("app ready", () => active(), 60000);
      journal({ op: "start-a", attempt });
      return;
    } catch (e) {
      journal({ op: "start-a-failed", attempt, error: String(e).slice(0, 300) });
      for (const pid of appPids()) process.kill(pid, "SIGKILL");
      if (a) await a.close();
      a = null;
      if (attempt >= 3) throw new Error("the app did not start three times in a row", { cause: e });
      await sleep(2000);
    }
  }
}
async function killA() {
  const at = Date.now();
  for (const pid of appPids()) process.kill(pid, "SIGKILL");
  killedAt.push(at);
  // A line typed less than 1 s before the kill may not be on disk: the app
  // promises at most 1 s of loss. Older lines must all be there.
  for (const t of lastTyped) t.beforeKillMs = at - t.endAt;
  journal({ op: "kill-a", typedSinceLastKill: lastTyped.length });
  lastTyped = [];
  await a.close();
  a = null;
  await sleep(between(200, 3000));
  await launchA();
}
async function switchTo(title) {
  await a.keys("^o");
  await until("switcher", () => a.exec("return document.activeElement?.closest('.modal') !== null"));
  await a.keys(title);
  await until(`option ${title}`, () => a.exec("return document.querySelector('.modal [role=option][aria-selected=true]')?.textContent.includes(arguments[0])", title));
  await a.keys(KEY.ENTER);
  await until(`${title} open`, async () => (await active()) === title, 15000);
}
const currentPath = () => a.exec("return document.querySelector('.tab[aria-selected=true]')?.getAttribute('title') ?? null");
async function typeInA() {
  const list = Object.keys(notes(vA));
  const p = pick(list);
  const title = basename(p, ".md");
  try {
    await switchTo(title);
  } catch {
    await a.keys(KEY.ESCAPE).catch(() => undefined);
    return journal({ op: "type-a-skipped", path: p });
  }
  await a.exec("const c = document.querySelector('.note-view:not([hidden]) .cm-content'); c.focus(); return true;");
  // Ctrl+End, a new line, then the token line, typed key by key.
  await a.chord([KEY.CTRL], "\uE010");
  const { token, line } = newLine("app-a");
  const startAt = Date.now();
  await a.keys(KEY.ENTER);
  // In pieces, so that a kill can fall in the middle of a line.
  for (let i = 0; i < line.length; i += 12) await a.keys(line.slice(i, i + 12));
  const endAt = Date.now();
  const rec = { token, line, endAt };
  lastTyped.push(rec);
  tokens.get(token).typed = rec;
  journal({ op: "type-a", path: p, token, sha: tokens.get(token).sha, ms: endAt - startAt });
}
async function renameInA() {
  const p = pick(Object.keys(notes(vA)));
  const title = basename(p, ".md");
  try {
    await switchTo(title);
    await a.keys(KEY.F2);
    await until("rename field", () => a.exec("return document.activeElement?.classList.contains('modal-input')"));
    const name = `${title} r${renames++}`;
    await a.keys("^a", name, KEY.ENTER);
    await until("renamed", () => existsSync(join(vA, dirname(p), `${name}.md`)), 15000);
    journal({ op: "rename-a", from: p, to: join(dirname(p), `${name}.md`) });
  } catch (e) {
    await a.keys(KEY.ESCAPE).catch(() => undefined);
    journal({ op: "rename-a-failed", path: p, error: String(e).slice(0, 200) });
  }
}
async function moveInA() {
  const p = pick(Object.keys(notes(vA)));
  const title = basename(p, ".md");
  const to = pick(folders.filter((f) => f && f !== dirname(p)));
  try {
    await switchTo(title);
    await a.keys("^p");
    await until("palette", () => a.exec("return document.activeElement?.closest('.modal') !== null"));
    await a.keys("Move the note to a folder");
    await until("command", () => a.exec("return document.querySelector('.modal [role=option][aria-selected=true] .bar-label')?.textContent === 'Move the note to a folder'"));
    await a.keys(KEY.ENTER);
    await until("folder picker", () => a.exec("return document.activeElement?.closest('.modal') !== null"));
    await a.keys(to);
    await until("folder option", () => a.exec("return document.querySelector('.modal [role=option][aria-selected=true]')?.textContent === arguments[0]", to));
    await a.keys(KEY.ENTER);
    await until("moved", () => existsSync(join(vA, to, `${title}.md`)), 15000);
    journal({ op: "move-a", from: p, to: join(to, `${title}.md`) });
  } catch (e) {
    await a.keys(KEY.ESCAPE).catch(() => undefined);
    journal({ op: "move-a-failed", path: p, error: String(e).slice(0, 200) });
  }
}
/** Both devices sync until they hold the same notes (12 rounds at most). */
async function settle() {
  log("settling");
  let same = false;
  for (let round = 0; round < 12 && !same; round++) {
    await syncNowA();
    await sleep(8000);
    await syncB();
    await sleep(4000);
    const na = notes(vA);
    const nb = notes(vB);
    same = Object.keys(na).length === Object.keys(nb).length && Object.keys(na).every((p) => nb[p] && sha(na[p]) === sha(nb[p]));
  }
  return same;
}

async function syncNowA() {
  await a.exec("window.__TAURI_INTERNALS__.invoke('sync_now').catch(() => null); return true;").catch(() => undefined);
  journal({ op: "sync-a" });
}

// ── The run ───────────────────────────────────────────────────────────────
const port = 20000 + Math.floor(Math.random() * 20000);
const serverData = join(base, "server");
const server = spawn(serverBin, ["--data", serverData, "--listen", `127.0.0.1:${port}`], { env: { ...process.env, TESSELLA_INVITE: "invite" }, stdio: "ignore" });
const health = async () => (await fetch(`http://127.0.0.1:${port}/v1/health`).catch(() => null))?.ok === true;
const driver = await startDriver(envA);
const counts = {};
let failure = null;
try {
  await until("server", health, 15000);
  await launchA();
  // Sync is set up from the app's own panel, then B joins with the code.
  await a.exec("document.querySelector('#tab-sync, [data-id=sync]')?.click(); return true;");
  const setUp = async () => {
    if (!(await a.exec("return document.getElementById('panel-sync') !== null"))) {
      await a.click("#more-left");
      await until("sync in the menu", () => a.exec("return document.querySelector('.menu [data-id=sync]') !== null"));
      await a.click(".menu [data-id=sync]");
    }
  };
  await setUp();
  await until("set-up button", () => a.exec("return [...document.querySelectorAll('.sync-panel button')].some(b => b.textContent === 'Set up sync for this vault')"));
  await a.exec("[...document.querySelectorAll('.sync-panel button')].find(b => b.textContent === 'Set up sync for this vault').click(); return true;");
  await until("form", () => a.exec("return document.querySelector('.sync-form') !== null"));
  const pass = await a.exec("return document.querySelectorAll('.sync-form input')[1].value");
  await a.exec("const f = document.querySelector('.sync-form'); const i = f.querySelectorAll('input'); i[2].value = arguments[0]; i[3].value = 'invite'; f.querySelector('input[type=checkbox]').checked = false; return true;", `http://127.0.0.1:${port}`);
  await a.click(".sync-form .primary");
  await until("first sync", () => a.exec("return document.querySelector('.sync-panel .sync-state')?.textContent.startsWith('Synced')"), 60000);
  const code = await a.exec("return document.querySelector('.sync-panel textarea').value");
  envB = envFor("b", { TESSELLA_PASSPHRASE: pass });
  mkdirSync(vB);
  execFileSync(app, ["sync", "join", vB, "--code", code, "--device", "b"], { env: envB });
  await syncB();
  journal({ op: "setup", seed: seed0, notes: Object.keys(notes(vA)).length, notesB: Object.keys(notes(vB)).length });
  log(`seed ${seed0}, ${Object.keys(notes(vB)).length} notes on B`);

  let nextKill = Date.now() + between(60_000, 12 * 60_000);
  let nextStatus = Date.now() + 5 * 60_000;
  // Every hour (CHECK_MIN), a full check like the final one, written to
  // checkpoints/: a run stopped later keeps every hour it went through.
  const checkEveryMs = Number(process.env.CHECK_MIN ?? 60) * 60_000;
  let nextCheck = t0 + checkEveryMs;
  let hour = 0;
  const ops = [
    [35, "type-a", typeInA],
    [15, "ext-edit-a", async () => externalEdit(vA, "a", await currentPath().catch(() => null))],
    [20, "ext-edit-b", async () => externalEdit(vB, "b")],
    [4, "rename-a", renameInA],
    [3, "move-a", moveInA],
    [2, "ext-move-a", async () => externalMove(vA, "a", await currentPath().catch(() => null))],
    [5, "ext-move-b", async () => externalMove(vB, "b")],
    [10, "sync-b", () => syncB(rand() < 0.3 ? between(30, 2500) : undefined)],
    [6, "sync-a", syncNowA],
  ];
  const total = ops.reduce((s, o) => s + o[0], 0);
  // A file named STOP in the output folder ends the run early, through the
  // same final sync and comparison as a run that reached its length.
  while (Date.now() - t0 < durationMs && !existsSync(join(out, "STOP"))) {
    if (Date.now() >= nextKill) {
      await killA();
      counts["kill-a"] = (counts["kill-a"] ?? 0) + 1;
      nextKill = Date.now() + between(60_000, 12 * 60_000);
      continue;
    }
    let r = rand() * total;
    const op = ops.find((o) => (r -= o[0]) < 0) ?? ops[0];
    counts[op[1]] = (counts[op[1]] ?? 0) + 1;
    try {
      await op[2]();
    } catch (e) {
      journal({ op: `${op[1]}-error`, error: String(e).slice(0, 300) });
      // A WebDriver session that broke is ended and the app started again.
      if (!(await a.exec("return true").catch(() => false))) {
        for (const pid of appPids()) process.kill(pid, "SIGKILL");
        await a.close();
        a = null;
        await launchA();
      }
    }
    await sleep(between(100, 1500));
    if (Date.now() >= nextCheck) {
      hour++;
      const settled = await settle();
      const c = check();
      mkdirSync(join(out, "checkpoints"), { recursive: true });
      const summary = { checkpoint: hour, at: new Date().toISOString(), minutes: c.result.minutes, kills: c.result.kills, lines: c.result.lines, lostLines: c.result.lostLines, damagedLines: c.result.damagedLines, lostBytes: c.result.lostBytes, lostWithinOneSecondOfAKill: c.result.lostWithinOneSecondOfAKill, notesThatDiffer: c.differ.length, leftovers: c.leftovers.length, settled, ok: c.result.ok };
      writeFileSync(join(out, "checkpoints", `${String(hour).padStart(2, "0")}.json`), JSON.stringify({ ...summary, result: c.result, sha256: c.sums }, null, 1));
      appendFileSync(join(out, "checkpoints.jsonl"), JSON.stringify(summary) + "\n");
      journal({ op: "checkpoint", hour, ok: c.result.ok });
      log(`checkpoint ${hour}`, JSON.stringify(summary));
      nextCheck = Date.now() + checkEveryMs;
    }
    if (Date.now() >= nextStatus) {
      nextStatus = Date.now() + 5 * 60_000;
      log(JSON.stringify(counts), `${tokens.size} lines`);
      writeFileSync(join(out, "progress.json"), JSON.stringify({ minutes: (Date.now() - t0) / 60000, counts, lines: tokens.size }, null, 1));
    }
  }

  // ── Quiet: both devices sync until they hold the same notes ───────────────
  await settle();
} catch (e) {
  failure = e instanceof Error ? e.stack : String(e);
  log("FAILED", failure);
}

// ── The check ─────────────────────────────────────────────────────────────
function check() {
const result = { seed: seed0, minutes: Math.round((Date.now() - t0) / 60000), counts: { ...counts }, kills: killedAt.length, failure };
const devices = { a: notes(vA), b: notes(vB) };
const found = { a: new Map(), b: new Map() };
for (const d of ["a", "b"]) {
  for (const [p, buf] of Object.entries(devices[d])) {
    const text = buf.toString("utf8");
    if (Buffer.compare(Buffer.from(text, "utf8"), buf) !== 0) (result.invalidUtf8 ??= []).push(`${d}:${p}`);
    for (const row of text.split("\n")) {
      const m = /^(?:.*?)(ENDURE-\d{6})/.exec(row);
      if (!m) continue;
      const at = row.indexOf(m[1]);
      const line = row.slice(at);
      const list = found[d].get(m[1]) ?? [];
      list.push({ path: p, sha: sha(line), line });
      found[d].set(m[1], list);
    }
  }
}
const lost = [];
const allowed = [];
const damaged = [];
let duplicated = 0;
for (const [token, t] of tokens) {
  for (const d of ["a", "b"]) {
    const hits = found[d].get(token) ?? [];
    const exact = hits.filter((h) => h.sha === t.sha);
    if (exact.length > 1) duplicated++;
    if (exact.length) continue;
    const typed = t.typed;
    const killSoonAfter = typed && typed.beforeKillMs !== undefined && typed.beforeKillMs < 1000;
    if (killSoonAfter) allowed.push({ token, device: d, beforeKillMs: typed.beforeKillMs, kept: hits.map((h) => h.line.length) });
    else if (hits.length) damaged.push({ token, device: d, want: t.line, got: hits.map((h) => h.line) });
    else lost.push({ token, device: d, src: t.src, typed: typed ? { beforeKillMs: typed.beforeKillMs ?? null } : undefined });
  }
}
const sums = Object.fromEntries(["a", "b"].map((d) => [d, Object.fromEntries(Object.entries(devices[d]).map(([p, b]) => [p, sha(b)]))]));
const differ = [...new Set([...Object.keys(sums.a), ...Object.keys(sums.b)])].filter((p) => sums.a[p] !== sums.b[p]);
const leftovers = ["a", "b"].flatMap((d) => allFiles(d === "a" ? vA : vB).filter((p) => /\.tmp$|~$|\.tessella-tmp/.test(p)).map((p) => `${d}:${p}`));
Object.assign(result, {
  lines: tokens.size,
  lostLines: lost.length,
  damagedLines: damaged.length,
  lostWithinOneSecondOfAKill: allowed.length,
  worstAllowedLossMs: allowed.length ? Math.max(...allowed.map((x) => 1000 - x.beforeKillMs)) : 0,
  linesFoundMoreThanOnce: duplicated,
  notes: { a: Object.keys(sums.a).length, b: Object.keys(sums.b).length },
  notesThatDiffer: differ,
  leftovers,
  lost: lost.slice(0, 50),
  damaged: damaged.slice(0, 50),
  allowed: allowed.slice(0, 50),
  lostBytes: lost.reduce((n, x) => n + Buffer.byteLength(tokens.get(x.token)?.line ?? "", "utf8"), 0) + damaged.reduce((n, x) => n + Buffer.byteLength(x.want ?? "", "utf8"), 0),
  ok: !failure && lost.length === 0 && damaged.length === 0 && !result.invalidUtf8 && leftovers.length === 0 && differ.length === 0,
});
return { result, sums, lost, damaged, allowed, differ, leftovers };
}

// The final check, after the last settle.
const { result, sums, lost, damaged, allowed, differ, leftovers } = check();

writeFileSync(join(out, "result.json"), JSON.stringify(result, null, 1));
writeFileSync(join(out, "final-sha256.json"), JSON.stringify(sums, null, 1));
log(result.ok ? "OK" : "FAILED", JSON.stringify({ lines: result.lines, lost: lost.length, damaged: damaged.length, allowed: allowed.length, differ: differ.length, leftovers: leftovers.length }));
if (a) await a.close();
for (const pid of appPids()) process.kill(pid, "SIGKILL");
server.kill();
driver.stop();
process.exit(result.ok ? 0 : 1);
