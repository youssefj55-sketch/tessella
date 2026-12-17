// Periodic notes and templates on the interface side: the local clock sent
// to the core, the questions a template asks, the calendar panel, and the
// smallest editor change that turns one text into another.

import { api, type CalendarNote, type Clock, type Period, type TemplatePrompt, type VaultSettings } from "../api";
import { icon } from "./icons";
import { currentLanguage, t } from "../i18n";
import { clear, h } from "./dom";
import type { Panel } from "./panels";
import { show } from "./modal";

const pad = (n: number) => String(n).padStart(2, "0");

/** Local date as YYYY-MM-DD. */
export function isoDate(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** The local date and time and the interface language. */
export function clock(now = new Date()): Clock {
  return { now: `${isoDate(now)}T${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`, lang: currentLanguage() };
}

/** Parses YYYY-MM-DD as a local date (noon, so DST never moves the day). */
export function fromIso(s: string): Date {
  const [y, m, d] = s.split("-").map(Number);
  return new Date(y!, (m ?? 1) - 1, d ?? 1, 12);
}

export function addDays(iso: string, n: number): string {
  const d = fromIso(iso);
  d.setDate(d.getDate() + n);
  return isoDate(d);
}

export function addMonths(iso: string, n: number): string {
  const d = fromIso(iso);
  d.setDate(1);
  d.setMonth(d.getMonth() + n);
  return isoDate(d);
}

/** Smallest change turning `a` into `b`: common start and end are kept. */
export function minimalChange(a: string, b: string): { from: number; to: number; insert: string } {
  let start = 0;
  const max = Math.min(a.length, b.length);
  while (start < max && a.charCodeAt(start) === b.charCodeAt(start)) start++;
  let end = 0;
  while (end < max - start && a.charCodeAt(a.length - 1 - end) === b.charCodeAt(b.length - 1 - end)) end++;
  return { from: start, to: a.length - end, insert: b.slice(start, b.length - end) };
}

/**
 * Asks a template's questions in one dialog. Resolves with the answers by
 * label, or null when cancelled. No question: resolves at once with {}.
 */
export function askPrompts(title: string, prompts: TemplatePrompt[]): Promise<Record<string, string> | null> {
  if (prompts.length === 0) return Promise.resolve({});
  return new Promise((resolve) => {
    let result: Record<string, string> | null = null;
    const fields: [TemplatePrompt, HTMLInputElement | HTMLSelectElement][] = [];
    const form = h("form", { class: "template-prompts" });
    for (const p of prompts) {
      const id = `tp-${Math.random().toString(36).slice(2)}`;
      let control: HTMLInputElement | HTMLSelectElement;
      if (p.choices.length) {
        control = h("select", { id }, ...p.choices.map((c) => h("option", { value: c }, c)));
      } else {
        control = h("input", { id, type: "text", spellcheck: "true" });
        control.value = p.default;
      }
      fields.push([p, control]);
      form.append(h("div", { class: "setting" }, h("label", { for: id }, p.label), control));
    }
    const ok = h("button", { type: "submit", class: "primary" }, t("common.ok"));
    const cancel = h("button", { type: "button" }, t("common.cancel"));
    form.append(h("div", { class: "modal-buttons" }, cancel, ok));
    const close = show(title, form, false, () => resolve(result));
    cancel.addEventListener("click", () => close());
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      result = Object.fromEntries(fields.map(([p, c]) => [p.label, c.value]));
      close();
    });
    fields[0]?.[1].focus();
  });
}

export interface CalendarHost {
  openPeriodic(period: Period, date: string, newTab: boolean): Promise<void>;
  vaultSettings(): VaultSettings | null;
  currentPath(): string | null;
}

