// Writes that fail, in the real application: disk full (ENOSPC), file system
// mounted read-only (EROFS), permission refused (EACCES), the note deleted
// while it is being edited, and the app killed while a save cannot happen.
// For each: no text lost, the file on disk never damaged, the text kept
// outside the vault, a plain message, and the save done by itself once it can be.
//
//   sudo setpriv --bounding-set=-dac_override,-dac_read_search -- \
//     dbus-run-session -- xvfb-run -a -s "-screen 0 1280x800x24" \
//     node ui/e2e/write-errors.mjs <app> <out.json>
//
// Runs as root (to mount a small tmpfs and remount it read-only) but without
// the capability that lets root write anywhere, so a folder without write
// permission refuses root too, as it refuses a user. Everything the app
// writes (vault, settings, cache, history) is on that tmpfs, as on a real
// disk that fills up; only $XDG_RUNTIME_DIR, which lives in memory on a
// desktop, is elsewhere.

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, rmSync, writeFileSync, writeSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { KEY, openApp, sleep, startDriver, until } from "./harness.mjs";

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const app = resolve(process.argv[2] ?? "/usr/bin/tessella");
const outFile = resolve(process.argv[3] ?? join(repo, "target/audit/write-errors.json"));
mkdirSync(dirname(outFile), { recursive: true });
const shots = join(dirname(outFile), "write-errors");
mkdirSync(shots, { recursive: true });

const base = mkdtempSync(join(tmpdir(), "tessella-werr-"));
// Two small disks: one holds the vault, the other the app's settings, cache
// and history (the home folder). "Disk full" fills both.
const disk = join(base, "vault-disk");
const home = join(base, "home-disk");
const run = join(base, "run");
for (const d of [disk, home]) {
  mkdirSync(d);
  execFileSync("mount", ["-t", "tmpfs", "-o", "size=6m", "tmpfs", d]);
}
mkdirSync(run, { mode: 0o700 });
const vault = join(disk, "vault");
mkdirSync(join(vault, ".tessella"), { recursive: true });
for (const d of ["config", "cache", "data"]) mkdirSync(join(home, d), { recursive: true });
const note = join(vault, "Journal.md");
const witness = join(vault, "Témoin.md");
writeFileSync(note, "# Journal\n\nPremière ligne.\n");
writeFileSync(witness, `# Témoin\n\n${"Une note que personne ne touche. ".repeat(200)}\n`);
const sha = (f) => createHash("sha256").update(readFileSync(f)).digest("hex");
const witnessSha = sha(witness);

const env = {
  ...process.env,
  XDG_CONFIG_HOME: join(home, "config"),
  XDG_CACHE_HOME: join(home, "cache"),
  XDG_DATA_HOME: join(home, "data"),
  XDG_RUNTIME_DIR: run,
  WEBKIT_DISABLE_COMPOSITING_MODE: "1",
  LANG: "C.UTF-8",
};

/** Every recovery entry: { file, path, text }. */
function kept() {
  const out = [];
  (function walk(d) {
    if (!existsSync(d)) return;
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\/recovery\//.test(p) && p.endsWith(".json")) {
        try {
          const j = JSON.parse(readFileSync(p, "utf8"));
          out.push({ file: p.startsWith(run) ? "runtime" : "data", path: j.path, text: j.text });
        } catch {
          // Half-written by another process: read again next time.
        }
      }
    }
  })(base);
  return out;
}
/** Fills both disks; returns the fillers' paths. */
const fill = () => [fillOne(disk), fillOne(home)];
function fillOne(where) {
  const f = join(where, "filler.bin");
  const fd = openSync(f, "w");
  const block = Buffer.alloc(64 * 1024, 7);
  try {
    for (;;) writeSync(fd, block);
  } catch (e) {
    if (e.code !== "ENOSPC") throw e;
  }
  // The last small blocks too.
  const small = Buffer.alloc(512, 7);
  try {
    for (;;) writeSync(fd, small);
  } catch (e) {
    if (e.code !== "ENOSPC") throw e;
  }
  closeSync(fd);
  return f;
}
const leftovers = () => readdirSync(vault).filter((n) => n.startsWith(".") && n !== ".tessella");

