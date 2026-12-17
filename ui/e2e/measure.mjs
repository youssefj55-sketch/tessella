// Measures alignments and spacing in the running app (DESIGN.md, « Contrôle
// visuel », point 3), from the text's own boxes rather than from the CSS.
//
//   dbus-run-session -- xvfb-run -a -s "-screen 0 1920x1080x24" \
//     node ui/e2e/measure.mjs [path/to/tessella] [theme]
//
// Prints one JSON report; `node ui/e2e/measure.mjs … | jq` reads it.

import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { KEY, openApp, sleep, startDriver, until } from "./harness.mjs";

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const app = resolve(process.argv[2] ?? join(repo, "target/release/tessella"));
const theme = process.argv[3] ?? "light";
const base = mkdtempSync(join(tmpdir(), "tessella-measure-"));
const vault = join(base, "vault");
execFileSync("node", [join(repo, "scripts/rich-vault.mjs"), vault], { stdio: "ignore" });
for (const d of ["config/tessella", "cache", "data"]) mkdirSync(join(base, d), { recursive: true });
writeFileSync(join(base, "config/tessella/settings.json"), JSON.stringify({ theme, language: "fr", recentVaults: [] }));
const env = { ...process.env, XDG_CONFIG_HOME: join(base, "config"), XDG_CACHE_HOME: join(base, "cache"), XDG_DATA_HOME: join(base, "data"), WEBKIT_DISABLE_COMPOSITING_MODE: "1", LANG: "fr_FR.UTF-8" };

/**
 * In the page: \`textBox\` is the box of an element's lines (its content box:
 * line boxes, without padding), \`inkLeft\` where its text starts.
 */
const LIB = `
const textBox = (el) => {
  if (!el) return null;
  const r = el.getBoundingClientRect();
  const cs = getComputedStyle(el);
  const px = (v) => parseFloat(v) || 0;
  return { left: r.left + px(cs.paddingLeft) + px(cs.borderLeftWidth), top: r.top + px(cs.paddingTop) + px(cs.borderTopWidth), bottom: r.bottom - px(cs.paddingBottom) - px(cs.borderBottomWidth), right: r.right - px(cs.paddingRight) };
};
const round = (n) => Math.round(n * 10) / 10;
/* A block drawn on a background (callout, code) is seen by its background. */
const visBox = (el) => { const bg = getComputedStyle(el).backgroundColor; return bg && bg !== 'transparent' && !bg.endsWith(', 0)') ? el.getBoundingClientRect() : textBox(el); };
`;

