// Views of query results: table (with editable property cells), cards,
// list, kanban board and calendar. Used by ```tql``` blocks that set
// `// view:` and by `.tql` / `.base` files opened in a tab. Values are set
// as text; pictures come only from files of the vault, never from the web.

import { api, type PropValue, type TqlResult, type TqlRow, type TqlValue, type ViewKind, type ViewSpec } from "../api";
import { icon } from "./icons";
import { t } from "../i18n";
import { basename, h } from "./dom";
import { announce, notice } from "./modal";
import { renderTql, valueNode, valueText, type QueryHost } from "./tql";

export interface ViewHost extends QueryHost {
  /** Changes a frontmatter property of a note (saving the note first if open). */
  setProperty?(path: string, key: string, value: PropValue | null): Promise<void>;
  /** Address of a picture of the vault named by a property, or null. */
  imageUrl?(target: string, from: string): Promise<string | null>;
  weekStartsSunday?(): boolean;
}

function noteName(path: string): string {
  return basename(path).replace(/\.md$/i, "");
}

function link(path: string, host: QueryHost, cls = ""): HTMLElement {
  const open = (e: MouseEvent) => {
    if (e.type === "auxclick" && e.button !== 1) return;
    e.preventDefault();
    e.stopPropagation();
    host.openPath(path, null, e.ctrlKey || e.metaKey || e.button === 1);
  };
  return h("a", { class: `internal-link tql-link ${cls}`.trim(), href: "#", title: path, onclick: open as EventListener, onauxclick: open as EventListener }, noteName(path));
}

/** Reads what was typed in a cell as a property value; empty removes it. */
export function parseInput(text: string, like: TqlValue | null): PropValue | null {
  const s = text.trim();
  if (s === "") return null;
  const one = (x: string): PropValue => {
    const v = x.trim();
    if (/^-?\d+(\.\d+)?$/.test(v)) return { t: "Number", v: Number(v) };
    if (/^(true|false)$/i.test(v)) return { t: "Bool", v: v.toLowerCase() === "true" };
    return { t: "Text", v };
  };
  if (like?.t === "List") {
    return {
      t: "List",
      v: s
        .split(",")
        .map((x) => x.trim())
        .filter(Boolean)
        .map(one),
    };
  }
  if (like?.t === "Text" || like?.t === "Date" || like?.t === "Link") return { t: "Text", v: s };
  return one(s);
}

/** The property value that puts a note in a kanban column. */
export function columnValue(key: string, like: TqlValue | null): PropValue | null {
  if (key === "") return null;
  if (like?.t === "Number" && !Number.isNaN(Number(key))) return { t: "Number", v: Number(key) };
  if (like?.t === "Bool") return { t: "Bool", v: key === "true" };
  return { t: "Text", v: key };
}

function columnNames(res: TqlResult): string[] {
  return res.headers.map((n, i) => (i === 0 && res.id_column ? t("tql.note") : n));
}

/** Cells of a row, by header index (the note column has none). */
function cellAt(res: TqlResult, row: TqlRow, i: number): TqlValue | null {
  const j = res.id_column ? i - 1 : i;
  return j >= 0 ? (row.cells[j] ?? null) : null;
}

function editableCell(td: HTMLElement, initial: TqlValue | null, path: string, key: string, host: ViewHost): void {
  let value = initial;
  const show = () => td.replaceChildren(value ? valueNode(value, host) : "");
  td.tabIndex = 0;
  td.classList.add("view-editable");
  td.setAttribute("aria-description", t("view.editHint"));
  td.title = t("view.editHint");
  const edit = () => {
    if (td.querySelector("input")) return;
    const input = h("input", { type: "text", class: "view-cell-input", "aria-label": t("view.editCell", { key, note: noteName(path) }) });
    input.value = valueText(value);
    let done = false;
    const finish = async (commit: boolean) => {
      if (done) return;
      done = true;
      if (!commit || input.value === valueText(value)) {
        show();
        td.focus();
        return;
      }
      td.setAttribute("aria-busy", "true");
      try {
        await host.setProperty!(path, key, parseInput(input.value, value));
        // Shown until the view runs again with the saved note.
        value = input.value.trim() ? { t: "Text", v: input.value.trim() } : null;
      } catch (e) {
        notice(e instanceof Error ? e.message : String(e), "error");
      }
      show();
      td.removeAttribute("aria-busy");
    };
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        void finish(true);
      } else if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        void finish(false);
      }
    });
    input.addEventListener("blur", () => void finish(true));
    td.replaceChildren(input);
    input.focus();
    input.select();
  };
  td.addEventListener("dblclick", edit);
  td.addEventListener("keydown", (e) => {
    if ((e.key === "Enter" || e.key === "F2") && e.target === td) {
      e.preventDefault();
      edit();
    }
  });
  show();
}

