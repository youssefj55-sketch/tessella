// Live preview of query blocks: a fenced ```tql``` (or ```query```,
// ```dataview```) block is shown as its result until the cursor enters it,
// like the properties block. Results are refreshed when the vault changes.
// Code blocks of the languages that plugins draw are shown the same way.

import { type EditorState, Facet, StateEffect, StateField, type Text } from "@codemirror/state";
import { Decoration, type DecorationSet, EditorView, WidgetType } from "@codemirror/view";
import { t } from "../i18n";
import { icon } from "../ui/icons";
import { QUERY_LANGS, renderQueryBlock, type QueryHost } from "../ui/tql";
import { isPluginLang } from "../plugins/blocks";
import { mapBlocks, structureKept } from "./blockmap";

export const queryHost = Facet.define<QueryHost, QueryHost | null>({ combine: (v) => v[0] ?? null });

/** Dispatched to re-run every query block (the vault changed). */
export const refreshQueries = StateEffect.define<null>();

export interface QueryBlock {
  from: number;
  to: number;
  lang: string;
  src: string;
}

/** Finds the fenced query blocks of a document (the whole note is read; see blockmap.ts for edits). */
export function findQueryBlocks(doc: Text): QueryBlock[] {
  const out: QueryBlock[] = [];
  let open: { fence: string; lang: string; from: number; body: string[]; quote: boolean } | null = null;
  for (let n = 1; n <= doc.lines; n++) {
    const line = doc.line(n);
    const text = line.text;
    if (!open) {
      const m = /^ {0,3}(`{3,}|~{3,})\s*([\w-]+)?[^`]*$/.exec(text);
      if (m) open = { fence: m[1]!, lang: (m[2] ?? "").toLowerCase(), from: line.from, body: [], quote: false };
      continue;
    }
    const close = new RegExp(`^ {0,3}${open.fence[0] === "`" ? "`" : "~"}{${open.fence.length},}\\s*$`).exec(text);
    if (close) {
      if (QUERY_LANGS.has(open.lang) || isPluginLang(open.lang)) out.push({ from: open.from, to: line.to, lang: open.lang, src: open.body.join("\n") });
      open = null;
    } else open.body.push(text);
  }
  return out;
}

let generation = 0;

class QueryWidget extends WidgetType {
  constructor(
    readonly lang: string,
    readonly src: string,
    readonly gen: number,
    readonly from: number,
  ) {
    super();
  }
  override eq(o: QueryWidget): boolean {
    return o.lang === this.lang && o.src === this.src && o.gen === this.gen;
  }
  toDOM(view: EditorView): HTMLElement {
    const el = document.createElement("div");
    el.className = "cm-query tql-block";
    el.dataset.lang = this.lang;
    const host = view.state.facet(queryHost);
    const edit = document.createElement("button");
    edit.type = "button";
    edit.className = "cm-query-edit";
    edit.append(icon("source", 14));
    const label = QUERY_LANGS.has(this.lang) ? t("tql.edit") : t("plugins.editBlock");
    edit.title = label;
    edit.setAttribute("aria-label", label);
    edit.addEventListener("mousedown", (e) => {
      e.preventDefault();
      // The widget may have moved; find this block again.
      const block = findQueryBlocks(view.state.doc).find((b) => b.src === this.src) ?? null;
      const at = block ? view.state.doc.lineAt(block.from).to : this.from;
      view.dispatch({ selection: { anchor: Math.min(at, view.state.doc.length) } });
      view.focus();
    });
    const body = document.createElement("div");
    body.className = "cm-query-body";
    el.append(edit, body);
    if (host) void renderQueryBlock(body, this.lang, this.src, host).then(() => view.requestMeasure());
    return el;
  }
  override updateDOM(dom: HTMLElement, view: EditorView): boolean {
    const body = dom.querySelector<HTMLElement>(".cm-query-body");
    const host = view.state.facet(queryHost);
    if (!body || !host || dom.dataset.lang !== this.lang) return false;
    void renderQueryBlock(body, this.lang, this.src, host).then(() => view.requestMeasure());
    return true;
  }
  override ignoreEvent(): boolean {
    return true;
  }
  override get estimatedHeight(): number {
    return 80;
  }
}

interface QueryState {
  blocks: QueryBlock[];
  deco: DecorationSet;
}

function decorate(state: EditorState, blocks: QueryBlock[]): DecorationSet {
  const ranges = blocks
    .filter((b) => !state.selection.ranges.some((r) => r.from <= b.to && r.to >= b.from))
    .map((b) => Decoration.replace({ widget: new QueryWidget(b.lang, b.src, generation, b.from), block: true }).range(b.from, b.to));
  return Decoration.set(ranges);
}

export const queryPreview = StateField.define<QueryState>({
  create(state) {
    const blocks = findQueryBlocks(state.doc);
    return { blocks, deco: decorate(state, blocks) };
  },
  update(value, tr) {
    const refresh = tr.effects.some((e) => e.is(refreshQueries));
    if (refresh) generation++;
    if (!tr.docChanged && !tr.selection && !refresh) return value;
    // A refresh also finds blocks of languages a plugin started drawing.
    const doc = tr.state.doc;
    const blocks =
      refresh || (tr.docChanged && !structureKept(tr))
        ? findQueryBlocks(doc)
        : tr.docChanged
          ? mapBlocks(value.blocks, tr, (b, from, to) => {
              const first = doc.lineAt(from).number;
              const last = doc.lineAt(to).number;
              const body: string[] = [];
              for (let n = first + 1; n < last; n++) body.push(doc.line(n).text);
              return { ...b, from, to, src: body.join("\n") };
            })
          : value.blocks;
    // Only the block holding the cursor shows its source.
    return { blocks, deco: decorate(tr.state, blocks) };
  },
  provide: (f) => EditorView.decorations.from(f, (v) => v.deco),
});
