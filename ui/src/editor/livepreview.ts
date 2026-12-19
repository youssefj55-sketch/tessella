// Live preview: Markdown markup is hidden and links, tasks, images and math
// are drawn in place, except on the lines that hold the cursor, which show
// the source. Headings and code blocks are styled in every mode.

import { syntaxTree } from "@codemirror/language";
import { Facet, StateField, type EditorState, type Range } from "@codemirror/state";
import { Decoration, type DecorationSet, EditorView, ViewPlugin, type ViewUpdate, WidgetType } from "@codemirror/view";
import { splitWiki } from "./syntax";
import { t } from "../i18n";
import { blockHost, blockPreview, isEmbedLine } from "./blockpreview";
import { refreshQueries } from "./querypreview";

export interface PreviewHost {
  /** Open a note by link target; `newTab` for Ctrl+click or middle click. */
  openLink(target: string, sub: string | null, newTab: boolean): void;
  /** Open a web address in the default browser. */
  openUrl(url: string): void;
  /** URL the web view can load for an embedded vault file, or null when missing. */
  resolveFile(target: string): Promise<string | null>;
  /** Load images from the internet. */
  remoteMedia(): boolean;
  /** What a wikilink without its own words shows (the note's name), and the
   * path it leads to, or null when no file answers to it. */
  linkInfo?(target: string): { label: string; path: string | null };
}

export const previewHost = Facet.define<PreviewHost, PreviewHost | null>({ combine: (v) => v[0] ?? null });

/** Width of a task's box in the text (see .cm-task in styles.css). */
const TASK_BOX = 16;
/** Links up to this length stay whole on one line (as in reading.ts). */
const KEEP_WHOLE = 32;

const IMAGE_EXT = /\.(png|jpe?g|gif|webp|svg|bmp|avif)$/i;

class LinkWidget extends WidgetType {
  constructor(readonly text: string, readonly target: string, readonly sub: string | null, readonly embed: boolean, readonly tip: string | null, readonly missing: boolean) {
    super();
  }
  override eq(o: LinkWidget): boolean {
    return o.text === this.text && o.target === this.target && o.sub === this.sub && o.embed === this.embed && o.tip === this.tip && o.missing === this.missing;
  }
  toDOM(): HTMLElement {
    const a = document.createElement("span");
    a.className = this.embed ? "cm-wikilink cm-embed-link" : "cm-wikilink";
    // A note still to create: same colour, dashed underline (as in reading).
    if (this.missing) a.classList.add("cm-wikilink-missing");
    // The full path, when the text shows only the note's name.
    if (this.tip && this.tip !== this.text) a.dataset.tip = this.tip;
    // A short link (a date, a name) is never cut in the middle (DESIGN.md §2).
    if (this.text.length <= KEEP_WHOLE) a.classList.add("keep-whole");
    a.textContent = this.text;
    a.dataset.wikilink = this.target;
    if (this.sub) a.dataset.sub = this.sub;
    a.setAttribute("role", "link");
    return a;
  }
  override ignoreEvent(): boolean {
    return false;
  }
}

/** A note, heading or block embedded inside a line (a list item, a sentence):
 * its content drawn under the text, as in the reading view. A click on it puts
 * the cursor on its source; a link inside it is followed. */
class InlineEmbedWidget extends WidgetType {
  constructor(readonly src: string) {
    super();
  }
  override eq(o: InlineEmbedWidget): boolean {
    return o.src === this.src;
  }
  override updateDOM(): boolean {
    return false;
  }
  toDOM(view: EditorView): HTMLElement {
    const el = document.createElement("span");
    el.className = "cm-inline-embed markdown";
    el.textContent = this.src;
    const host = view.state.facet(blockHost);
    if (host) {
      void host
        .render(this.src)
        .then(async (html) => {
          el.innerHTML = html;
          await host.enhance(el);
        })
        .catch(() => {
          el.textContent = this.src;
        })
        .finally(() => view.requestMeasure());
    }
    el.addEventListener("mousedown", (e) => {
      const target = e.target as HTMLElement;
      if (target.closest("svg, .katex")) return;
      e.preventDefault();
      const a = target.closest<HTMLAnchorElement>("a[href]");
      if (a) {
        if (a.classList.contains("tag")) host?.openHref(`tag:${a.dataset.tag ?? a.textContent ?? ""}`, false);
        else host?.openHref(a.getAttribute("href") ?? "", e.ctrlKey || e.metaKey || e.button === 1);
        return;
      }
      const at = view.posAtDOM(el);
      view.dispatch({ selection: { anchor: Math.min(at + 3, view.state.doc.length) } });
      view.focus();
    });
    el.addEventListener("click", (e) => e.preventDefault());
    return el;
  }
  override ignoreEvent(): boolean {
    return true;
  }
}

