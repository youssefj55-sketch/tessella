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
    for (const v of ["--bg", "--bg-side", "--bg-raised", "--text", "--text-muted", "--border", "--link", "--tag"]) expect(dark).toContain(`${v}:`);
  });
});
