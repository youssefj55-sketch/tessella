// The journeys of the missions, run in the installed application the way
// a user does them, on copies of an Obsidian-format vault:
//
//   1. open and browse a rich vault: no file changes (SHA-256 before and after);
//   2. write, link, rename and move notes: every link still resolves;
//   3. kill the app during typing, start it again: measure the text lost;
//   4. edit the same note here and in another program: no version lost;
//   5. sync two devices that edited the same note while offline: nothing lost;
//   6. find and open one note among 100 000 with the keyboard only;
//   7. export a note to PDF and the vault to a static site: images, links, maths;
//   8. an Obsidian vault's own settings are followed; .obsidian/ is never written.
//
//   dbus-run-session -- xvfb-run -a -s "-screen 0 1280x800x24" \
//     node ui/e2e/journeys.mjs [path/to/tessella] [out.json]
//
// Needs xdotool (journey 7 answers the save dialog), poppler-utils, and the
// bench vault /tmp/vault-100000 (tessella-bench gen) for journey 6.
// JOURNEYS=1,3 runs only some.

import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { KEY, openApp, sleep, startDriver, until } from "./harness.mjs";

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const app = resolve(process.argv[2] ?? join(repo, "target/release/tessella"));
const outFile = resolve(process.argv[3] ?? join(repo, "target/audit/journeys.json"));
const shots = join(dirname(outFile), "journeys");
mkdirSync(shots, { recursive: true });
const wanted = process.env.JOURNEYS ? new Set(process.env.JOURNEYS.split(",").map(Number)) : null;

const base = mkdtempSync(join(tmpdir(), "tessella-journeys-"));
const env = {
  ...process.env,
  XDG_CONFIG_HOME: join(base, "config"),
  XDG_CACHE_HOME: join(base, "cache"),
  XDG_DATA_HOME: join(base, "data"),
  WEBKIT_DISABLE_COMPOSITING_MODE: "1",
  LANG: "C.UTF-8",
  GIT_CONFIG_GLOBAL: join(base, "gitconfig"),
  GIT_CONFIG_NOSYSTEM: "1",
};
for (const d of ["config", "cache", "data"]) mkdirSync(join(base, d), { recursive: true });
writeFileSync(join(base, "gitconfig"), "[user]\n\tname = Journeys\n\temail = journeys@example.invalid\n");
const rich = join(base, "rich");
execFileSync("node", [join(repo, "scripts/rich-vault.mjs"), rich]);

/** Path → SHA-256 of every file under `dir`. */
function hashes(dir) {
  const out = {};
  (function walk(d) {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (statSync(p).isFile()) out[relative(dir, p)] = createHash("sha256").update(readFileSync(p)).digest("hex");
    }
  })(dir);
  return out;
}
function copyVault(name) {
  const to = join(base, name);
  cpSync(rich, to, { recursive: true });
  return to;
}
const md = (dir) => Object.keys(hashes(dir)).filter((p) => p.endsWith(".md") && !p.startsWith(".obsidian/"));

