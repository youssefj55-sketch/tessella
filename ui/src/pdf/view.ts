// A PDF shown with pdf.js (Apache-2.0): each page drawn on a canvas with a
// text layer above it, so that words can be selected, copied and
// highlighted (P07). Highlights are stored in the PDF's companion note (see
// annotations.ts); the PDF file itself is never written.
//
// Pages are drawn when they come near the screen, so a long PDF opens at
// once and uses memory only for the pages around the one being read.

import { getDocument, GlobalWorkerOptions, TextLayer, type PDFDocumentProxy } from "pdfjs-dist";
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import { t } from "../i18n";
import { clear, h } from "../ui/dom";
import { icon } from "../ui/icons";
import { addHighlight, companionPath, type Highlight, locate, newCompanion, normalize, parseHighlights, removeHighlight } from "./annotations";

GlobalWorkerOptions.workerSrc = workerUrl;

export interface PdfHost {
  /** The text of a note, or null when there is none. */
  readNote(path: string): Promise<string | null>;
  /** Writes a note, creating it when needed; `base` is the text it replaces. */
  writeNote(path: string, text: string, base: string | null): Promise<void>;
  open(path: string): Promise<void>;
  /** Asks for a comment; null when the user cancels. */
  ask(label: string): Promise<string | null>;
  notice(text: string, error?: boolean): void;
}

interface PageSlot {
  n: number;
  el: HTMLElement;
  drawn: boolean;
  pieces: HTMLElement[];
}

const ZOOMS = [0.5, 0.75, 1, 1.25, 1.5, 2, 3];

export class PdfView {
  readonly el: HTMLElement;
  private pagesEl = h("div", { class: "pdf-pages" });
  private status = h("span", { class: "pdf-status muted small", "aria-live": "polite" });
  private markButton = h("button", { type: "button", class: "primary pdf-mark-button" }, t("pdf.highlight")) as HTMLButtonElement;
  private notesButton = h("button", { type: "button" }, t("pdf.notes")) as HTMLButtonElement;
  private doc: PDFDocumentProxy | null = null;
  private slots: PageSlot[] = [];
  private zoom = 1.25;
  private highlights: Highlight[] = [];
  private observer: IntersectionObserver | null = null;
  private destroyed = false;

  constructor(
    public path: string,
    private url: string,
    private host: PdfHost,
  ) {
    const out = h("button", { type: "button", class: "icon", "aria-label": t("pdf.zoomOut"), title: t("pdf.zoomOut") }, icon("zoomOut"));
    const inn = h("button", { type: "button", class: "icon", "aria-label": t("pdf.zoomIn"), title: t("pdf.zoomIn") }, icon("zoomIn"));
    out.addEventListener("click", () => void this.setZoom(-1));
    inn.addEventListener("click", () => void this.setZoom(1));
    this.markButton.disabled = true;
    this.markButton.addEventListener("mousedown", (e) => e.preventDefault());
    this.markButton.addEventListener("click", () => void this.highlightSelection());
    this.notesButton.addEventListener("click", () => void this.openNotes());
    const bar = h("div", { class: "pdf-bar", role: "toolbar", "aria-label": t("pdf.toolbar") }, out, inn, this.markButton, this.notesButton, this.status);
    this.el = h("div", { class: "pdf-view", "aria-label": path }, bar, this.pagesEl);
    document.addEventListener("selectionchange", this.onSelection);
    void this.load();
  }

  private onSelection = (): void => {
    const sel = document.getSelection();
    this.markButton.disabled = !sel || sel.isCollapsed || !this.pageOf(sel.anchorNode) || normalize(sel.toString()) === "";
  };

  private pageOf(node: Node | null): number | null {
    const el = node instanceof Element ? node : node?.parentElement;
    const page = el?.closest<HTMLElement>(".pdf-page");
    return page && this.pagesEl.contains(page) ? Number(page.dataset.page) : null;
  }

  private async load(): Promise<void> {
    try {
      const bytes = new Uint8Array(await (await fetch(this.url)).arrayBuffer());
      this.doc = await getDocument({ data: bytes, useSystemFonts: true }).promise;
    } catch (e) {
      clear(this.pagesEl);
      this.pagesEl.append(h("p", { class: "muted" }, t("pdf.cannotOpen", { message: String(e) })));
      return;
    }
    if (this.destroyed) return;
    await this.loadHighlights();
    await this.layout();
  }

  /** Empty pages of the right size; each is drawn when it nears the screen. */
  private async layout(): Promise<void> {
    const doc = this.doc;
    if (!doc) return;
    this.observer?.disconnect();
    clear(this.pagesEl);
    this.slots = [];
    const first = await doc.getPage(1);
    const base = first.getViewport({ scale: this.zoom });
    this.observer = new IntersectionObserver((entries) => {
      for (const e of entries) if (e.isIntersecting) void this.draw(this.slots[Number((e.target as HTMLElement).dataset.page) - 1]!);
    }, { root: null, rootMargin: "600px 0px" });
    for (let n = 1; n <= doc.numPages; n++) {
      const el = h("div", { class: "pdf-page", "data-page": String(n), role: "region", "aria-label": t("pdf.page", { n }) });
      el.style.width = `${Math.floor(base.width)}px`;
      el.style.height = `${Math.floor(base.height)}px`;
      this.pagesEl.append(el);
      const slot = { n, el, drawn: false, pieces: [] };
      this.slots.push(slot);
      this.observer.observe(el);
    }
    this.showStatus();
  }

