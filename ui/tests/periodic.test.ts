import { afterEach, describe, expect, it } from "vitest";
import { DEFAULT_GRAPH, setInvoker, type VaultSettings } from "../src/api";
import { setLanguage } from "../src/i18n";
import { closeModal } from "../src/ui/modal";
import { addDays, addMonths, askPrompts, CalendarPanel, clock, isoWeek, minimalChange } from "../src/ui/periodic";

function vaultSettings(): VaultSettings {
  const p = (enabled: boolean, format: string) => ({ enabled, folder: "Journal", format, template: "" });
  return {
    periodic: { day: p(true, "YYYY-MM-DD"), week: p(true, "gggg-[W]ww"), month: p(true, "YYYY-MM"), quarter: p(false, "YYYY-[Q]Q"), year: p(false, "YYYY"), weekStart: "monday", openOnStart: false },
    templates: { folder: "Modèles", dateFormat: "YYYY-MM-DD", timeFormat: "HH:mm" },
    attachments: { folder: "", linkStyle: "wiki" },
    graph: { ...DEFAULT_GRAPH },
  };
}

afterEach(() => {
  closeModal();
  document.body.innerHTML = "";
});

describe("dates", () => {
  it("adds days and months in local time", () => {
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDays("2026-03-29", -1)).toBe("2026-03-28");
    expect(addMonths("2026-01-31", 1)).toBe("2026-02-01");
    expect(addMonths("2026-01-15", -2)).toBe("2025-11-01");
  });
  it("numbers weeks like the core", () => {
    expect(isoWeek("2026-12-07", false)).toBe(50);
    expect(isoWeek("2026-12-28", false)).toBe(53);
    expect(isoWeek("2024-12-30", false)).toBe(1);
    expect(isoWeek("2026-12-27", true)).toBe(1);
    expect(isoWeek("2026-12-20", true)).toBe(52);
  });
  it("sends the local clock and language", () => {
    setLanguage("fr");
    expect(clock(new Date(2026, 11, 13, 8, 5, 9))).toEqual({ now: "2026-12-13T08:05:09", lang: "fr" });
    setLanguage("en");
  });
});

describe("minimalChange", () => {
  it("keeps the common start and end", () => {
    expect(minimalChange("abcdef", "abXYef")).toEqual({ from: 2, to: 4, insert: "XY" });
    expect(minimalChange("abc", "abc")).toEqual({ from: 3, to: 3, insert: "" });
    expect(minimalChange("", "new")).toEqual({ from: 0, to: 0, insert: "new" });
    expect(minimalChange("aaa", "aa")).toEqual({ from: 2, to: 3, insert: "" });
    const a = "---\nx: 1\n---\nIntro\n";
    const b = "---\nx: 1\ntags: [a]\n---\nIntro\n## T\n";
    const c = minimalChange(a, b);
    expect(a.slice(0, c.from) + c.insert + a.slice(c.to)).toBe(b);
  });
});

describe("askPrompts", () => {
  it("asks every question and returns the answers by label", async () => {
    const p = askPrompts("Questions", [
      { label: "Sujet", default: "budget", choices: [] },
      { label: "Type", default: "a", choices: ["a", "b"] },
    ]);
    const form = document.querySelector("form.template-prompts")!;
    const [input, select] = [form.querySelector("input")!, form.querySelector("select")!];
    expect(document.activeElement).toBe(input);
    expect(input.value).toBe("budget");
    input.value = "vacances";
    select.value = "b";
    form.querySelector<HTMLButtonElement>("button[type=submit]")!.click();
    await expect(p).resolves.toEqual({ Sujet: "vacances", Type: "b" });
  });
  it("resolves null when cancelled and {} without questions", async () => {
    await expect(askPrompts("Q", [])).resolves.toEqual({});
    const p = askPrompts("Q", [{ label: "x", default: "", choices: [] }]);
    [...document.querySelectorAll<HTMLButtonElement>(".modal-buttons button")].find((b) => b.type === "button")!.click();
    await expect(p).resolves.toBeNull();
  });
});

