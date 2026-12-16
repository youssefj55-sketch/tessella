// Truth audit: runs every command of the palette in the real application,
// one after the other, the way a user does (Ctrl+K, the command's name,
// Enter), and records what changed: a dialog, a panel, a tab, a file in the
// vault, a notice, or nothing. Script errors in the page are recorded too.
//
//   dbus-run-session -- xvfb-run -a node ui/e2e/audit.mjs [path/to/tessella] [out.json]
//
// It works on a fresh rich vault (scripts/rich-vault.mjs). Commands that close
// the vault or delete a note run last. A command whose effect is a native
// GTK dialog cannot be seen through WebDriver: the record says so.

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { KEY, openApp, sleep, startDriver, until } from "./harness.mjs";

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const app = resolve(process.argv[2] ?? join(repo, "target/release/tessella"));
const outFile = resolve(process.argv[3] ?? join(repo, "target/audit/commands.json"));
const shots = join(dirname(outFile), "commands");
mkdirSync(shots, { recursive: true });

const base = mkdtempSync(join(tmpdir(), "tessella-audit-"));
const vault = join(base, "vault");
for (const d of ["config", "cache", "data"]) mkdirSync(join(base, d), { recursive: true });
execFileSync("node", [join(repo, "scripts/rich-vault.mjs"), vault]);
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
writeFileSync(join(base, "gitconfig"), "[user]\n\tname = Audit\n\temail = audit@example.invalid\n[init]\n\tdefaultBranch = main\n");

/** Path → SHA-256 of every file of the vault. */
function hashes() {
  const out = {};
  (function walk(d) {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (statSync(p).isFile()) out[relative(vault, p)] = createHash("sha256").update(readFileSync(p)).digest("hex").slice(0, 12);
    }
  })(vault);
  return out;
}
function fileDiff(a, b) {
  const added = Object.keys(b).filter((k) => !(k in a));
  const removed = Object.keys(a).filter((k) => !(k in b));
  const changed = Object.keys(b).filter((k) => k in a && a[k] !== b[k]);
  return { added, removed, changed };
}

const STATE = `
const vis = (el) => !!el && !el.closest('[hidden]') && el.getClientRects().length > 0;
const txt = (el) => (el?.textContent ?? '').replace(/\\s+/g, ' ').trim().slice(0, 80);
return {
  dialogs: [...document.querySelectorAll('[role=dialog], .modal')].filter(vis).map((m) => m.getAttribute('aria-label') || txt(m.querySelector('h1,h2,.modal-title')) || m.className),
  menu: [...document.querySelectorAll('[role=menu], .menu')].filter(vis).length,
  tabs: [...document.querySelectorAll('.tabstrip .tab')].map(txt),
  active: txt(document.querySelector('.tab[aria-selected=true]')),
  panels: [...document.querySelectorAll('[id^=panel-]')].filter(vis).map((p) => p.id),
  sidebars: [...document.querySelectorAll('.sidebar')].map((x) => (x.hidden ? 'hidden' : 'shown')).join(','),
  panes: document.querySelectorAll('.pane').length,
  root: document.documentElement.className + ' ' + JSON.stringify(document.documentElement.dataset) + ' ' + document.documentElement.style.cssText,
  body: document.body.className,
  views: [...document.querySelectorAll('.pane [class*=view]')].filter(vis).map((v) => v.className).slice(0, 6),
  notices: [...document.querySelectorAll('.notices > *')].map(txt),
  errors: (window.__auditErrors ?? []).slice(),
  doc: document.querySelector('.cm-content')?.textContent?.length ?? -1,
  title: document.title,
};`;

