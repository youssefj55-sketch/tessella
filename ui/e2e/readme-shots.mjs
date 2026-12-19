// The two captures of the README, on a small English vault, with the
// interface in English: the editor in the dark theme with the right panel
// open, and the reading view in the light theme. No menu is left open.
//
//   WD_PORT=4450 dbus-run-session -- xvfb-run -a -s "-screen 0 1280x800x24" \
//     node ui/e2e/readme-shots.mjs [path/to/tessella] [out-dir]
//
// Files: <out-dir>/editor-dark.png and <out-dir>/reading-light.png.

import { copyFileSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { KEY, openApp, sleep, startDriver, until } from "./harness.mjs";

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const app = resolve(process.argv[2] ?? join(repo, "target/release/tessella"));
const out = resolve(process.argv[3] ?? join(repo, "docs/screenshots"));
mkdirSync(out, { recursive: true });

function vaultAt(vault) {
  const note = (p, text) => {
    mkdirSync(dirname(join(vault, p)), { recursive: true });
    writeFileSync(join(vault, p), text);
  };
  mkdirSync(join(vault, "Attachments"), { recursive: true });
  copyFileSync(join(repo, "assets/logo.svg"), join(vault, "Attachments/tessella.svg"));
  note(
    "Home.md",
    `---
aliases: [Start]
tags: [index, project/active]
created: 2026-12-01
---
# Home

Everything starts here. See [[Projects/Garden plan|the garden plan]], my [[Reading list]] and today's note [[2026-12-19]].

> [!tip] Plain files
> Every note is a Markdown file in a folder you own.

## This week

- [x] Order seeds for the spring beds
- [ ] Sketch the new bed layout, see [[Projects/Garden plan#Layout]]
- [ ] Finish *The Overstory*

## Notes on watering

Soil loses water roughly as $E = k \\cdot (T - T_0)$, so beds dry faster on warm days.

\`\`\`python
def needs_water(moisture, threshold=0.3):
    return moisture < threshold
\`\`\`

![[Attachments/tessella.svg|120]]
`,
  );
  note(
    "Projects/Garden plan.md",
    `---
status: in progress
due: 2027-03-01
---
# Garden plan

Back to [[Home]].

## Layout

Three raised beds along the south wall, one herb spiral by the door.

## Budget

| Item | Cost |
|---|---|
| Timber | 120 |
| Soil | 80 |
`,
  );
  note("Reading list.md", "# Reading list\n\n- The Overstory\n- A Pattern Language\n\nLinked from [[Home]].\n");
  note("Journal/2026-12-19.md", "# 2026-12-19\n\nWatered the herbs. Planned the beds in [[Projects/Garden plan]].\n");
  note("Ideas/Compost.md", "# Compost\n\nA bin for the kitchen scraps, see [[Projects/Garden plan]].\n");
}

const shots = [
  { theme: "dark", file: "editor-dark.png", reading: false, rightPanel: true },
  { theme: "light", file: "reading-light.png", reading: true, rightPanel: false },
];
for (const s of shots) {
  const base = mkdtempSync(join(tmpdir(), `tessella-readme-${s.theme}-`));
  const vault = join(base, "Notes");
  vaultAt(vault);
  for (const d of ["config/tessella", "cache", "data"]) mkdirSync(join(base, d), { recursive: true });
  writeFileSync(join(base, "config/tessella/settings.json"), JSON.stringify({ theme: s.theme, language: "en", recentVaults: [{ path: vault, openedAt: Date.now() }] }));
  const env = { ...process.env, XDG_CONFIG_HOME: join(base, "config"), XDG_CACHE_HOME: join(base, "cache"), XDG_DATA_HOME: join(base, "data"), WEBKIT_DISABLE_COMPOSITING_MODE: "1", LANG: "C.UTF-8" };
  const driver = await startDriver(env);
  let a = null;
  try {
    a = await openApp(app, [join(vault, "Home.md")], { width: 1280, height: 800 });
    await until("note", () => a.exec("return document.querySelector('.tab[aria-selected=true] .tab-title')?.textContent === 'Home'"), 30000);
    await sleep(1500);
    // Folders open in the file list, so that it shows the vault's shape.
    for (const f of ["Projects", "Journal"]) await a.exec("document.querySelector(`.tree [data-path=\"${arguments[0]}\"] .tree-row, .tree [data-path=\"${arguments[0]}\"]`)?.click(); return true;", f);
    await sleep(400);
    const right = await a.exec("const b = [...document.querySelectorAll('.tabstrip .sidebar-toggle')].pop(); return b ? b.getAttribute('aria-pressed') === 'true' : null");
    if (right !== s.rightPanel) await a.exec("[...document.querySelectorAll('.tabstrip .sidebar-toggle')].pop()?.click(); return true;");
    if (s.rightPanel) {
      await a.exec("document.getElementById('tab-links')?.click(); return true;");
      await until("links panel", () => a.exec("return !!document.querySelector('#panel-links:not([hidden])')"), 8000);
    }
    if (s.reading) {
      await a.exec("document.querySelector('.note-view:not([hidden]) .cm-content')?.focus(); return true;");
      await a.keys("^e");
      await until("reading", () => a.exec("return !!document.querySelector('.note-view:not([hidden]) .reading:not([hidden])')"), 8000);
    }
    for (let i = 0; i < 3 && (await a.exec("return document.querySelector('.modal, .menu, .cm-tooltip-autocomplete') !== null")); i++) await a.keys(KEY.ESCAPE);
    await a.exec("document.activeElement?.blur(); return true;");
    await sleep(1200);
    await a.shot(join(out, s.file));
    console.log(`${s.file}`);
  } finally {
    await a?.close().catch(() => undefined);
    driver.stop();
  }
}