  private async draw(slot: PageSlot): Promise<void> {
    if (slot.drawn || !this.doc || this.destroyed) return;
    slot.drawn = true;
    const page = await this.doc.getPage(slot.n);
    const viewport = page.getViewport({ scale: this.zoom });
    const ratio = window.devicePixelRatio || 1;
    const canvas = h("canvas", { class: "pdf-canvas", "aria-hidden": "true" }) as HTMLCanvasElement;
    canvas.width = Math.floor(viewport.width * ratio);
    canvas.height = Math.floor(viewport.height * ratio);
    canvas.style.width = `${Math.floor(viewport.width)}px`;
    canvas.style.height = `${Math.floor(viewport.height)}px`;
    slot.el.style.width = canvas.style.width;
    slot.el.style.height = canvas.style.height;
    const layer = h("div", { class: "pdf-text" });
    layer.style.setProperty("--total-scale-factor", String(viewport.scale));
    slot.el.append(canvas, layer);
    await page.render({ canvas, viewport, transform: ratio === 1 ? undefined : [ratio, 0, 0, ratio, 0, 0] }).promise;
    await new TextLayer({ textContentSource: page.streamTextContent(), container: layer, viewport }).render();
    slot.pieces = [...layer.querySelectorAll<HTMLElement>("span")].filter((s) => !s.querySelector("span"));
    this.paint(slot);
  }

  /** Marks the words of each highlight on a drawn page. */
  private paint(slot: PageSlot): void {
    for (const s of slot.pieces) {
      s.classList.remove("pdf-mark");
      s.removeAttribute("title");
    }
    const texts = slot.pieces.map((s) => s.textContent ?? "");
    for (const hl of this.highlights.filter((x) => x.page === slot.n)) {
      const hit = locate(texts, hl.quote);
      for (const i of hit ?? []) {
        const s = slot.pieces[i]!;
        s.classList.add("pdf-mark");
        if (hl.comment) s.title = hl.comment;
      }
    }
  }

  private showStatus(): void {
    const n = this.highlights.length;
    this.status.textContent = `${t("pdf.pages", { n: this.doc?.numPages ?? 0 })}${n ? ` · ${t("pdf.highlights", { n })}` : ""}`;
  }

  private async loadHighlights(): Promise<void> {
    const text = await this.host.readNote(companionPath(this.path));
    this.highlights = text === null ? [] : parseHighlights(text);
  }

  /** Called when notes change on disk: the companion note may be among them. */
  async changed(paths: string[]): Promise<void> {
    if (!paths.includes(companionPath(this.path))) return;
    await this.loadHighlights();
    for (const s of this.slots) if (s.drawn) this.paint(s);
    this.showStatus();
  }

  private async highlightSelection(): Promise<void> {
    const sel = document.getSelection();
    const page = sel ? this.pageOf(sel.anchorNode) : null;
    const quote = sel ? normalize(sel.toString()) : "";
    if (!sel || page === null || !quote) return;
    const comment = await this.host.ask(t("pdf.comment"));
    if (comment === null) return;
    const path = companionPath(this.path);
    const before = await this.host.readNote(path);
    const text = addHighlight(before ?? newCompanion(this.path), { page, quote, comment });
    await this.host.writeNote(path, text, before);
    sel.removeAllRanges();
    this.highlights.push({ page, quote, comment: comment.trim() });
    const slot = this.slots[page - 1];
    if (slot?.drawn) this.paint(slot);
    this.showStatus();
    this.host.notice(t("pdf.highlighted", { name: path.slice(path.lastIndexOf("/") + 1) }));
  }

  /** Removes a highlight from the companion note. */
  async unhighlight(page: number, quote: string): Promise<void> {
    const path = companionPath(this.path);
    const before = await this.host.readNote(path);
    if (before === null) return;
    await this.host.writeNote(path, removeHighlight(before, page, quote), before);
    await this.changed([path]);
  }

  private async openNotes(): Promise<void> {
    const path = companionPath(this.path);
    if ((await this.host.readNote(path)) === null) await this.host.writeNote(path, newCompanion(this.path), null);
    await this.host.open(path);
  }

  private async setZoom(step: number): Promise<void> {
    const i = ZOOMS.indexOf(this.zoom);
    const next = ZOOMS[Math.min(ZOOMS.length - 1, Math.max(0, (i < 0 ? 2 : i) + step))]!;
    if (next === this.zoom) return;
    // Keep the page being read in view.
    const top = this.slots.find((s) => s.el.getBoundingClientRect().bottom > 0)?.n ?? 1;
    this.zoom = next;
    await this.layout();
    this.slots[top - 1]?.el.scrollIntoView();
  }

  pageCount(): number {
    return this.doc?.numPages ?? 0;
  }

  destroy(): void {
    this.destroyed = true;
    document.removeEventListener("selectionchange", this.onSelection);
    this.observer?.disconnect();
    void this.doc?.loadingTask.destroy();
    this.el.remove();
  }
}
