// The canvas editor (F87): cards of text, notes, files, web links and groups
// on an endless surface, joined by arrows, saved as JSON Canvas 1.0.
//
// Everything can be done from the keyboard: Tab goes from card to card in
// reading order, Space adds the focused card to the selection, C joins the
// selected cards, arrows move them (Alt+arrows resize), Enter edits or opens,
// Delete removes. A live region says what each action did.

import { t } from "../i18n";
import { basename, extension, h, shownName, typeBadge } from "../ui/dom";
import { iconButton, type IconName } from "../ui/icons";
import {
  bounds,
  cssColor,
  drawable,
  arrowHead,
  edgePath,
  firstHeading,
  edgeSides,
  groupMembers,
  ids,
  newId,
  paintOrder,
  parseCanvas,
  readingOrder,
  removeNodes,
  serializeCanvas,
  sideToward,
  snap,
  validEdge,
  type CanvasDoc,
  type CEdge,
  type CNode,
  type Layout,
  type Point,
  type Rect,
  type Side,
} from "./model";

export interface CanvasHost {
  /** Writes the file; `base` is the text it had when last read or written. */
  save(path: string, text: string, base: string): Promise<void>;
  /** Sanitized HTML of Markdown, as in the reading view. */
  render(path: string, text: string): Promise<string>;
  enhance(el: HTMLElement): Promise<void>;
  read(path: string): Promise<string>;
  fileUrl(path: string): Promise<string>;
  /** "note", "image", another kind, or null when the file does not exist. */
  kindOf(path: string): string | null;
  open(path: string, sub?: string, newTab?: boolean): void;
  openUrl(url: string): void;
  pickFile(): Promise<string | null>;
  prompt(label: string, value: string): Promise<string | null>;
  notice(text: string, kind?: "info" | "error"): void;
}

const MIN_W = 60;
const MIN_H = 40;
const COLORS = ["", "1", "2", "3", "4", "5", "6"];
/** The spacing of the backdrop dots, in canvas units. */
const GRID = 20;
const IMAGE = new Set(["png", "jpg", "jpeg", "gif", "webp", "svg", "avif", "bmp"]);

type Drag =
  | { kind: "pan"; start: Point; tx: number; ty: number }
  | { kind: "move"; start: Point; items: { n: CNode; x: number; y: number }[]; moved: boolean }
  | { kind: "resize"; start: Point; n: CNode; w: number; h: number }
  | { kind: "connect"; from: CNode; side: Side; path: SVGPathElement }
  | { kind: "marquee"; start: Point; box: HTMLElement };

export class CanvasView {
  readonly el: HTMLElement;
  private viewport: HTMLElement;
  private world: HTMLElement;
  private svg: SVGSVGElement;
  /** The dotted backdrop under the cards. */
  private grid: SVGSVGElement;
  private live: HTMLElement;
  private zoomOut: HTMLOutputElement;
  private colorSel: HTMLSelectElement;
  private doc: CanvasDoc = { nodes: [], edges: [] };
  private layout: Layout = { indent: "\t", newline: true };
  private base: string;
  private broken: string | null = null;
  private tx = 0;
  private ty = 0;
  private zoom = 1;
  /** Selected node ids, in the order they were picked. */
  private selection: string[] = [];
  private edgeSel: string | null = null;
  private els = new Map<string, HTMLElement>();
  private rendered = new Map<string, string>();
  private undoStack: string[] = [];
  private redoStack: string[] = [];
  private drag: Drag | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private saving: Promise<void> = Promise.resolve();
  private dirty = false;
  private fitted = false;

  constructor(
    public path: string,
    text: string,
    private host: CanvasHost,
  ) {
    this.base = text;
    const btn = (label: string, name: IconName, run: () => void) => iconButton(name, label, run);
    this.zoomOut = h("output", { class: "canvas-zoom", "aria-live": "off" }, "100 %");
    this.colorSel = h("select", { "aria-label": t("canvas.color"), title: t("canvas.color") }, ...COLORS.map((c) => h("option", { value: c }, c ? t(`canvas.color${c}`) : t("canvas.colorNone"))));
    this.colorSel.addEventListener("change", () => this.setColor(this.colorSel.value));
    const bar = h(
      "div",
      { class: "canvas-bar", role: "toolbar", "aria-label": t("canvas.toolbar") },
      btn(t("canvas.addText"), "textCard", () => this.addText()),
      btn(t("canvas.addFile"), "note", () => void this.addFile()),
      btn(t("canvas.addLink"), "links", () => void this.addLink()),
      btn(t("canvas.addGroup"), "group", () => this.addGroup()),
      this.colorSel,
      h("span", { class: "canvas-sep" }),
      btn(t("canvas.zoomOut"), "zoomOut", () => this.zoomBy(1 / 1.25)),
      this.zoomOut,
      btn(t("canvas.zoomIn"), "zoomIn", () => this.zoomBy(1.25)),
      btn(t("canvas.fit"), "fit", () => this.fit()),
      h("span", { class: "canvas-sep" }),
      btn(t("canvas.undo"), "undo", () => this.undo()),
      btn(t("canvas.redo"), "redo", () => this.redo()),
    );
    this.svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    this.svg.setAttribute("class", "canvas-edges");
    this.svg.setAttribute("aria-hidden", "true");
    this.world = h("div", { class: "canvas-world" });
    this.world.append(this.svg);
    // The dotted backdrop: an SVG pattern that follows the pan and the zoom.
    const dots = `canvas-dots-${Math.random().toString(36).slice(2)}`;
    this.grid = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    this.grid.setAttribute("class", "canvas-grid");
    this.grid.setAttribute("aria-hidden", "true");
    this.grid.innerHTML = `<defs><pattern id="${dots}" patternUnits="userSpaceOnUse" width="${GRID}" height="${GRID}"><circle class="canvas-dot" cx="1" cy="1" r="1"/></pattern></defs><rect width="100%" height="100%" fill="url(#${dots})"/>`;
    const helpId = `canvas-help-${Math.random().toString(36).slice(2)}`;
    this.viewport = h(
      "div",
      { class: "canvas-viewport", tabindex: "0", role: "region", "aria-roledescription": t("canvas.role"), "aria-label": basename(path), "aria-describedby": helpId },
      this.grid,
      this.world,
    );
    this.live = h("div", { class: "sr-only", "aria-live": "polite" });
    this.el = h("div", { class: "canvas-view", tabindex: "-1" }, bar, this.viewport, h("p", { id: helpId, class: "sr-only" }, t("canvas.help")), this.live);
    this.listen();
    this.load(text);
  }