const results = [];
let a = null;
const driver = await startDriver(env);
const notices = () => a.exec("return [...document.querySelectorAll('.notices > *')].map((n) => n.textContent).join(' | ')");
const saveState = () => a.exec("return document.querySelector('.save-state')?.textContent ?? ''");
const editorText = () => a.exec("return document.querySelector('.note-view:not([hidden]) .cm-content')?.textContent ?? ''");
const clearNotices = () => a.exec("document.querySelectorAll('.notices > *').forEach((n) => n.remove()); return true;");
async function launch() {
  if (a) await a.close();
  a = await openApp(app, [note], { startMs: 60000 });
  await until("note open", () => a.exec("return document.querySelector('.tab[aria-selected=true] .tab-title')?.textContent === 'Journal'"), 60000);
}
async function typeAtEnd(text) {
  await a.exec("document.querySelector('.note-view:not([hidden]) .cm-content').focus(); return true;");
  await a.chord([KEY.CTRL], "\uE010");
  await a.keys(text);
}
function appPids() {
  try {
    return execFileSync("pgrep", ["-f", `${app} ${note}`], { encoding: "utf8" }).trim().split("\n").filter(Boolean).map(Number);
  } catch {
    return [];
  }
}

async function scenario(name, fn) {
  const t0 = Date.now();
  try {
    const details = await fn();
    results.push({ name, ok: true, ms: Date.now() - t0, details });
    console.log(`  ok   ${name}\n       ${JSON.stringify(details)}`);
  } catch (e) {
    results.push({ name, ok: false, ms: Date.now() - t0, details: { error: e instanceof Error ? e.message : String(e) } });
    console.log(`  FAIL ${name}\n       ${e instanceof Error ? e.message : String(e)}`);
    await a?.shot(join(shots, `${name.replace(/\W+/g, "-")}-fail.png`)).catch(() => undefined);
  }
}

/** The common shape: break writing, type, check what is shown and kept, mend, check the save. */
async function failAndResume(tag, { brk, mend, message }) {
  await clearNotices();
  const before = readFileSync(note, "utf8");
  brk();
  const words = ` [${tag}] texte tapé pendant la panne.`;
  await typeAtEnd(words);
  const failedAt = Date.now();
  const shown = await until(`${tag}: message`, async () => {
    const n = await notices();
    return message.test(n) ? n : null;
  }, 10000);
  const state = await saveState();
  if (!/Not saved/.test(state)) throw new Error(`${tag}: save state is "${state}"`);
  const entry = await until(`${tag}: text kept outside the vault`, () => kept().find((k) => k.path === "Journal.md" && k.text.includes(words.trim())), 5000);
  const inEditor = (await editorText()).includes(words.trim());
  if (!inEditor) throw new Error(`${tag}: the editor lost the text`);
  // The file on disk is the old one, whole: a failed write never damages it.
  const now = readFileSync(note, "utf8");
  if (now !== before) throw new Error(`${tag}: the note changed on disk while writing failed: ${JSON.stringify(now)}`);
  if (leftovers().length) throw new Error(`${tag}: temporary files left: ${leftovers().join(", ")}`);
  await a.shot(join(shots, `${tag}.png`));
  // A few retries happen meanwhile.
  await sleep(5000);
  mend();
  const mendedAt = Date.now();
  await until(`${tag}: saved once possible`, () => readFileSync(note, "utf8").includes(words.trim()), 40000);
  const savedAfterMs = Date.now() - mendedAt;
  await until(`${tag}: "saved again" message`, async () => /is saved again/.test(await notices()), 5000);
  await until(`${tag}: kept copy removed`, () => !kept().some((k) => k.path === "Journal.md"), 5000);
  if (sha(witness) !== witnessSha) throw new Error(`${tag}: the other note changed`);
  return { message: shown.slice(0, 220), keptIn: entry.file, failedForMs: mendedAt - failedAt, savedAfterMendMs: savedAfterMs };
}

