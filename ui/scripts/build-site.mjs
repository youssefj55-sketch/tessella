// Builds the scripts and style of published sites (ui/src/site) into
// ui/dist-site, as classic scripts (IIFE) so a site also works when opened
// from a folder. The application embeds these files when it is compiled.

import { build } from "vite";
import { existsSync, rmSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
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
// Every npm package that ends up in a bundle, found from the modules the
// bundler read, so its licence can be shipped with the site.
const packages = new Map();
function packageOf(id) {
  const m = /^(.*[\\/]node_modules[\\/](?:@[^\\/]+[\\/])?[^\\/]+)/.exec(id.replace(/^\0/, "").split("?")[0]);
  return m ? m[1] : null;
}
const collect = {
  name: "tessella-licences",
  generateBundle(_, bundle) {
    for (const chunk of Object.values(bundle)) {
      if (chunk.type !== "chunk") continue;
      for (const id of Object.keys(chunk.modules)) {
        const dir = packageOf(id);
        if (dir && !packages.has(dir)) packages.set(dir, JSON.parse(readFileSync(join(dir, "package.json"), "utf8")));
      }
    }
  },
};

for (const [name, entry] of entries) {
  await build({
    plugins: [collect],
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

// The licences of the bundled packages, in one file shipped in each site.
const licenceFile = (dir) => readdirSync(dir).find((f) => /^(licen[cs]e|copying)(\.(md|txt))?$/i.test(f));
const parts = [
  "Tessella's site script is free software under the GNU General Public License,\nversion 3 or later. The files in this folder also contain the packages below,\neach under its own licence.\n",
];
for (const [dir, pkg] of [...packages].sort((a, b) => a[1].name.localeCompare(b[1].name) || a[1].version.localeCompare(b[1].version))) {
  const f = licenceFile(dir);
  const text = f ? readFileSync(join(dir, f), "utf8").trim() : `Licence: ${pkg.license ?? "see the package"} (no licence file in the package)`;
  parts.push(`${"=".repeat(72)}\n${pkg.name} ${pkg.version} (${pkg.license ?? "licence in the text below"})\n${"=".repeat(72)}\n${text}\n`);
}
writeFileSync(join(out, "LICENSES.txt"), parts.join("\n"));
if (!existsSync(join(out, "LICENSES.txt"))) throw new Error("no licence file");
console.log(`LICENSES.txt: ${packages.size} packages`);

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
