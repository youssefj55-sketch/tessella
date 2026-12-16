// Draws the result of a ```tql``` query block (tables, lists, tasks) or a
// ```query``` block (the search language) inside a note, in the reading view
// and in live preview. Every value is set as text: nothing from a note is
// inserted as markup. Code blocks of plugins are drawn here too, from HTML
// that the Rust renderer sanitized.

import { api, type SearchResult, type TqlResult, type TqlRow, type TqlValue } from "../api";
import { t } from "../i18n";
import { basename, h, highlightedReadable } from "./dom";
import { readable } from "./linkentries";
import { runView, type ViewHost } from "./views";
import { pluginBlock } from "../plugins/blocks";

export interface QueryHost {
  /** The note holding the block. */
  origin(): string;
  /** Opens a note, at a 0-based line when given. */
  openPath(path: string, line: number | null, newTab: boolean): void;
  /** Ticks or unticks a task found by a query. */
  toggleTask(row: { path: string; line: number; text: string; status: string }): Promise<void>;
}

/** Languages drawn as query results. `dataview` blocks are read as TQL, which shares their basic form. */
export const QUERY_LANGS = new Set(["tql", "query", "dataview"]);

function noteName(path: string): string {
  return basename(path).replace(/\.md$/i, "");
}

function linkButton(path: string, label: string, host: QueryHost, line: number | null = null): HTMLElement {
  const open = (e: MouseEvent) => {
    if (e.type === "auxclick" && e.button !== 1) return;
    e.preventDefault();
    e.stopPropagation();
    host.openPath(path, line, e.ctrlKey || e.metaKey || e.button === 1);
  };
  return h("a", { class: "internal-link tql-link", href: "#", title: path, onclick: open as EventListener, onauxclick: open as EventListener }, label);
}

export function valueNode(v: TqlValue, host: QueryHost): Node {
  switch (v.t) {
    case "Null":
      return document.createTextNode("");
    case "Bool":
      return h("input", { type: "checkbox", disabled: true, checked: v.v, "aria-label": String(v.v) });
    case "Link":
      return linkButton(v.v[0], v.v[1], host);
    case "List": {
      if (v.v.length === 0) return document.createTextNode("");
      const ul = h("ul", { class: "tql-list-value" });
      for (const item of v.v) ul.append(h("li", {}, valueNode(item, host)));
      return ul;
    }
    case "Number":
      return h("span", { class: "tql-number" }, v.v);
    default:
      return document.createTextNode(v.v);
  }
}

export function valueText(v: TqlValue | null): string {
  if (!v) return "";
  switch (v.t) {
    case "Null":
      return "";
    case "Bool":
      return String(v.v);
    case "Link":
      return v.v[1];
    case "List":
      return v.v.map(valueText).join(", ");
    default:
      return v.v;
  }
}

function taskItem(row: TqlRow, host: QueryHost): HTMLElement {
  const status = row.status ?? " ";
  const done = status !== " ";
  const box = h("input", {
    type: "checkbox",
    class: "tql-task-box",
    checked: done,
    "aria-label": t(done ? "tql.reopen" : "tql.complete", { task: row.text ?? "" }),
  });
  box.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
    box.disabled = true;
    void host.toggleTask({ path: row.path, line: row.line ?? 0, text: row.text ?? "", status }).finally(() => (box.disabled = false));
  });
  return h(
    "li",
    { class: `tql-task${done ? " is-done" : ""}`, "data-status": status },
    box,
    h("span", { class: "tql-task-text" }, row.text ?? ""),
    " ",
    linkButton(row.path, noteName(row.path), host, row.line),
  );
}

export function renderTql(res: TqlResult, host: QueryHost): HTMLElement {
  const box = h("div", { class: `tql-result tql-kind-${res.kind}` });
  const grouped = res.groups.length > 1 || (res.groups[0]?.key ?? null) !== null;
  let rows = 0;
  for (const g of res.groups) {
    rows += g.rows.length;
    const part = h("section", { class: "tql-group" });
    if (grouped) part.append(h("h4", { class: "tql-group-key" }, valueText(g.key) || t("tql.noValue"), h("span", { class: "tql-count" }, ` ${g.rows.length}`)));
    if (res.kind === "table") {
      const table = h("table", {});
      const head = h("tr", {});
      res.headers.forEach((name, i) => head.append(h("th", { scope: "col" }, i === 0 && res.id_column ? t("tql.note") : name)));
      table.append(h("thead", {}, head));
      const body = h("tbody", {});
      for (const r of g.rows) {
        const tr = h("tr", {});
        if (res.id_column) tr.append(h("td", {}, linkButton(r.path, noteName(r.path), host)));
        for (const c of r.cells) tr.append(h("td", {}, valueNode(c, host)));
        body.append(tr);
      }
      table.append(body);
      part.append(h("div", { class: "tql-scroll" }, table));
    } else if (res.kind === "list") {
      const ul = h("ul", {});
      for (const r of g.rows) {
        const li = h("li", {}, linkButton(r.path, noteName(r.path), host));
        const extra = r.cells[0];
        if (extra && extra.t !== "Null") li.append(h("span", { class: "tql-extra" }, ": "), valueNode(extra, host));
        ul.append(li);
      }
      part.append(ul);
    } else {
      const ul = h("ul", { class: "contains-task-list" });
      for (const r of g.rows) ul.append(taskItem(r, host));
      part.append(ul);
    }
    box.append(part);
  }
  if (rows === 0) box.append(h("p", { class: "tql-empty" }, t("tql.empty")));
  const foot = res.truncated ? t("tql.truncated", { n: rows, total: res.total }) : t("tql.count", { n: res.total });
  box.append(h("p", { class: "tql-foot" }, foot));
  return box;
}

