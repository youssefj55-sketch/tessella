import { Text } from "@codemirror/state";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { setInvoker, type TqlResult } from "../src/api";
import { findQueryBlocks } from "../src/editor/querypreview";
import { renderQueryBlock, renderTql, toggleTaskLine, wantsDoneDate, type QueryHost } from "../src/ui/tql";

function host(): QueryHost & { opened: unknown[]; toggled: unknown[] } {
  const opened: unknown[] = [];
  const toggled: unknown[] = [];
  return {
    opened,
    toggled,
    origin: () => "Tableau.md",
    openPath: (p, line, newTab) => void opened.push([p, line, newTab]),
    toggleTask: async (row) => void toggled.push(row),
  };
}

const link = (p: string, d: string) => ({ t: "Link" as const, v: [p, d] as [string, string] });

describe("toggleTaskLine", () => {
  it("ticks, unticks and keeps the rest of the line", () => {
    expect(toggleTaskLine("- [ ] un", null, null)).toBe("- [x] un");
    expect(toggleTaskLine("  > 1. [x]  deux", "deux", null)).toBe("  > 1. [ ]  deux");
    expect(toggleTaskLine("* [/] trois", null, null)).toBe("* [ ] trois");
    expect(toggleTaskLine("- [ ] a 📅 2026-12-14", null, "2026-12-13")).toBe("- [x] a 📅 2026-12-14 ✅ 2026-12-13");
    expect(toggleTaskLine("- [x] a ✅ 2026-12-01 #t", null, "2026-12-13")).toBe("- [ ] a #t");
    expect(toggleTaskLine("- [x] a ✅ 2026-12-01", null, null)).toBe("- [ ] a ✅ 2026-12-01");
  });
  it("refuses a line that is not the expected task", () => {
    expect(toggleTaskLine("- [ ] un", "deux", null)).toBeNull();
    expect(toggleTaskLine("texte", null, null)).toBeNull();
    expect(toggleTaskLine("-[ ] x", null, null)).toBeNull();
  });
  it("adds completion dates only to tasks that use dates", () => {
    expect(wantsDoneDate("payer 📅 2026-12-10")).toBe(true);
    expect(wantsDoneDate("payer [due:: 2026-12-10]")).toBe(true);
    expect(wantsDoneDate("payer")).toBe(false);
  });
});

describe("findQueryBlocks", () => {
  it("finds tql, query and dataview fences only", () => {
    const doc = Text.of(["# T", "```tql", "LIST", "WHERE a", "```", "```js", "x", "```", "~~~~ query", "tag:#x", "~~~~", "```dataview", "TASK"]);
    const blocks = findQueryBlocks(doc);
    expect(blocks.map((b) => [b.lang, b.src])).toEqual([
      ["tql", "LIST\nWHERE a"],
      ["query", "tag:#x"],
    ]);
    expect(doc.sliceString(blocks[0]!.from, blocks[0]!.to)).toBe("```tql\nLIST\nWHERE a\n```");
  });
});

describe("renderTql", () => {
  it("draws a table with a note column, links and values", () => {
    const h = host();
    const res: TqlResult = {
      kind: "table",
      headers: ["", "statut", "liens"],
      id_column: true, props: [], group_prop: null,
      groups: [{ key: null, rows: [{ path: "P/Maison.md", line: null, status: null, text: null, cells: [{ t: "Text", v: "<b>en cours</b>" }, { t: "List", v: [link("Budget.md", "Budget"), { t: "Number", v: "2" }] }] }] }],
      total: 1,
      truncated: false,
    };
    const el = renderTql(res, h);
    expect([...el.querySelectorAll("th")].map((x) => x.textContent)).toEqual(["Note", "statut", "liens"]);
    const cells = [...el.querySelectorAll("td")];
    expect(cells[0]!.textContent).toBe("Maison");
    expect(cells[1]!.textContent).toBe("<b>en cours</b>");
    expect(el.querySelector("b")).toBeNull();
    expect(cells[2]!.querySelectorAll("li")).toHaveLength(2);
    (cells[2]!.querySelector("a") as HTMLElement).dispatchEvent(new MouseEvent("click", { bubbles: true, ctrlKey: true }));
    expect(h.opened).toEqual([["Budget.md", null, true]]);
    expect(el.querySelector(".tql-foot")!.textContent).toBe("1 result");
  });

  it("draws grouped tasks whose boxes toggle and open their line", async () => {
    const h = host();
    const res: TqlResult = {
      kind: "task",
      headers: [],
      id_column: true, props: [], group_prop: null,
      groups: [
        { key: { t: "Text", v: "Budget" }, rows: [{ path: "Budget.md", line: 1, status: " ", text: "payer", cells: [] }] },
        { key: { t: "Null" }, rows: [{ path: "a.md", line: 4, status: "x", text: "fait", cells: [] }] },
      ],
      total: 2,
      truncated: false,
    };
    const el = renderTql(res, h);
    expect([...el.querySelectorAll("h4")].map((x) => x.firstChild!.textContent)).toEqual(["Budget", "(no value)"]);
    const boxes = el.querySelectorAll<HTMLInputElement>("input.tql-task-box");
    expect([...boxes].map((b) => b.checked)).toEqual([false, true]);
    expect(boxes[0]!.getAttribute("aria-label")).toBe("Mark “payer” as done");
    boxes[0]!.click();
    await Promise.resolve();
    expect(h.toggled).toEqual([{ path: "Budget.md", line: 1, text: "payer", status: " " }]);
    (el.querySelectorAll(".tql-task a")[1] as HTMLElement).click();
    expect(h.opened).toEqual([["a.md", 4, false]]);
  });

  it("says when nothing matched or the list was cut", () => {
    const h = host();
    const empty = renderTql({ kind: "list", headers: [], id_column: true, props: [], group_prop: null, groups: [{ key: null, rows: [] }], total: 0, truncated: false }, h);
    expect(empty.querySelector(".tql-empty")!.textContent).toBe("No results.");
    const cut = renderTql({ kind: "list", headers: [], id_column: true, props: [], group_prop: null, groups: [{ key: null, rows: [{ path: "a.md", line: null, status: null, text: null, cells: [{ t: "Date", v: "2026-12-13" }] }] }], total: 9000, truncated: true }, h);
    expect(cut.querySelector("li")!.textContent).toBe("a: 2026-12-13");
    expect(cut.querySelector(".tql-foot")!.textContent).toBe("Showing 1 of 9000 results.");
  });
});