describe("CalendarPanel", () => {
  it("shows the month with notes, weeks and keyboard moves", async () => {
    setLanguage("en");
    const calls: unknown[] = [];
    setInvoker(async (cmd, args) => {
      calls.push([cmd, args]);
      if (cmd === "calendar")
        return {
          notes: [
            { period: "day", date: "2026-12-13", path: "Journal/2026-12-13.md", words: 600, openTasks: 2 },
            { period: "week", date: "2026-12-07", path: "Journal/2026-W50.md", words: 3, openTasks: 0 },
          ],
        };
      return null;
    });
    const opened: unknown[] = [];
    const vs = vaultSettings();
    const panel = new CalendarPanel(
      {
        openPeriodic: async (p, d, n) => void opened.push([p, d, n]),
        vaultSettings: () => vs,
        currentPath: () => "Journal/2026-12-13.md",
      },
      "2026-12-13",
    );
    document.body.append(panel.el);
    await panel.refresh();
    // The grid starts on the Monday before 1 December 2026 (a Tuesday).
    expect((calls[0] as [string, { from: string; to: string }])[1]).toMatchObject({ from: "2026-11-30", to: "2027-01-10" });
    const days = [...panel.el.querySelectorAll<HTMLButtonElement>(".calendar-day")];
    expect(days).toHaveLength(42);
    const d13 = panel.el.querySelector<HTMLButtonElement>('[data-date="2026-12-13"]')!;
    expect(d13.classList.contains("has-note")).toBe(true);
    expect(d13.classList.contains("active")).toBe(true);
    expect(d13.getAttribute("aria-label")).toContain("600 words");
    expect(d13.getAttribute("aria-label")).toContain("2 open tasks");
    expect(d13.querySelectorAll(".calendar-dots .calendar-dot:not(.calendar-task)").length).toBe(3);
    expect(d13.querySelectorAll(".calendar-dots .calendar-task").length).toBe(1);
    expect(panel.el.querySelector('[data-date="2026-11-30"]')!.classList.contains("other-month")).toBe(true);
    const weeks = [...panel.el.querySelectorAll<HTMLButtonElement>("button.calendar-week")];
    expect(weeks.map((w) => w.textContent)).toEqual(["49", "50", "51", "52", "53", "1"]);
    expect(weeks[1]!.classList.contains("has-note")).toBe(true);
    expect(panel.el.querySelector(".calendar-title")!.textContent).toBe("December 2026");

    d13.click();
    weeks[1]!.click();
    panel.el.querySelector<HTMLButtonElement>(".calendar-title")!.click();
    expect(opened).toEqual([
      ["day", "2026-12-13", false],
      ["week", "2026-12-07", false],
      ["month", "2026-12-01", false],
    ]);

    // Arrow keys move inside the month, and across months when needed.
    d13.focus();
    d13.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    expect(document.activeElement?.getAttribute("data-date")).toBe("2026-12-14");
    const d31 = panel.el.querySelector<HTMLButtonElement>('[data-date="2026-12-31"]')!;
    d31.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    await new Promise((r) => setTimeout(r, 0));
    await new Promise((r) => setTimeout(r, 0));
    expect(panel.month).toBe("2027-01-01");
    expect(document.activeElement?.getAttribute("data-date")).toBe("2027-01-07");
  });

  it("starts weeks on Sunday when asked and hides week numbers when weekly notes are off", async () => {
    setInvoker(async () => ({ notes: [] }));
    const vs = vaultSettings();
    vs.periodic.weekStart = "sunday";
    vs.periodic.week.enabled = false;
    vs.periodic.month.enabled = false;
    const panel = new CalendarPanel({ openPeriodic: async () => undefined, vaultSettings: () => vs, currentPath: () => null }, "2026-12-13");
    await panel.refresh();
    expect(panel.el.querySelector("button.calendar-week")).toBeNull();
    expect(panel.el.querySelector(".calendar-day")!.getAttribute("data-date")).toBe("2026-11-29");
    expect(panel.el.querySelector<HTMLButtonElement>(".calendar-title")!.disabled).toBe(true);
    // Home and End follow the week start: Wednesday 16 goes to Sunday 13 and Saturday 19.
    const day = (d: string) => panel.el.querySelector<HTMLButtonElement>(`[data-date="${d}"]`)!;
    document.body.append(panel.el);
    day("2026-12-16").dispatchEvent(new KeyboardEvent("keydown", { key: "Home", bubbles: true }));
    expect(document.activeElement).toBe(day("2026-12-13"));
    day("2026-12-16").dispatchEvent(new KeyboardEvent("keydown", { key: "End", bubbles: true }));
    expect(document.activeElement).toBe(day("2026-12-19"));
    panel.el.remove();
  });
});