export function renderSearch(res: SearchResult, host: QueryHost): HTMLElement {
  const box = h("div", { class: "tql-result tql-search" });
  if (res.hits.length === 0) box.append(h("p", { class: "tql-empty" }, t("tql.empty")));
  const ul = h("ul", {});
  for (const hit of res.hits) {
    const li = h("li", {}, linkButton(hit.path, noteName(hit.path), host));
    const lines = h("ul", { class: "tql-matches" });
    for (const m of hit.matches.slice(0, 3)) {
      const open = linkButton(hit.path, "", host, m.line);
      open.append(highlightedReadable(m.text, m.spans, readable));
      lines.append(h("li", {}, open));
    }
    if (hit.matches.length) li.append(lines);
    ul.append(li);
  }
  box.append(ul, h("p", { class: "tql-foot" }, t("tql.count", { n: res.total })));
  return box;
}

/** Runs a block and draws its result into `el`, replacing what was there. */
export async function renderQueryBlock(el: HTMLElement, lang: string, src: string, host: ViewHost): Promise<void> {
  if (!QUERY_LANGS.has(lang)) return renderPluginBlock(el, lang, src, host.origin());
  el.setAttribute("aria-busy", "true");
  let content: HTMLElement;
  try {
    if (lang === "query") content = renderSearch(await api.search(src.trim(), "name-asc", 50), host);
    else {
      // `// view: …` options turn the block into a table, cards, kanban or calendar view.
      const view = lang === "tql" && /^\s*\/\//.test(src) ? (await api.viewsOf("bloc.tql", src))[0] : undefined;
      if (view?.kind || view?.error) {
        await runView(el, view, host);
        return;
      }
      content = renderTql(await api.tql(src, host.origin()), host);
    }
  } catch (e) {
    content = h("div", { class: "tql-error", role: "alert" }, h("strong", {}, t("tql.error")), " ", e instanceof Error ? e.message : String(e));
  }
  el.replaceChildren(content);
  el.removeAttribute("aria-busy");
}

/**
 * A code block that a plugin renders. The plugin's Markdown goes through the
 * same sanitizing renderer as notes; without the plugin, the source is shown.
 */
async function renderPluginBlock(el: HTMLElement, lang: string, src: string, origin: string): Promise<void> {
  const render = pluginBlock(lang);
  el.classList.add("plugin-block");
  if (!render) {
    el.replaceChildren(h("pre", {}, h("code", { class: `language-${lang}` }, src)));
    return;
  }
  el.setAttribute("aria-busy", "true");
  try {
    const out = h("div", { class: "plugin-block-body" });
    out.innerHTML = await render(src, origin);
    el.replaceChildren(out);
  } catch (e) {
    el.replaceChildren(h("div", { class: "tql-error", role: "alert" }, h("strong", {}, t("plugins.blockError", { lang })), " ", e instanceof Error ? e.message : String(e)));
  }
  el.removeAttribute("aria-busy");
}

/** Today's date in the user's time zone, as YYYY-MM-DD. */
export function localDate(d = new Date()): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/**
 * Ticks or unticks the task on one line of text, as the Rust side does:
 * with `doneDate`, completing adds "✅ date" and reopening removes it.
 * Returns null when the line is not a task or its text is not `expect`.
 */
export function toggleTaskLine(line: string, expect: string | null, doneDate: string | null): string | null {
  const m = /^(\s*(?:>\s*)*(?:[-*+]|\d+[.)])\s+\[)(.)\](\s*)(.*)$/u.exec(line);
  if (!m) return null;
  const [, head, status, gap, rest] = m as unknown as [string, string, string, string, string];
  if (expect !== null && rest.trim() !== expect.trim()) return null;
  const done = status === " ";
  let text = rest;
  if (doneDate) {
    if (done && !rest.includes("✅")) text = `${rest.trimEnd()} ✅ ${doneDate}`;
    else if (!done) text = rest.replace(/\s*✅\s*[\d-]*/u, "");
  }
  return `${head}${done ? "x" : " "}]${gap}${text}`;
}

/** Tasks with dates get a completion date, as task-manager notes expect. */
export function wantsDoneDate(text: string): boolean {
  return /[📅⏳🛫✅]|\[(due|scheduled|start|completion)::/u.test(text);
}
