// Live preview: Markdown markup is hidden and links, tasks, images and math
// are drawn in place, except on the lines that hold the cursor, which show
// the source. Headings and code blocks are styled in every mode.

import { syntaxTree } from "@codemirror/language";
import { Facet, StateField, type EditorState, type Range } from "@codemirror/state";
import { Decoration, type DecorationSet, EditorView, ViewPlugin, type ViewUpdate, WidgetType } from "@codemirror/view";
import { splitWiki } from "./syntax";

export interface PreviewHost {
  /** Open a note by link target; `newTab` for Ctrl+click or middle click. */
  openLink(target: string, sub: string | null, newTab: boolean): void;
  /** Open a web address in the default browser. */
  openUrl(url: string): void;
  /** URL the web view can load for an embedded vault file, or null when missing. */
  resolveFile(target: string): Promise<string | null>;
  /** Load images from the internet. */
  remoteMedia(): boolean;
}

export const previewHost = Facet.define<PreviewHost, PreviewHost | null>({ combine: (v) => v[0] ?? null });

const IMAGE_EXT = /\.(png|jpe?g|gif|webp|svg|bmp|avif)$/i;

class LinkWidget extends WidgetType {
  constructor(readonly text: string, readonly target: string, readonly sub: string | null, readonly embed: boolean) {
    super();
  }
  override eq(o: LinkWidget): boolean {
    return o.text === this.text && o.target === this.target && o.sub === this.sub && o.embed === this.embed;
  }
  toDOM(): HTMLElement {
    const a = document.createElement("span");
    a.className = this.embed ? "cm-wikilink cm-embed-link" : "cm-wikilink";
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

class ImageWidget extends WidgetType {
  constructor(readonly src: string, readonly alt: string, readonly vault: boolean, readonly width: number | null) {
    super();
  }
  override eq(o: ImageWidget): boolean {
    return o.src === this.src && o.alt === this.alt && o.width === this.width;
  }
  toDOM(view: EditorView): HTMLElement {
    const img = document.createElement("img");
    img.className = "cm-image";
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

const hide = Decoration.replace({});
const headingLine = [1, 2, 3, 4, 5, 6].map((n) => Decoration.line({ class: `cm-h cm-h${n}` }));
const codeLine = Decoration.line({ class: "cm-codeblock" });
const quoteLine = Decoration.line({ class: "cm-quote" });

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
  for (const { from, to } of ranges) {
    syntaxTree(state).iterate({
      from,
      to,
      enter: (node) => {
        const name = node.name;
        const heading = /^ATXHeading(\d)$/.exec(name);
        if (heading) {
          out.push(headingLine[Number(heading[1]) - 1]!.range(doc.lineAt(node.from).from));
          if (live && !isActive(node.from, node.to)) {
            const mark = node.node.getChild("HeaderMark");
            if (mark && mark.from === doc.lineAt(node.from).from) {
              const after = doc.sliceString(mark.to, mark.to + 1) === " " ? mark.to + 1 : mark.to;
              out.push(hide.range(mark.from, after));
            }
            const closing = node.node.getChildren("HeaderMark")[1];
            if (closing) out.push(hide.range(closing.from, closing.to));
          }
          return;
        }
        if (name === "FencedCode" || name === "CodeBlock") {
          for (let l = doc.lineAt(node.from).number; l <= doc.lineAt(node.to).number; l++) {
            out.push(codeLine.range(doc.line(l).from));
          }
          return false;
        }
        if (name === "Blockquote") {
          for (let l = doc.lineAt(node.from).number; l <= doc.lineAt(node.to).number; l++) {
            out.push(quoteLine.range(doc.line(l).from));
          }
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
            if (name === "Embed" && IMAGE_EXT.test(target)) {
              const width = alias && /^\d+(x\d+)?$/.test(alias) ? parseInt(alias, 10) : null;
              out.push(Decoration.replace({ widget: new ImageWidget(target, alias ?? target, true, width) }).range(node.from, node.to));
            } else {
              const text = alias ?? (sub ? (target ? `${target} › ${sub.replace(/^\^/, "")}` : sub.replace(/^\^/, "")) : target);
              out.push(Decoration.replace({ widget: new LinkWidget(text, target, sub, name === "Embed") }).range(node.from, node.to));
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
                out.push(Decoration.replace({ widget: new ImageWidget(target, doc.sliceString(textFrom, textTo), !remote, null) }).range(node.from, node.to));
              }
              return false;
            }
            out.push(hide.range(node.from, textFrom));
            out.push(Decoration.mark({ class: "cm-rendered-link", attributes: { "data-url": href } }).range(textFrom, textTo));
            out.push(hide.range(textTo, node.to));
            return false;
          }
          case "Task": {
            const marker = node.node.getChild("TaskMarker");
            if (!marker) return;
            const at = marker.from + 1;
            const checked = doc.sliceString(at, at + 1).toLowerCase() === "x";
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
          case "HorizontalRule":
            if (inactive) out.push(Decoration.replace({ widget: new RuleWidget() }).range(node.from, node.to));
            return false;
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
      }
      update(u: ViewUpdate) {
        if (u.docChanged || u.viewportChanged || u.selectionSet || u.focusChanged || syntaxTree(u.startState) !== syntaxTree(u.state)) {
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

class PropertiesWidget extends WidgetType {
  constructor(readonly lines: string[]) {
    super();
  }
  override eq(o: PropertiesWidget): boolean {
    return o.lines.join("\n") === this.lines.join("\n");
  }
  toDOM(view: EditorView): HTMLElement {
    const box = document.createElement("div");
    box.className = "cm-properties";
    box.setAttribute("role", "button");
    box.tabIndex = -1;
    for (const line of this.lines) {
      const m = /^([^:#\s][^:]*):\s*(.*)$/.exec(line);
      const row = document.createElement("div");
      row.className = m ? "cm-prop" : "cm-prop-more";
      if (m) {
        const k = document.createElement("span");
        k.className = "cm-prop-key";
        k.textContent = m[1]!.replace(/^["']|["']$/g, "");
        const v = document.createElement("span");
        v.className = "cm-prop-value";
        v.textContent = m[2]!;
        row.append(k, v);
      } else row.textContent = line.trim();
      box.append(row);
    }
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
  const shown = body.filter((l) => /^\S/.test(l)).slice(0, 12);
  if (body.length === 0) shown.push("—");
  return Decoration.set([Decoration.replace({ widget: new PropertiesWidget(shown), block: true }).range(r.from, r.to)]);
}