export function renderTable(res: TqlResult, host: ViewHost): HTMLElement {
  if (res.kind !== "table" || !host.setProperty || !res.props.some((p) => p)) return renderTql(res, host);
  const box = renderTql(res, host);
  // Make the plain property cells editable, group by group, row by row.
  const tables = box.querySelectorAll("table");
  res.groups.forEach((g, gi) => {
    const rows = tables[gi]?.querySelectorAll("tbody tr") ?? [];
    g.rows.forEach((r, ri) => {
      const tds = rows[ri]?.querySelectorAll("td") ?? [];
      res.props.forEach((key, i) => {
        if (key && tds[i]) editableCell(tds[i], cellAt(res, r, i), r.path, key, host);
      });
    });
  });
  return box;
}

function fields(res: TqlResult, row: TqlRow, host: QueryHost, skip: number[]): HTMLElement {
  const dl = h("dl", { class: "view-fields" });
  const names = columnNames(res);
  names.forEach((name, i) => {
    if (i === 0 && res.id_column) return;
    if (skip.includes(i)) return;
    const v = cellAt(res, row, i);
    if (!v || v.t === "Null" || (v.t === "List" && v.v.length === 0)) return;
    dl.append(h("dt", {}, name), h("dd", {}, valueNode(v, host)));
  });
  return dl;
}

function headerIndex(res: TqlResult, name: string | null): number {
  if (!name) return -1;
  const lower = name.toLowerCase();
  return res.headers.findIndex((x, i) => !(i === 0 && res.id_column) && (x.toLowerCase() === lower || res.props[i]?.toLowerCase() === lower));
}

export function renderCards(view: ViewSpec, res: TqlResult, host: ViewHost): HTMLElement {
  const box = h("div", { class: "view-cards-box" });
  const cover = headerIndex(res, view.cover);
  let n = 0;
  for (const g of res.groups) {
    const section = h("section", { class: "tql-group" });
    if (res.groups.length > 1 || g.key) section.append(h("h4", { class: "tql-group-key" }, valueText(g.key) || t("tql.noValue")));
    const grid = h("ul", { class: "view-cards" });
    for (const r of g.rows) {
      n++;
      const card = h("li", { class: "view-card" });
      const v = cover >= 0 ? cellAt(res, r, cover) : null;
      const target = v ? (v.t === "Link" ? v.v[0] : valueText(v)) : "";
      if (target && host.imageUrl && !/^[a-z][a-z0-9+.-]*:/i.test(target)) {
        const img = h("img", { class: "view-card-cover", alt: "", loading: "lazy" });
        card.append(img);
        void host.imageUrl(target, host.origin()).then((url) => (url ? (img.src = url) : img.remove()));
      }
      card.append(h("h5", {}, link(r.path, host)), fields(res, r, host, cover >= 0 ? [cover] : []));
      grid.append(card);
    }
    section.append(grid);
    box.append(section);
  }
  if (n === 0) box.append(h("p", { class: "tql-empty" }, t("tql.empty")));
  box.append(h("p", { class: "tql-foot" }, t("tql.count", { n: res.total })));
  return box;
}