/** Month view: days open (or create) daily notes, week numbers weekly notes, the title the monthly note. */
export class CalendarPanel implements Panel {
  readonly id = "calendar";
  readonly el: HTMLElement;
  /** First day of the month shown. */
  month: string;
  private grid: HTMLElement;
  private titleBtn: HTMLButtonElement;
  private focusDate: string | null = null;
  private seq = 0;

  constructor(private host: CalendarHost, today = isoDate(new Date())) {
    this.month = today.slice(0, 8) + "01";
    this.titleBtn = h("button", { type: "button", class: "calendar-title" });
    this.titleBtn.addEventListener("click", (e) => void this.host.openPeriodic("month", this.month, e.ctrlKey || e.metaKey));
    const nav = (label: string, text: Node, on: () => void) => {
      const b = h("button", { type: "button", class: "icon", "aria-label": label, title: label }, text);
      b.addEventListener("click", on);
      return b;
    };
    this.grid = h("div", { class: "calendar-grid" });
    this.el = h(
      "div",
      { class: "panel calendar-panel" },
      h(
        "div",
        { class: "calendar-head" },
        nav(t("calendar.prev"), icon("chevronLeft"), () => this.go(-1)),
        this.titleBtn,
        nav(t("calendar.next"), icon("chevron"), () => this.go(1)),
        nav(t("calendar.today"), icon("today"), () => {
          this.month = isoDate(new Date()).slice(0, 8) + "01";
          this.focusDate = isoDate(new Date());
          void this.refresh();
        }),
      ),
      this.grid,
    );
  }

  title(): string {
    return t("calendar.title");
  }

  private go(n: number): void {
    this.month = addMonths(this.month, n);
    void this.refresh();
  }

  async refresh(): Promise<void> {
    const vs = this.host.vaultSettings();
    const mine = ++this.seq;
    const lang = currentLanguage();
    const sunday = vs?.periodic.weekStart === "sunday";
    const first = fromIso(this.month);
    const lead = (first.getDay() + (sunday ? 0 : 6)) % 7;
    const start = addDays(this.month, -lead);
    const end = addDays(start, 41);
    const monthName = new Intl.DateTimeFormat(lang, { month: "long", year: "numeric" }).format(first);
    this.titleBtn.textContent = monthName;
    this.titleBtn.disabled = !vs?.periodic.month.enabled;
    this.titleBtn.title = vs?.periodic.month.enabled ? t("calendar.openMonth") : "";
    const notes: CalendarNote[] = await api.calendar(start, end, clock()).then(
      (r) => r.notes,
      () => [],
    );
    if (mine !== this.seq) return;
    const byKey = new Map(notes.map((n) => [`${n.period}:${n.date}`, n]));
    const today = isoDate(new Date());
    const current = this.host.currentPath();
    const weekly = !!vs?.periodic.week.enabled;
    const daily = vs?.periodic.day.enabled !== false;
    clear(this.grid);
    const table = h("table", { role: "grid", "aria-label": monthName });
    const head = h("tr", {});
    if (weekly) head.append(h("th", { scope: "col", class: "calendar-week", title: t("calendar.week") }, t("calendar.weekShort")));
    const dayFmt = new Intl.DateTimeFormat(lang, { weekday: "short" });
    for (let i = 0; i < 7; i++) head.append(h("th", { scope: "col" }, dayFmt.format(fromIso(addDays(start, i)))));
    table.append(h("thead", {}, head));
    const body = h("tbody", {});
    const weekFmt = (d: string) => isoWeek(d, sunday);
    for (let w = 0; w < 6; w++) {
      const row = h("tr", {});
      const weekStart = addDays(start, w * 7);
      if (weekly) {
        const note = byKey.get(`week:${weekStart}`);
        const b = h("button", { type: "button", class: `calendar-week${note ? " has-note" : ""}`, "aria-label": t("calendar.weekLabel", { n: weekFmt(weekStart) }) }, String(weekFmt(weekStart)));
        b.addEventListener("click", (e) => void this.host.openPeriodic("week", weekStart, e.ctrlKey || e.metaKey));
        row.append(h("td", {}, b));
      }
      for (let i = 0; i < 7; i++) {
        const date = addDays(weekStart, i);
        const note = byKey.get(`day:${date}`);
        const d = fromIso(date);
        const cls = ["calendar-day"];
        if (date.slice(0, 7) !== this.month.slice(0, 7)) cls.push("other-month");
        if (date === today) cls.push("today");
        if (note) cls.push("has-note");
        if (note && current === note.path) cls.push("active");
        const label = [
          new Intl.DateTimeFormat(lang, { dateStyle: "full" }).format(d),
          note ? t("calendar.noteWords", { n: note.words }) : null,
          note && note.openTasks ? t("calendar.openTasks", { n: note.openTasks }) : null,
        ]
          .filter(Boolean)
          .join(", ");
        const dots = note ? h("span", { class: "calendar-dots", "aria-hidden": "true" }, ...Array.from({ length: Math.min(3, 1 + Math.floor(note.words / 250)) }, () => h("span", { class: "calendar-dot" })), note.openTasks ? h("span", { class: "calendar-dot calendar-task" }) : null) : null;
        const b = h("button", { type: "button", class: cls.join(" "), "data-date": date, "aria-label": label, tabindex: "-1", disabled: !daily }, String(d.getDate()), dots);
        if (date === today) b.setAttribute("aria-current", "date");
        b.addEventListener("click", (e) => void this.host.openPeriodic("day", date, e.ctrlKey || e.metaKey));
        b.addEventListener("keydown", (e) => this.onKey(e, date));
        row.append(h("td", { role: "gridcell" }, b));
      }
      body.append(row);
    }
    table.append(body);
    this.grid.append(table);
    // One day takes Tab focus: the remembered one, today, or the 1st.
    const want = this.focusDate ?? (today.slice(0, 7) === this.month.slice(0, 7) ? today : this.month);
    const target = this.grid.querySelector<HTMLButtonElement>(`[data-date="${want}"]`) ?? this.grid.querySelector<HTMLButtonElement>(".calendar-day");
    if (target) {
      target.tabIndex = 0;
      if (this.focusDate) target.focus();
    }
    this.focusDate = null;
  }

