// Slides (F90) and PDF export (F91).
//
// A note becomes a presentation by cutting it at its `---` lines: a line of
// three dashes or more, after an empty line (or at the start), outside code
// blocks. The YAML properties at the top are not a slide. PDF export prints
// the reading view of the note through the system print dialog, whose "Print
// to file" writes the PDF; nothing leaves the computer.

import { t } from "../i18n";
import { icon } from "./icons";
import { h } from "./dom";

/** The Markdown of each slide, with the starting line of each in the note. */
export function splitSlides(text: string): { text: string; line: number }[] {
  const lines = text.split("\n");
  let start = 0;
  if (/^---\s*$/.test(lines[0] ?? "")) {
    const end = lines.findIndex((l, i) => i > 0 && /^(---|\.\.\.)\s*$/.test(l));
    if (end > 0) start = end + 1;
  }
  const slides: { text: string; line: number }[] = [];
  let fence: string | null = null;
  let from = start;
  for (let i = start; i < lines.length; i++) {
    const l = lines[i]!;
    const f = /^\s{0,3}(`{3,}|~{3,})/.exec(l);
    if (f) {
      if (fence === null) fence = f[1]![0]!.repeat(f[1]!.length);
      else if (l.trim().startsWith(fence) && l.trim().replace(/[`~]/g, "") === "") fence = null;
      continue;
    }
    if (fence !== null) continue;
    const afterBlank = i === start || (lines[i - 1] ?? "").trim() === "";
    if (/^-{3,}\s*$/.test(l) && afterBlank) {
      slides.push({ text: lines.slice(from, i).join("\n"), line: from });
      from = i + 1;
    }
  }
  slides.push({ text: lines.slice(from).join("\n"), line: from });
  const kept = slides.filter((s) => s.text.trim() !== "");
  return kept.length ? kept : [{ text: "", line: start }];
}

export interface SlidesHost {
  render(text: string): Promise<string>;
  enhance(el: HTMLElement): Promise<void>;
}

/** A full-window presentation of one note. */
export class Presentation {
  readonly el: HTMLElement;
  private stage: HTMLElement;
  private counter: HTMLElement;
  private i = 0;
  private before: Element | null;
  private seq = 0;
  private onKey: (e: KeyboardEvent) => void;
  private onFullscreen: () => void;
  private wasFullscreen = false;
  private closed = false;

  constructor(
    private slides: { text: string; line: number }[],
    private host: SlidesHost,
    title: string,
    startAt = 0,
  ) {
    this.before = document.activeElement;
    this.stage = h("div", { class: "slide reading markdown", "aria-live": "polite" });
    this.counter = h("span", { class: "slide-counter" });
    const prev = h("button", { type: "button", class: "icon", "aria-label": t("slides.prev"), title: t("slides.prev") }, icon("chevronLeft"));
    const next = h("button", { type: "button", class: "icon", "aria-label": t("slides.next"), title: t("slides.next") }, icon("chevron"));
    const close = h("button", { type: "button", class: "icon", "aria-label": t("slides.close"), title: t("slides.close") }, icon("close"));
    prev.addEventListener("click", () => void this.go(this.i - 1));
    next.addEventListener("click", () => void this.go(this.i + 1));
    close.addEventListener("click", () => this.close());
    this.el = h(
      "div",
      { class: "presentation", role: "dialog", "aria-modal": "true", "aria-label": t("slides.title", { name: title }), tabindex: "-1" },
      this.stage,
      h("div", { class: "slide-controls" }, prev, this.counter, next, close),
    );
    this.onKey = (e: KeyboardEvent) => this.key(e);
    // Listen on the document in the capture phase, so the keys work wherever
    // the focus went (a link in a slide, the body after a click).
    document.addEventListener("keydown", this.onKey, true);
    // Leaving full screen with Escape swallows the key in some engines, so a
    // full-screen exit closes the presentation too.
    this.onFullscreen = () => {
      if (this.wasFullscreen && document.fullscreenElement !== this.el) this.close();
      this.wasFullscreen = document.fullscreenElement === this.el;
    };
    document.addEventListener("fullscreenchange", this.onFullscreen);
    this.el.addEventListener("click", (e) => {
      if (e.target === this.el || e.target === this.stage) void this.go(this.i + 1);
    });
    document.body.append(this.el);
    void this.el.requestFullscreen?.().catch(() => undefined);
    this.el.focus();
    void this.go(Math.min(Math.max(0, startAt), slides.length - 1));
  }

