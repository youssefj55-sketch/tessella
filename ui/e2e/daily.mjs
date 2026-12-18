// Everyday details, checked in the real application with screenshots:
//   1. an empty note shows a visible caret and the hint "Commence à écrire…"
//      in the palette's muted text colour;
//   2. two tabs with the same name show their folder, small and grey;
//   3. a heading embedded with ![[Note#Titre]] is drawn in live preview, and
//      only that section;
//   4. link suggestions for "Hom" match the start of a word or contain "hom";
//   5. a search hit with one excerpt over the three shown shows it, with no
//      "Afficher 1 de plus" button (two over still get the button).
//
//   dbus-run-session -- xvfb-run -a -s "-screen 0 1280x800x24" \
//     node ui/e2e/daily.mjs [path/to/tessella] [out-dir]

import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { KEY, openApp, sleep, startDriver, until } from "./harness.mjs";

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const app = resolve(process.argv[2] ?? join(repo, "target/release/tessella"));
const out = resolve(process.argv[3] ?? join(repo, "target/audit/daily"));
mkdirSync(out, { recursive: true });

const base = mkdtempSync(join(tmpdir(), "tessella-daily-"));
const vault = join(base, "vault");
for (const d of [".tessella", "Projets", "Perso"]) mkdirSync(join(vault, d), { recursive: true });
for (const d of ["config/tessella", "cache", "data"]) mkdirSync(join(base, d), { recursive: true });
const files = {
  "Vide.md": "",
  "Projets/Accueil.md": "# Accueil des projets\n",
  "Perso/Accueil.md": "# Accueil perso\n",
  "Source.md": "# Source\n\nIntro.\n\n## Titre\n\nContenu du titre.\n\n## Autre\n\nHors de la section.\n",
  "Intègre.md": "# Intègre\n\nAvant.\n\n![[Source#Titre]]\n\nAprès.\n",
  "Home Assistant.md": "# Home Assistant\n",
  "Homère.md": "# Homère\n",
  "Chrome et chome.md": "# Chome\n",
  "Horloge murale.md": "# Horloge murale\n",
  "Quatre.md": `# Quatre\n\n${[1, 2, 3, 4].map((i) => `Ligne ${i} avec groseille.`).join("\n\n")}\n`,
  "Cinq.md": `# Cinq\n\n${[1, 2, 3, 4, 5].map((i) => `Ligne ${i} avec groseille.`).join("\n\n")}\n`,
};
for (const [p, text] of Object.entries(files)) writeFileSync(join(vault, p), text);
writeFileSync(join(base, "config/tessella/settings.json"), JSON.stringify({ theme: "light", language: "fr", recentVaults: [] }));
const env = { ...process.env, XDG_CONFIG_HOME: join(base, "config"), XDG_CACHE_HOME: join(base, "cache"), XDG_DATA_HOME: join(base, "data"), WEBKIT_DISABLE_COMPOSITING_MODE: "1", LANG: "C.UTF-8" };