/**
 * Whether the line holds words besides the picture at from..to (its list
 * marker, task box or quote marks aside): a picture among words would make
 * the whole line as tall as itself.
 */
export function wordsAround(doc: { lineAt(pos: number): { from: number; text: string } }, from: number, to: number): boolean {
  const line = doc.lineAt(from);
  const rest = line.text.slice(0, from - line.from) + line.text.slice(to - line.from);
  return rest
    .replace(/^\s*(?:>\s*)*/, "")
    .replace(/^\s*(?:[-*+]|\d+[.)])\s+(?:\[.\]\s+)?/, "")
    .trim().length > 0;
}

class ImageWidget extends WidgetType {
  constructor(
    readonly src: string,
    readonly alt: string,
    readonly vault: boolean,
    readonly width: number | null,
    /** The line has words around the picture: it goes under them, on a row of its own. */
    readonly inText = false,
  ) {
    super();
  }
  override eq(o: ImageWidget): boolean {
    return o.src === this.src && o.alt === this.alt && o.width === this.width && o.inText === this.inText;
  }
  toDOM(view: EditorView): HTMLElement {
    const img = document.createElement("img");
    img.className = this.inText ? "cm-image cm-image-in-text" : "cm-image";
    img.alt = this.alt;
    if (this.width) img.width = this.width;
    const host = view.state.facet(previewHost);
    if (!this.vault) {
      img.src = this.src;
    } else if (host) {
      void host.resolveFile(this.src).then((url) => {
        if (url) img.src = url;
        else img.replaceWith(Object.assign(document.createElement("span"), { className: "cm-missing", textContent: this.src }));
      });
    }
    return img;
  }
}

class CheckboxWidget extends WidgetType {
  constructor(readonly checked: boolean, readonly at: number) {
    super();
  }
  override eq(o: CheckboxWidget): boolean {
    return o.checked === this.checked && o.at === this.at;
  }
  toDOM(view: EditorView): HTMLElement {
    const box = document.createElement("input");
    box.type = "checkbox";
    box.className = "cm-task";
    box.checked = this.checked;
    const line = view.state.doc.lineAt(Math.min(this.at, view.state.doc.length));
    box.setAttribute("aria-label", line.text.slice(this.at - line.from + 2).trim() || line.text.trim());
    box.addEventListener("mousedown", (e) => e.preventDefault());
    box.addEventListener("click", (e) => {
      e.preventDefault();
      view.dispatch({ changes: { from: this.at, to: this.at + 1, insert: this.checked ? " " : "x" } });
    });
    return box;
  }
  override ignoreEvent(): boolean {
    return false;
  }
}

class MathWidget extends WidgetType {
  constructor(readonly tex: string, readonly display: boolean) {
    super();
  }
  override eq(o: MathWidget): boolean {
    return o.tex === this.tex && o.display === this.display;
  }
  toDOM(): HTMLElement {
    const el = document.createElement(this.display ? "div" : "span");
    el.className = "cm-math";
    el.textContent = this.tex;
    void import("katex").then(({ default: katex }) => {
      katex.render(this.tex, el, { throwOnError: false, displayMode: this.display, trust: false, strict: "ignore" });
    });
    return el;
  }
}

class RuleWidget extends WidgetType {
  toDOM(): HTMLElement {
    const hr = document.createElement("span");
    hr.className = "cm-hr";
    return hr;
  }
  override eq(): boolean {
    return true;
  }
}

/** A list's bullet, drawn as a dot as wide as the character it stands for, so nothing moves when the source shows. */
class BulletWidget extends WidgetType {
  constructor(readonly width: number) {
    super();
  }
  override eq(o: BulletWidget): boolean {
    return o.width === this.width;
  }
  toDOM(): HTMLElement {
    const b = document.createElement("span");
    b.className = "cm-bullet";
    b.setAttribute("aria-hidden", "true");
    if (this.width) b.style.width = `${this.width}px`;
    return b;
  }
}

let ruler: CanvasRenderingContext2D | null | undefined;

