// The final captures, in the light and the dark theme, on the same well-filled
// note of the rich vault (scripts/rich-vault.mjs), with no menu left open:
// editor, reading, empty note, search, graph, Canvas, every settings category,
// palette, the four views of a .tql file (table, cards, kanban, calendar),
// history, calendar, link preview on hover, focus mode, link suggestions,
// sync (with a real tessella-sync-server) and Git (a real repository).
//
//   WD_PORT=4450 dbus-run-session -- xvfb-run -a -s "-screen 0 1280x800x24" \
//     node ui/e2e/final-shots.mjs [path/to/tessella] [out-dir]
//
// Files: <out-dir>/<theme>-NN-<screen>.png, and <out-dir>/list.json.

import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { KEY, openApp, sleep, startDriver, until, wd } from "./harness.mjs";

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const app = resolve(process.argv[2] ?? join(repo, "target/release/tessella"));
const out = resolve(process.argv[3] ?? join(repo, "target/final-shots"));
const serverBin = process.env.SYNC_SERVER ?? join(repo, "target/release/tessella-sync-server");
mkdirSync(out, { recursive: true });
const themes = (process.env.SHOT_THEMES ?? "light,dark").split(",");
const taken = [];
const failed = [];

for (const theme of themes) {
  const base = mkdtempSync(join(tmpdir(), `tessella-final-${theme}-`));
  const vault = join(base, "vault");
  execFileSync("node", [join(repo, "scripts/rich-vault.mjs"), vault]);
  mkdirSync(join(vault, "Suivi"), { recursive: true });
  const states = ["à faire", "en cours", "fini"];
  const now = new Date();
  const ym = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
  for (let i = 1; i <= 6; i++) writeFileSync(join(vault, `Suivi/Tâche ${i}.md`), `---\nstatut: ${states[i % 3]}\néchéance: ${ym}-${String(3 + i * 3).padStart(2, "0")}\n---\n# Tâche ${i}\n`);
  writeFileSync(
    join(vault, "Vues.tql"),
    [
      '// view: table\n// name: Tableau\nTABLE statut, échéance FROM "Suivi"',
      '// view: cards\n// name: Cartes\nTABLE statut, échéance FROM "Suivi"',
      '// view: kanban\n// name: Kanban\n// columns: à faire, en cours, fini\nTABLE échéance FROM "Suivi" GROUP BY statut',
      '// view: calendar\n// name: Calendrier\nTABLE statut, échéance FROM "Suivi"',
    ].join("\n---\n") + "\n",
  );
  // A real Git repository with one commit, then one change waiting.
  const git = (...a) => execFileSync("git", a, { cwd: vault, env: { ...process.env, GIT_CONFIG_GLOBAL: join(base, "gitconfig"), GIT_CONFIG_NOSYSTEM: "1" }, stdio: "ignore" });
  writeFileSync(join(base, "gitconfig"), "[user]\n\tname = Capture\n\temail = capture@example.invalid\n[init]\n\tdefaultBranch = main\n");
  git("init");
  git("add", "-A");
  git("commit", "-m", "Premier état du coffre");
  writeFileSync(join(vault, "Lectures/Livres.md"), readFileSync(join(vault, "Lectures/Livres.md"), "utf8") + "\n- Un livre de plus.\n");
  for (const d of ["config/tessella", "cache", "data"]) mkdirSync(join(base, d), { recursive: true });
  writeFileSync(join(base, "config/tessella/settings.json"), JSON.stringify({ theme, language: "fr", recentVaults: [{ path: vault, openedAt: Date.now() }] }));
  const env = {
    ...process.env,
    XDG_CONFIG_HOME: join(base, "config"),
    XDG_CACHE_HOME: join(base, "cache"),
    XDG_DATA_HOME: join(base, "data"),
    GIT_CONFIG_GLOBAL: join(base, "gitconfig"),
    GIT_CONFIG_NOSYSTEM: "1",
    WEBKIT_DISABLE_COMPOSITING_MODE: "1",
    LANG: "C.UTF-8",
  };
  const port = 20000 + Math.floor(Math.random() * 20000);
  const server = existsSync(serverBin) ? spawn(serverBin, ["--data", join(base, "server"), "--listen", `127.0.0.1:${port}`], { env: { ...env, TESSELLA_INVITE: "invite" }, stdio: "ignore" }) : null;
  const driver = await startDriver(env);
  let a = null;
  let n = 0;
  try {
    a = await openApp(app, [join(vault, "Accueil.md")], { width: 1280, height: 800 });
    await until("note", () => a.exec("return document.querySelector('.tab[aria-selected=true] .tab-title')?.textContent === 'Accueil'"), 30000);
    await sleep(1200);
    const VIEW = ".note-view:not([hidden])";
    const nothingOpen = async () => {
      for (let i = 0; i < 4 && (await a.exec("return document.querySelector('.modal, .menu, .cm-tooltip-autocomplete') !== null")); i++) {
        await a.keys(KEY.ESCAPE);
        await sleep(250);
      }
    };
    const shot = async (name, { keepMenus = false, keepFocus = false } = {}) => {
      if (!keepMenus) await nothingOpen();
      if (!keepFocus) await a.exec("if (!document.activeElement?.closest('.modal')) document.activeElement?.blur(); return true;");
      await sleep(500);
      const file = `${theme}-${String(++n).padStart(2, "0")}-${name}.png`;
      await a.shot(join(out, file));
      taken.push(file);
    };
    const step = async (name, fn) => {
      try {
        await fn();
      } catch (e) {
        failed.push(`${theme} ${name}: ${e.message}`);
        await nothingOpen().catch(() => undefined);
      }
    };
    const open = async (name) => {
      await nothingOpen();
      await a.exec("document.activeElement?.blur(); return true;");
      await a.keys("^o");
      await until("switcher", () => a.exec("return document.querySelector('.modal input') !== null"));
      await a.keys(name);
      await until("option", () => a.exec("return document.querySelector('.modal [role=option][aria-selected=true]') !== null"));
      await sleep(250);
      await a.keys(KEY.ENTER);
      await until("opened", () => a.exec("return document.querySelector('.modal') === null"), 10000);
      await sleep(900);
    };
    const command = async (text) => {
      await nothingOpen();
      await a.exec("document.activeElement?.blur(); return true;");
      await a.keys("^k");
      await until("palette", () => a.exec("return document.querySelector('.modal input') !== null"));
      await a.keys(text);
      await until("option", () => a.exec("return document.querySelector('.modal [role=option][aria-selected=true]') !== null"));
      await sleep(250);
      await a.keys(KEY.ENTER);
      await sleep(800);
    };
    const right = (on) => a.exec("const b = [...document.querySelectorAll('.tabstrip .sidebar-toggle')].pop(); if (b && (b.getAttribute('aria-pressed') === 'true') !== arguments[0]) b.click(); return true;", on);
    const leftPanel = async (id) => {
      if (await a.exec("return document.getElementById(arguments[0]) !== null", `tab-${id}`)) await a.click(`#tab-${id}`);
      else {
        await a.click("#more-left");
        await until(`${id} in the menu`, () => a.exec("return document.querySelector(`.menu [data-id=${arguments[0]}]`) !== null", id));
        await a.click(`.menu [data-id=${id}]`);
      }
      await until(`${id} shown`, () => a.exec("return document.getElementById(arguments[0]) !== null", `panel-${id}`));
      await sleep(600);
    };
    // Types words at the end of the first paragraph, saved, so that the history has versions.
    const typeInFirstParagraph = async (text) => {
      await a.exec(`const c = document.querySelector('${VIEW} .cm-content');
        const l = [...c.querySelectorAll(':scope > .cm-line')].find((x) => x.textContent.startsWith("Point d'entrée"));
        const w = document.createTreeWalker(l, NodeFilter.SHOW_TEXT); let t = null; while (w.nextNode()) t = w.currentNode;
        c.focus(); const s = getSelection(); s.removeAllRanges(); const r = document.createRange(); r.setStart(t, t.length); s.addRange(r); return true;`);
      await a.keys(text);
    };

    await right(false);
    await step("editeur", () => shot("editeur"));
    await step("lecture", async () => {
      await a.keys("^e");
      await sleep(800);
      await shot("lecture");
      await a.keys("^e");
      await sleep(500);
    });
    await step("note-vide", async () => {
      await open("Sans titre");
      await a.click(`${VIEW} .cm-content`);
      await shot("note-vide", { keepFocus: true });
    });
    await step("recherche", async () => {
      await a.exec("document.activeElement?.blur(); return true;");
      await a.chord([KEY.CTRL, KEY.SHIFT], "f");
      await sleep(300);
      await a.keys("atlas");
      await sleep(1500);
      await shot("recherche");
      await leftPanel("files");
    });
    await step("graphe", async () => {
      await open("Accueil");
      await a.exec("document.activeElement?.blur(); return true;");
      await a.keys("^g");
      await sleep(4500);
      await shot("graphe");
    });
    await step("canvas", async () => {
      await open("Tableau blanc");
      await sleep(800);
      await shot("canvas");
    });
    await step("reglages", async () => {
      await open("Accueil");
      await a.exec("document.activeElement?.blur(); return true;");
      await a.chord([KEY.CTRL], ",");
      await until("settings", () => a.exec("return document.querySelector('.settings-nav [role=tab]') !== null"));
      const cats = await a.exec("return [...document.querySelectorAll('.settings-nav [role=tab]')].map((t) => t.textContent.trim())");
      for (let i = 0; i < cats.length; i++) {
        await a.exec("document.querySelectorAll('.settings-nav [role=tab]')[arguments[0]].click(); return true;", i);
        await sleep(400);
        await shot(`reglages-${i + 1}-${cats[i].normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^A-Za-z0-9]+/g, "-").toLowerCase()}`, { keepMenus: true });
      }
      await nothingOpen();
    });
    await step("palette", async () => {
      await a.exec("document.activeElement?.blur(); return true;");
      await a.keys("^k");
      await until("palette", () => a.exec("return document.querySelector('.modal input') !== null"));
      await a.keys("ouv");
      await sleep(500);
      await shot("palette", { keepMenus: true, keepFocus: true });
      await nothingOpen();
    });
    await step("vues", async () => {
      await open("Vues");
      await until("view tabs", () => a.exec("return document.querySelectorAll('.view-tabs [role=tab]').length === 4"), 10000);
      const names = ["tableau", "cartes", "kanban", "calendrier"];
      for (let i = 0; i < 4; i++) {
        await a.exec("document.querySelectorAll('.view-tabs [role=tab]')[arguments[0]].click(); return true;", i);
        await sleep(800);
        await shot(`vue-${names[i]}`);
      }
    });
    await step("historique", async () => {
      await open("Accueil");
      await typeInFirstParagraph(" Relu ce matin.");
      await sleep(2500);
      await typeInFirstParagraph(" Plan à jour.");
      await sleep(2500);
      await right(true);
      await a.exec("document.getElementById('tab-history')?.click(); return true;");
      await until("history", () => a.exec("return !!document.querySelector('#panel-history:not([hidden]) .result-line')"), 10000);
      await sleep(600);
      await shot("historique");
    });
    await step("calendrier", async () => {
      await command("calendrier");
      await until("calendar", () => a.exec("return !!document.querySelector('#panel-calendar:not([hidden])')"), 8000);
      await sleep(500);
      await shot("calendrier");
      await right(false);
    });
    await step("survol", async () => {
      await open("Accueil");
      const at = await a.exec(`const e = document.querySelector('${VIEW} .cm-content [data-wikilink]'); if (!e) return null; const b = e.getBoundingClientRect(); return { x: Math.round(b.x + b.width / 2), y: Math.round(b.y + b.height / 2) }`);
      if (!at) throw new Error("no link to hover");
      await wd("POST", a.s("/actions"), { actions: [{ type: "pointer", id: "m", parameters: { pointerType: "mouse" }, actions: [{ type: "pointerMove", duration: 0, origin: "viewport", x: at.x, y: at.y }] }] });
      await until("preview", () => a.exec("const p = document.querySelector('.hover-preview'); return !!p && !p.hidden && !!p.querySelector('.hover-body')?.textContent"), 6000);
      await shot("survol", { keepMenus: true });
      await wd("POST", a.s("/actions"), { actions: [{ type: "pointer", id: "m", parameters: { pointerType: "mouse" }, actions: [{ type: "pointerMove", duration: 0, origin: "viewport", x: 640, y: 790 }] }] });
      await sleep(400);
    });
    await step("concentration", async () => {
      await typeInFirstParagraph(" Une phrase.");
      await until("focus", () => a.exec("return document.documentElement.classList.contains('focus-typing')"), 4000);
      await shot("concentration", { keepFocus: true });
      await typeInFirstParagraph("\uE003".repeat(" Une phrase.".length));
    });
    await step("suggestions", async () => {
      await open("Sans titre");
      await a.click(`${VIEW} .cm-content`);
      await a.keys("Voir [[Pla");
      await until("suggestions", () => a.exec("return document.querySelector('.cm-tooltip-autocomplete li') !== null"), 8000);
      await shot("suggestions", { keepMenus: true, keepFocus: true });
      await a.keys(KEY.ESCAPE);
      await a.chord([KEY.CTRL], "a");
      await a.keys("\uE017");
      await sleep(1500);
    });
    await step("synchro", async () => {
      if (!server) throw new Error("no tessella-sync-server");
      await open("Accueil");
      await leftPanel("sync");
      await until("set-up", () => a.exec("return document.querySelector('.sync-panel button.primary') !== null"));
      await a.exec("document.querySelector('.sync-panel button.primary').click(); return true;");
      await until("form", () => a.exec("return document.querySelector('.sync-form') !== null"));
      await a.exec("const f = document.querySelector('.sync-form'); const i = f.querySelectorAll('input'); i[2].value = arguments[0]; i[3].value = 'invite'; f.querySelector('input[type=checkbox]').checked = false; return true;", `http://127.0.0.1:${port}`);
      await a.click(".sync-form .primary");
      await until("synced", () => a.exec("return document.querySelector('.sync-panel .sync-state')?.textContent.startsWith('Synchronisé')"), 60000);
      await shot("synchro");
    });
    await step("git", async () => {
      await leftPanel("git");
      await until("git", () => a.exec("return !!document.querySelector('#panel-git .git-branch')"), 10000);
      await shot("git");
      await leftPanel("files");
    });
  } catch (e) {
    failed.push(`${theme}: ${e.message}`);
    if (a) await a.shot(join(out, `${theme}-ERROR.png`)).catch(() => undefined);
  } finally {
    if (a) await a.close().catch(() => undefined);
    driver.stop();
    server?.kill();
  }
}
writeFileSync(join(out, "list.json"), JSON.stringify({ app, taken, failed }, null, 2));
console.log(`${taken.length} captures in ${out}`);
console.log(failed.length ? `FAIL:\n${failed.join("\n")}` : "PASS");
process.exit(failed.length ? 1 : 0);
