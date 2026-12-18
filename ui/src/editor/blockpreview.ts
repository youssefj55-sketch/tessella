// Live preview of whole blocks that only make sense drawn: tables and Mermaid
// diagrams. Each is shown as in the reading view until the cursor enters it; then
// its source is edited as text. Callouts (`> [!note] Title`) stay text, drawn as a card.

import { type EditorState, Facet, type Range, StateField, type Text } from "@codemirror/state";
import { Decoration, type DecorationSet, EditorView, WidgetType } from "@codemirror/view";
import { t } from "../i18n";
import { icon } from "../ui/icons";
import { toggleTaskLine } from "../ui/tql";
import { mapBlocks, structureKept } from "./blockmap";

export interface BlockHost {
  /** HTML of a piece of Markdown, rendered for the note being edited. */
  render(src: string): Promise<string>;
  /** Draws math, diagrams and query blocks inside rendered HTML. */
  enhance(el: HTMLElement): Promise<void>;
  /** Follows a link of the rendered HTML (as in the reading view). */
  openHref(href: string, newTab: boolean): void;
}

export const blockHost = Facet.define<BlockHost, BlockHost | null>({ combine: (v) => v[0] ?? null });

export interface PreviewBlock {
  from: number;
  to: number;
  kind: "callout" | "mermaid" | "table" | "embed";
  src: string;
}