const END = "\uE010";
const VIEW = ".note-view:not([hidden])";
const result = { app, checks: {} };
const fail = [];
const check = (name, ok, details) => {
  result.checks[name] = { ok, ...details };
  if (!ok) fail.push(name);
};
const driver = await startDriver(env);
let a = null;
try {
  a = await openApp(app, [join(vault, "Vide.md")]);
  const opened = (path) => a.exec(`return document.querySelector('.tab[aria-selected=true]')?.title === arguments[0] && document.querySelector('${VIEW} .cm-content') !== null`, path);
  await until("empty note", () => opened("Vide.md"), 20000);

  // 1. Empty note: hint and caret.
  await a.exec(`document.querySelector('${VIEW} .cm-content').focus(); return true;`);
  await sleep(700);
  const empty = await a.exec(`
    const v = document.querySelector('${VIEW}');
    const ph = v.querySelector('.cm-placeholder');
    const cur = v.querySelector('.cm-cursor-primary, .cm-cursor');
    const r = cur?.getBoundingClientRect();
    const cs = cur && getComputedStyle(cur);
    return {
      hint: ph?.textContent ?? null,
      hintColor: ph ? getComputedStyle(ph).color : null,
      muted: (() => { const p = document.createElement('span'); p.style.color = 'var(--text-muted)'; document.body.append(p); const c = getComputedStyle(p).color; p.remove(); return c; })(),
      caret: r ? { height: Math.round(r.height), width: cs.borderLeftWidth, color: cs.borderLeftColor, visible: r.height > 0 && cs.visibility !== 'hidden' } : null,
      focused: v.querySelector('.cm-editor').classList.contains('cm-focused'),
    };`);
  check("empty note", empty.hint === "Commence à écrire…" && empty.hintColor === empty.muted && !!empty.caret?.visible && empty.focused, empty);
  await a.shot(join(out, "1-note-vide.png"));

  // 2. Two tabs called "Accueil".
  for (const folder of ["Projets", "Perso"]) await a.exec("document.querySelector(`.explorer [data-path='${arguments[0]}']`).click(); return true;", folder);
  await until("folders open", () => a.exec("return !!document.querySelector(\".explorer [data-path='Perso/Accueil.md']\")"));
  for (const p of ["Projets/Accueil.md", "Perso/Accueil.md"]) {
    await a.exec("document.querySelector(`.explorer [data-path='${arguments[0]}']`).dispatchEvent(new MouseEvent('click', { bubbles: true, ctrlKey: true })); return true;", p);
    await until(`tab ${p}`, () => opened(p));
  }
  await sleep(300);
  const tabs = await a.exec(`return [...document.querySelectorAll('.tab')].map((t) => { const f = t.querySelector('.tab-folder'); return { title: t.querySelector('.tab-title')?.textContent, folder: f?.textContent ?? null, color: f ? getComputedStyle(f).color : null, size: f ? getComputedStyle(f).fontSize : null, titleSize: getComputedStyle(t.querySelector('.tab-title')).fontSize }; })`);
  const accueil = tabs.filter((x) => x.title === "Accueil");
  const others = tabs.filter((x) => x.title !== "Accueil");
  check("same-name tabs", accueil.length === 2 && accueil.every((x) => x.folder) && new Set(accueil.map((x) => x.folder)).size === 2 && others.every((x) => !x.folder) && accueil.every((x) => parseFloat(x.size) < parseFloat(x.titleSize)), { tabs });
  await a.shot(join(out, "2-onglets-meme-nom.png"));

  // 3. Heading embed in live preview.
  await a.exec("document.querySelector(\".explorer [data-path='Intègre.md']\").click(); return true;");
  await until("embedding note", () => opened("Intègre.md"));
  const embed = await until("heading embed drawn", () => a.exec(`const e = document.querySelector('${VIEW} .cm-content .cm-block-embed, ${VIEW} .cm-content .embed'); return e && e.textContent.includes('Contenu du titre.') ? { text: e.textContent.replace(/\\s+/g, ' ').trim().slice(0, 200), outside: e.textContent.includes('Hors de la section'), intro: e.textContent.includes('Intro.') } : null`), 10000).catch((e) => ({ error: String(e) }));
  check("heading embed", !embed.error && !embed.outside && !embed.intro, embed);
  await a.shot(join(out, "3-integration-titre.png"));

  // 4. Link suggestions for "Hom".
  await a.exec(`document.querySelector('${VIEW} .cm-content').focus(); return true;`);
  await a.chord([KEY.CTRL], END);
  await a.keys(KEY.ENTER, "[[Hom");
  const labels = await until("suggestions", () => a.exec("const l = [...document.querySelectorAll('.cm-tooltip-autocomplete li')].map((li) => (li.querySelector('.cm-completionLabel') ?? li).textContent.trim()); return l.length ? l : null"), 8000);
  const fits = (label) => {
    const s = label.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "");
    return s.includes("hom");
  };
  check("link suggestions", labels.every(fits) && labels.some((l) => l.startsWith("Home Assistant")) && !labels.some((l) => l.startsWith("Horloge")), { typed: "Hom", labels });
  await a.shot(join(out, "4-suggestions-liens.png"));
  await a.keys(KEY.ESCAPE);
  await a.chord([KEY.CTRL], "z");
  await a.chord([KEY.CTRL], "z");

  // 5. Search: one excerpt over three shown, then two over.
  await a.chord([KEY.CTRL, KEY.SHIFT], "f");
  await until("search field", () => a.exec("const i = document.querySelector('.search-panel input, input[type=search]'); if (!i) return false; i.focus(); return true;"));
  await a.keys("groseille");
  const search = await until("hits", () => a.exec(`const r = [...document.querySelectorAll('.result')].map((x) => ({ note: x.querySelector('.result-file')?.textContent.trim(), lines: x.querySelectorAll('.result-lines > button:not(.link-more)').length, more: x.querySelector('.link-more')?.textContent ?? null })); return r.length === 2 ? r : null`), 10000);
  const four = search.find((x) => x.note?.startsWith("Quatre"));
  const five = search.find((x) => x.note?.startsWith("Cinq"));
  check("single leftover excerpt", four?.lines === 4 && four.more === null && five?.lines === 3 && five.more === "Afficher 2 de plus", { search });
  await a.shot(join(out, "5-recherche-extrait.png"));
} catch (e) {
  fail.push("error");
  result.error = String(e);
  if (a) await a.shot(join(out, "failure.png")).catch(() => undefined);
} finally {
  if (a) await a.close();
  driver.stop();
}
result.ok = fail.length === 0;
result.failed = fail;
writeFileSync(join(out, "result.json"), JSON.stringify(result, null, 2));
console.log(JSON.stringify(result, null, 2));
process.exitCode = result.ok ? 0 : 1;
