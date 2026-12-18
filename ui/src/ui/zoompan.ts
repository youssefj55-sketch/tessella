// Zoom and pan for a rendered diagram: buttons, Ctrl+wheel, dragging and keys,
// so a large flowchart can be read without leaving the note.

import { t } from "../i18n";
import { h } from "./dom";
import { icon, type IconName } from "./icons";

export const MIN_SCALE = 0.25;
export const MAX_SCALE = 8;

export interface ZoomState {
  scale: number;
  x: number;
  y: number;
}

/** Scales by `factor` around the point (px, py) of the frame, keeping that point still. */
export function zoomAt(s: ZoomState, factor: number, px: number, py: number): ZoomState {
  const scale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, s.scale * factor));
  const k = scale / s.scale;
  return { scale, x: px - (px - s.x) * k, y: py - (py - s.y) * k };
}

/**
 * Puts `content` in a frame that can be zoomed and panned. The frame is
 * focusable; + and − zoom, 0 resets, arrows pan.
 */
export function zoomable(content: Element, label: string): HTMLElement {
  let s: ZoomState = { scale: 1, x: 0, y: 0 };
  const stage = h("div", { class: "zoom-stage" }, content);
  const level = h("span", { class: "zoom-level", "aria-live": "polite" }, "100 %");
  const frame = h("div", { class: "zoom-frame", tabindex: "0", role: "group", "aria-roledescription": t("zoom.diagram"), "aria-label": label }, stage);
  const apply = (next: ZoomState) => {
    s = next;
    stage.style.transform = s.scale === 1 && s.x === 0 && s.y === 0 ? "" : `translate(${s.x}px, ${s.y}px) scale(${s.scale})`;
    level.textContent = `${Math.round(s.scale * 100)} %`;
    frame.classList.toggle("zoomed", s.scale !== 1 || s.x !== 0 || s.y !== 0);
  };
  const centre = (factor: number) => {
    const r = frame.getBoundingClientRect();
    apply(zoomAt(s, factor, r.width / 2, r.height / 2));
  };
  const btn = (glyph: IconName, name: string, run: () => void) => h("button", { type: "button", class: "icon", title: name, "aria-label": name, onclick: run }, icon(glyph));
  const bar = h(
    "div",
    { class: "zoom-bar" },
    btn("zoomOut", t("zoom.out"), () => centre(1 / 1.25)),
    level,
    btn("zoomIn", t("zoom.in"), () => centre(1.25)),
    btn("fit", t("zoom.reset"), () => apply({ scale: 1, x: 0, y: 0 })),
  );
  frame.addEventListener(
    "wheel",
    (e) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      const r = frame.getBoundingClientRect();
      apply(zoomAt(s, Math.exp(-e.deltaY / 300), e.clientX - r.left, e.clientY - r.top));
    },
    { passive: false },
  );
  frame.addEventListener("pointerdown", (e) => {
    if (e.button !== 0 || !frame.classList.contains("zoomed")) return;
    const start = { x: e.clientX - s.x, y: e.clientY - s.y };
    frame.setPointerCapture?.(e.pointerId);
    frame.classList.add("panning");
    const move = (m: PointerEvent) => apply({ ...s, x: m.clientX - start.x, y: m.clientY - start.y });
    const up = () => {
      frame.classList.remove("panning");
      frame.removeEventListener("pointermove", move);
      frame.removeEventListener("pointerup", up);
    };
    frame.addEventListener("pointermove", move);
    frame.addEventListener("pointerup", up);
  });
  frame.addEventListener("keydown", (e) => {
    if (e.target !== frame || e.ctrlKey || e.metaKey || e.altKey) return;
    const step = e.shiftKey ? 120 : 40;
    if (e.key === "+" || e.key === "=") centre(1.25);
    else if (e.key === "-") centre(1 / 1.25);
    else if (e.key === "0") apply({ scale: 1, x: 0, y: 0 });
    else if (e.key === "ArrowLeft") apply({ ...s, x: s.x + step });
    else if (e.key === "ArrowRight") apply({ ...s, x: s.x - step });
    else if (e.key === "ArrowUp") apply({ ...s, y: s.y + step });
    else if (e.key === "ArrowDown") apply({ ...s, y: s.y - step });
    else return;
    e.preventDefault();
    e.stopPropagation();
  });
  return h("div", { class: "zoom-wrap" }, bar, frame);
}