export function renderKanban(view: ViewSpec, res: TqlResult, host: ViewHost): HTMLElement {
  const key = res.group_prop;
  if (!key) return h("div", { class: "tql-error", role: "alert" }, t("view.kanbanNeedsGroup"));
  const order: string[] = [...view.columns];
  const byKey = new Map<string, { like: TqlValue | null; rows: TqlRow[] }>();
  for (const g of res.groups) {
    const k = valueText(g.key);
    const found = order.find((c) => c.toLowerCase() === k.toLowerCase());
    const name = found ?? k;
    if (!found) order.push(k);
    const entry = byKey.get(name) ?? { like: g.key, rows: [] };
    entry.rows.push(...g.rows);
    byKey.set(name, entry);
  }
  const board = h("div", { class: "view-kanban", role: "list", "aria-label": t("view.board", { key }) });
  const move = async (path: string, to: string) => {
    if (!host.setProperty) return;
    try {
      await host.setProperty(path, key, columnValue(to, byKey.get(to)?.like ?? null));
      announce(t("view.moved", { note: noteName(path), column: to || t("tql.noValue") }));
    } catch (e) {
      notice(e instanceof Error ? e.message : String(e), "error");
    }
  };
  order.forEach((name, ci) => {
    const rows = byKey.get(name)?.rows ?? [];
    const label = name || t("tql.noValue");
    const list = h("ul", { class: "view-kanban-cards", "aria-label": label });
    const column = h("section", { class: "view-kanban-column", role: "listitem", "data-column": name }, h("h4", {}, label, h("span", { class: "tql-count" }, ` ${rows.length}`)), list);
    column.addEventListener("dragover", (e) => {
      if (!e.dataTransfer?.types.includes("text/x-tessella-path")) return;
      e.preventDefault();
      column.classList.add("drop-target");
    });
    column.addEventListener("dragleave", () => column.classList.remove("drop-target"));
    column.addEventListener("drop", (e) => {
      column.classList.remove("drop-target");
      const path = e.dataTransfer?.getData("text/x-tessella-path");
      if (!path) return;
      e.preventDefault();
      void move(path, name);
    });
    for (const r of rows) {
      const a = link(r.path, host, "view-card-title");
      const card = h("li", { class: "view-card", draggable: host.setProperty ? "true" : "false", "data-path": r.path }, a, fields(res, r, host, []));
      card.addEventListener("dragstart", (e) => {
        e.dataTransfer?.setData("text/x-tessella-path", r.path);
        e.dataTransfer?.setData("text/plain", noteName(r.path));
        card.classList.add("dragging");
      });
      card.addEventListener("dragend", () => card.classList.remove("dragging"));
      if (host.setProperty) {
        a.setAttribute("aria-description", t("view.moveHint"));
        a.addEventListener("keydown", (e) => {
          if (!e.altKey || (e.key !== "ArrowLeft" && e.key !== "ArrowRight")) return;
          const to = order[ci + (e.key === "ArrowLeft" ? -1 : 1)];
          if (to === undefined) return;
          e.preventDefault();
          void move(r.path, to);
        });
      }
      list.append(card);
    }
    board.append(column);
  });
  return h("div", { class: "view-kanban-box" }, board, h("p", { class: "tql-foot" }, t("tql.count", { n: res.total })));
}

