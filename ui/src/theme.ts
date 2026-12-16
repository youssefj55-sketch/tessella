// Light/dark theme following the system (GNOME's colour-scheme reaches the
// web view as prefers-color-scheme). The accent is fixed per mode.

import type { Settings } from "./api";

export type Mode = "light" | "dark";

export function systemMode(): Mode {
  return window.matchMedia?.("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

export function resolveMode(s: Pick<Settings, "theme">): Mode {
  return s.theme === "system" ? systemMode() : s.theme;
}

function parseHex(hex: string): [number, number, number] | null {
  const m = /^#([0-9a-f]{6})$/i.exec(hex);
  if (!m) return null;
  const n = parseInt(m[1]!, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/** Relative luminance (WCAG 2). */
export function luminance(hex: string): number {
  const rgb = parseHex(hex);
  if (!rgb) return 0;
  const [r, g, b] = rgb.map((c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrast(a: string, b: string): number {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p) as [number, number];
  return (x + 0.05) / (y + 0.05);
}

/** The accent of each mode (fixed: #A84B24 light, #E08A5B dark). */
export const THEME_ACCENT: Record<Mode, string> = { light: "#a84b24", dark: "#e08a5b" };

/**
 * Applies the theme. Colours come from the CSS variables of the mode. During the switch, transitions are off, so nothing fades or
 * flashes, and nothing moves: the two modes share every size and space.
 */
export function apply(s: Pick<Settings, "theme" | "fontSize" | "readableWidth">, root: HTMLElement = document.documentElement): Mode {
  const mode = resolveMode(s);
  const changing = root.dataset.theme !== undefined && root.dataset.theme !== mode;
  if (changing) root.classList.add("theme-switching");
  root.dataset.theme = mode;
  root.style.setProperty("--font-size", `${s.fontSize}px`);
  root.classList.toggle("readable", s.readableWidth);
  if (changing) {
    // Two frames: the new colours are drawn before transitions come back.
    const raf = typeof requestAnimationFrame === "function" ? requestAnimationFrame : (f: () => void) => setTimeout(f, 16);
    raf(() => raf(() => root.classList.remove("theme-switching")));
  }
  return mode;
}

/** Calls `cb` when the system switches between light and dark. */
export function watchSystem(cb: () => void): () => void {
  const mq = window.matchMedia?.("(prefers-color-scheme: dark)");
  if (!mq) return () => undefined;
  mq.addEventListener("change", cb);
  return () => mq.removeEventListener("change", cb);
}