  // ---------- File ----------

  private load(text: string): void {
    try {
      const { doc, layout } = parseCanvas(text);
      this.doc = doc;
      this.layout = layout;
      this.broken = null;
    } catch (e) {
      this.broken = e instanceof Error ? e.message : String(e);
    }
    this.renderAll();
    const hidden = this.doc.nodes.filter((n) => !drawable(n)).length;
    if (hidden) this.host.notice(t("canvas.hidden", { n: hidden }));
  }

  /** The text of the canvas as it would be written now. */
  text(): string {
    return serializeCanvas(this.doc, this.layout);
  }

  private changed(): void {
    this.dirty = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.save(), 400);
  }

  async save(): Promise<void> {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (!this.dirty || this.broken) return this.saving;
    this.dirty = false;
    const text = this.text();
    const base = this.base;
    this.saving = this.saving.then(async () => {
      try {
        await this.host.save(this.path, text, base);
        this.base = text;
      } catch (e) {
        this.dirty = true;
        this.host.notice(String(e), "error");
      }
    });
    return this.saving;
  }

  /** The file changed on disk: show it, unless there are changes not yet written. */
  async reload(): Promise<void> {
    if (this.dirty) return this.save();
    const text = await this.host.read(this.path);
    if (text === this.base) return;
    this.base = text;
    this.rendered.clear();
    this.load(text);
  }

  moved(path: string): void {
    this.path = path;
    this.viewport.setAttribute("aria-label", basename(path));
  }

  focus(): void {
    this.viewport.focus();
  }

  destroy(): void {
    void this.save();
    this.el.remove();
  }

  // ---------- History ----------

  /** Call before every change, so that it can be undone. */
  private snapshot(): void {
    this.undoStack.push(this.text());
    if (this.undoStack.length > 200) this.undoStack.shift();
    this.redoStack = [];
  }

  undo(): void {
    const prev = this.undoStack.pop();
    if (prev === undefined) return;
    this.redoStack.push(this.text());
    this.restore(prev);
    this.say(t("canvas.undone"));
  }

  redo(): void {
    const next = this.redoStack.pop();
    if (next === undefined) return;
    this.undoStack.push(this.text());
    this.restore(next);
    this.say(t("canvas.redone"));
  }

  private restore(text: string): void {
    this.doc = parseCanvas(text).doc;
    const known = ids(this.doc);
    this.selection = this.selection.filter((id) => known.has(id));
    if (this.edgeSel && !known.has(this.edgeSel)) this.edgeSel = null;
    this.renderAll();
    this.changed();
  }

  // ---------- Geometry ----------

  private nodes(): CNode[] {
    return this.doc.nodes.filter(drawable);
  }

  private node(id: string): CNode | undefined {
    return this.nodes().find((n) => n.id === id);
  }

  private toWorld(clientX: number, clientY: number): Point {
    const r = this.viewport.getBoundingClientRect();
    return { x: (clientX - r.left - this.tx) / this.zoom, y: (clientY - r.top - this.ty) / this.zoom };
  }

  /** The middle of what is on screen, in canvas units. */
  private viewCenter(): Point {
    const w = this.viewport.clientWidth || 800;
    const hh = this.viewport.clientHeight || 600;
    return { x: (w / 2 - this.tx) / this.zoom, y: (hh / 2 - this.ty) / this.zoom };
  }

  private applyTransform(): void {
    this.world.style.transform = `translate(${this.tx}px, ${this.ty}px) scale(${this.zoom})`;
    this.grid.querySelector("pattern")?.setAttribute("patternTransform", `translate(${this.tx} ${this.ty}) scale(${this.zoom})`);
    this.zoomOut.value = `${Math.round(this.zoom * 100)} %`;
  }

  zoomBy(f: number, at?: Point): void {
    const w = this.viewport.clientWidth || 800;
    const hh = this.viewport.clientHeight || 600;
    const sx = at?.x ?? w / 2;
    const sy = at?.y ?? hh / 2;
    const z = Math.min(4, Math.max(0.1, this.zoom * f));
    this.tx = sx - ((sx - this.tx) * z) / this.zoom;
    this.ty = sy - ((sy - this.ty) * z) / this.zoom;
    this.zoom = z;
    this.applyTransform();
  }

  fit(): void {
    const b = bounds(this.nodes());
    const w = this.viewport.clientWidth || 800;
    const hh = this.viewport.clientHeight || 600;
    if (!b) {
      this.zoom = 1;
      this.tx = w / 2;
      this.ty = hh / 2;
    } else {
      this.zoom = Math.min(1, Math.max(0.1, Math.min((w - 80) / Math.max(1, b.width), (hh - 80) / Math.max(1, b.height))));
      this.tx = w / 2 - (b.x + b.width / 2) * this.zoom;
      this.ty = hh / 2 - (b.y + b.height / 2) * this.zoom;
    }
    this.applyTransform();
  }

  /** Scrolls so that `r` is on screen. */
  private reveal(r: Rect): void {
    const w = this.viewport.clientWidth;
    const hh = this.viewport.clientHeight;
    if (!w || !hh) return;
    const x0 = r.x * this.zoom + this.tx;
    const y0 = r.y * this.zoom + this.ty;
    const x1 = x0 + r.width * this.zoom;
    const y1 = y0 + r.height * this.zoom;
    if (x0 < 0) this.tx -= x0 - 20;
    else if (x1 > w) this.tx -= Math.min(x0 - 20, x1 - w + 20);
    if (y0 < 0) this.ty -= y0 - 20;
    else if (y1 > hh) this.ty -= Math.min(y0 - 20, y1 - hh + 20);
    this.applyTransform();
  }

  // ---------- Drawing ----------

  private renderAll(): void {
    for (const el of this.els.values()) el.remove();
    this.els.clear();
    this.world.querySelector(".canvas-broken")?.remove();
    if (this.broken) {
      this.world.append(h("div", { class: "canvas-broken", role: "alert" }, t("canvas.broken", { error: this.broken })));
      this.drawEdges();
      return;
    }
    for (const n of paintOrder(this.nodes())) {
      const el = this.nodeEl(n);
      this.els.set(n.id, el);
      this.world.append(el);
    }
    this.order();
    this.drawEdges();
    this.markSelection();
    if (!this.fitted) {
      this.fitted = true;
      // Wait for the tab to be laid out before fitting.
      requestAnimationFrame(() => this.fit());
      this.fit();
    }
  }

  /** Puts the cards in reading order for Tab, whatever order they are drawn in. */
  private order(): void {
    readingOrder(this.nodes()).forEach((n, i) => this.els.get(n.id)?.style.setProperty("--tab-order", String(i)));
    const sorted = readingOrder(this.nodes())
      .map((n) => this.els.get(n.id))
      .filter((x): x is HTMLElement => !!x);
    // Groups stay first in the DOM (behind), the rest follow reading order.
    const groups = sorted.filter((el) => el.classList.contains("canvas-group"));
    const rest = sorted.filter((el) => !el.classList.contains("canvas-group"));
    for (const el of [...groups, ...rest]) this.world.append(el);
  }

  private label(n: CNode): string {
    switch (n.type) {
      case "text":
        return t("canvas.textCard", { text: (n.text ?? "").replace(/\s+/g, " ").trim().slice(0, 80) || t("canvas.empty") });
      case "file":
        return t("canvas.fileCard", { name: basename(n.file ?? "") });
      case "link":
        return t("canvas.linkCard", { url: n.url ?? "" });
      case "group":
        return t("canvas.groupCard", { label: n.label ?? "" });
      default:
        return t("canvas.otherCard", { type: n.type });
    }
  }

  private nodeEl(n: CNode): HTMLElement {
    const el = h("div", {
      class: `canvas-node canvas-${/^[a-z]+$/.test(n.type) ? n.type : "other"}`,
      tabindex: "0",
      role: "group",
      "aria-roledescription": t("canvas.card"),
      "aria-label": this.label(n),
      "data-id": n.id,
    });
    this.place(n, el);
    const color = cssColor(n.color);
    if (color) el.style.setProperty("--card-color", color);
    const body = h("div", { class: "canvas-body" });
    el.append(body);
    this.fillBody(n, body);
    for (const side of ["top", "right", "bottom", "left"] as Side[]) {
      el.append(h("div", { class: `canvas-handle canvas-handle-${side}`, "data-side": side, title: t("canvas.connectHint"), "aria-hidden": "true" }));
    }
    el.append(h("div", { class: "canvas-resize", "aria-hidden": "true" }));
    return el;
  }

  private place(n: CNode, el = this.els.get(n.id)): void {
    if (!el) return;
    el.style.left = `${n.x}px`;
    el.style.top = `${n.y}px`;
    el.style.width = `${n.width}px`;
    el.style.height = `${n.height}px`;
  }

  private fillBody(n: CNode, body: HTMLElement): void {
    body.replaceChildren();
    if (n.type === "text") {
      const text = n.text ?? "";
      body.classList.add("reading", "markdown");
      body.dataset.key = text;
      const done = this.rendered.get(text);
      const fill = async (html: string) => {
        if (body.dataset.key !== text) return;
        body.innerHTML = html;
        await this.host.enhance(body);
      };
      if (done !== undefined) void fill(done);
      else
        void this.host.render(this.path, text).then((html) => {
          this.rendered.set(text, html);
          return fill(html);
        });
    } else if (n.type === "file") {
      const file = n.file ?? "";
      const kind = this.host.kindOf(file);
      // The name without its extension, the type in a badge; a note's name is
      // left out when its first heading already says it.
      const head = h("button", { type: "button", class: "canvas-file-name", title: t("canvas.openFile") }, (kind === "note" ? basename(file) : shownName(file)) + (n.subpath ?? ""), kind === "note" ? null : typeBadge(file));
      head.addEventListener("click", (e) => this.host.open(file, n.subpath?.replace(/^#/, ""), e.ctrlKey || e.metaKey));
      body.append(head);
      if (kind === null) {
        body.parentElement?.classList.add("missing");
        body.append(h("p", { class: "muted" }, t("canvas.fileMissing")));
      } else if (kind === "note") {
        const inner = h("div", { class: "reading markdown canvas-note" });
        body.append(inner);
        void this.host
          .read(file)
          .then((text) => {
            const title = firstHeading(text);
            if (!n.subpath && title !== null && title.normalize("NFC").toLowerCase() === basename(file).normalize("NFC").toLowerCase()) head.hidden = true;
            return this.host.render(file, text);
          })
          .then(async (html) => {
            inner.innerHTML = html;
            await this.host.enhance(inner);
          })
          .catch(() => inner.append(h("p", { class: "muted" }, t("canvas.fileMissing"))));
      } else if (IMAGE.has(extension(file).toLowerCase())) {
        const img = h("img", { alt: basename(file), draggable: "false" });
        body.append(img);
        void this.host.fileUrl(file).then((u) => (img.src = u));
      } else {
        body.append(h("p", { class: "muted" }, t("canvas.fileOther", { ext: extension(file) || "?" })));
      }
    } else if (n.type === "link") {
      const url = n.url ?? "";
      const safe = /^https?:\/\//i.test(url);
      const a = h("button", { type: "button", class: "canvas-url", disabled: !safe, title: t("canvas.openLink") }, url);
      a.addEventListener("click", () => safe && this.host.openUrl(url));
      body.append(a, h("p", { class: "muted small" }, t("canvas.linkNote")));
    } else if (n.type === "group") {
      body.append(h("div", { class: "canvas-group-label" }, n.label ?? ""));
    } else {
      body.append(h("p", { class: "muted" }, t("canvas.otherCard", { type: n.type })));
    }
  }

  private drawEdges(): void {
    for (const el of [...this.svg.querySelectorAll(".canvas-edge")]) el.remove();
    const known = new Set(this.nodes().map((n) => n.id));
    for (const e of this.doc.edges) {
      if (!validEdge(e, known)) continue;
      const a = this.node(e.fromNode)!;
      const b = this.node(e.toNode)!;
      const [fs, ts] = edgeSides(e, a, b);
      const p = edgePath(a, fs, b, ts);
      const g = document.createElementNS("http://www.w3.org/2000/svg", "g");
      g.setAttribute("class", `canvas-edge${e.id === this.edgeSel ? " selected" : ""}`);
      g.dataset.id = e.id;
      const color = cssColor(e.color);
      if (color) g.style.setProperty("--edge-color", color);
      const hit = document.createElementNS("http://www.w3.org/2000/svg", "path");
      hit.setAttribute("d", p.d);
      hit.setAttribute("class", "canvas-edge-hit");
      const line = document.createElementNS("http://www.w3.org/2000/svg", "path");
      line.setAttribute("d", p.d);
      line.setAttribute("class", "canvas-edge-line");
      g.append(hit, line);
      const head = (tip: { x: number; y: number }, dir: { x: number; y: number }) => {
        const a = document.createElementNS("http://www.w3.org/2000/svg", "path");
        a.setAttribute("d", arrowHead(tip, dir));
        a.setAttribute("class", "canvas-edge-head");
        g.append(a);
      };
      if ((e.toEnd ?? "arrow") === "arrow") head(p.end, p.endDir);
      if (e.fromEnd === "arrow") head(p.start, p.startDir);
      if (e.label) {
        const txt = document.createElementNS("http://www.w3.org/2000/svg", "text");
        txt.setAttribute("x", String(p.mid.x));
        txt.setAttribute("y", String(p.mid.y));
        txt.setAttribute("class", "canvas-edge-label");
        txt.textContent = e.label;
        g.append(txt);
      }
      this.svg.append(g);
    }
  }

  private markSelection(): void {
    for (const [id, el] of this.els) el.classList.toggle("selected", this.selection.includes(id));
    for (const g of this.svg.querySelectorAll<SVGGElement>(".canvas-edge")) g.classList.toggle("selected", g.dataset.id === this.edgeSel);
    const first = this.selection.map((id) => this.node(id)).find(Boolean);
    const edge = this.edgeSel ? this.doc.edges.find((e) => e.id === this.edgeSel) : undefined;
    this.colorSel.value = (edge?.color ?? first?.color ?? "") as string;
    if (!COLORS.includes(this.colorSel.value)) this.colorSel.value = "";
  }

  private say(text: string): void {
    this.live.textContent = "";
    this.live.textContent = text;
  }

  // ---------- Selection ----------

  select(idsToSelect: string[], add = false): void {
    this.edgeSel = null;
    this.selection = add ? [...this.selection.filter((x) => !idsToSelect.includes(x)), ...idsToSelect] : [...idsToSelect];
    this.markSelection();
  }

  private toggleSelect(id: string): void {
    this.edgeSel = null;
    this.selection = this.selection.includes(id) ? this.selection.filter((x) => x !== id) : [...this.selection, id];
    this.markSelection();
    this.say(t(this.selection.includes(id) ? "canvas.selected" : "canvas.unselected", { n: this.selection.length }));
  }

  /** The cards an action applies to: the selection, or the focused card. */
  private targets(): CNode[] {
    const focused = (document.activeElement as HTMLElement | null)?.closest<HTMLElement>(".canvas-node")?.dataset.id;
    if (focused && !this.selection.includes(focused)) return [this.node(focused)].filter((x): x is CNode => !!x);
    return this.selection.map((id) => this.node(id)).filter((x): x is CNode => !!x);
  }

  // ---------- Changes ----------

  private addNode(n: Omit<CNode, "id">, edit = false): CNode {
    this.snapshot();
    const node = { id: newId(ids(this.doc)), ...n } as CNode;
    this.doc.nodes.push(node);
    this.renderAll();
    this.select([node.id]);
    this.reveal(node);
    this.changed();
    this.els.get(node.id)?.focus();
    this.say(t("canvas.added", { card: this.label(node) }));
    if (edit) this.editText(node);
    return node;
  }

  /** Where a new card goes: under the selection, or in the middle of the view. */
  private spot(w: number, hh: number): Point {
    const sel = bounds(this.targets());
    if (sel) return { x: sel.x, y: snap(sel.y + sel.height + 40) };
    const c = this.viewCenter();
    return { x: snap(c.x - w / 2), y: snap(c.y - hh / 2) };
  }

  addText(at?: Point): void {
    if (this.broken) return;
    const p = at ?? this.spot(260, 140);
    this.addNode({ type: "text", text: "", x: p.x, y: p.y, width: 260, height: 140 }, true);
  }

  async addFile(): Promise<void> {
    if (this.broken) return;
    const file = await this.host.pickFile();
    if (!file) return;
    const note = this.host.kindOf(file) === "note";
    const p = this.spot(400, note ? 400 : 300);
    this.addNode({ type: "file", file, x: p.x, y: p.y, width: 400, height: note ? 400 : 300 });
  }

  async addLink(): Promise<void> {
    if (this.broken) return;
    const url = (await this.host.prompt(t("canvas.addLink"), "https://"))?.trim();
    if (!url || url === "https://") return;
    if (!/^https?:\/\/\S+$/i.test(url)) {
      this.host.notice(t("canvas.badUrl"), "error");
      return;
    }
    const p = this.spot(400, 120);
    this.addNode({ type: "link", url, x: p.x, y: p.y, width: 400, height: 120 });
  }

  /** A group around the selected cards, or an empty one. */
  addGroup(): void {
    if (this.broken) return;
    const sel = bounds(this.targets());
    if (sel) {
      this.snapshot();
      const g = { id: newId(ids(this.doc)), type: "group", label: "", x: sel.x - 40, y: sel.y - 60, width: sel.width + 80, height: sel.height + 100 } as CNode;
      // Groups go first so they are drawn behind.
      this.doc.nodes.unshift(g);
      this.renderAll();
      this.select([g.id]);
      this.changed();
      this.els.get(g.id)?.focus();
      this.say(t("canvas.added", { card: this.label(g) }));
      void this.rename(g);
    } else {
      const p = this.spot(500, 400);
      this.addNode({ type: "group", label: "", x: p.x, y: p.y, width: 500, height: 400 });
    }
  }

  private async rename(g: CNode): Promise<void> {
    const label = await this.host.prompt(t("canvas.groupName"), g.label ?? "");
    if (label === null || label === (g.label ?? "")) return;
    this.snapshot();
    g.label = label;
    this.renderAll();
    this.changed();
    this.els.get(g.id)?.focus();
  }

  remove(): void {
    if (this.edgeSel) {
      this.snapshot();
      this.doc.edges = this.doc.edges.filter((e) => e.id !== this.edgeSel);
      this.edgeSel = null;
      this.drawEdges();
      this.changed();
      this.say(t("canvas.edgeRemoved"));
      this.viewport.focus();
      return;
    }
    const go = this.targets();
    if (!go.length) return;
    this.snapshot();
    const next = readingOrder(this.nodes()).find((n) => !go.includes(n) && n.y >= go[0]!.y);
    removeNodes(this.doc, new Set(go.map((n) => n.id)));
    this.selection = [];
    this.renderAll();
    this.changed();
    this.say(t("canvas.removed", { n: go.length }));
    (next ? this.els.get(next.id) : this.viewport)?.focus();
  }

  duplicate(): void {
    const src = this.targets();
    if (!src.length) return;
    this.snapshot();
    const taken = ids(this.doc);
    const copies = src.map((n) => {
      const c = structuredClone(n) as CNode;
      c.id = newId(taken);
      taken.add(c.id);
      c.x += 40;
      c.y += 40;
      return c;
    });
    this.doc.nodes.push(...copies);
    this.renderAll();
    this.select(copies.map((c) => c.id));
    this.changed();
    this.els.get(copies[0]!.id)?.focus();
  }

  /** Joins the selected cards in the order they were picked. */
  connect(): void {
    const sel = this.selection.map((id) => this.node(id)).filter((x): x is CNode => !!x);
    if (sel.length < 2) {
      this.say(t("canvas.connectNeedsTwo"));
      return;
    }
    this.snapshot();
    const taken = ids(this.doc);
    for (let i = 0; i + 1 < sel.length; i++) {
      const e: CEdge = { id: newId(taken), fromNode: sel[i]!.id, toNode: sel[i + 1]!.id, toEnd: "arrow" };
      taken.add(e.id);
      this.doc.edges.push(e);
    }
    this.drawEdges();
    this.changed();
    this.say(t("canvas.connected", { from: this.label(sel[0]!), to: this.label(sel[sel.length - 1]!) }));
  }

  private setColor(c: string): void {
    const edge = this.edgeSel ? this.doc.edges.find((e) => e.id === this.edgeSel) : undefined;
    const nodes = edge ? [] : this.targets();
    if (!edge && !nodes.length) return;
    this.snapshot();
    for (const x of edge ? [edge] : nodes) {
      if (c) x.color = c;
      else delete x.color;
    }
    this.renderAll();
    this.changed();
  }

  private moveBy(nodes: CNode[], dx: number, dy: number): void {
    const all = new Set(nodes);
    for (const n of nodes) if (n.type === "group") for (const m of groupMembers(this.doc, n)) all.add(m);
    for (const n of all) {
      n.x += dx;
      n.y += dy;
      this.place(n);
    }
    this.drawEdges();
  }

  editText(n: CNode): void {
    if (n.type === "group") {
      void this.rename(n);
      return;
    }
    if (n.type === "file") {
      this.host.open(n.file ?? "", n.subpath?.replace(/^#/, ""));
      return;
    }
    if (n.type === "link") {
      if (/^https?:\/\//i.test(n.url ?? "")) this.host.openUrl(n.url!);
      return;
    }
    if (n.type !== "text") return;
    const el = this.els.get(n.id);
    if (!el || el.querySelector("textarea")) return;
    const area = h("textarea", { class: "canvas-edit", spellcheck: "true", "aria-label": t("canvas.editText") });
    area.value = n.text ?? "";
    const body = el.querySelector<HTMLElement>(".canvas-body")!;
    body.hidden = true;
    el.append(area);
    el.classList.add("editing");
    area.focus();
    let done = false;
    const finish = (keep: boolean) => {
      if (done) return;
      done = true;
      const value = area.value;
      area.remove();
      body.hidden = false;
      el.classList.remove("editing");
      if (keep && value !== (n.text ?? "")) {
        this.snapshot();
        n.text = value;
        el.setAttribute("aria-label", this.label(n));
        this.fillBody(n, body);
        this.changed();
      }
      el.focus();
    };
    area.addEventListener("blur", () => finish(true));
    area.addEventListener("keydown", (e) => {
      e.stopPropagation();
      if (e.key === "Escape") finish(true);
      else if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) finish(true);
    });
  }

  private async labelEdge(e: CEdge): Promise<void> {
    const label = await this.host.prompt(t("canvas.edgeLabel"), e.label ?? "");
    if (label === null) return;
    this.snapshot();
    if (label) e.label = label;
    else delete e.label;
    this.drawEdges();
    this.changed();
  }

  // ---------- Input ----------

  private listen(): void {
    const vp = this.viewport;
    vp.addEventListener("pointerdown", (e) => this.down(e));
    vp.addEventListener("pointermove", (e) => this.move(e));
    vp.addEventListener("pointerup", (e) => this.up(e));
    vp.addEventListener("pointercancel", () => this.cancelDrag());
    vp.addEventListener(
      "wheel",
      (e) => {
        e.preventDefault();
        if (e.ctrlKey || e.metaKey) {
          const r = vp.getBoundingClientRect();
          this.zoomBy(Math.exp(-e.deltaY * 0.0015), { x: e.clientX - r.left, y: e.clientY - r.top });
        } else {
          this.tx -= e.shiftKey ? e.deltaY : e.deltaX;
          this.ty -= e.shiftKey ? 0 : e.deltaY;
          this.applyTransform();
        }
      },
      { passive: false },
    );
    vp.addEventListener("dblclick", (e) => {
      if (this.broken) return;
      const target = e.target as Element;
      const edge = target.closest<SVGGElement>(".canvas-edge");
      if (edge) {
        const ed = this.doc.edges.find((x) => x.id === edge.dataset.id);
        if (ed) void this.labelEdge(ed);
        return;
      }
      const card = target.closest<HTMLElement>(".canvas-node");
      if (card) {
        const n = this.node(card.dataset.id ?? "");
        if (n && !(target as HTMLElement).closest("button, textarea")) this.editText(n);
        return;
      }
      const p = this.toWorld(e.clientX, e.clientY);
      this.addText({ x: snap(p.x - 130), y: snap(p.y - 70) });
    });
    this.el.addEventListener("keydown", (e) => this.key(e));
    vp.addEventListener("focusin", (e) => {
      const card = (e.target as HTMLElement).closest<HTMLElement>(".canvas-node");
      const n = card && this.node(card.dataset.id ?? "");
      if (n) this.reveal(n);
    });
  }

  private down(e: PointerEvent): void {
    if (this.broken) return;
    if (e.button !== 0) return;
    const target = e.target as Element;
    if (target.closest("textarea, button, select, a, input")) return;
    const p = this.toWorld(e.clientX, e.clientY);
    const handle = target.closest<HTMLElement>(".canvas-handle");
    const card = target.closest<HTMLElement>(".canvas-node");
    const n = card ? this.node(card.dataset.id ?? "") : undefined;
    this.viewport.setPointerCapture?.(e.pointerId);
    if (handle && n) {
      const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
      path.setAttribute("class", "canvas-edge-line canvas-edge-temp");
      this.svg.append(path);
      this.drag = { kind: "connect", from: n, side: handle.dataset.side as Side, path };
      return;
    }
    if (target.closest(".canvas-resize") && n) {
      this.snapshot();
      this.drag = { kind: "resize", start: p, n, w: n.width, h: n.height };
      return;
    }
    if (n) {
      if (e.shiftKey) this.toggleSelect(n.id);
      else if (!this.selection.includes(n.id)) this.select([n.id]);
      card!.focus({ preventScroll: true });
      const moving = this.selection.map((id) => this.node(id)).filter((x): x is CNode => !!x);
      const all = new Set(moving);
      for (const m of moving) if (m.type === "group") for (const c of groupMembers(this.doc, m)) all.add(c);
      this.drag = { kind: "move", start: p, items: [...all].map((x) => ({ n: x, x: x.x, y: x.y })), moved: false };
      return;
    }
    const edge = target.closest<SVGGElement>(".canvas-edge");
    if (edge) {
      this.selection = [];
      this.edgeSel = edge.dataset.id ?? null;
      this.markSelection();
      this.viewport.focus({ preventScroll: true });
      return;
    }
    this.viewport.focus({ preventScroll: true });
    if (e.shiftKey) {
      const box = h("div", { class: "canvas-marquee" });
      this.world.append(box);
      this.drag = { kind: "marquee", start: p, box };
    } else {
      if (this.selection.length || this.edgeSel) this.select([]);
      this.drag = { kind: "pan", start: { x: e.clientX, y: e.clientY }, tx: this.tx, ty: this.ty };
    }
  }

  private move(e: PointerEvent): void {
    const d = this.drag;
    if (!d) return;
    const p = this.toWorld(e.clientX, e.clientY);
    switch (d.kind) {
      case "pan":
        this.tx = d.tx + e.clientX - d.start.x;
        this.ty = d.ty + e.clientY - d.start.y;
        this.applyTransform();
        break;
      case "move": {
        const dx = p.x - d.start.x;
        const dy = p.y - d.start.y;
        if (!d.moved && Math.hypot(dx, dy) * this.zoom < 3) return;
        if (!d.moved) this.snapshot();
        d.moved = true;
        for (const it of d.items) {
          it.n.x = e.altKey ? it.x + dx : snap(it.x + dx, 10);
          it.n.y = e.altKey ? it.y + dy : snap(it.y + dy, 10);
          this.place(it.n);
        }
        this.drawEdges();
        break;
      }
      case "resize":
        d.n.width = Math.max(MIN_W, snap(d.w + p.x - d.start.x, 10));
        d.n.height = Math.max(MIN_H, snap(d.h + p.y - d.start.y, 10));
        this.place(d.n);
        this.drawEdges();
        break;
      case "connect": {
        const a = d.from;
        const fake = { x: p.x, y: p.y, width: 0, height: 0 };
        d.path.setAttribute("d", edgePath(a, d.side, fake, sideToward(fake, { x: a.x + a.width / 2, y: a.y + a.height / 2 })).d);
        break;
      }
      case "marquee": {
        const x = Math.min(p.x, d.start.x);
        const y = Math.min(p.y, d.start.y);
        Object.assign(d.box.style, { left: `${x}px`, top: `${y}px`, width: `${Math.abs(p.x - d.start.x)}px`, height: `${Math.abs(p.y - d.start.y)}px` });
        break;
      }
    }
  }

  private up(e: PointerEvent): void {
    const d = this.drag;
    this.drag = null;
    if (!d) return;
    const p = this.toWorld(e.clientX, e.clientY);
    switch (d.kind) {
      case "move":
        if (d.moved) {
          this.order();
          this.changed();
        }
        break;
      case "resize":
        this.changed();
        break;
      case "connect": {
        d.path.remove();
        const under = document.elementFromPoint?.(e.clientX, e.clientY)?.closest<HTMLElement>(".canvas-node");
        const to = under ? this.node(under.dataset.id ?? "") : undefined;
        if (to && to !== d.from) {
          this.snapshot();
          const edge: CEdge = { id: newId(ids(this.doc)), fromNode: d.from.id, fromSide: d.side, toNode: to.id, toSide: sideToward(to, p), toEnd: "arrow" };
          this.doc.edges.push(edge);
          this.drawEdges();
          this.changed();
          this.say(t("canvas.connected", { from: this.label(d.from), to: this.label(to) }));
        } else if (!to) {
          // Dropped on the empty surface: a new card, joined to the first one.
          this.snapshot();
          const n = { id: newId(ids(this.doc)), type: "text", text: "", x: snap(p.x - 130), y: snap(p.y - 70), width: 260, height: 140 } as CNode;
          this.doc.nodes.push(n);
          this.doc.edges.push({ id: newId(ids(this.doc)), fromNode: d.from.id, fromSide: d.side, toNode: n.id, toSide: sideToward(n, d.from), toEnd: "arrow" });
          this.renderAll();
          this.select([n.id]);
          this.changed();
          this.editText(n);
        }
        break;
      }
      case "marquee": {
        const r = { x: Math.min(p.x, d.start.x), y: Math.min(p.y, d.start.y), width: Math.abs(p.x - d.start.x), height: Math.abs(p.y - d.start.y) };
        d.box.remove();
        const hit = this.nodes().filter((n) => n.x < r.x + r.width && n.x + n.width > r.x && n.y < r.y + r.height && n.y + n.height > r.y);
        this.select(
          hit.map((n) => n.id),
          true,
        );
        this.say(t("canvas.selected", { n: this.selection.length }));
        break;
      }
      case "pan":
        break;
    }
  }

  private cancelDrag(): void {
    const d = this.drag;
    this.drag = null;
    if (d?.kind === "connect") d.path.remove();
    if (d?.kind === "marquee") d.box.remove();
  }

  private key(e: KeyboardEvent): void {
    if (this.broken) return;
    const target = e.target as HTMLElement;
    if (target.closest("textarea, input, select")) return;
    const mod = e.ctrlKey || e.metaKey;
    const k = e.key;
    let handled = true;
    if (mod && k.toLowerCase() === "z") {
      if (e.shiftKey) this.redo();
      else this.undo();
    } else if (mod && k.toLowerCase() === "y") this.redo();
    else if (mod && k.toLowerCase() === "a") {
      this.select(this.nodes().map((n) => n.id));
      this.say(t("canvas.selected", { n: this.selection.length }));
    } else if (mod && k.toLowerCase() === "d") this.duplicate();
    else if (mod) handled = false;
    else if (k === "Delete" || k === "Backspace") this.remove();
    else if (k.startsWith("Arrow")) {
      const nodes = this.targets();
      if (!nodes.length) {
        const step = e.shiftKey ? 200 : 50;
        this.tx += k === "ArrowLeft" ? step : k === "ArrowRight" ? -step : 0;
        this.ty += k === "ArrowUp" ? step : k === "ArrowDown" ? -step : 0;
        this.applyTransform();
      } else {
        const step = e.shiftKey ? 50 : 10;
        const dx = k === "ArrowLeft" ? -step : k === "ArrowRight" ? step : 0;
        const dy = k === "ArrowUp" ? -step : k === "ArrowDown" ? step : 0;
        this.snapshot();
        if (e.altKey) {
          for (const n of nodes) {
            n.width = Math.max(MIN_W, n.width + dx);
            n.height = Math.max(MIN_H, n.height + dy);
            this.place(n);
          }
          this.drawEdges();
          this.say(t("canvas.resized", { w: nodes[0]!.width, h: nodes[0]!.height }));
        } else {
          this.moveBy(nodes, dx, dy);
          this.say(t("canvas.moved", { x: nodes[0]!.x, y: nodes[0]!.y }));
        }
        this.reveal(nodes[0]!);
        this.changed();
      }
    } else if (k === "Enter") {
      const n = this.targets()[0];
      if (n) this.editText(n);
      else this.addText();
    } else if (k === " " && target.closest(".canvas-node")) {
      this.toggleSelect(target.closest<HTMLElement>(".canvas-node")!.dataset.id ?? "");
    } else if (k === "Escape") {
      if (this.selection.length || this.edgeSel) this.select([]);
      else handled = false;
    } else if (k.toLowerCase() === "c") this.connect();
    else if (k.toLowerCase() === "n") this.addText();
    else if (k.toLowerCase() === "g") this.addGroup();
    else if (k === "+" || k === "=") this.zoomBy(1.25);
    else if (k === "-") this.zoomBy(1 / 1.25);
    else if (k === "0") this.fit();
    else handled = false;
    if (handled) {
      e.preventDefault();
      e.stopPropagation();
    }
  }
}
