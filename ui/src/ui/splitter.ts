import { t } from "../i18n";
import { h } from "./dom";

const MIN = 180;
/** Wide enough for the bar's three groups at their spacing (DESIGN.md §4). */
const DEFAULT = 288;
const STEP = 16;

function maxWidth(): number {
  return Math.max(MIN, Math.floor(window.innerWidth * 0.4));
}

function clamp(w: number): number {
  return Math.round(Math.min(maxWidth(), Math.max(MIN, w)));
}

function load(key: string): number {
  try {
    const v = Number(localStorage.getItem(key));
    return Number.isFinite(v) && v > 0 ? v : DEFAULT;
  } catch {
    return DEFAULT;
  }
}

function store(key: string, w: number): void {
  try {
    localStorage.setItem(key, String(w));
  } catch {
    // Storage unavailable: the width lasts for this session only.
  }
}

/**
 * The border between a side bar and the editor, to drag with the mouse or move with the
 * arrow keys. The width is remembered. Double-click puts the default width back.
 */
export function splitter(panel: HTMLElement, side: "left" | "right"): HTMLElement {
  const key = `tessella.sidebar.${side}`;
  const sep = h("div", {
    class: `splitter ${side}`,
    role: "separator",
    tabindex: "0",
    "aria-orientation": "vertical",
    "aria-label": t(side === "left" ? "splitter.left" : "splitter.right"),
    "aria-valuemin": String(MIN),
  });
  const set = (w: number, save: boolean) => {
    const v = clamp(w);
    panel.style.width = `${v}px`;
    sep.setAttribute("aria-valuenow", String(v));
    sep.setAttribute("aria-valuemax", String(maxWidth()));
    if (save) store(key, v);
  };
  set(load(key), false);

  // Dragging right widens the left bar and narrows the right one.
  const sign = side === "left" ? 1 : -1;
  let start = 0;
  let from = 0;
  sep.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    start = e.clientX;
    from = panel.getBoundingClientRect().width;
    sep.setPointerCapture(e.pointerId);
    sep.classList.add("dragging");
    document.body.classList.add("resizing");
  });
  sep.addEventListener("pointermove", (e) => {
    if (!sep.hasPointerCapture(e.pointerId)) return;
    set(from + sign * (e.clientX - start), false);
  });
  const end = (e: PointerEvent) => {
    if (!sep.hasPointerCapture(e.pointerId)) return;
    sep.releasePointerCapture(e.pointerId);
    sep.classList.remove("dragging");
    document.body.classList.remove("resizing");
    set(from + sign * (e.clientX - start), true);
  };
  sep.addEventListener("pointerup", end);
  sep.addEventListener("pointercancel", end);
  sep.addEventListener("dblclick", () => set(DEFAULT, true));
  sep.addEventListener("keydown", (e) => {
    const now = panel.getBoundingClientRect().width || load(key);
    let w: number;
    if (e.key === "ArrowLeft") w = now - sign * STEP;
    else if (e.key === "ArrowRight") w = now + sign * STEP;
    else if (e.key === "Home") w = MIN;
    else if (e.key === "End") w = maxWidth();
    else return;
    e.preventDefault();
    set(w, true);
  });
  // A smaller window must not leave a bar wider than 40 % of it.
  window.addEventListener("resize", () => set(panel.getBoundingClientRect().width || load(key), false));
  return sep;
}

export const SIDEBAR_DEFAULT_WIDTH = DEFAULT;
export const SIDEBAR_MIN_WIDTH = MIN;