  get index(): number {
    return this.i;
  }

  async go(i: number): Promise<void> {
    if (i < 0 || i >= this.slides.length) return;
    this.i = i;
    const seq = ++this.seq;
    this.counter.textContent = t("slides.counter", { n: i + 1, total: this.slides.length });
    const html = await this.host.render(this.slides[i]!.text);
    if (seq !== this.seq) return;
    this.stage.innerHTML = html;
    await this.host.enhance(this.stage);
  }

  private key(e: KeyboardEvent): void {
    const k = e.key;
    if (["ArrowRight", "ArrowDown", "PageDown", " ", "Enter", "n"].includes(k)) void this.go(this.i + 1);
    else if (["ArrowLeft", "ArrowUp", "PageUp", "Backspace", "p"].includes(k)) void this.go(this.i - 1);
    else if (k === "Home") void this.go(0);
    else if (k === "End") void this.go(this.slides.length - 1);
    else if (k === "Escape") this.close();
    else if (k === "Tab") {
      // Keep the focus inside the presentation.
      const items = [...this.el.querySelectorAll<HTMLElement>("button, a[href]")];
      if (!items.length) return;
      const at = items.indexOf(document.activeElement as HTMLElement);
      const to = e.shiftKey ? (at <= 0 ? items.length - 1 : at - 1) : at === items.length - 1 ? 0 : at + 1;
      items[to]!.focus();
    } else return;
    e.preventDefault();
    e.stopPropagation();
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    document.removeEventListener("keydown", this.onKey, true);
    document.removeEventListener("fullscreenchange", this.onFullscreen);
    if (document.fullscreenElement) void document.exitFullscreen?.().catch(() => undefined);
    this.el.remove();
    (this.before as HTMLElement | null)?.focus?.();
  }
}

/**
 * Lays out `html` (the sanitized reading view of a note) alone for print, then
 * calls `print` (the system dialog by default, or a direct export to PDF) and
 * restores the page once it has finished.
 */
export async function printHtml(html: string, title: string, enhance: (el: HTMLElement) => Promise<void>, print: () => void | Promise<void> = () => window.print()): Promise<void> {
  const body = h("div", {});
  body.innerHTML = html;
  // A note that opens with its own title as a heading is not given it twice.
  const first = body.firstElementChild;
  const titled = first?.tagName === "H1" && first.textContent?.trim() === title.trim();
  // Paper has no hover: a web link shows where it goes when its text does not say it.
  for (const a of body.querySelectorAll<HTMLAnchorElement>("a.external-link[href^='http']")) {
    const href = a.getAttribute("href")!;
    const text = a.textContent?.trim() ?? "";
    if (text && text !== href && `https://${text}` !== href && `http://${text}` !== href) a.after(` (${href})`);
  }
  const root = h("article", { class: "print-root reading markdown" }, titled ? null : h("h1", { class: "print-title" }, title), body);
  document.body.append(root);
  document.body.classList.add("printing");
  const oldTitle = document.title;
  // The print dialog proposes the page title as the file name.
  document.title = title;
  try {
    await enhance(root);
    // Wait for the pictures, so that the PDF has them.
    await Promise.all(
      [...root.querySelectorAll("img")].map((img) =>
        img.complete
          ? null
          : new Promise((done) => {
              img.addEventListener("load", done, { once: true });
              img.addEventListener("error", done, { once: true });
            }),
      ),
    );
    await print();
  } finally {
    document.title = oldTitle;
    document.body.classList.remove("printing");
    root.remove();
  }
}