function iso(d: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

export function renderCalendar(view: ViewSpec, res: TqlResult, host: ViewHost, start = new Date()): HTMLElement {
  let col = headerIndex(res, view.date);
  const rows = res.groups.flatMap((g) => g.rows);
  if (col < 0) col = res.headers.findIndex((_, i) => rows.some((r) => cellAt(res, r, i)?.t === "Date"));
  if (col < 0) return h("div", { class: "tql-error", role: "alert" }, t("view.calendarNeedsDate"));
  const byDay = new Map<string, TqlRow[]>();
  let undated = 0;
  for (const r of rows) {
    const v = cellAt(res, r, col);
    const day = v && (v.t === "Date" || v.t === "Text") && /^\d{4}-\d{2}-\d{2}/.test(v.v) ? v.v.slice(0, 10) : null;
    if (!day) {
      undated++;
      continue;
    }
    byDay.set(day, [...(byDay.get(day) ?? []), r]);
  }
  const box = h("div", { class: "view-calendar" });
  let month = new Date(start.getFullYear(), start.getMonth(), 1, 12);
  const sunday = host.weekStartsSunday?.() ?? false;
  const draw = () => {
    const title = new Intl.DateTimeFormat(document.documentElement.lang || undefined, { month: "long", year: "numeric" }).format(month);
    const prev = h("button", { type: "button", class: "icon", "aria-label": t("calendar.prev") }, icon("chevronLeft"));
    const next = h("button", { type: "button", class: "icon", "aria-label": t("calendar.next") }, icon("chevron"));
    prev.addEventListener("click", () => {
      month = new Date(month.getFullYear(), month.getMonth() - 1, 1, 12);
      draw();
      box.querySelector<HTMLElement>("button")?.focus();
    });
    next.addEventListener("click", () => {
      month = new Date(month.getFullYear(), month.getMonth() + 1, 1, 12);
      draw();
      box.querySelectorAll<HTMLElement>("button")[1]?.focus();
    });
    const first = new Date(month);
    first.setDate(1 - ((month.getDay() + (sunday ? 0 : 6)) % 7));
    const table = h("table", { class: "view-calendar-grid" });
    const head = h("tr", {});
    const names = new Intl.DateTimeFormat(document.documentElement.lang || undefined, { weekday: "short" });
    for (let i = 0; i < 7; i++) {
      const d = new Date(first);
      d.setDate(first.getDate() + i);
      head.append(h("th", { scope: "col" }, names.format(d)));
    }
    table.append(h("thead", {}, head));
    const body = h("tbody", {});
    const today = iso(new Date());
    for (let w = 0; w < 6; w++) {
      const tr = h("tr", {});
      for (let i = 0; i < 7; i++) {
        const d = new Date(first);
        d.setDate(first.getDate() + w * 7 + i);
        const key = iso(d);
        const items = byDay.get(key) ?? [];
        const cell = h(
          "td",
          { class: `${d.getMonth() !== month.getMonth() ? "other-month" : ""}${key === today ? " today" : ""}`.trim() || null, "data-date": key },
          h("span", { class: "view-calendar-day" }, String(d.getDate())),
        );
        if (items.length) {
          const ul = h("ul", {});
          for (const r of items) ul.append(h("li", {}, link(r.path, host)));
          cell.append(ul);
        }
        tr.append(cell);
      }
      body.append(tr);
    }
    table.append(body);
    const foot = undated ? t("view.undated", { n: undated }) : t("tql.count", { n: res.total });
    box.replaceChildren(h("div", { class: "view-calendar-head" }, prev, h("h4", { "aria-live": "polite" }, title), next), table, h("p", { class: "tql-foot" }, foot));
  };
  draw();
  return box;
}

export function renderView(view: ViewSpec, res: TqlResult, host: ViewHost): HTMLElement {
  const kind: ViewKind | null = view.kind;
  let body: HTMLElement;
  if (kind === "cards") body = renderCards(view, res, host);
  else if (kind === "kanban") body = renderKanban(view, res, host);
  else if (kind === "calendar") body = renderCalendar(view, res, host);
  else body = renderTable(res, host);
  if (view.warnings.length) {
    const ul = h("ul", { class: "view-warnings", "aria-label": t("view.warnings") });
    for (const w of view.warnings) ul.append(h("li", {}, w));
    return h("div", { class: `view view-as-${kind ?? res.kind}` }, ul, body);
  }
  return h("div", { class: `view view-as-${kind ?? res.kind}` }, body);
}

/** Runs a view's query and draws it into `el`. */
export async function runView(el: HTMLElement, view: ViewSpec, host: ViewHost): Promise<void> {
  el.setAttribute("aria-busy", "true");
  let content: HTMLElement;
  if (view.error) content = h("div", { class: "tql-error", role: "alert" }, h("strong", {}, t("view.cannotShow")), " ", view.error);
  else {
    try {
      content = renderView(view, await api.tql(view.query, host.origin()), host);
    } catch (e) {
      content = h("div", { class: "tql-error", role: "alert" }, h("strong", {}, t("tql.error")), " ", e instanceof Error ? e.message : String(e));
    }
  }
  el.replaceChildren(content);
  el.removeAttribute("aria-busy");
}

export interface ViewFileHost extends ViewHost {
  /** Saves the text of a `.tql` file. */
  saveText(path: string, text: string, base: string): Promise<void>;
  /** Writes a new `.tql` file next to a `.base` file and opens it. */
  createTql(from: string, text: string): Promise<void>;
}

/** A `.tql` or `.base` file opened in a tab: one tab per view. */
export class ViewFile {
  readonly el: HTMLElement;
  private views: ViewSpec[] = [];
  private active = 0;
  private bar: HTMLElement;
  private body: HTMLElement;
  private source: HTMLTextAreaElement | null = null;
  private seq = 0;

  constructor(
    public path: string,
    private text: string,
    private host: ViewFileHost,
  ) {
    this.bar = h("div", { class: "view-file-bar" });
    this.body = h("div", { class: "view-file-body" });
    this.el = h("div", { class: "view-file", tabindex: "-1", "aria-label": basename(path) }, this.bar, this.body);
    void this.load();
  }

  get isBase(): boolean {
    return this.path.toLowerCase().endsWith(".base");
  }

  private async load(): Promise<void> {
    const seq = ++this.seq;
    const views = await api.viewsOf(this.path, this.text);
    if (seq !== this.seq) return;
    this.views = views;
    if (this.active >= views.length) this.active = 0;
    this.drawBar();
    await this.refresh();
  }

  private drawBar(): void {
    const tabs = h("div", { role: "tablist", class: "view-tabs", "aria-label": basename(this.path) });
    this.views.forEach((v, i) => {
      const b = h("button", { type: "button", role: "tab", "aria-selected": String(i === this.active), tabindex: i === this.active ? "0" : "-1" }, v.name);
      b.addEventListener("click", () => {
        this.active = i;
        this.drawBar();
        void this.refresh();
      });
      b.addEventListener("keydown", (e) => {
        const d = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
        if (!d || this.views.length < 2) return;
        e.preventDefault();
        this.active = (this.active + d + this.views.length) % this.views.length;
        this.drawBar();
        void this.refresh();
        this.bar.querySelector<HTMLElement>('[aria-selected="true"]')?.focus();
      });
      tabs.append(b);
    });
    const tools = h("div", { class: "view-file-tools" });
    if (this.isBase) {
      const save = h("button", { type: "button", class: "small" }, t("view.saveAsTql"));
      save.addEventListener("click", () => void this.host.createTql(this.path, this.asTql()));
      tools.append(h("span", { class: "muted small" }, t("view.baseReadOnly")), save);
    } else {
      const edit = h("button", { type: "button", class: "small", "aria-pressed": String(!!this.source) }, t("view.editSource"));
      edit.addEventListener("click", () => this.toggleSource());
      tools.append(edit);
    }
    this.bar.replaceChildren(tabs, tools);
    if (this.views.length === 0) this.body.replaceChildren(h("p", { class: "tql-empty" }, t("view.none")));
  }

  /** The views written as a `.tql` file (options as comments). */
  asTql(): string {
    return this.views
      .filter((v) => !v.error)
      .map((v) => {
        const lines = [`// name: ${v.name}`];
        if (v.kind) lines.push(`// view: ${v.kind}`);
        for (const w of v.warnings) lines.push(`// ${t("view.notCarried")}: ${w}`);
        return `${lines.join("\n")}\n${v.query}\n`;
      })
      .join("---\n");
  }

  private toggleSource(): void {
    if (this.source) {
      this.source.closest(".view-source")?.remove();
      this.source = null;
      this.drawBar();
      return;
    }
    const area = h("textarea", { class: "view-source-text", spellcheck: "false", "aria-label": t("view.source") });
    area.value = this.text;
    const save = h("button", { type: "button", class: "small primary" }, t("view.saveSource"));
    save.addEventListener("click", async () => {
      try {
        await this.host.saveText(this.path, area.value, this.text);
        this.text = area.value;
        await this.load();
      } catch (e) {
        notice(e instanceof Error ? e.message : String(e), "error");
      }
    });
    area.addEventListener("keydown", (e) => {
      if (e.key === "s" && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        save.click();
      }
    });
    this.source = area;
    this.drawBar();
    this.el.insertBefore(h("div", { class: "view-source" }, area, save), this.body);
    area.focus();
  }

  async refresh(): Promise<void> {
    const v = this.views[this.active];
    if (!v) return;
    const host = this.host;
    await runView(this.body, v, {
      origin: () => this.path,
      openPath: (p, line, newTab) => host.openPath(p, line, newTab),
      toggleTask: (row) => host.toggleTask(row),
      setProperty: host.setProperty ? (p, k, value) => host.setProperty!(p, k, value) : undefined,
      imageUrl: host.imageUrl ? (target, from) => host.imageUrl!(target, from) : undefined,
      weekStartsSunday: () => host.weekStartsSunday?.() ?? false,
    });
  }

  async reload(): Promise<void> {
    this.text = (await api.read(this.path)).text;
    if (this.source) this.source.value = this.text;
    await this.load();
  }

  moved(path: string): void {
    this.path = path;
  }
  focus(): void {
    (this.bar.querySelector<HTMLElement>('[aria-selected="true"]') ?? this.el).focus();
  }
  destroy(): void {
    this.el.remove();
  }
}
