// Link previews (F19). Hovering an internal link, in the reading view or a
// link drawn in the editor, shows the target note in a small floating card. Escape or
// moving away closes it. The command "Preview the link at the cursor" shows the
// same panel from the keyboard.

import { t } from "../i18n";
import { basename, clear, h } from "./dom";
import { placeTip } from "./tooltip";

export interface HoverHost {
  /** Vault path of a link target, or null when it is not a note. */
  resolve(target: string): Promise<string | null>;
  /** Text of a note (with unsaved changes when it is open). */
  read(path: string): Promise<string>;
  /** Sanitised HTML of a note. */
  render(path: string, text: string): Promise<string>;
  open(path: string, sub: string | null): void;
}

/** 0-based line of a heading ("#Title", "#A#B") or block ("^id") in a note, or -1. */
export function findSubLine(lines: string[], sub: string): number {
  if (sub.startsWith("^")) {
    const id = sub.slice(1).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return lines.findIndex((l) => new RegExp(`\\s\\^${id}\\s*$`).test(l));
  }
  const find = (s: string): number => {
    const want = s.split("#").pop()!.trim().toLowerCase();
    return lines.findIndex((l) => /^#{1,6}\s/.test(l) && l.replace(/^#+\s+/, "").replace(/\s+#+\s*$/, "").trim().toLowerCase() === want);
  };
  const line = find(sub);
  // A range of headings ("A..C") opens at its first heading.
  const dots = sub.indexOf("..");
  return line < 0 && dots > 0 ? find(sub.slice(0, dots)) : line;
}

/** Splits "Note#Heading" into its target and part. */
export function splitTarget(raw: string): { target: string; sub: string | null } {
  const i = raw.indexOf("#");
  return i < 0 ? { target: raw, sub: null } : { target: raw.slice(0, i), sub: raw.slice(i + 1) || null };
}

const DELAY = 350;

export class HoverPreview {
  readonly el = h("div", { class: "hover-preview", role: "dialog", "aria-modal": "false", tabindex: "-1" });
  private timer: ReturnType<typeof setTimeout> | null = null;
  private hideTimer: ReturnType<typeof setTimeout> | null = null;
  private anchor: HTMLElement | null = null;
  private seq = 0;
  private returnFocus: HTMLElement | null = null;

  constructor(private host: HoverHost, private root: HTMLElement) {
    this.el.hidden = true;
    document.body.append(this.el);
    root.addEventListener("mouseover", this.over);
    root.addEventListener("mouseout", this.out);
    // A click follows the link: no card for it afterwards.
    root.addEventListener("mousedown", this.pressed, true);
    this.el.addEventListener("mouseenter", () => this.cancelHide());
    this.el.addEventListener("mouseleave", () => this.hideSoon());
    this.el.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        this.hide();
      }
    });
    document.addEventListener("keydown", this.escape, true);
  }

  destroy(): void {
    this.root.removeEventListener("mouseover", this.over);
    this.root.removeEventListener("mouseout", this.out);
    this.root.removeEventListener("mousedown", this.pressed, true);
    document.removeEventListener("keydown", this.escape, true);
    this.el.remove();
  }

  /** The internal link under an element, and its target. */
  private linkOf(el: EventTarget | null): { a: HTMLElement; raw: string } | null {
    if (!(el instanceof Element)) return null;
    const wl = el.closest<HTMLElement>("[data-wikilink]");
    if (wl && !wl.classList.contains("cm-embed-link")) {
      const raw = wl.dataset.wikilink! + (wl.dataset.sub ? `#${wl.dataset.sub}` : "");
      return { a: wl, raw };
    }
    const a = el.closest<HTMLElement>("a.internal-link[data-href]:not(.unresolved)");
    if (a && !a.closest(".hover-preview")) return { a, raw: a.dataset.href! };
    return null;
  }

  private over = (e: MouseEvent): void => {
    const link = this.linkOf(e.target);
    if (!link) return;
    if (this.anchor === link.a && !this.el.hidden) {
      this.cancelHide();
      return;
    }
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      // The link may be gone (the note changed under the pointer).
      if (link.a.isConnected) void this.show(link.raw, link.a.getBoundingClientRect(), link.a);
    }, DELAY);
  };

  private pressed = (e: MouseEvent): void => {
    if (this.timer && this.linkOf(e.target)) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  };

  private out = (e: MouseEvent): void => {
    if (this.timer && this.linkOf(e.target)) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (!this.el.hidden) this.hideSoon();
  };

  private escape = (e: KeyboardEvent): void => {
    if (e.key === "Escape" && !this.el.hidden) {
      e.stopPropagation();
      e.preventDefault();
      this.hide();
    }
  };

  private cancelHide(): void {
    if (this.hideTimer) clearTimeout(this.hideTimer);
    this.hideTimer = null;
  }

  private hideSoon(): void {
    this.cancelHide();
    this.hideTimer = setTimeout(() => this.hide(), 250);
  }

  hide(): void {
    this.cancelHide();
    this.seq++;
    this.el.hidden = true;
    this.anchor = null;
    clear(this.el);
    const back = this.returnFocus;
    this.returnFocus = null;
    if (back?.isConnected) back.focus();
  }

  /** Shows the note a link points to, next to `at`. With `focus`, moves the keyboard into it. */
  async show(raw: string, at: DOMRect, anchor: HTMLElement | null = null, focus = false): Promise<boolean> {
    const mine = ++this.seq;
    const { target, sub } = splitTarget(raw);
    const path = target ? await this.host.resolve(target) : null;
    if (!path || mine !== this.seq) return false;
    let text: string;
    let html: string;
    try {
      text = await this.host.read(path);
      html = await this.host.render(path, text);
    } catch {
      return false;
    }
    if (mine !== this.seq) return false;
    clear(this.el);
    const title = h("button", { type: "button", class: "hover-title" }, basename(path), sub ? h("span", { class: "hover-sub" }, ` › ${sub}`) : null);
    title.addEventListener("click", () => {
      this.hide();
      this.host.open(path, sub);
    });
    const body = h("div", { class: "hover-body reading" });
    body.innerHTML = html;
    this.el.setAttribute("aria-label", t("hover.label", { name: basename(path) }));
    this.el.append(title, body);
    this.anchor = anchor;
    this.el.hidden = false;
    const below = this.place(at);
    // The link's tooltip (its full path) goes on the other side of the card.
    if (anchor) {
      anchor.dataset.tipSide = below ? "above" : "below";
      placeTip();
    }
    if (sub) {
      const line = findSubLine(text.split("\n"), sub);
      const el = line >= 0 ? body.querySelector<HTMLElement>(`[data-line="${line}"]`) : null;
      if (el) body.scrollTop = el.offsetTop - body.offsetTop;
    }
    if (focus) {
      this.returnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      title.focus();
    }
    return true;
  }

  /** Puts the card under `at` or over it; true when under. */
  private place(at: DOMRect): boolean {
    const w = Math.min(420, window.innerWidth - 16);
    const below = window.innerHeight - at.bottom;
    const left = Math.max(8, Math.min(at.left, window.innerWidth - w - 8));
    this.el.style.width = `${w}px`;
    this.el.style.left = `${left}px`;
    if (below > 260 || below > at.top) {
      this.el.style.top = `${at.bottom + 6}px`;
      this.el.style.bottom = "";
      this.el.style.maxHeight = `${Math.min(340, Math.max(160, below - 16))}px`;
      return true;
    }
    this.el.style.top = "";
    this.el.style.bottom = `${window.innerHeight - at.top + 6}px`;
    this.el.style.maxHeight = `${Math.min(340, Math.max(160, at.top - 16))}px`;
    return false;
  }
}

/** The link target ("Note" or "Note#Heading") under a position of a line, or null. */
export function linkAt(line: string, col: number): string | null {
  for (const m of line.matchAll(/!?\[\[([^\]|\n]+)(?:\|[^\]\n]*)?\]\]/g)) {
    if (m.index! <= col && col <= m.index! + m[0].length) return m[1]!.trim();
  }
  for (const m of line.matchAll(/\[[^\]\n]*\]\(([^)\s]+)\)/g)) {
    if (m.index! <= col && col <= m.index! + m[0].length) {
      const dest = decodeURIComponent(m[1]!);
      if (/^[a-z][a-z0-9+.-]*:/i.test(dest)) return null;
      return dest;
    }
  }
  return null;
}