/**
 * Width in pixels of text in the editor's font, for the hanging indent of list
 * items. 0 where nothing can measure (tests): the lines then keep no indent.
 */
export function textWidth(text: string): number {
  if (ruler === undefined) {
    ruler = typeof navigator !== "undefined" && !/jsdom/i.test(navigator.userAgent) ? document.createElement("canvas").getContext("2d") : null;
  }
  if (!ruler) return 0;
  const css = getComputedStyle(document.documentElement);
  const size = css.getPropertyValue("--font-size").trim() || "17px";
  const family = css.getPropertyValue("--font-text").trim() || "sans-serif";
  ruler.font = `400 ${size} ${family}`;
  return ruler.measureText(text.replace(/\t/g, "    ")).width;
}

/**
 * Gives Reading view the editor's list geometry: the width of the bullet, of
 * "- " and of "1. " in the editor's font, so a list sits at the same place in
 * both modes. Measured again once the font has loaded.
 */
export function shareListGeometry(root: HTMLElement = document.documentElement): void {
  const set = () => {
    const dot = textWidth("-");
    if (!dot) return;
    root.style.setProperty("--list-dot", `${dot.toFixed(2)}px`);
    root.style.setProperty("--list-hang", `${textWidth("- ").toFixed(2)}px`);
    root.style.setProperty("--list-number-hang", `${textWidth("1. ").toFixed(2)}px`);
  };
  set();
  void document.fonts?.ready.then(set);
}

/** A list line whose wrapped lines start under its text, not under its bullet. */
function hanging(px: number, quoted = false) {
  const w = Math.round(px * 100) / 100;
  // In a quote or callout, the indent adds to the quote's own.
  const base = quoted ? "var(--quote-pad)" : "6px";
  const strong = quoted ? " !important" : "";
  return Decoration.line({ class: "cm-list-line", attributes: { style: `padding-left: calc(${w}px + ${base})${strong}; text-indent: -${w}px` } });
}

const hide = Decoration.replace({});
/** Markup shown in the margin, left of the text, so that the text does not move. */
const outdent = Decoration.mark({ class: "cm-outdent" });
const headingLine = [1, 2, 3, 4, 5, 6].map((n) => Decoration.line({ class: `cm-h cm-h${n}` }));
// Block lines know whether they open or close their block, so it can be drawn as one rounded shape.
const blockLine = (base: string) => {
  const of = (extra: string) => Decoration.line({ class: `${base}${extra}` });
  const kinds = { only: of(` ${base}-first ${base}-last`), first: of(` ${base}-first`), last: of(` ${base}-last`), mid: of("") };
  return (l: number, a: number, b: number) => (a === b ? kinds.only : l === a ? kinds.first : l === b ? kinds.last : kinds.mid);
};
const codeLine = blockLine("cm-codeblock");
const quoteLine = blockLine("cm-quote");

function activeLines(state: EditorState): Set<number> {
  const lines = new Set<number>();
  for (const r of state.selection.ranges) {
    const a = state.doc.lineAt(r.from).number;
    const b = state.doc.lineAt(r.to).number;
    for (let i = a; i <= b; i++) lines.add(i);
  }
  return lines;
}

export interface BuildOptions {
  /** Hide markup (live preview) or only style it (source mode). */
  live: boolean;
  focused: boolean;
}