const CALLOUT = /^ {0,3}> ?\[![\w-]+\][+-]?/;
const QUOTE = /^ {0,3}>/;
const FENCE = /^ {0,3}(`{3,}|~{3,})\s*([\w-]+)?/;
/** A GFM table: a row with a pipe, then a delimiter row such as `|---|:--:|`. */
const TABLE_ROW = /^ {0,3}\S.*\|/;
const TABLE_RULE = /^ {0,3}\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;
/** A note (or a part of one) embedded alone on its line: `![[Note#Titre]]`.
 * Images stay inline pictures (live preview draws them itself). */
const EMBED_LINE = /^ {0,3}!\[\[([^\]\n|#]*)(?:#[^\]\n|]*)?(?:\|[^\]\n]*)?\]\]\s*$/;
const IMAGE_FILE = /\.(png|jpe?g|gif|webp|svg|bmp|avif)$/i;
/** True for a line drawn whole as an embedded note (see findPreviewBlocks). */
export function isEmbedLine(text: string): boolean {
  const m = EMBED_LINE.exec(text);
  return m !== null && !IMAGE_FILE.test(m[1]!.trim());
}
const cells = (text: string) => text.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").length;

/** Callouts, tables, Mermaid blocks and note embeds of a document, outside other code blocks. */
export function findPreviewBlocks(doc: Text): PreviewBlock[] {
  const out: PreviewBlock[] = [];
  let n = 1;
  while (n <= doc.lines) {
    const line = doc.line(n);
    const fence = FENCE.exec(line.text);
    if (fence) {
      const mark = fence[1]!;
      const close = new RegExp(`^ {0,3}${mark[0] === "`" ? "`" : "~"}{${mark.length},}\\s*$`);
      let end = n + 1;
      while (end <= doc.lines && !close.test(doc.line(end).text)) end++;
      if (end > doc.lines) break; // an unclosed fence runs to the end
      if ((fence[2] ?? "").toLowerCase() === "mermaid") {
        const last = doc.line(end);
        out.push({ from: line.from, to: last.to, kind: "mermaid", src: doc.sliceString(line.from, last.to) });
      }
      n = end + 1;
      continue;
    }
    if (TABLE_ROW.test(line.text) && n + 1 <= doc.lines && TABLE_RULE.test(doc.line(n + 1).text) && cells(doc.line(n + 1).text) === cells(line.text)) {
      let end = n + 1;
      while (end + 1 <= doc.lines && doc.line(end + 1).text.includes("|") && doc.line(end + 1).text.trim() !== "") end++;
      const last = doc.line(end);
      out.push({ from: line.from, to: last.to, kind: "table", src: doc.sliceString(line.from, last.to) });
      n = end + 1;
      continue;
    }
    if (isEmbedLine(line.text)) {
      out.push({ from: line.from, to: line.to, kind: "embed", src: line.text });
      n++;
      continue;
    }
    if (CALLOUT.test(line.text)) {
      let end = n;
      while (end + 1 <= doc.lines && QUOTE.test(doc.line(end + 1).text)) end++;
      const last = doc.line(end);
      out.push({ from: line.from, to: last.to, kind: "callout", src: doc.sliceString(line.from, last.to) });
      n = end + 1;
      continue;
    }
    n++;
  }
  return out;
}

/** Makes `+`/`-` callouts open and close from their title (mouse or keyboard). */
export function foldableCallouts(root: HTMLElement): void {
  for (const c of root.querySelectorAll<HTMLElement>('.callout[data-fold="+"], .callout[data-fold="-"]')) {
    const title = c.querySelector<HTMLElement>(":scope > .callout-title");
    if (!title || title.dataset.ready) continue;
    title.dataset.ready = "1";
    title.setAttribute("role", "button");
    title.tabIndex = 0;
    const set = (open: boolean) => {
      c.classList.toggle("is-collapsed", !open);
      title.setAttribute("aria-expanded", String(open));
    };
    set(c.dataset.fold === "+");
    const flip = (e: Event) => {
      e.preventDefault();
      e.stopPropagation();
      set(c.classList.contains("is-collapsed"));
    };
    title.addEventListener("click", flip);
    title.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") flip(e);
    });
  }
}

class BlockWidget extends WidgetType {
  constructor(
    readonly kind: PreviewBlock["kind"],
    readonly src: string,
  ) {
    super();
  }
  override eq(o: BlockWidget): boolean {
    return o.kind === this.kind && o.src === this.src;
  }

  /** Where this block starts now (the document may have moved it). */
  private start(view: EditorView): PreviewBlock | null {
    return findPreviewBlocks(view.state.doc).find((b) => b.src === this.src) ?? null;
  }

  toDOM(view: EditorView): HTMLElement {
    const el = document.createElement("div");
    el.className = `cm-block-preview cm-block-${this.kind}`;
    const edit = document.createElement("button");
    edit.type = "button";
    edit.className = "cm-query-edit";
    edit.append(icon("source", 14));
    edit.title = t("tql.edit");
    edit.setAttribute("aria-label", t("tql.edit"));
    const body = document.createElement("div");
    body.className = "markdown cm-block-body";
    el.append(edit, body);
    this.fill(body, view);

    const toSource = () => {
      const b = this.start(view);
      if (!b) return;
      view.dispatch({ selection: { anchor: view.state.doc.lineAt(b.from).to } });
      view.focus();
    };
    edit.addEventListener("mousedown", (e) => {
      e.preventDefault();
      toSource();
    });
    // Links and task boxes act on click, as in the reading view; the click's
    // own default (following the address in the web view) never happens.
    const onClick = (e: MouseEvent) => {
      const target = e.target as HTMLElement;
      const a = target.closest<HTMLAnchorElement>("a[href]");
      const box = target.closest<HTMLInputElement>("input.task-box");
      if (!a && !box) return;
      e.preventDefault();
      const host = view.state.facet(blockHost);
      if (a) {
        if (!host || (e.type === "auxclick" && e.button !== 1)) return;
        if (a.classList.contains("tag")) host.openHref(`tag:${a.dataset.tag ?? a.textContent ?? ""}`, false);
        else host.openHref(a.getAttribute("href") ?? "", e.ctrlKey || e.metaKey || e.button === 1);
        return;
      }
      if (e.type !== "click") return;
      // The renderer writes the task's line (in this block) on its box.
      const at = Number(box!.dataset.task ?? box!.closest<HTMLElement>("li[data-line]")?.dataset.line ?? NaN);
      const b = this.start(view);
      if (!b || Number.isNaN(at)) return;
      const lineNo = view.state.doc.lineAt(b.from).number + at;
      if (lineNo > view.state.doc.lines) return;
      const l = view.state.doc.line(lineNo);
      const next = toggleTaskLine(l.text, null, null);
      if (next !== null && next !== l.text) view.dispatch({ changes: { from: l.from, to: l.to, insert: next } });
    };
    el.addEventListener("click", onClick);
    el.addEventListener("auxclick", onClick);
    el.addEventListener("mousedown", (e) => {
      const target = e.target as HTMLElement;
      if (target === edit || target.closest(".callout-title[role=button]")) return;
      if (target.closest("a[href], input.task-box")) {
        e.preventDefault(); // keep the cursor where it is
        return;
      }
      if (target.closest("svg, .katex")) return; // let diagrams and math be selected
      e.preventDefault();
      toSource();
    });
    return el;
  }

  private fill(body: HTMLElement, view: EditorView): void {
    const host = view.state.facet(blockHost);
    if (!host) {
      body.textContent = this.src;
      return;
    }
    void host
      .render(this.src)
      .then(async (html) => {
        body.innerHTML = html;
        foldableCallouts(body);
        await host.enhance(body);
      })
      .catch(() => {
        body.textContent = this.src;
      })
      .finally(() => view.requestMeasure());
  }

  override ignoreEvent(): boolean {
    return true;
  }
  override get estimatedHeight(): number {
    return this.kind === "mermaid" ? 200 : this.kind === "table" ? 32 * (this.src.split("\n").length - 1) : this.kind === "embed" ? 120 : 60;
  }
}

interface BlockState {
  blocks: PreviewBlock[];
  deco: DecorationSet;
}

const CALLOUT_HEAD = /^( {0,3}> ?)\[!([\w-]+)\]([+-]?)( *)(.*)$/;

/** The kind and title shown in place of `[!kind]` while the cursor is away. */
class CalloutHead extends WidgetType {
  constructor(
    readonly kind: string,
    readonly untitled: boolean,
  ) {
    super();
  }
  override eq(o: CalloutHead): boolean {
    return o.kind === this.kind && o.untitled === this.untitled;
  }
  toDOM(): HTMLElement {
    const el = document.createElement("span");
    el.className = "cm-callout-kind";
    el.setAttribute("aria-hidden", "true");
    // With no title of its own, the kind names the callout, as in the reading view.
    if (this.untitled) el.textContent = this.kind.charAt(0).toUpperCase() + this.kind.slice(1);
    return el;
  }
}

/**
 * A callout stays text: its lines are drawn as one tinted card and its `[!kind]`
 * shows only while the cursor is in it. Nothing is swapped for a widget, so the
 * text does not move when the cursor comes in or goes out.
 */
function calloutDecorations(state: EditorState, b: PreviewBlock, active: boolean, out: Range<Decoration>[]): void {
  const doc = state.doc;
  const first = doc.lineAt(b.from).number;
  const last = doc.lineAt(b.to).number;
  const head = CALLOUT_HEAD.exec(doc.line(first).text);
  const kind = (head?.[2] ?? "note").toLowerCase();
  for (let l = first; l <= last; l++) {
    const cls = `cm-callout${l === first ? " cm-callout-first" : ""}${l === last ? " cm-callout-last" : ""}`;
    out.push(Decoration.line({ class: cls, attributes: { "data-callout": kind } }).range(doc.line(l).from));
  }
  if (!head) return;
  const line = doc.line(first);
  const from = line.from + head[1]!.length;
  const to = from + 2 + head[2]!.length + 1 + head[3]!.length + head[4]!.length;
  if (active) out.push(Decoration.mark({ class: "cm-callout-marker" }).range(from, to));
  else out.push(Decoration.replace({ widget: new CalloutHead(kind, head[5]!.trim() === "") }).range(from, to));
  if (head[5]!.trim()) out.push(Decoration.mark({ class: "cm-callout-title" }).range(to, line.to));
}

function decorate(state: EditorState, blocks: PreviewBlock[]): DecorationSet {
  const out: Range<Decoration>[] = [];
  for (const b of blocks) {
    const active = state.selection.ranges.some((r) => r.from <= b.to && r.to >= b.from);
    if (b.kind === "callout") calloutDecorations(state, b, active, out);
    else if (!active) out.push(Decoration.replace({ widget: new BlockWidget(b.kind, b.src), block: true }).range(b.from, b.to));
  }
  return Decoration.set(out, true);
}

export const blockPreview = StateField.define<BlockState>({
  create(state) {
    const blocks = findPreviewBlocks(state.doc);
    return { blocks, deco: decorate(state, blocks) };
  },
  update(value, tr) {
    if (!tr.docChanged && !tr.selection) return value;
    const blocks = !tr.docChanged
      ? value.blocks
      : structureKept(tr)
        ? mapBlocks(value.blocks, tr, (b, from, to) => ({ ...b, from, to, src: tr.state.doc.sliceString(from, to) }))
        : findPreviewBlocks(tr.state.doc);
    return { blocks, deco: decorate(tr.state, blocks) };
  },
  provide: (f) => EditorView.decorations.from(f, (v) => v.deco),
});