/** Wikilink targets that do not resolve, the way links resolve in an Obsidian vault. */
function unresolved(dir) {
  const files = Object.keys(hashes(dir)).filter((p) => !p.startsWith(".obsidian/"));
  const byName = new Map();
  for (const f of files) {
    const n = basename(f).toLowerCase();
    byName.set(n, [...(byName.get(n) ?? []), f]);
    if (n.endsWith(".md")) byName.set(n.slice(0, -3), [...(byName.get(n.slice(0, -3)) ?? []), f]);
  }
  const lower = new Set(files.map((f) => f.toLowerCase()));
  const out = new Set();
  for (const f of md(dir)) {
    const text = readFileSync(join(dir, f), "utf8").replace(/```[\s\S]*?```/g, "").replace(/`[^`\n]*`/g, "");
    for (const m of text.matchAll(/!?\[\[([^\]|#^\n]*)(?:[#^][^\]|\n]*)?(?:\|[^\]\n]*)?\]\]/g)) {
      const target = m[1].trim();
      if (!target) continue;
      const t = target.toLowerCase();
      const ok = lower.has(t) || lower.has(`${t}.md`) || byName.has(basename(t)) || byName.has(`${basename(t)}.md`);
      if (!ok) out.add(`${f} → ${target}`);
    }
  }
  return out;
}

const results = [];
function record(n, name, ok, details, t0) {
  const r = { journey: n, name, ok, ms: Date.now() - t0, details };
  results.push(r);
  console.log(`${ok ? "  ok  " : "  FAIL"} ${n}. ${name} (${r.ms} ms)\n       ${JSON.stringify(details)}`);
}
async function journey(n, name, fn) {
  if (wanted && !wanted.has(n)) return;
  const t0 = Date.now();
  try {
    const details = await fn();
    record(n, name, true, details, t0);
  } catch (e) {
    record(n, name, false, { error: e instanceof Error ? e.message : String(e) }, t0);
    // A journey that stops half-way leaves its window: close it, or the next
    // one finds the driver's only session taken.
    if (a) await a.close();
    a = null;
  }
}

const driver = await startDriver(env);
let a = null;
const ESC = KEY.ESCAPE;
const active = () => a.exec("return document.querySelector('.tab[aria-selected=true] .tab-title')?.textContent ?? null");
const editorText = () => a.exec("return document.querySelector('.note-view:not([hidden]) .cm-content')?.textContent ?? null");
async function launch(file, size) {
  if (a) await a.close();
  a = null;
  // A start that never finishes fails the journey; no second try hides it.
  a = await openApp(app, [file], { ...size, startMs: 60000 });
  await until("app ready", () => active(), 60000);
  return a;
}
/** Opens a note with the quick switcher, keyboard only. */
async function switchTo(query, title) {
  await a.keys("^o");
  await until("switcher", () => a.exec("return document.activeElement?.closest('.modal') !== null"));
  await a.keys(query);
  await until(`option ${title}`, () => a.exec("return document.querySelector('.modal [role=option][aria-selected=true]')?.textContent.includes(arguments[0])", title));
  await a.keys(KEY.ENTER);
  // A canvas or a base keeps its extension in the tab ("Tableau blanc.canvas").
  await until(`${title} open`, async () => {
    const t = await active();
    return t === title || (t ?? "").startsWith(`${title}.`);
  }, 15000);
}
/** Runs a palette command by its exact English name. */
async function command(name) {
  await a.keys("^p");
  await until("palette", () => a.exec("return document.activeElement?.closest('.modal') !== null"));
  await a.keys(name);
  await until(`command ${name}`, () => a.exec("return [...document.querySelectorAll('.modal [role=option]')].some((o) => o.querySelector('.bar-label')?.textContent === arguments[0])", name));
  for (let i = 0; i < 30; i++) {
    if (await a.exec("return document.querySelector('.modal [role=option][aria-selected=true] .bar-label')?.textContent === arguments[0]", name)) break;
    await a.keys(KEY.DOWN);
  }
  await a.keys(KEY.ENTER);
}
async function openPanel(side, id) {
  if (await a.exec("return document.getElementById(arguments[0]) !== null", `tab-${id}`)) return a.click(`#tab-${id}`);
  await a.click(`#more-${side}`);
  await until(`${id} in the menu`, () => a.exec("return document.querySelector(`.menu [data-id=${arguments[0]}]`) !== null", id));
  await a.click(`.menu [data-id=${id}]`);
  await until(`${id} shown`, () => a.exec("return document.getElementById(arguments[0]) !== null", `panel-${id}`));
}
const focusEnd = () => a.exec("const c = document.querySelector('.note-view:not([hidden]) .cm-content'); c.focus(); return true;").then(() => a.chord([KEY.CTRL], ""));
function appPids(dir) {
  try {
    return execFileSync("pgrep", ["-f", `${app} ${dir}`], { encoding: "utf8" }).trim().split("\n").filter(Boolean).map(Number);
  } catch {
    return [];
  }
}

try {
  // 1 ──────────────────────────────────────────────────────────────────────
  await journey(1, "open and browse a rich Obsidian vault without changing a file", async () => {
    const v = copyVault("browse");
    const before = hashes(v);
    await launch(join(v, "Accueil.md"));
    const opened = [];
    for (const p of md(v)) {
      const title = basename(p, ".md");
      if (!title) continue;
      await switchTo(title, title);
      opened.push(p);
      await a.chord([KEY.CTRL], "e");
      await sleep(150);
      await a.chord([KEY.CTRL], "e");
    }
    for (const [q, title] of [["Tableau blanc", "Tableau blanc"], ["Suivi", "Suivi"], ["Guide", "Guide"], ["carte", "carte"]]) {
      await switchTo(q, title);
      opened.push(title);
      await sleep(400);
    }
    await a.shot(join(shots, "1-browse.png"));
    await a.close();
    a = null;
    await sleep(1500);
    const after = hashes(v);
    const changed = Object.keys({ ...before, ...after }).filter((k) => before[k] !== after[k]);
    if (changed.length) throw new Error(`files changed: ${changed.join(", ")}`);
    return { files: Object.keys(before).length, opened: opened.length, changed: 0, sha256: createHash("sha256").update(JSON.stringify(before)).digest("hex").slice(0, 16) };
  });

  // 2 ──────────────────────────────────────────────────────────────────────
  await journey(2, "write, link, rename and move notes: every link still works", async () => {
    const v = copyVault("links");
    const broken0 = unresolved(v);
    await launch(join(v, "Accueil.md"));
    await a.keys("^n");
    await until("name field", () => a.exec("return document.activeElement?.classList.contains('modal-input')"));
    await a.keys("^a", "Carnet de bord", KEY.ENTER);
    await until("created", () => existsSync(join(v, "Carnet de bord.md")));
    await until("named", async () => (await active()) === "Carnet de bord");
    await until("editor focused", () => a.exec("return document.activeElement?.closest('.cm-content') !== null"));
    await a.keys("Décision prise dans ");
    await a.keys("[[Plan Atl");
    await until("link suggestion", () => a.exec("return document.querySelector('.cm-tooltip-autocomplete [aria-selected=true]')?.textContent.includes('Plan Atlas')"));
    // The list takes a key only once it has been on screen a moment, as for a person.
    await sleep(250);
    await a.keys(KEY.ENTER, " et lecture de ", "[[Livres");
    await until("second suggestion", () => a.exec("return document.querySelector('.cm-tooltip-autocomplete [aria-selected=true]')?.textContent.includes('Livres')"));
    await sleep(250);
    await a.keys(KEY.ENTER, ".");
    await until("saved", () => /\[\[Plan Atlas\]\].*\[\[Livres\]\]\./.test(readFileSync(join(v, "Carnet de bord.md"), "utf8"))).catch((e) => {
      throw new Error(`${e.message}: ${JSON.stringify(readFileSync(join(v, "Carnet de bord.md"), "utf8"))}`);
    });
    // Rename the linked note (F2).
    await switchTo("Plan Atlas", "Plan Atlas");
    await a.keys(KEY.F2);
    await until("rename field", () => a.exec("return document.activeElement?.classList.contains('modal-input') && document.activeElement.value === 'Plan Atlas'"));
    await a.keys("^a", "Plan Atlas 2027", KEY.ENTER);
    await until("renamed", () => existsSync(join(v, "Projets/Atlas/Plan Atlas 2027.md")));
    await until("links rewritten", () => readFileSync(join(v, "Carnet de bord.md"), "utf8").includes("[[Plan Atlas 2027]]"));
    // Move the new note into a folder.
    await switchTo("Carnet de bord", "Carnet de bord");
    await command("Move the note to a folder");
    await until("folder picker", () => a.exec("return document.activeElement?.closest('.modal') !== null"));
    await a.keys("Lectures");
    await until("folder option", () => a.exec("return document.querySelector('.modal [role=option][aria-selected=true]')?.textContent === 'Lectures'"));
    await a.keys(KEY.ENTER);
    await until("moved", () => existsSync(join(v, "Lectures/Carnet de bord.md")) && !existsSync(join(v, "Carnet de bord.md")));
    await sleep(1000);
    await a.shot(join(shots, "2-links.png"));
    const broken = [...unresolved(v)].filter((x) => !broken0.has(x));
    if (broken.length) throw new Error(`links broken: ${broken.join("; ")}`);
    const old = md(v).filter((p) => /\[\[Plan Atlas(\||#|\]\])/.test(readFileSync(join(v, p), "utf8")));
    if (old.length) throw new Error(`old name still linked in ${old.join(", ")}`);
    return { unresolvedBefore: broken0.size, newlyBroken: 0, notes: md(v).length };
  });

  // 3 ──────────────────────────────────────────────────────────────────────
  await journey(3, "kill the app during typing, start again, find the text", async () => {
    const v = copyVault("crash");
    writeFileSync(join(v, "Brouillon.md"), "# Brouillon\n\n");
    const trials = [];
    for (let trial = 0; trial < 5; trial++) {
      await launch(join(v, "Brouillon.md"));
      await focusEnd();
      const marker = `[essai ${trial}] `;
      let typed = marker;
      await a.keys(marker);
      const stopAt = Date.now() + 2000 + trial * 700;
      let i = 0;
      while (Date.now() < stopAt) {
        const word = `mot${trial}-${i++} `;
        await a.keys(word);
        typed += word;
      }
      const killedAt = Date.now();
      for (const pid of appPids(v)) process.kill(pid, "SIGKILL");
      await sleep(500);
      const onDisk = readFileSync(join(v, "Brouillon.md"), "utf8");
      const start = onDisk.indexOf(marker);
      const kept = start < 0 ? "" : onDisk.slice(start);
      let n = 0;
      while (n < kept.length && n < typed.length && kept[n] === typed[n]) n++;
      const lost = typed.length - n;
      const rate = typed.length / (killedAt - (stopAt - 2000 - trial * 700));
      // The window is gone; its driver session still has to be ended.
      await a.close();
      a = null;
      await launch(join(v, "Brouillon.md"));
      const shown = await editorText();
      if (!shown.includes(typed.slice(0, n).trim())) throw new Error(`trial ${trial}: the editor does not show the saved text`);
      trials.push({ typed: typed.length, kept: n, lostChars: lost, lostMs: Math.round(lost / rate) });
    }
    const worst = trials.reduce((m, t) => (t.lostMs > m.lostMs ? t : m));
    if (worst.lostMs > 1500) throw new Error(`lost up to ${worst.lostMs} ms of typing: ${JSON.stringify(trials)}`);
    return { trials, maxLostChars: Math.max(...trials.map((t) => t.lostChars)), maxLostMs: worst.lostMs };
  });

  // 4 ──────────────────────────────────────────────────────────────────────
  await journey(4, "edit the same note here and in another program: no version lost", async () => {
    const v = copyVault("external");
    const file = join(v, "Lectures/Livres.md");
    await launch(file);
    const cases = [];
    // a. Different places: merged.
    await focusEnd();
    await a.keys("Ligne tapée dans Tessella.");
    writeFileSync(file, `Ligne écrite par un autre éditeur.\n${readFileSync(file, "utf8")}`);
    await until("merged a", () => {
      const t = readFileSync(file, "utf8");
      return t.includes("Ligne tapée dans Tessella.") && t.includes("Ligne écrite par un autre éditeur.");
    }, 10000);
    cases.push("different lines: merged");
    // b. The same line changed on both sides: neither text may disappear.
    await sleep(1500);
    const text = readFileSync(file, "utf8");
    await focusEnd();
    await a.keys(" Fin côté Tessella.");
    writeFileSync(file, text.replace("Ligne tapée dans Tessella.", "Ligne tapée dans Tessella. Fin côté autre éditeur."));
    await sleep(4000);
    const all = [file, ...readdirSync(dirname(file)).map((f) => join(dirname(file), f))].map((f) => readFileSync(f, "utf8")).join("\n");
    const both = all.includes("Fin côté Tessella.") && all.includes("Fin côté autre éditeur.");
    const conflictCopies = readdirSync(dirname(file)).filter((f) => f !== "Livres.md" && f.startsWith("Livres"));
    if (!both) throw new Error(`a version was lost on the same line: ${readFileSync(file, "utf8").slice(-200)}`);
    cases.push(conflictCopies.length ? `same line: kept both, copy ${conflictCopies.join(", ")}` : "same line: both kept in the note");
    await a.shot(join(shots, "4-external.png"));
    return { cases };
  });

  // 5 ──────────────────────────────────────────────────────────────────────
  await journey(5, "sync two devices offline with a conflict, lose nothing", async () => {
    const serverBin = join(repo, "target/release/tessella-sync-server");
    if (!existsSync(serverBin)) throw new Error("tessella-sync-server is not built");
    const v = copyVault("sync1");
    const port = 20000 + Math.floor(Math.random() * 20000);
    const data = join(base, "sync-server");
    const startServer = () => spawn(serverBin, ["--data", data, "--listen", `127.0.0.1:${port}`], { env: { ...env, TESSELLA_INVITE: "invite" }, stdio: "ignore" });
    let server = startServer();
    const health = async () => (await fetch(`http://127.0.0.1:${port}/v1/health`).catch(() => null))?.ok === true;
    try {
      await until("server", health, 15000);
      await launch(join(v, "Accueil.md"));
      await openPanel("left", "sync");
      await until("set-up button", () => a.exec("return [...document.querySelectorAll('.sync-panel button')].some(b => b.textContent === 'Set up sync for this vault')"));
      await a.exec("[...document.querySelectorAll('.sync-panel button')].find(b => b.textContent === 'Set up sync for this vault').click(); return true;");
      await until("form", () => a.exec("return document.querySelector('.sync-form') !== null"));
      const pass = await a.exec("return document.querySelectorAll('.sync-form input')[1].value");
      await a.exec("const f = document.querySelector('.sync-form'); const i = f.querySelectorAll('input'); i[2].value = arguments[0]; i[3].value = 'invite'; f.querySelector('input[type=checkbox]').checked = false; return true;", `http://127.0.0.1:${port}`);
      await a.click(".sync-form .primary");
      await until("first sync", () => a.exec("return document.querySelector('.sync-panel .sync-state')?.textContent.startsWith('Synced')"), 30000);
      const code = await a.exec("return document.querySelector('.sync-panel textarea').value");
      const other = join(base, "sync2");
      mkdirSync(other);
      const env2 = { ...env, XDG_DATA_HOME: join(base, "data2"), XDG_CACHE_HOME: join(base, "cache2"), TESSELLA_PASSPHRASE: pass };
      const cli = (...x) => execFileSync(app, ["sync", ...x], { env: env2, encoding: "utf8" });
      cli("join", other, "--code", code, "--device", "second");
      cli("now", other);
      // Both go offline, then change the same line differently.
      server.kill();
      await until("server down", async () => !(await health()));
      const note = "Lectures/Livres.md";
      const first = readFileSync(join(other, note), "utf8").split("\n")[0];
      writeFileSync(join(other, note), readFileSync(join(other, note), "utf8").replace(first, `${first} (second appareil)`));
      await switchTo("Livres", "Livres");
      await a.exec("const c = document.querySelector('.note-view:not([hidden]) .cm-content'); c.focus(); return true;");
      await a.chord([KEY.CTRL], "");
      await a.keys("\uE010", " (cet appareil)");
      await until("saved here", () => readFileSync(join(v, note), "utf8").includes("(cet appareil)"));
      // Back online: both sync, twice, so that each sees the other.
      server = startServer();
      await until("server back", health, 15000);
      cli("now", other);
      await openPanel("left", "sync");
      for (let round = 0; round < 2; round++) {
        await until("sync now", () => a.exec("return [...document.querySelectorAll('.sync-panel button')].some(b => b.textContent === 'Sync now' && !b.disabled)"), 30000);
        await a.exec("[...document.querySelectorAll('.sync-panel button')].find(b => b.textContent === 'Sync now').click(); return true;");
        await sleep(3000);
        cli("now", other);
      }
      const gather = (dir) => Object.keys(hashes(dir)).filter((p) => p.startsWith("Lectures/")).map((p) => readFileSync(join(dir, p), "utf8")).join("\n");
      const here = gather(v);
      const there = gather(other);
      for (const [where, t] of [["this device", here], ["second device", there]]) {
        if (!t.includes("(cet appareil)") || !t.includes("(second appareil)")) throw new Error(`${where} lost a version: ${t.slice(0, 300)}`);
      }
      const same = readFileSync(join(v, note), "utf8") === readFileSync(join(other, note), "utf8");
      await a.shot(join(shots, "5-sync.png"));
      return { bothVersionsOnBothDevices: true, sameNoteOnBoth: same, files: Object.keys(hashes(v)).filter((p) => p.startsWith("Lectures/")) };
    } finally {
      server.kill();
    }
  });

  // 6 ──────────────────────────────────────────────────────────────────────
  await journey(6, "find and open one note among 100 000, keyboard only", async () => {
    const big = "/tmp/vault-100000";
    if (!existsSync(join(big, "manifest.json"))) throw new Error("no 100 000-note vault (tessella-bench gen)");
    const all = execFileSync("find", [big, "-name", "*.md", "-path", "*/d7/*"], { encoding: "utf8", maxBuffer: 64 << 20 }).trim().split("\n");
    const target = all[Math.floor(all.length / 2)];
    const before = createHash("sha256").update(readFileSync(target)).digest("hex");
    const t0 = Date.now();
    if (a) await a.close();
    a = null;
    a = await openApp(app, [big], { width: 1280, height: 800 });
    await until("vault open", () => a.exec("return document.querySelector('.tree') !== null || document.querySelector('.empty-state') !== null"), 180000);
    const ready = Date.now() - t0;
    const title = basename(target, ".md");
    const times = [];
    for (let i = 0; i < 5; i++) {
      const s = Date.now();
      await switchTo(title, title);
      times.push(Date.now() - s);
      await a.chord([KEY.CTRL], "w");
      await sleep(300);
    }
    // Full-text search, keyboard only: a word found in exactly one note.
    await a.chord([KEY.CTRL, KEY.SHIFT], "f");
    await until("search field", () => a.exec("return document.activeElement?.matches('input')"));
    await a.keys("zxqrareone");
    await until("one result", () => a.exec("return document.querySelectorAll('.panel-results .result').length >= 1"), 15000);
    await a.shot(join(shots, "6-search.png"));
    const after = createHash("sha256").update(readFileSync(target)).digest("hex");
    if (before !== after) throw new Error("the note changed");
    return { notes: 100000, openMs: ready, switcherMs: times, note: relative(big, target) };
  });

  // 7 ──────────────────────────────────────────────────────────────────────
  await journey(7, "export to PDF and to a static site: images, links, maths", async () => {
    const v = copyVault("export");
    await launch(join(v, "Accueil.md"));
    const pdf = join(base, "Accueil export.pdf");
    await command("Export the note to PDF…");
    // The save dialog is GTK's own: answer it like a user, with the keyboard.
    const win = await until("save dialog", () => {
      try {
        return execFileSync("xdotool", ["search", "--name", "Export to PDF"], { encoding: "utf8" }).trim().split("\n")[0];
      } catch {
        return null;
      }
    }, 15000);
    // Under Xvfb there is no window manager to activate a window: give it the keyboard.
    execFileSync("xdotool", ["windowfocus", "--sync", win]);
    await sleep(500);
    execFileSync("xdotool", ["key", "--window", win, "ctrl+a"]);
    execFileSync("xdotool", ["type", "--window", win, "--delay", "20", pdf]);
    execFileSync("xdotool", ["key", "--window", win, "Return"]);
    await until("PDF written", () => existsSync(pdf) && statSync(pdf).size > 1000, 60000);
    await until("notice", () => a.exec("return [...document.querySelectorAll('.notices > *')].some((n) => n.textContent.startsWith('Exported to'))"), 10000);
    const text = execFileSync("pdftotext", ["-layout", pdf, "-"], { encoding: "utf8" });
    const images = execFileSync("pdfimages", ["-list", pdf], { encoding: "utf8" }).trim().split("\n").length - 2;
    const checks = {
      title: text.includes("Accueil"),
      linkText: text.includes("Plan Atlas"),
      // The vault's maths: a² + b² = c² inline, an integral in a block.
      maths: /a\s*\+\s*b\s*=\s*c/.test(text) && text.includes("∫"),
      images: images >= 1,
      // WebKit's printing makes no clickable links: a web link carries its address in the text.
      webLinks: text.includes("https://example.org"),
      hyphens: text.includes("2026-12-14"),
      // A code block keeps its text, without its fence.
      code: text.includes("def bonjour") && text.includes('"salut"') && !text.includes("```"),
      // A callout keeps its title and body, without its [!type] marker.
      callouts: text.includes("Bon à savoir") && text.includes("leur mise en forme") && !text.includes("[!note]"),
      noMarkdownLeft: !text.includes("[[") && !text.includes("$$"),
    };
    // Static site of the whole vault.
    const site = join(base, "site");
    await command("Publish as a static site…");
    await until("publish form", () => a.exec("return document.querySelector('.publish-form') !== null"));
    await a.exec("const r = [...document.querySelectorAll('.publish-form input[type=radio]')].find((x) => x.value === 'all'); r.click(); const i = document.querySelector('.publish-form input[id$=dir]'); i.value = arguments[0]; i.dispatchEvent(new Event('input')); return true;", site);
    await until("enabled", () => a.exec("return document.querySelector('.publish-form .primary')?.disabled === false"));
    await a.click(".publish-form .primary");
    await until("published", () => a.exec("return /^Published/.test(document.querySelector('.publish-result')?.textContent ?? '')"), 60000);
    await a.keys(ESC);
    const page = readFileSync(join(site, "Accueil.html"), "utf8");
    const pages = Object.keys(hashes(site)).filter((p) => p.endsWith(".html"));
    const dead = [];
    for (const p of pages) {
      const html = readFileSync(join(site, p), "utf8");
      // Real link attributes only, not data-href.
      for (const m of html.matchAll(/(?<![\w-])(?:href|src)="([^"#?:]+)(?:[#?][^"]*)?"/g)) {
        const target = decodeURIComponent(m[1]);
        if (!existsSync(join(site, dirname(p), target))) dead.push(`${p} → ${target}`);
      }
    }
    Object.assign(checks, {
      siteImage: /<img[^>]+src="[^"]*carte\.png"/.test(page),
      // Maths are drawn in the browser: the page marks them and the site carries KaTeX and loads it.
      siteMaths: page.includes('class="math math-inline"') && existsSync(join(site, "_site/katex.js")) && readFileSync(join(site, "_site/site.js"), "utf8").includes("katex.js"),
      siteDeadLinks: dead.length === 0,
    });
    cpSync(pdf, join(shots, "7-Accueil.pdf"));
    cpSync(site, join(shots, "7-site"), { recursive: true });
    const failed = Object.entries(checks).filter(([, ok]) => !ok).map(([k]) => k);
    if (failed.length) throw new Error(`failed: ${failed.join(", ")}${dead.length ? `; dead: ${dead.slice(0, 5).join("; ")}` : ""}`);
    return { checks, pdfBytes: statSync(pdf).size, pdfImages: images, sitePages: pages.length };
  });

  // 8 ──────────────────────────────────────────────────────────────────────
  await journey(8, "an Obsidian vault's own settings are followed, .obsidian/ never written", async () => {
    const v = copyVault("obsidian-settings");
    // Values that the vault's layout alone could not suggest.
    writeFileSync(join(v, ".obsidian/app.json"), JSON.stringify({ alwaysUpdateLinks: true, attachmentFolderPath: "./fichiers", useMarkdownLinks: true, newFileLocation: "folder", newFileFolderPath: "Boîte" }, null, 2));
    writeFileSync(join(v, ".obsidian/daily-notes.json"), JSON.stringify({ folder: "Agenda/Jours", format: "DD-MM-YYYY", template: "Gabarits/Matin" }, null, 2));
    writeFileSync(join(v, ".obsidian/templates.json"), JSON.stringify({ folder: "Gabarits" }, null, 2));
    mkdirSync(join(v, "Gabarits"));
    writeFileSync(join(v, "Gabarits/Matin.md"), "# Matin du {{date:DD/MM/YYYY}}\n\nObjectif du jour :\n");
    const dot = (h) => Object.fromEntries(Object.entries(h).filter(([p]) => p.startsWith(".obsidian/")));
    const before = dot(hashes(v));
    await launch(join(v, "Accueil.md"));
    // The daily note goes where the vault says, from its template.
    await command("Open today's daily note");
    const d = new Date();
    const day = `${String(d.getDate()).padStart(2, "0")}-${String(d.getMonth() + 1).padStart(2, "0")}-${d.getFullYear()}`;
    const daily = join(v, "Agenda/Jours", `${day}.md`);
    await until("daily note", () => existsSync(daily) && readFileSync(daily, "utf8").includes("Objectif du jour"), 10000);
    // A new note goes to the vault's folder of new notes.
    await a.keys("^n");
    await until("name field", () => a.exec("return document.activeElement?.classList.contains('modal-input')"));
    await a.keys("^a", "Idée du jour", KEY.ENTER);
    await until("new note", () => existsSync(join(v, "Boîte/Idée du jour.md")), 10000);
    // An attachment goes beside the note, with a Markdown link.
    const link = await a.execAsync(`const done = arguments[arguments.length - 1];
      window.__TAURI_INTERNALS__.invoke("attach", new Uint8Array([137, 80, 78, 71]), { headers: { "x-tessella-note": encodeURIComponent("Boîte/Idée du jour.md"), "x-tessella-name": "photo.png" } }).then((r) => done(r.link), (e) => done("error " + e));`);
    if (!existsSync(join(v, "Boîte/fichiers/photo.png"))) throw new Error(`attachment not in Boîte/fichiers: ${link}`);
    if (!/^!\[[^\]]*\]\(fichiers\/photo\.png\)$/.test(link)) throw new Error(`not a Markdown link: ${link}`);
    const set = await a.execAsync("const done = arguments[arguments.length - 1]; window.__TAURI_INTERNALS__.invoke('vault_settings_get').then(done, (e) => done(String(e)));");
    if (set.templates?.folder !== "Gabarits") throw new Error(`templates folder: ${set.templates?.folder}`);
    await a.close();
    a = null;
    await sleep(1500);
    const after = dot(hashes(v));
    const changed = Object.keys({ ...before, ...after }).filter((k) => before[k] !== after[k]);
    if (changed.length) throw new Error(`.obsidian/ changed: ${changed.join(", ")}`);
    return { daily: relative(v, daily), newNote: "Boîte/Idée du jour.md", attachment: "Boîte/fichiers/photo.png", link, templatesFolder: set.templates.folder, obsidianFiles: Object.keys(before).length, obsidianSha256: before };
  });
} finally {
  if (a) await a.close();
  driver.stop();
  writeFileSync(outFile, JSON.stringify({ app, at: new Date().toISOString(), results }, null, 2));
  const ok = results.filter((r) => r.ok).length;
  console.log(`\n${ok}/${results.length} journeys passed`);
  rmSync(base, { recursive: true, force: true });
  process.exitCode = ok === results.length ? 0 : 1;
}
