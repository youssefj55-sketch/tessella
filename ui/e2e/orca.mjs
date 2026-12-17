// What a screen reader such as Orca gets from Tessella: the AT-SPI tree of the
// running app, read on several screens, with every control that has no name.
//
//   dbus-run-session -- xvfb-run -a -s "-screen 0 1920x1080x24" \
//     node ui/e2e/orca.mjs [path/to/tessella]
//
// Writes bench-results/orca-names.json. Needs python3.12 with gi (AT-SPI).

import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { KEY, openApp, sleep, startDriver, until } from "./harness.mjs";

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const app = resolve(process.argv[2] ?? join(repo, "target/release/tessella"));
const base = mkdtempSync(join(tmpdir(), "tessella-orca-"));
const vault = join(base, "vault");
execFileSync("node", [join(repo, "scripts/rich-vault.mjs"), vault]);
for (const d of ["config/tessella", "cache", "data"]) mkdirSync(join(base, d), { recursive: true });
const lang = process.env.ORCA_LANG ?? "fr";
writeFileSync(join(base, "config/tessella/settings.json"), JSON.stringify({ theme: "light", language: lang, recentVaults: [] }));
const env = { ...process.env, XDG_CONFIG_HOME: join(base, "config"), XDG_CACHE_HOME: join(base, "cache"), XDG_DATA_HOME: join(base, "data") };
delete env.NO_AT_BRIDGE;
const driver = await startDriver(env);
const report = {};
const read = () => JSON.parse(execFileSync("python3.12", [join(repo, "scripts/a11y/atspi_names.py"), "tessella"], { encoding: "utf8", env }).trim().split("\n").pop());
try {
  const a = await openApp(app, [join(vault, "Accueil.md")]);
  try {
    await until("note", () => a.exec("return document.querySelector('.tab[aria-selected=true]') !== null"), 30000);
    await sleep(1500);
    const palette = async (open) => {
      await a.keys("^k");
      await until("palette", () => a.exec("return document.querySelector('.modal input') !== null"));
      if (open) {
        await a.keys(open);
        await until("option", () => a.exec("return document.querySelector('.modal [role=option][aria-selected=true]') !== null"));
        await a.keys(KEY.ENTER);
      }
      await sleep(800);
    };
    report["main window, right panel"] = (await a.exec("const b = [...document.querySelectorAll('.tabstrip .sidebar-toggle')].pop(); if (b && b.getAttribute('aria-pressed') !== 'true') b.click(); return true;"), await sleep(800), read());
    await palette(null);
    report["command palette"] = read();
    await a.keys(KEY.ESCAPE);
    await sleep(300);
    await a.chord([KEY.CTRL], ",");
    await until("settings", () => a.exec("return document.querySelector('.settings') !== null"));
    await sleep(800);
    report["settings"] = read();
  } finally {
    await a.close();
  }
} finally {
  driver.stop();
  rmSync(base, { recursive: true, force: true });
}
const summary = Object.fromEntries(Object.entries(report).map(([k, r]) => [k, { objects: r.objects, controls: r.controls, nameless: r.nameless?.length ?? r.error }]));
console.log(JSON.stringify(summary, null, 1));
for (const [k, r] of Object.entries(report)) for (const n of r.nameless ?? []) console.log("NAMELESS", k, n.role, n.path);
writeFileSync(join(repo, `bench-results/orca-names${lang === "fr" ? "" : "-" + lang}.json`), JSON.stringify({ date: new Date().toISOString(), language: lang, method: "AT-SPI tree read with python3.12 gi Atspi, the interface Orca uses", report }, null, 1) + "\n");