const results = [];
const driver = await startDriver(env);
let a;
try {
  a = await openApp(app, [join(vault, "Accueil.md")]);
  await until("note open", () => a.exec("return document.querySelector('.tab[aria-selected=true]')?.textContent"), 20000);
  const hook = `if (!window.__auditErrors) { window.__auditErrors = [];
    addEventListener('error', (e) => window.__auditErrors.push(String(e.message)));
    addEventListener('unhandledrejection', (e) => window.__auditErrors.push('rejection: ' + String(e.reason?.message ?? e.reason)));
    const ce = console.error; console.error = (...x) => { window.__auditErrors.push('console: ' + x.map(String).join(' ').slice(0, 200)); ce(...x); }; } return true;`;
  await a.exec(hook);

  // Every command name, from the palette itself (empty query lists them all).
  await a.keys("^k");
  await until("palette", () => a.exec("return document.querySelector('.modal.palette .modal-list') !== null"));
  await sleep(400);
  const names = await a.exec(
    "return [...document.querySelectorAll('.modal.palette .modal-list [role=option]')].filter((o) => o.querySelector('.icon-command')).map((o) => ({ label: o.querySelector('.bar-label')?.textContent ?? '' }))",
  );
  await a.keys(KEY.ESCAPE);
  const groups = await a.exec("return [...document.querySelectorAll('.modal-group')].map((g) => g.textContent)").catch(() => []);
  const commandNames = names.map((n) => n.label).filter(Boolean);
  console.log(`  ${commandNames.length} entries in the palette (groups: ${groups.join(", ")})`);

  // Commands that end the session's state run last: a new window, deleting the note, closing the vault.
  const rank = (n) => (/close the vault|fermer le coffre/i.test(n) ? 3 : /delete|supprimer/i.test(n) ? 2 : /new window|nouvelle fenêtre/i.test(n) ? 1 : 0);
  const order = [...commandNames].sort((x, y) => rank(x) - rank(y));
  for (const name of order) {
    // Back to a known place: the home note in the first pane, nothing open over it.
    for (let i = 0; i < 3; i++) await a.keys(KEY.ESCAPE).catch(() => undefined);
    await a.exec(hook);
    // Commands about a note need a note in front: bring the home note back.
    if ((await a.exec("return document.querySelector('.tab[aria-selected=true] .tab-title')?.textContent ?? ''")) !== "Accueil") {
      await a.keys("^o");
      await until("switcher", () => a.exec("return document.querySelector('.modal input') !== null"), 4000).catch(() => undefined);
      await a.keys("Accueil");
      await until("Accueil listed", () => a.exec("return document.querySelector('[role=option][aria-selected=true]')?.textContent.includes('Accueil')"), 4000).catch(() => undefined);
      await a.keys(KEY.ENTER);
      await until("Accueil open", () => a.exec("return document.querySelector('.tab[aria-selected=true] .tab-title')?.textContent === 'Accueil'"), 4000).catch(() => undefined);
      await a.exec("document.querySelector('.note-view:not([hidden]) .cm-content')?.focus(); return true;").catch(() => undefined);
    }
    const before = await a.exec(STATE);
    const filesBefore = hashes();
    let opened = false;
    try {
      await a.keys("^k");
      await until("palette", () => a.exec("return document.querySelector('.modal.palette input') !== null"), 4000);
      await a.exec("const i = document.querySelector('.modal.palette input'); i.value = arguments[0]; i.dispatchEvent(new Event('input', { bubbles: true })); return true;", name);
      await until(`"${name}" listed`, () => a.exec("return [...document.querySelectorAll('.modal.palette [role=option] .bar-label')].some((l) => l.textContent === arguments[0])", name), 4000);
      // Choose that exact entry: arrow down to it, then Enter.
      const idx = await a.exec("return [...document.querySelectorAll('.modal.palette [role=option]')].findIndex((o) => o.querySelector('.bar-label')?.textContent === arguments[0])", name);
      for (let i = 0; i < idx; i++) await a.keys(KEY.DOWN);
      await a.keys(KEY.ENTER);
      opened = true;
    } catch (e) {
      results.push({ name, error: `could not run from the palette: ${e.message}` });
      console.log(`  ??   ${name}: ${e.message}`);
      continue;
    }
    await sleep(1500);
    const after = await a.exec(STATE).catch((e) => ({ unreachable: String(e) }));
    const files = fileDiff(filesBefore, hashes());
    const changed = Object.keys(after).filter((k) => k !== "errors" && JSON.stringify(after[k]) !== JSON.stringify(before[k]));
    const newErrors = (after.errors ?? []).slice(before.errors?.length ?? 0);
    const handles = await fetch(`http://127.0.0.1:4444/session/${a.sid}/window/handles`).then((r) => r.json()).then((j) => j.value.length).catch(() => 1);
    const effect = { changed: Object.fromEntries(changed.map((k) => [k, { before: before[k], after: after[k] }])), files, windows: handles, errors: newErrors };
    const visible = changed.length > 0 || files.added.length + files.removed.length + files.changed.length > 0 || handles > 1;
    results.push({ name, ran: opened, visible, effect });
    const slug = name.replace(/[^\p{L}\p{N}]+/gu, "-").slice(0, 60);
    await a.shot(join(shots, `${String(results.length).padStart(3, "0")}-${slug}.png`)).catch(() => undefined);
    console.log(`  ${visible ? "ok  " : "NONE"} ${name}${newErrors.length ? `  ERRORS ${newErrors.join(" | ")}` : ""}  [${changed.join(",")}${files.added.length ? ` +${files.added.join(",")}` : ""}${files.changed.length ? ` ~${files.changed.join(",")}` : ""}${files.removed.length ? ` -${files.removed.join(",")}` : ""}]`);
    // A second window: close it and come back to the first.
    if (handles > 1) {
      const all = await fetch(`http://127.0.0.1:4444/session/${a.sid}/window/handles`).then((r) => r.json());
      const main = all.value[0];
      for (const h of all.value.slice(1)) {
        await fetch(`http://127.0.0.1:4444/session/${a.sid}/window`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ handle: h }) });
        await fetch(`http://127.0.0.1:4444/session/${a.sid}/window`, { method: "DELETE" });
      }
      await fetch(`http://127.0.0.1:4444/session/${a.sid}/window`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ handle: main }) });
    }
  }
} finally {
  writeFileSync(outFile, JSON.stringify({ app, at: new Date().toISOString(), vault, results }, null, 2));
  console.log(`  ${results.filter((r) => r.visible).length} of ${results.length} commands had a visible effect; record in ${outFile}`);
  await a?.close();
  driver.stop();
}