const report = {};
const driver = await startDriver(env);
try {
  const a = await openApp(app, [join(vault, "Accueil.md")], { width: Number((process.env.MEASURE_SIZE ?? "1920x1080").split("x")[0]), height: Number((process.env.MEASURE_SIZE ?? "1920x1080").split("x")[1]) });
  try {
    await until("note", () => a.exec("return document.querySelector('.tab[aria-selected=true] .tab-title')?.textContent === 'Accueil'"), 30000);
    const command = async (name) => {
      await a.keys("^k");
      await until("palette", () => a.exec("return document.querySelector('.modal input') !== null"));
      await a.keys(name);
      await until("option", () => a.exec("return document.querySelector('.modal [role=option][aria-selected=true]') !== null"));
      await sleep(150);
      await a.keys(KEY.ENTER);
      await sleep(600);
    };
    const open = async (name) => {
      await a.keys("^o");
      await a.keys(name);
      await until("option", () => a.exec("return document.querySelector('.modal [role=option][aria-selected=true]') !== null"));
      await sleep(150);
      await a.keys(KEY.ENTER);
      await sleep(800);
    };
    const links = () =>
      a.exec(
        LIB +
          `const p = document.querySelector('.links-panel');
           const heads = [...p.querySelectorAll('.panel-section h3')].map((x) => textBox(x));
           const entries = [...p.querySelectorAll('.link-entry')].map((e) => {
             const lines = [...e.querySelectorAll('.link-entry-title, .link-entry-folder, .link-excerpt, .link-sub')].map((x) => ({ cls: x.className, box: textBox(x) }));
             return { box: e.getBoundingClientRect().toJSON(), lines, section: e.closest('.panel-section') };
           });
           const lefts = [...heads.map((h) => h.left), ...entries.map((e) => e.lines.find((l) => l.cls === 'link-entry-title')?.box.left)].filter((x) => x !== undefined).map(round);
           const gaps = [];
           for (let i = 1; i < entries.length; i++) {
             if (entries[i].section !== entries[i - 1].section) continue;
             const prev = entries[i - 1].lines[entries[i - 1].lines.length - 1].box, next = entries[i].lines[0].box;
             if (prev && next && next.top > prev.bottom) gaps.push(round(next.top - prev.bottom));
           }
           const inner = entries.flatMap((e) => e.lines.slice(1).map((l, i) => round(l.box.top - e.lines[i].box.bottom)));
           const sections = [...p.querySelectorAll('.panel-section')];
           const sectionGaps = sections.slice(1).map((s, i) => { const last = [...sections[i].querySelectorAll('.link-entry-title, .link-entry-folder, .link-excerpt, .link-sub')].pop(); const lb = last ? textBox(last) : null; return lb ? round(textBox(s.querySelector('h3')).top - lb.bottom) : null; });
           const raw = /\\[\\[|\\]\\]|#\\^|\\.md\\b/.test(p.textContent);
           return { lefts: [...new Set(lefts)], entryGaps: [...new Set(gaps)], innerGaps: [...new Set(inner)], sectionGaps, raw };`,
      );
    // The top row (DESIGN.md §4): the gaps inside each group and between groups.
    report.topbar = await a.exec(
      LIB +
        `const gaps = (els) => els.slice(1).map((e, i) => round(e.getBoundingClientRect().left - els[i].getBoundingClientRect().right));
         const kids = (sel) => [...document.querySelectorAll(sel)].filter((e) => e.offsetParent !== null);
         const head = document.querySelector('.sidebar.left .sidebar-head');
         const groups = [...head.children].filter((e) => e.offsetParent !== null);
         const strip = document.querySelector('.tabstrip');
         const sgroups = [...strip.children].filter((e) => e.offsetParent !== null && e.getBoundingClientRect().width > 0);
         return {
           leftHead: { width: round(head.clientWidth), tabsBox: [round(head.querySelector('.sidebar-tabs').getBoundingClientRect().right), round(head.querySelector('.sidebar-tabs').scrollWidth), round(head.querySelector('.sidebar-tabs').clientWidth)], icons: kids('.sidebar.left .sidebar-tabs > *').map((e) => [round(e.getBoundingClientRect().left), round(e.getBoundingClientRect().right)]), between: gaps(groups), tabs: gaps(kids('.sidebar.left .sidebar-tabs > *')), actions: gaps(kids('.sidebar.left .sidebar-actions > *')), overflow: head.scrollWidth > head.clientWidth },
           rightHead: { between: gaps([...document.querySelector('.sidebar.right .sidebar-head').children].filter((e) => e.offsetParent !== null)), tabs: gaps(kids('.sidebar.right .sidebar-tabs > *')) },
           strip: { between: gaps(sgroups), tabs: gaps(kids('.tabbar > .tab')), view: gaps(kids('.view-actions > *')) },
         };`,
    );
    // The editor's rhythm: the space between the boxes of consecutive blocks
    // (lines, images), in live preview and in reading, for the same note.
    const rhythm = (sel) =>
      a.exec(
        LIB +
          `const root = document.querySelector(${JSON.stringify(sel)});
           const out = [];
           const items = root.classList.contains('cm-content')
             ? [...root.children].filter((l) => !l.classList.contains('cm-gap')).map((l) => { const img = l.querySelector('img.cm-image'); return { what: img ? 'image' : (l.textContent || '').slice(0, 24), box: img ? img.getBoundingClientRect() : visBox(l) }; })
             : [...root.children].map((e) => { const img = e.matches('p.image-only') ? e.querySelector('img') : null; return { what: img ? 'image' : (e.textContent || '').slice(0, 24), box: img ? img.getBoundingClientRect() : visBox(e) }; });
           const h1 = root.querySelector('h1, .cm-h1');
           const firstText = (el) => { const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, { acceptNode: (n) => (n.textContent.trim() ? 1 : 3) }); const n = w.nextNode(); if (!n) return null; const r = document.createRange(); r.setStart(n, n.textContent.search(/\\S/)); r.setEnd(n, n.textContent.search(/\\S/) + 1); return round(r.getBoundingClientRect().left); };
           const para = [...root.querySelectorAll(root.classList.contains('cm-content') ? '.cm-line' : 'p')].find((x) => (x.textContent || '').startsWith('Point'));
           const sc = root.closest('.cm-scroller') ?? root.parentElement; out.push(['box', round(root.getBoundingClientRect().left), round(root.getBoundingClientRect().width), 'scroller', round(sc.getBoundingClientRect().left), round(sc.getBoundingClientRect().width), sc.clientWidth, getComputedStyle(root).paddingLeft]);
           const item = [...root.querySelectorAll(root.classList.contains('cm-content') ? '.cm-line' : 'li')].find((x) => (x.textContent || '').includes('Titre :'));
           const dot = item && (root.classList.contains('cm-content') ? item.querySelector('.cm-bullet') : null);
           out.push(['title at', round(h1.getBoundingClientRect().top), firstText(h1), 'paragraph ink at', firstText(para), 'list ink at', item ? firstText(item) : null, 'bullet at', dot ? round(dot.getBoundingClientRect().left) : (item ? round(item.getBoundingClientRect().left) : null)]);
           for (let i = 1; i < items.length; i++) out.push([items[i - 1].what, items[i].what, round(items[i].box.top - items[i - 1].box.bottom)]);
           return out;`,
      );
    await a.exec("document.querySelector('.cm-content')?.blur(); return 1");
    report.rhythmLive = await rhythm(".cm-content");
    await command("basculer entre modification et lecture");
    report.rhythmReading = await rhythm(".reading.markdown");
    await command("basculer entre modification et lecture");
    await command("liens vers cette note");
    report.linksAccueil = await links();
    await open("Quarante liens");
    report.linksForty = await links();
  } finally {
    await a.close();
  }
} finally {
  driver.stop();
  rmSync(base, { recursive: true, force: true });
}
console.log(JSON.stringify(report, null, 1));
