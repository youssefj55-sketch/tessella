// A second look at a note that is open for editing: the reading view of its
// text, kept up to date as it is typed, so that the note can be read in one
// pane while it is written in the other.

import { t } from "../i18n";
import { basename, h } from "./dom";

export class MirrorView {
  readonly el: HTMLElement;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private seq = 0;

  constructor(
    public path: string,
    text: string,
    private render: (path: string, text: string) => Promise<string>,
    private enhance: (el: HTMLElement) => Promise<void>,
  ) {
    this.el = h("article", { class: "reading markdown mirror-view", tabindex: "0", "aria-label": t("pane.mirror", { name: basename(path) }) });
    void this.draw(text);
  }

  /** The note's text changed: draw it again shortly. */
  update(text: string): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.draw(text), 250);
  }

  private async draw(text: string): Promise<void> {
    const seq = ++this.seq;
    const html = await this.render(this.path, text);
    if (seq !== this.seq) return;
    const top = this.el.scrollTop;
    this.el.innerHTML = html;
    this.el.scrollTop = top;
    await this.enhance(this.el);
  }

  moved(path: string): void {
    this.path = path;
    this.el.setAttribute("aria-label", t("pane.mirror", { name: basename(path) }));
  }
  focus(): void {
    this.el.focus();
  }
  destroy(): void {
    if (this.timer) clearTimeout(this.timer);
    this.el.remove();
  }
}

/**
 * The line between two panes: drag it, or focus it and use the arrow keys,
 * to share the room. `set` gets the share of the first pane, 15 to 85 %.
 */
export function divider(vertical: boolean, share: number, set: (share: number) => void): HTMLElement {
  const el = h("div", {
    class: `pane-divider ${vertical ? "vertical" : "horizontal"}`,
    role: "separator",
    tabindex: "0",
    "aria-orientation": vertical ? "vertical" : "horizontal",
    "aria-valuemin": "15",
    "aria-valuemax": "85",
    "aria-valuenow": String(Math.round(share)),
    "aria-label": t("pane.divider"),
  });
  const apply = (v: number) => {
    share = Math.min(85, Math.max(15, v));
    el.setAttribute("aria-valuenow", String(Math.round(share)));
    set(share);
  };
  el.addEventListener("keydown", (e) => {
    const step = e.shiftKey ? 10 : 2;
    const back = vertical ? "ArrowLeft" : "ArrowUp";
    const fwd = vertical ? "ArrowRight" : "ArrowDown";
    if (e.key === back) apply(share - step);
    else if (e.key === fwd) apply(share + step);
    else if (e.key === "Home") apply(15);
    else if (e.key === "End") apply(85);
    else return;
    e.preventDefault();
    e.stopPropagation();
  });
  el.addEventListener("pointerdown", (e) => {
    const box = el.parentElement?.getBoundingClientRect();
    if (!box) return;
    el.setPointerCapture?.(e.pointerId);
    const move = (m: PointerEvent) => apply(vertical ? ((m.clientX - box.left) / box.width) * 100 : ((m.clientY - box.top) / box.height) * 100);
    const up = () => {
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
  });
  return el;
}
