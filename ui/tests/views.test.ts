import { describe, expect, it } from "vitest";
import { setInvoker, type PropValue, type TqlResult, type TqlRow, type ViewSpec } from "../src/api";
import { columnValue, parseInput, renderCalendar, renderCards, renderKanban, renderTable, runView, ViewFile, type ViewFileHost, type ViewHost } from "../src/ui/views";

const text = (v: string) => ({ t: "Text" as const, v });
const row = (path: string, ...cells: TqlRow["cells"]): TqlRow => ({ path, line: null, status: null, text: null, cells });

function host(): ViewHost & { set: [string, string, PropValue | null][]; opened: string[] } {
  const set: [string, string, PropValue | null][] = [];
  const opened: string[] = [];
  return {
    set,
    opened,
    origin: () => "Vues.tql",
    openPath: (p) => void opened.push(p),
    toggleTask: async () => undefined,
    setProperty: async (p, k, v) => void set.push([p, k, v]),
    imageUrl: async (target) => (target === "c.png" ? "asset://c.png" : null),
    weekStartsSunday: () => false,
  };
}

function spec(over: Partial<ViewSpec> = {}): ViewSpec {
  return { name: "V", kind: "table", query: "TABLE", columns: [], date: null, cover: null, warnings: [], error: null, ...over };
}

const board: TqlResult = {
  kind: "table",
  headers: ["", "échéance"],
  id_column: true,
  props: [null, "échéance"],
  group_prop: "statut",
  groups: [
    { key: text("en cours"), rows: [row("A.md", text("2026-12-20"))] },
    { key: text("idée"), rows: [row("B.md", { t: "Null" })] },
    { key: { t: "Null" }, rows: [row("C.md", { t: "Date", v: "2026-12-13" })] },
  ],
  total: 3,
  truncated: false,
};

describe("values typed in views", () => {
  it("reads numbers, booleans, lists and empty cells", () => {
    expect(parseInput("  ", text("x"))).toBeNull();
    expect(parseInput("12", { t: "Number", v: "3" })).toEqual({ t: "Number", v: 12 });
    expect(parseInput("12", text("a"))).toEqual({ t: "Text", v: "12" });
    expect(parseInput("TRUE", null)).toEqual({ t: "Bool", v: true });
    expect(parseInput("a, 2,", { t: "List", v: [] })).toEqual({ t: "List", v: [text("a"), { t: "Number", v: 2 }] });
    expect(columnValue("", text("x"))).toBeNull();
    expect(columnValue("3", { t: "Number", v: "3" })).toEqual({ t: "Number", v: 3 });
    expect(columnValue("fini", null)).toEqual(text("fini"));
  });
});

describe("table view", () => {
  it("edits a property cell with Enter and leaves computed cells alone", async () => {
    const h = host();
    const el = renderTable({ ...board, group_prop: null, groups: [{ key: null, rows: board.groups[0]!.rows }] }, h);
    const tds = el.querySelectorAll("td");
    expect(tds[0]!.classList.contains("view-editable")).toBe(false);
    const cell = tds[1]!;
    expect(cell.tabIndex).toBe(0);
    cell.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    const input = cell.querySelector("input")!;
    expect(input.value).toBe("2026-12-20");
    input.value = "2026-12-24";
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await Promise.resolve();
    expect(h.set).toEqual([["A.md", "échéance", text("2026-12-24")]]);
    // Escape keeps the value.
    cell.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    const again = cell.querySelector("input")!;
    again.value = "changé";
    again.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await Promise.resolve();
    expect(h.set).toHaveLength(1);
    expect(cell.textContent).toBe("2026-12-24");
  });
});

describe("kanban view", () => {
  it("orders columns, moves cards with the keyboard and by dropping", async () => {
    const h = host();
    const el = renderKanban(spec({ kind: "kanban", columns: ["idée", "en cours", "fini"] }), board, h);
    const cols = [...el.querySelectorAll<HTMLElement>(".view-kanban-column")];
    expect(cols.map((c) => c.dataset.column)).toEqual(["idée", "en cours", "fini", ""]);
    expect(cols[2]!.querySelectorAll(".view-card")).toHaveLength(0);
    expect(cols[3]!.querySelector("h4")!.textContent).toContain("(no value)");
    const a = cols[1]!.querySelector<HTMLElement>(".view-card-title")!;
    a.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", altKey: true, bubbles: true }));
    a.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", altKey: true, bubbles: true }));
    const c = cols[3]!.querySelector<HTMLElement>(".view-card-title")!;
    c.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", altKey: true, bubbles: true }));
    const drop = new Event("drop", { bubbles: true }) as DragEvent;
    Object.defineProperty(drop, "dataTransfer", { value: { getData: () => "B.md", types: ["text/x-tessella-path"] } });
    cols[3]!.dispatchEvent(drop);
    await new Promise((r) => setTimeout(r, 0));
    expect(h.set).toEqual([
      ["A.md", "statut", text("fini")],
      ["A.md", "statut", text("idée")],
      ["B.md", "statut", null],
    ]);
  });

  it("explains that a kanban needs a grouping property", () => {
    const el = renderKanban(spec({ kind: "kanban" }), { ...board, group_prop: null }, host());
    expect(el.getAttribute("role")).toBe("alert");
  });
});

