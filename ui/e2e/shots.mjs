// Design captures: the same four screens in both themes and both window
// sizes, on the rich Obsidian-format vault (scripts/rich-vault.mjs):
//   rich    a note with properties, callouts, tables, maths, tasks, images;
//   empty   an empty note;
//   long    a note with a very long name, deep in nested folders;
//   tree    nested folders opened in the file list, the right panel shown.
//
//   dbus-run-session -- xvfb-run -a -s "-screen 0 1920x1080x24" \
//     node ui/e2e/shots.mjs [path/to/tessella] [out-dir]
//
// Files: <out-dir>/<theme>-<width>x<height>-<screen>.png

import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { KEY, openApp, sleep, startDriver, until } from "./harness.mjs";

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const app = resolve(process.argv[2] ?? join(repo, "target/release/tessella"));
const out = resolve(process.argv[3] ?? join(repo, "target/shots"));
mkdirSync(out, { recursive: true });
const sizes = (process.env.SHOT_SIZES ?? "1280x800,1920x1080").split(",").map((s) => s.split("x").map(Number));
const themes = (process.env.SHOT_THEMES ?? "light,dark").split(",");

const base = mkdtempSync(join(tmpdir(), "tessella-shots-"));
const vault = join(base, "vault");
execFileSync("node", [join(repo, "scripts/rich-vault.mjs"), vault]);
for (const d of ["config/tessella", "cache", "data"]) mkdirSync(join(base, d), { recursive: true });
const env = { ...process.env, XDG_CONFIG_HOME: join(base, "config"), XDG_CACHE_HOME: join(base, "cache"), XDG_DATA_HOME: join(base, "data"), WEBKIT_DISABLE_COMPOSITING_MODE: "1", LANG: "fr_FR.UTF-8" };
const driver = await startDriver(env);
const LONG = "Projets/Archives/2025/Été/Un titre de note vraiment très long qui ne tient pas sur une seule ligne de la liste des fichiers.md";

try {
  for (const theme of themes) {
    for (const [w, h] of sizes) {
      writeFileSync(join(base, "config/tessella/settings.json"), JSON.stringify({ theme, language: "fr", recentVaults: [] }));
      const a = await openApp(app, [join(vault, "Accueil.md")], { width: w, height: h });
      const shot = async (name) => {
        await sleep(700);
        await a.exec("document.activeElement?.blur?.(); return true;");
        await a.shot(join(out, `${theme}-${w}x${h}-${name}.png`));
      };
      try {
        await until("note", () => a.exec("return document.querySelector('.tab[aria-selected=true] .tab-title')?.textContent === 'Accueil'"), 30000);
        await until("theme", () => a.exec("return document.documentElement.dataset.theme === arguments[0]", theme));
        await shot("rich");
        const open = async (path) => {
          await a.keys("^o");
          await a.keys(path.replace(/\.md$/, "").split("/").pop().slice(0, 40));
          await until("option", () => a.exec("return document.querySelector('.modal [role=option][aria-selected=true]') !== null"));
          await a.keys(KEY.ENTER);
          await until("opened", () => a.exec("return document.querySelector('.tab[aria-selected=true]')?.title?.includes(arguments[0]) || document.querySelector('.tab[aria-selected=true] .tab-title')?.textContent === arguments[1]", path, path.split("/").pop().replace(/\.md$/, "")), 10000);
        };
        await open("Sans titre.md");
        await shot("empty");
        await open(LONG);
        await shot("long");
        // Open every folder of the list, and the right panel.
        for (let i = 0; i < 6; i++) await a.exec("document.querySelectorAll('.tree [aria-expanded=false]').forEach((x) => x.click()); return true;");
        await a.exec("const b = [...document.querySelectorAll('.tabstrip .sidebar-toggle')].pop(); if (b?.getAttribute('aria-pressed') === 'false') b.click(); return true;");
        await shot("tree");
      } finally {
        await a.close();
      }
    }
  }
} finally {
  driver.stop();
  rmSync(base, { recursive: true, force: true });
}
console.log(`captures in ${out}`);