try {
  await launch();

  await scenario("disk full (ENOSPC)", async () => {
    let filler;
    return failAndResume("no-space", {
      brk: () => (filler = fill()),
      mend: () => filler.forEach((f) => rmSync(f)),
      message: /disk is full.*kept outside the vault/s,
    });
  });

  await scenario("read-only file system (EROFS)", () =>
    failAndResume("read-only", {
      brk: () => execFileSync("mount", ["-o", "remount,ro", disk]),
      mend: () => execFileSync("mount", ["-o", "remount,rw", disk]),
      message: /folder is read-only.*kept outside the vault/s,
    }),
  );

  await scenario("permission refused (EACCES)", () =>
    failAndResume("denied", {
      brk: () => {
        chmodSync(vault, 0o555);
        // Proof that this process, root without the override, is refused too.
        try {
          writeFileSync(join(vault, "probe"), "x");
          throw new Error("this test runs with the power to write anywhere: start it under setpriv as shown at the top");
        } catch (e) {
          if (e.code !== "EACCES") throw e;
        }
      },
      mend: () => chmodSync(vault, 0o755),
      message: /permission to write it was refused.*kept outside the vault/s,
    }),
  );

  await scenario("note deleted while it is edited", async () => {
    await clearNotices();
    await typeAtEnd(" [deleted] avant la suppression.");
    await until("saved before", () => readFileSync(note, "utf8").includes("avant la suppression."), 5000);
    rmSync(note);
    await until("message", async () => /removed or moved by another program/.test(await notices()), 10000);
    const entry = await until("text kept", () => kept().find((k) => k.path === "Journal.md" && k.text.includes("avant la suppression.")), 5000);
    if (!(await editorText()).includes("avant la suppression.")) throw new Error("the editor lost the text");
    await typeAtEnd(" Et après.");
    await until("written back", () => existsSync(note) && readFileSync(note, "utf8").includes("avant la suppression. Et après."), 10000);
    await until("kept copy removed", () => !kept().some((k) => k.path === "Journal.md"), 5000);
    return { keptIn: entry.file, writtenBack: true };
  });

  await scenario("app killed while the disk is full, started again with room", async () => {
    await clearNotices();
    const filler = fill();
    const words = " [crash] tapé disque plein puis arrêt brutal.";
    await typeAtEnd(words);
    await until("failure shown", async () => /disk is full/.test(await notices()), 10000);
    await until("text kept", () => kept().some((k) => k.text.includes(words.trim())), 5000);
    for (const pid of appPids()) process.kill(pid, "SIGKILL");
    await a.close();
    a = null;
    const onDisk = readFileSync(note, "utf8");
    if (onDisk.includes(words.trim())) throw new Error("the text reached the note although the disk was full");
    filler.forEach((f) => rmSync(f));
    await launch();
    await until("written back at start", () => readFileSync(note, "utf8").includes(words.trim()), 15000);
    const shown = await until("message", async () => {
      const n = await notices();
      return /written back/.test(n) ? n : null;
    }, 10000);
    await until("kept copy removed", () => kept().length === 0, 5000);
    if (!(await editorText()).includes(words.trim())) throw new Error("the editor does not show the text written back");
    return { message: shown.slice(0, 200) };
  });

  await scenario("the other note was never touched", async () => {
    if (sha(witness) !== witnessSha) throw new Error("Témoin.md changed");
    return { sha256: witnessSha };
  });
} finally {
  await a?.close();
  driver.stop();
  await sleep(500);
  try {
    execFileSync("mount", ["-o", "remount,rw", disk]);
    execFileSync("mount", ["-o", "remount,rw", home]);
  } catch {
    // Already writable.
  }
  try {
    chmodSync(vault, 0o755);
  } catch {
    // Gone with the mount.
  }
  for (const d of [disk, home]) execFileSync("umount", ["-l", d]);
  writeFileSync(outFile, `${JSON.stringify({ app, date: new Date().toISOString(), results }, null, 2)}\n`);
  const bad = results.filter((r) => !r.ok).length;
  console.log(`${results.length - bad}/${results.length} passed → ${outFile}`);
  process.exitCode = bad ? 1 : 0;
}