describe("cards and calendar", () => {
  it("shows covers only from the vault", async () => {
    const res: TqlResult = { ...board, headers: ["", "image", "auteur"], props: [null, "image", "auteur"], group_prop: null, groups: [{ key: null, rows: [row("A.md", text("c.png"), text("Zola")), row("B.md", text("https://x.test/a.png"), { t: "Null" })] }] };
    const el = renderCards(spec({ kind: "cards", cover: "image" }), res, host());
    await new Promise((r) => setTimeout(r, 0));
    const cards = el.querySelectorAll(".view-card");
    expect(cards).toHaveLength(2);
    expect(cards[0]!.querySelector("img")!.getAttribute("src")).toBe("asset://c.png");
    expect(cards[1]!.querySelector("img")).toBeNull();
    expect(cards[0]!.querySelector("dt")!.textContent).toBe("auteur");
    expect(cards[0]!.textContent).not.toContain("c.png");
  });

  it("places notes on their day and moves between months", () => {
    const h = host();
    const el = renderCalendar(spec({ kind: "calendar" }), { ...board, group_prop: null }, h, new Date(2026, 11, 5));
    expect(el.querySelector('[data-date="2026-11-30"]')).not.toBeNull();
    expect(el.querySelector('[data-date="2026-12-20"] a')!.textContent).toBe("A");
    expect(el.querySelector('[data-date="2026-12-13"] a')!.textContent).toBe("C");
    expect(el.querySelector(".tql-foot")!.textContent).toContain("1 note has no date");
    el.querySelectorAll<HTMLButtonElement>(".view-calendar-head button")[1]!.click();
    expect(el.querySelector('[data-date="2027-01-01"]:not(.other-month)')).not.toBeNull();
    const none = renderCalendar(spec({ kind: "calendar", date: "nope" }), { ...board, groups: [{ key: null, rows: [row("B.md", text("x"))] }] }, h);
    expect(none.getAttribute("role")).toBe("alert");
  });
});

describe("view files", () => {
  it("runs the selected view, switches views and shows errors", async () => {
    const calls: [string, Record<string, unknown>][] = [];
    setInvoker(async (cmd, args) => {
      calls.push([cmd, args ?? {}]);
      if (cmd === "views_of") return [spec({ name: "Un", query: "TABLE a" }), spec({ name: "Deux", error: "file.ctime is not supported" })];
      if (cmd === "tql") return { ...board, group_prop: null };
      if (cmd === "read") return { text: "nouveau", utf8: true };
      return null;
    });
    const saved: string[] = [];
    const fileHost: ViewFileHost = { ...host(), saveText: async (_p, t) => void saved.push(t), createTql: async () => undefined };
    const v = new ViewFile("Suivi.base", "views: []", fileHost);
    await new Promise((r) => setTimeout(r, 0));
    await new Promise((r) => setTimeout(r, 0));
    const tabs = v.el.querySelectorAll<HTMLButtonElement>('[role="tab"]');
    expect([...tabs].map((b) => b.textContent)).toEqual(["Un", "Deux"]);
    expect(calls.find((c) => c[0] === "tql")![1]).toMatchObject({ query: "TABLE a", origin: "Suivi.base" });
    expect(v.el.querySelectorAll("tbody tr")).toHaveLength(3);
    expect(v.el.textContent).toContain("read only");
    expect(v.asTql()).toBe("// name: Un\n// view: table\nTABLE a\n");
    tabs[0]!.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    await new Promise((r) => setTimeout(r, 0));
    expect(v.el.querySelector('[role="alert"]')!.textContent).toContain("file.ctime");
    const el = document.createElement("div");
    await runView(el, spec({ kind: "cards" }), host());
    expect(el.querySelectorAll(".view-card")).toHaveLength(3);
  });
});
