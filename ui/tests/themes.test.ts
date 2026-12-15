// docs/THEMES.md promises a set of CSS variables to theme authors (F96).
// This keeps the promise true: every variable the stylesheet defines on
// :root is documented, and every documented one exists.
import { describe, expect, it } from "vitest";
import doc from "../../docs/THEMES.md?raw";
import css from "../src/styles.css?raw";

function rootVariables(): Set<string> {
  const out = new Set<string>();
  for (const block of css.matchAll(/:root(?:\[data-theme="dark"\])?\s*\{([^}]*)\}/g)) {
    for (const m of block[1]!.matchAll(/(--[\w-]+)\s*:/g)) out.add(m[1]!);
  }
  return out;
}

function documented(): Set<string> {
  const out = new Set<string>();
  const vars = doc.slice(doc.indexOf("## Variables"), doc.indexOf("## Aller plus loin"));
  for (const m of vars.matchAll(/`(--[\w-]+)`/g)) out.add(m[1]!);
  const range = /`--canvas-color-1` à `--canvas-color-(\d)`/.exec(vars);
  for (let i = 1; range && i <= Number(range[1]); i++) out.add(`--canvas-color-${i}`);
  return out;
}

describe("theme variables (F96)", () => {
  it("are all documented, and only those", () => {
    const defined = rootVariables();
    const doc = documented();
    expect(defined.size).toBeGreaterThan(20);
    expect([...defined].filter((v) => !doc.has(v))).toEqual([]);
    expect([...doc].filter((v) => !defined.has(v))).toEqual([]);
  });

  it("each has a dark value when its light one is a fixed colour", () => {
    const dark = /:root\[data-theme="dark"\]\s*\{([^}]*)\}/.exec(css)![1]!;
    for (const v of ["--bg", "--bg-side", "--bg-raised", "--text", "--text-muted", "--accent", "--bg-select", "--bg-hover", "--sep", "--seg-bg", "--seg-active"]) expect(dark).toContain(`${v}:`);
  });
});

describe("theme colours (WCAG AA)", () => {
  const block = (re: RegExp) => {
    const out: Record<string, string> = {};
    for (const m of re.exec(css)![1]!.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) out[m[1]!] = m[2]!.trim();
    return out;
  };
  const light = block(/:root\s*\{([^}]*)\}/);
  const dark = { ...light, ...block(/:root\[data-theme="dark"\]\s*\{([^}]*)\}/) };

  it("uses the palette of the design", () => {
    expect([light["--bg"], light["--bg-side"], light["--text"], light["--text-muted"], light["--accent"]]).toEqual(["#fdfcfa", "#f3f1ec", "#2b2a28", "#66635d", "#a84b24"]);
    expect([dark["--bg"], dark["--bg-side"], dark["--text"], dark["--text-muted"], dark["--accent"]]).toEqual(["#1e1f22", "#17181a", "#dcdddf", "#9a9ca1", "#e08a5b"]);
  });

  it("keeps text, secondary text and links at 4.5:1 or more on every surface", async () => {
    const { contrast } = await import("../src/theme");
    for (const pal of [light, dark]) {
      for (const bg of ["--bg", "--bg-side"]) {
        for (const fg of ["--text", "--text-muted", "--accent", "--danger"]) {
          expect(contrast(pal[fg]!, pal[bg]!), `${fg} on ${bg}`).toBeGreaterThanOrEqual(4.5);
        }
      }
    }
  });
});