export function buildDecorations(state: EditorState, ranges: readonly { from: number; to: number }[], opts: BuildOptions): DecorationSet {
  const out: Range<Decoration>[] = [];
  const doc = state.doc;
  const active = opts.focused ? activeLines(state) : new Set<number>();
  const isActive = (from: number, to: number) => {
    const a = doc.lineAt(from).number;
    const b = doc.lineAt(to).number;
    for (let i = a; i <= b; i++) if (active.has(i)) return true;
    return false;
  };
  const host = state.facet(previewHost);
  const live = opts.live;
  let quote: { to: number; active: boolean } | null = null;
  for (const { from, to } of ranges) {
    syntaxTree(state).iterate({
      from,
      to,
      enter: (node) => {
        const name = node.name;
        const heading = /^ATXHeading(\d)$/.exec(name);
        if (heading) {
          out.push(headingLine[Number(heading[1]) - 1]!.range(doc.lineAt(node.from).from));
          if (live) {
            const mark = node.node.getChild("HeaderMark");
            if (mark && mark.from === doc.lineAt(node.from).from) {
              const after = doc.sliceString(mark.to, mark.to + 1) === " " ? mark.to + 1 : mark.to;
              out.push((isActive(node.from, node.to) ? outdent : hide).range(mark.from, after));
            }
          }
          if (live && !isActive(node.from, node.to)) {
            const closing = node.node.getChildren("HeaderMark")[1];
            if (closing) out.push(hide.range(closing.from, closing.to));
          }
          return;
        }
        if (name === "Paragraph") {
          // A block id (`text ^id`) at the end of a paragraph is a label for
          // links, not text: it shows only on the cursor's line.
          const last = doc.lineAt(node.to);
          const id = /[ \t]+\^[A-Za-z0-9-]+[ \t]*$/.exec(last.text);
          if (id && !isActive(last.from, last.to)) out.push(hide.range(last.from + id.index, last.to));
        }
        if (name === "FencedCode" || name === "CodeBlock") {
          const a = doc.lineAt(node.from).number;
          const b = doc.lineAt(node.to).number;
          for (let l = a; l <= b; l++) out.push(codeLine(l, a, b).range(doc.line(l).from));
          return false;
        }
        if (name === "Blockquote") {
          // Inside a quote being edited, every ">" of the quote shows.
          if (!quote || node.from >= quote.to) quote = { to: node.to, active: isActive(node.from, node.to) };
          const a = doc.lineAt(node.from).number;
          const b = doc.lineAt(node.to).number;
          for (let l = a; l <= b; l++) out.push(quoteLine(l, a, b).range(doc.line(l).from));
          return;
        }
        if (!live) return;
        const inactive = !isActive(node.from, node.to);
        switch (name) {
          case "EmphasisMark":
          case "StrikethroughMark":
          case "HighlightMark":
          case "CodeMark": {
            const parent = node.node.parent;
            if (parent && parent.name !== "FencedCode" && inactive && !isActive(parent.from, parent.to)) out.push(hide.range(node.from, node.to));
            return;
          }
          case "WikiLink":
          case "Embed": {
            if (!inactive) return false;
            const targetNode = node.node.getChild("WikiTarget");
            if (!targetNode) return false;
            const inner = doc.sliceString(targetNode.from, node.node.getChild("WikiAlias")?.to ?? targetNode.to);
            const { target, sub, alias } = splitWiki(inner);
            // A note embedded alone on its line is drawn whole by the block preview.
            if (name === "Embed" && state.field(blockPreview, false) && isEmbedLine(doc.lineAt(node.from).text)) return false;
            if (name === "Embed" && IMAGE_EXT.test(target)) {
              const width = alias && /^\d+(x\d+)?$/.test(alias) ? parseInt(alias, 10) : null;
              out.push(Decoration.replace({ widget: new ImageWidget(target, alias ?? target, true, width, wordsAround(doc, node.from, node.to)) }).range(node.from, node.to));
            } else if (name === "Embed" && target && state.facet(blockHost)) {
              out.push(Decoration.replace({ widget: new InlineEmbedWidget(doc.sliceString(node.from, node.to)) }).range(node.from, node.to));
            } else {
              const info = target ? host?.linkInfo?.(target) : undefined;
              const shownTarget = info?.label ?? target;
              const part = sub?.replace(/^\^/, "") ?? null;
              const text = alias ?? (part ? (target ? `${shownTarget} › ${part}` : part) : shownTarget);
              const path = info?.path?.replace(/\.md$/, "") ?? null;
              // As in the reading view: the full path, for a note in a folder.
              const tip = path?.includes("/") ? (part ? `${path} › ${part}` : path) : null;
              out.push(Decoration.replace({ widget: new LinkWidget(text, target, sub, name === "Embed", tip, info !== undefined && info.path === null) }).range(node.from, node.to));
            }
            return false;
          }
          case "Link":
          case "Image": {
            if (!inactive) return false;
            const marks = node.node.getChildren("LinkMark");
            const url = node.node.getChild("URL");
            if (marks.length < 2 || !url) return false;
            const href = doc.sliceString(url.from, url.to).replace(/^<|>$/g, "");
            const textFrom = marks[0]!.to;
            const textTo = marks[1]!.from;
            if (name === "Image") {
              const remote = /^https?:/i.test(href);
              if (!remote || host?.remoteMedia()) {
                const target = remote ? href : decodeURIComponent(href);
                out.push(Decoration.replace({ widget: new ImageWidget(target, doc.sliceString(textFrom, textTo), !remote, null, wordsAround(doc, node.from, node.to)) }).range(node.from, node.to));
              }
              return false;
            }
            out.push(hide.range(node.from, textFrom));
            out.push(Decoration.mark({ class: textTo - textFrom <= KEEP_WHOLE ? "cm-rendered-link keep-whole" : "cm-rendered-link", attributes: { "data-url": href } }).range(textFrom, textTo));
            out.push(hide.range(textTo, node.to));
            return false;
          }
          case "Autolink": {
            // `<https://…>` reads as a link: the angle brackets show only
            // while the cursor is on it.
            if (!inactive) return false;
            const url = node.node.getChild("URL");
            if (!url) return false;
            const href = doc.sliceString(url.from, url.to);
            out.push(hide.range(node.from, url.from));
            out.push(Decoration.mark({ class: url.to - url.from <= KEEP_WHOLE ? "cm-rendered-link keep-whole" : "cm-rendered-link", attributes: { "data-url": href } }).range(url.from, url.to));
            out.push(hide.range(url.to, node.to));
            return false;
          }
          case "Task": {
            const marker = node.node.getChild("TaskMarker");
            if (!marker) return;
            const at = marker.from + 1;
            // Any mark but a space is done (`[x]`, `[/]`, `[-]`…), as the reading view shows it.
            const checked = doc.sliceString(at, at + 1) !== " ";
            const cursorIn = state.selection.ranges.some((r) => r.from <= marker.to && r.to >= marker.from);
            if (!cursorIn || !opts.focused) out.push(Decoration.replace({ widget: new CheckboxWidget(checked, at) }).range(marker.from, marker.to));
            if (checked) out.push(Decoration.mark({ class: "cm-task-done" }).range(marker.to, doc.lineAt(marker.to).to));
            return;
          }
          case "InlineMath":
          case "BlockMath": {
            if (!inactive) return false;
            const tex = doc.sliceString(node.from + (name === "BlockMath" ? 2 : 1), node.to - (name === "BlockMath" ? 2 : 1));
            if (doc.lineAt(node.from).number === doc.lineAt(node.to).number) {
              out.push(Decoration.replace({ widget: new MathWidget(tex, name === "BlockMath") }).range(node.from, node.to));
            }
            return false;
          }
          case "ListMark": {
            const line = doc.lineAt(node.from);
            const lead = doc.sliceString(line.from, node.from);
            // Lists inside quotes and callouts look as elsewhere: the ">" before them
            // are hidden or in the margin, so they take no room.
            const bare = lead.replace(/^([\t ]*> ?)+/, "");
            if (!/^[\t ]*$/.test(bare)) return;
            const item = node.node.parent;
            const ordered = item?.parent?.name === "OrderedList";
            const mark = doc.sliceString(node.from, node.to);
            const space = doc.sliceString(node.to, node.to + 1) === " ";
            const taskMarker = item?.getChild("Task")?.getChild("TaskMarker");
            const showsSource = isActive(line.from, line.to);
            let prefix = textWidth(bare + mark + (space ? " " : ""));
            if (ordered) {
              out.push(Decoration.mark({ class: "cm-list-number" }).range(node.from, node.to));
            } else if (taskMarker && (!opts.focused || !state.selection.ranges.some((r) => r.from <= taskMarker.to && r.to >= taskMarker.from))) {
              // A task shows its box alone: the bullet before it goes.
              out.push(hide.range(node.from, space ? node.to + 1 : node.to));
              prefix = textWidth(bare) + TASK_BOX + textWidth(" ");
            } else if (!showsSource) {
              out.push(Decoration.replace({ widget: new BulletWidget(textWidth(mark)) }).range(node.from, node.to));
            }
            if (prefix > 0) out.push(hanging(prefix, bare !== lead).range(line.from));
            return;
          }
          case "HorizontalRule":
            if (inactive) out.push(Decoration.replace({ widget: new RuleWidget() }).range(node.from, node.to));
            return false;
          case "QuoteMark": {
            // A quote reads as its rule and its text: its ">" show, in the margin,
            // while the cursor is in the quote.
            const line = doc.lineAt(node.from);
            const after = doc.sliceString(node.to, node.to + 1) === " " ? node.to + 1 : node.to;
            if (!quote?.active) out.push(hide.range(node.from, after));
            else if (node.from === line.from || doc.sliceString(line.from, node.from).trim() === "") out.push(outdent.range(line.from, after));
            return;
          }
        }
        return;
      },
    });
  }
  return Decoration.set(out, true);
}

