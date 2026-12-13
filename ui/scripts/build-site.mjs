// Builds the scripts and style of published sites (ui/src/site) into
// ui/dist-site, as classic scripts (IIFE) so a site also works when opened
// from a folder. The application embeds these files when it is compiled.

import { build } from "vite";
import { rmSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ui = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const out = join(ui, "dist-site");
rmSync(out, { recursive: true, force: true });

const entries = [
  ["site", "src/site/main.ts"],
  ["katex", "src/site/katex.ts"],
  ["mermaid", "src/site/mermaid.ts"],
  ["highlight", "src/site/highlight.ts"],
];
for (const [name, entry] of entries) {
  await build({
    root: ui,
    configFile: false,
    logLevel: "warn",
    base: "./",
    publicDir: false,
    build: {
      outDir: out,
      emptyOutDir: false,
      target: "safari16",
      minify: true,
      sourcemap: false,
      assetsInlineLimit: 0,
      cssCodeSplit: false,
      lib: {
        entry: join(ui, entry),
        name: `Tessella_${name}`,
        formats: ["iife"],
        fileName: () => `${name}.js`,
        cssFileName: name,
      },
      rolldownOptions: { output: { assetFileNames: "[name][extname]" } },
    },
  });
}

// Library mode inlines KaTeX's fonts in its style sheet in three formats;
// every browser that runs the site reads WOFF2, so the others are dropped.
const katexCss = join(out, "katex.css");
writeFileSync(
  katexCss,
  readFileSync(katexCss, "utf8").replace(/,\s*url\(data:font\/(?:woff|ttf|truetype);base64,[^)]*\)\s*format\("(?:woff|truetype)"\)/g, ""),
);

let total = 0;
const walk = (d) => {
  for (const f of readdirSync(d)) {
    const p = join(d, f);
    if (statSync(p).isDirectory()) walk(p);
    else {
      total += statSync(p).size;
      if (/\.(js|css)$/.test(f)) console.log(`${p.slice(out.length + 1).padEnd(24)} ${(statSync(p).size / 1024).toFixed(0)} KiB`);
    }
  }
};
walk(out);
console.log(`dist-site: ${(total / 1024).toFixed(0)} KiB in all`);
