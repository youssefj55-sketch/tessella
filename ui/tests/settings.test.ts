import { beforeEach, describe, expect, it } from "vitest";
import { setInvoker, type Settings, type VaultSettings } from "../src/api";
import { setLanguage } from "../src/i18n";
import { settingsDialog } from "../src/ui/settings";

const base: Settings = {
  language: "en",
  theme: "system",
  fontSize: 17,
  readableWidth: true,
  spellcheck: false,
  vim: false,
  lineNumbers: false,
  remoteMedia: false,
  autosaveMs: 600,
  gitAutoCommitMinutes: 0,
  gitAutoSync: false,
  recentVaults: [],
  exactMatch: false,
  systemNotifications: true,
  focusMode: false,
};

const period = { enabled: false, folder: "", format: "YYYY-MM-DD", template: "" };
const vault: VaultSettings = {
  periodic: { day: period, week: period, month: period, quarter: period, year: period, weekStart: "monday", openOnStart: false },
  templates: { folder: "", dateFormat: "YYYY-MM-DD", timeFormat: "HH:mm" },
  attachments: { folder: "", linkStyle: "wiki" },
  graph: {} as VaultSettings["graph"],
};

const tabs = () => [...document.querySelectorAll<HTMLButtonElement>(".settings-tab")];
const shown = () => [...document.querySelectorAll<HTMLElement>(".settings-page")].filter((p) => !p.hidden).map((p) => p.dataset.section);
const visibleRows = () => [...document.querySelectorAll<HTMLElement>(".settings-page:not([hidden]) .setting")].filter((r) => !r.closest("[hidden]")).map((r) => r.querySelector("label")!.childNodes[0]!.textContent);
const type = (q: string) => {
  const s = document.querySelector<HTMLInputElement>(".settings-search")!;
  s.value = q;
  s.dispatchEvent(new Event("input"));
};
const key = (el: Element, k: string) => el.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true }));

describe("settings dialog", () => {
  beforeEach(() => {
    document.body.replaceChildren();
    setLanguage("en");
    setInvoker(async () => "2026-12-17");
    settingsDialog(base, async () => undefined, { settings: vault, templates: [], apply: async () => undefined });
  });

  it("shows one category at a time, chosen in a vertical tab list", () => {
    expect(document.querySelector(".settings-nav")!.getAttribute("role")).toBe("tablist");
    expect(tabs().map((t) => t.textContent)).toEqual(["Appearance", "Editor", "Git", "Privacy", "Periodic notes", "Templates", "Attachments"]);
    expect(shown()).toHaveLength(1);
    expect(document.activeElement).toBe(document.querySelector(".settings-search"));
  });

  it("moves between categories with the arrows, Home and End", () => {
    const first = tabs().find((t) => t.getAttribute("aria-selected") === "true")!;
    first.focus();
    key(first, "ArrowDown");
    expect(document.activeElement).toBe(tabs()[tabs().indexOf(first) + 1]);
    expect(shown()).toEqual([tabs()[tabs().indexOf(first) + 1]!.getAttribute("aria-controls")!.split("-")[2]]);
    key(document.activeElement!, "End");
    expect(shown()).toEqual(["attachments"]);
    key(document.activeElement!, "Home");
    expect(shown()).toEqual(["appearance"]);
    expect(tabs().filter((t) => t.tabIndex === 0)).toHaveLength(1);
  });

  it("finds settings across categories, accents and case ignored", () => {
    type("THEME");
    expect(visibleRows()).toEqual(["Theme"]);
    type("format");
    expect(shown()).toEqual(["periodic", "templates", "attachments"]);
    expect(visibleRows()).toContain("Link format");
    // A category's name shows the whole category.
    type("git");
    expect(visibleRows()).toEqual(["Commit automatically", "Synchronise after an automatic commit", "Desktop notifications"]);
    type("zzz");
    expect(shown()).toEqual([]);
    expect(document.querySelector(".settings-empty")!.textContent).toContain("zzz");
    type("");
    expect(shown()).toHaveLength(1);
  });

  it("Enter in the search goes to the first setting found", () => {
    type("vim");
    key(document.querySelector(".settings-search")!, "Enter");
    const vim = [...document.querySelectorAll(".setting")].find((r) => r.textContent!.startsWith("Vim"))!.querySelector("input");
    expect(document.activeElement).toBe(vim);
  });
});