export function livePreview(live: boolean) {
  return ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;
      constructor(view: EditorView) {
        this.decorations = buildDecorations(view.state, view.visibleRanges, { live, focused: view.hasFocus });
        // List indents are measured in the editor's font: measure again once it has loaded.
        void document.fonts?.ready.then(() => {
          if (!view.dom.isConnected) return;
          this.decorations = buildDecorations(view.state, view.visibleRanges, { live, focused: view.hasFocus });
          view.dispatch({});
        });
      }
      update(u: ViewUpdate) {
        // The vault changed: a link may now lead to a note (or no longer).
        const vault = u.transactions.some((tr) => tr.effects.some((e) => e.is(refreshQueries)));
        if (vault || u.docChanged || u.viewportChanged || u.selectionSet || u.focusChanged || syntaxTree(u.startState) !== syntaxTree(u.state)) {
          this.decorations = buildDecorations(u.state, u.view.visibleRanges, { live, focused: u.view.hasFocus });
        }
      }
    },
    { decorations: (v) => v.decorations },
  );
}

/** Click on a rendered link opens it; Ctrl+click opens the link under the cursor in source mode. */
export const linkClicks = EditorView.domEventHandlers({
  mousedown(e, view) {
    const host = view.state.facet(previewHost);
    if (!host || (e.button !== 0 && e.button !== 1)) return false;
    const el = e.target instanceof HTMLElement ? e.target : null;
    const newTab = e.ctrlKey || e.metaKey || e.button === 1;
    const wl = el?.closest<HTMLElement>("[data-wikilink]");
    if (wl) {
      e.preventDefault();
      host.openLink(wl.dataset.wikilink ?? "", wl.dataset.sub ?? null, newTab);
      return true;
    }
    const ext = el?.closest<HTMLElement>("[data-url]");
    if (ext && (newTab || e.button === 0)) {
      e.preventDefault();
      const url = ext.dataset.url ?? "";
      if (/^[a-z][a-z0-9+.-]*:/i.test(url)) host.openUrl(url);
      else host.openLink(decodeURIComponent(url).replace(/\.md$/i, ""), null, newTab);
      return true;
    }
    if (!(e.ctrlKey || e.metaKey)) return false;
    const pos = view.posAtCoords({ x: e.clientX, y: e.clientY });
    if (pos === null) return false;
    let node: ReturnType<ReturnType<typeof syntaxTree>["resolveInner"]> | null = syntaxTree(view.state).resolveInner(pos, 1);
    while (node && !["WikiLink", "Embed", "URL", "Link"].includes(node.name)) node = node.parent;
    if (!node) return false;
    e.preventDefault();
    if (node.name === "WikiLink" || node.name === "Embed") {
      const t = node.getChild("WikiTarget");
      if (!t) return false;
      const { target, sub } = splitWiki(view.state.doc.sliceString(t.from, node.getChild("WikiAlias")?.to ?? t.to));
      host.openLink(target, sub, true);
    } else {
      const u = node.name === "URL" ? node : node.getChild("URL");
      if (u) host.openUrl(view.state.doc.sliceString(u.from, u.to));
    }
    return true;
  },
});

