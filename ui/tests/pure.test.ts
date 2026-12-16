import { describe, expect, it } from "vitest";
import { fuzzy, rank } from "../src/fuzzy";
import { countText } from "../src/ui/count";
import { keys, setLanguage, t } from "../src/i18n";
import { apply, contrast, resolveMode, THEME_ACCENT } from "../src/theme";
import { keyLabel, keyName, register, run, all, clearAll, handleKey, handleKeyInVim } from "../src/commands";
import { basename, dirname, extension, highlighted, highlightedBytes } from "../src/ui/dom";
import { byteToIndex } from "../src/ui/panels";
import { propText } from "../src/api";

describe("fuzzy", () => {
  it("matches in order, ignoring case and accents", () => {
    expect(fuzzy("ete", "Notes Été")).not.toBeNull();
    expect(fuzzy("xyz", "Notes")).toBeNull();
    expect(fuzzy("", "anything")).toEqual({ score: 0, positions: [] });
    expect(fuzzy("on", "Open note")!.positions).toEqual([0, 5]);
  });
  it("prefers word starts and runs", () => {
    const r = rank("nn", ["planning", "New note", "annex"], (x) => x).map((x) => x.item);
    expect(r[0]).toBe("New note");
    const s = rank("set", ["Settings", "Reset theme", "s e t"], (x) => x).map((x) => x.item);
    expect(s[0]).toBe("Settings");
  });
});

describe("i18n", () => {
  it("has the same keys in both languages", () => {
    expect(keys("fr").sort()).toEqual(keys("en").sort());
  });
  it("chooses plurals and fills variables", () => {
    setLanguage("en");
    expect(t("status.words", { n: 1 })).toBe("1 word");
    expect(t("status.words", { n: 3 })).toBe("3 words");
    setLanguage("fr");
    expect(t("status.words", { n: 0 })).toBe("0 mot");
    expect(t("status.words", { n: 2 })).toBe("2 mots");
    expect(t("link.missing", { target: "X" })).toContain("« X »");
    setLanguage("auto", "fr-CA");
    expect(t("common.cancel")).toBe("Annuler");
    setLanguage("auto", "de-DE");
    expect(t("common.cancel")).toBe("Cancel");
    expect(t("no.such.key")).toBe("no.such.key");
  });
});

describe("status counts", () => {
  it("counts words and code points, not UTF-16 units", () => {
    expect(countText("Un été 🙂 à Fès, l’an 2026.")).toEqual({ words: 6, chars: 26 });
    expect(countText("")).toEqual({ words: 0, chars: 0 });
  });
});

describe("theme", () => {
  it("applies the mode and leaves the accent to the theme", () => {
    const root = document.createElement("div");
    const base = { theme: "light" as const, fontSize: 16, readableWidth: true };
    expect(apply(base, root)).toBe("light");
    expect(root.dataset.accent).toBeUndefined();
    expect(apply({ ...base, theme: "dark" }, root)).toBe("dark");
    expect(root.dataset.theme).toBe("dark");
  });

  it("computes contrast and the mode", () => {
    expect(contrast("#000000", "#ffffff")).toBeCloseTo(21, 0);
    expect(THEME_ACCENT.dark).toBe("#e08a5b");
    expect(resolveMode({ theme: "dark" })).toBe("dark");
    expect(resolveMode({ theme: "light" })).toBe("light");
  });
});

describe("commands", () => {
  it("names keys and runs bound commands", async () => {
    clearAll();
    let ran = 0;
    register({ id: "x", name: () => "X", keys: ["Mod+Shift+K"], run: () => void ran++ }, { id: "y", name: () => "Y", when: () => false, run: () => void ran++ });
    const e = new KeyboardEvent("keydown", { key: "k", ctrlKey: true, shiftKey: true });
    expect(keyName(e)).toBe("Mod+Shift+K");
    expect(handleKey(e)).toBe(true);
    expect(ran).toBe(1);
    expect(await run("y")).toBe(false);
    expect(all().map((c) => c.id)).toEqual(["x"]);
    expect(keyLabel("Alt+ArrowLeft")).toBe("Alt+←");
    expect(keyName(new KeyboardEvent("keydown", { key: " " }))).toBe("Space");
  });
  it("lets the app's shortcuts through Vim, but not the chords Vim needs", () => {
    clearAll();
    const ran: string[] = [];
    register({ id: "p", name: () => "P", keys: ["Mod+P"], run: () => void ran.push("p") }, { id: "b", name: () => "B", keys: ["Mod+B"], run: () => void ran.push("b") });
    expect(handleKeyInVim(new KeyboardEvent("keydown", { key: "p", ctrlKey: true }))).toBe(true);
    expect(handleKeyInVim(new KeyboardEvent("keydown", { key: "b", ctrlKey: true }))).toBe(false);
    expect(handleKeyInVim(new KeyboardEvent("keydown", { key: "p" }))).toBe(false);
    expect(ran).toEqual(["p"]);
  });
});

describe("dom helpers", () => {
  it("highlights code points and UTF-8 byte ranges", () => {
    const a = document.createElement("div");
    a.append(highlighted("héllo", [1, 2]));
    expect(a.innerHTML).toBe("h<mark>él</mark>lo");
    const b = document.createElement("div");
    // "é" is two bytes: bytes 1..3 cover it.
    b.append(highlightedBytes("héllo", [[1, 3]]));
    expect(b.innerHTML).toBe("h<mark>é</mark>llo");
    expect(byteToIndex("héllo", 3)).toBe(2);
    expect(byteToIndex("a😀b", 5)).toBe(3);
  });
  it("splits paths", () => {
    expect(basename("a/b/Note.md")).toBe("Note");
    expect(basename("img.png")).toBe("img.png");
    expect(dirname("a/b/c.md")).toBe("a/b");
    expect(dirname("c.md")).toBe("");
    expect(extension("a/B.PNG")).toBe("png");
    expect(extension(".hidden")).toBe("");
  });
  it("formats property values", () => {
    expect(propText({ t: "List", v: [{ t: "Text", v: "a" }, { t: "Number", v: 2 }] })).toBe("a, 2");
    expect(propText({ t: "Map", v: [["k", { t: "Bool", v: true }]] })).toBe("k: true");
    expect(propText({ t: "Null" })).toBe("");
  });
});