  private onKey(e: KeyboardEvent, date: string): void {
    const step: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 };
    let next: string | null = null;
    if (e.key in step) next = addDays(date, step[e.key]!);
    else if (e.key === "PageUp") next = addMonths(date, -1);
    else if (e.key === "PageDown") next = addMonths(date, 1);
    else if (e.key === "Home" || e.key === "End") {
      const sunday = this.host.vaultSettings()?.periodic.weekStart === "sunday";
      const back = sunday ? fromIso(date).getDay() : (fromIso(date).getDay() + 6) % 7;
      next = addDays(date, e.key === "Home" ? -back : 6 - back);
    }
    if (!next) return;
    e.preventDefault();
    const btn = this.grid.querySelector<HTMLButtonElement>(`[data-date="${next}"]`);
    if (btn && !btn.classList.contains("other-month")) {
      this.grid.querySelectorAll<HTMLButtonElement>(".calendar-day").forEach((b) => (b.tabIndex = -1));
      btn.tabIndex = 0;
      btn.focus();
    } else {
      this.month = next.slice(0, 8) + "01";
      this.focusDate = next;
      void this.refresh();
    }
  }
}

/** Week number shown in the calendar: ISO 8601 for Monday weeks, else the week holding 1 January is 1. */
export function isoWeek(weekStart: string, sunday: boolean): number {
  const anchor = fromIso(addDays(weekStart, sunday ? 6 : 3));
  const jan1 = new Date(anchor.getFullYear(), 0, 1, 12);
  const ordinal = Math.round((anchor.getTime() - jan1.getTime()) / 86_400_000) + 1;
  return Math.floor((ordinal - 1) / 7) + 1;
}