/** Range of the YAML properties block at the top of the note, if any. */
export function frontmatterRange(doc: string): { from: number; to: number } | null {
  const m = /^\uFEFF?---[ \t]*\r?\n([\s\S]*?\r?\n)?(---|\.\.\.)[ \t]*(\r?\n|$)/.exec(doc);
  if (!m) return null;
  return { from: 0, to: m[0].length - m[3]!.length };
}

/** One property as drawn: its name, and its value as text or as a list. */
export interface ShownProp {
  key: string;
  value: string | string[];
}

/** Reads the top-level properties of a YAML block, with flow (`[a, b]`) and
 * block (`- a`) lists, for display only; the file is never rewritten here. */
export function shownProps(body: string[]): ShownProp[] {
  const out: ShownProp[] = [];
  const unquote = (v: string) => v.trim().replace(/^(["'])(.*)\1$/, "$2");
  for (let i = 0; i < body.length; i++) {
    const m = /^([^:#\s][^:]*):[ \t]*(.*)$/.exec(body[i]!);
    if (!m) continue;
    const key = unquote(m[1]!);
    const raw = m[2]!.trim();
    if (raw === "" || raw === "|" || raw === ">") {
      const items: string[] = [];
      // Obsidian writes block lists without indent ("- a"); others indent them.
      while (i + 1 < body.length && /^\s*(- |-$)/.test(body[i + 1]!)) items.push(unquote(body[++i]!.replace(/^\s*-\s?/, "")));
      while (i + 1 < body.length && /^\s+\S/.test(body[i + 1]!) && !items.length) i++;
      out.push({ key, value: items.length ? items.filter((x) => x) : "" });
    } else if (/^\[.*\]$/.test(raw)) {
      const inner = raw.slice(1, -1).trim();
      out.push({ key, value: inner ? (inner.match(/"[^"]*"|'[^']*'|[^,]+/g) ?? []).map(unquote).filter((x) => x) : [] });
    } else out.push({ key, value: unquote(raw) });
  }
  return out;
}

/** The properties drawn as a compact grid: in live preview and, read-only, in reading. */
export function propertiesDOM(props: ShownProp[]): HTMLElement {
  const box = document.createElement("div");
  box.className = "cm-properties";
  // A group named by its own text: the hint to click is a tooltip, so that
  // what a screen reader says matches what is on screen.
  box.setAttribute("role", "group");
  box.setAttribute("aria-label", t("props.title"));
  for (const p of props) {
    const k = document.createElement("span");
    k.className = "cm-prop-key";
    k.textContent = p.key;
    const v = document.createElement("span");
    v.className = "cm-prop-value";
    if (Array.isArray(p.value)) {
      for (const item of p.value) {
        const pill = document.createElement("span");
        pill.className = "cm-prop-pill";
        pill.textContent = /^tags?$/i.test(p.key) ? `#${item.replace(/^#/, "")}` : item.replace(/^\[\[(?:[^\]|]*\|)?([^\]]*)\]\]$/, "$1");
        v.append(pill);
      }
      if (!p.value.length) v.classList.add("cm-prop-empty");
    } else if (p.value === "") v.classList.add("cm-prop-empty");
    else if (/^(true|false)$/i.test(p.value)) {
      const check = document.createElement("span");
      check.className = `cm-prop-check${/^true$/i.test(p.value) ? " on" : ""}`;
      check.setAttribute("role", "img");
      check.setAttribute("aria-label", t(/^true$/i.test(p.value) ? "props.checked" : "props.unchecked"));
      v.append(check);
    } else v.textContent = p.value.replace(/^\[\[(?:[^\]|]*\|)?([^\]]*)\]\]$/, "$1");
    box.append(k, v);
  }
  if (!props.length) {
    const empty = document.createElement("span");
    empty.className = "cm-prop-key";
    empty.textContent = "—";
    box.append(empty);
  }
  return box;
}

class PropertiesWidget extends WidgetType {
  constructor(readonly props: ShownProp[]) {
    super();
  }
  override eq(o: PropertiesWidget): boolean {
    return JSON.stringify(o.props) === JSON.stringify(this.props);
  }
  toDOM(view: EditorView): HTMLElement {
    const box = propertiesDOM(this.props);
    box.title = t("props.edit");
    box.tabIndex = -1;
    box.addEventListener("mousedown", (e) => {
      e.preventDefault();
      view.dispatch({ selection: { anchor: 4 } });
      view.focus();
    });
    return box;
  }
  override ignoreEvent(): boolean {
    return false;
  }
}

/** In live preview, the properties block is drawn as a compact table until the cursor enters it. */
export const frontmatterPreview = StateField.define<DecorationSet>({
  create: (state) => frontmatterDecorations(state),
  update: (deco, tr) => (tr.docChanged || tr.selection ? frontmatterDecorations(tr.state) : deco),
  provide: (f) => EditorView.decorations.from(f),
});

function frontmatterDecorations(state: EditorState): DecorationSet {
  const head = state.doc.sliceString(0, Math.min(state.doc.length, 20000));
  const r = frontmatterRange(head);
  if (!r) return Decoration.none;
  const inside = state.selection.ranges.some((s) => s.from <= r.to && s.to >= r.from);
  if (inside) return Decoration.none;
  const body = head.slice(0, r.to).split(/\r?\n/).slice(1, -1);
  return Decoration.set([Decoration.replace({ widget: new PropertiesWidget(shownProps(body).slice(0, 20)), block: true }).range(r.from, r.to)]);
}