describe("renderQueryBlock", () => {
  let calls: { cmd: string; args: Record<string, unknown> }[];
  beforeEach(() => {
    calls = [];
    setInvoker(async (cmd, args = {}) => {
      calls.push({ cmd, args });
      if (cmd === "tql") {
        if (String(args.query).startsWith("BAD")) throw new Error("a query starts with TABLE, LIST or TASK (at 0)");
        return { kind: "list", headers: [], id_column: true, props: [], group_prop: null, groups: [{ key: null, rows: [{ path: "x.md", line: null, status: null, text: null, cells: [] }] }], total: 1, truncated: false };
      }
      if (cmd === "search") return { total: 1, hits: [{ path: "s.md", matches: [{ line: 2, text: "un mot ici", spans: [[3, 6]] }] }] };
      throw new Error(cmd);
    });
  });

  it("runs TQL with the note as origin and the local offset", async () => {
    const el = document.createElement("div");
    await renderQueryBlock(el, "dataview", "LIST", host());
    expect(calls[0]).toEqual({ cmd: "tql", args: { query: "LIST", origin: "Tableau.md", utcOffsetMin: -new Date().getTimezoneOffset() } });
    expect(el.textContent).toContain("x");
    expect(el.getAttribute("aria-busy")).toBeNull();
  });

  it("shows errors in place", async () => {
    const el = document.createElement("div");
    await renderQueryBlock(el, "tql", "BAD", host());
    expect(el.querySelector("[role=alert]")!.textContent).toBe("Query error: a query starts with TABLE, LIST or TASK (at 0)");
  });

  it("runs search blocks and opens matching lines", async () => {
    const h = host();
    const el = document.createElement("div");
    await renderQueryBlock(el, "query", " mot \n", h);
    expect(calls[0]!.args).toEqual({ query: "mot", sort: "name-asc", limit: 50 });
    expect(el.querySelector("mark")!.textContent).toBe("mot");
    (el.querySelectorAll("a")[1] as HTMLElement).click();
    expect(h.opened).toEqual([["s.md", 2, false]]);
  });
});

describe("NoteView with query blocks", () => {
  it("runs blocks in the reading view and toggles tasks of the note itself", async () => {
    const disk = new Map([["Tableau.md", "- [ ] payer 📅 2026-12-10\n\n```tql\nTASK\n```\n"]]);
    const calls: string[] = [];
    setInvoker(async (cmd, args = {}) => {
      calls.push(cmd);
      if (cmd === "render") return `<div class="tql-block" data-lang="tql" data-line="2"><pre class="tql-src">TASK\n</pre></div>`;
      if (cmd === "tql")
        return { kind: "task", headers: [], id_column: true, props: [], group_prop: null, groups: [{ key: null, rows: [{ path: "Tableau.md", line: 0, status: " ", text: "payer 📅 2026-12-10", cells: [] }, { path: "Autre.md", line: 3, status: " ", text: "autre", cells: [] }] }], total: 2, truncated: false };
      if (cmd === "save") {
        disk.set(args.path as string, args.text as string);
        return { status: "saved" };
      }
      throw new Error(cmd);
    });
    const { NoteView } = await import("../src/ui/note");
    const toggleIn = vi.fn(async () => undefined);
    const v = new NoteView("Tableau.md", disk.get("Tableau.md")!, true, "reading", {
      editorSettings: () => ({ autosaveMs: 10_000, lineNumbers: false, spellcheck: false, vim: false }),
    closeNote: () => undefined,
      changed: () => undefined,
      saved: () => undefined,
      failed: (_v, e) => {
        throw e;
      },
      openHref: () => undefined,
      openPath: () => undefined,
      toggleTaskIn: toggleIn,
      setPropertyIn: async () => undefined,
      imageFor: async () => null,
      weekStartsSunday: () => false,
      attach: async (_p: string, name: string) => `![[${name}]]`,
      openLink: () => undefined,
      openUrl: () => undefined,
      resolveFile: async () => null,
      remoteMedia: () => false,
      notes: () => [],
      tags: () => [],
      headings: async () => [],
      linkText: (p) => p,
    });
    document.body.append(v.el);
    await v.renderReading();
    const boxes = v.el.querySelectorAll<HTMLInputElement>(".reading input.tql-task-box");
    expect(boxes).toHaveLength(2);
    boxes[0]!.click();
    await vi.waitFor(() => expect(disk.get("Tableau.md")).toMatch(/^- \[x\] payer 📅 2026-12-10 ✅ \d{4}-\d{2}-\d{2}\n/));
    boxes[1]!.click();
    await vi.waitFor(() => expect(toggleIn).toHaveBeenCalledWith("Autre.md", 3, "autre", null));
    v.destroy();
  });
});
