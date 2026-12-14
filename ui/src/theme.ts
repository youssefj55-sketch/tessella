// Light/dark theme following the system (GNOME's colour-scheme reaches the
// web view as prefers-color-scheme), and the accent colour.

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

const DARK_TEXT = "#1b1b1f";

function toHex(rgb: [number, number, number]): string {
  return `#${rgb.map((c) => Math.round(Math.max(0, Math.min(255, c))).toString(16).padStart(2, "0")).join("")}`;
}

/**
 * Background and text colours for filled accent elements (buttons, selected
 * items) that meet WCAG AA (4.5:1). Light accents keep dark text; others get
 * white text on the accent darkened just enough.
 */
export function accentPair(accent: string): { bg: string; fg: string } {
  const rgb = parseHex(accent);
  if (!rgb) return accentPair(DEFAULT_ACCENT);
  if (contrast(accent, DARK_TEXT) >= 7) return { bg: accent, fg: DARK_TEXT };
  for (let k = 0; k <= 1; k += 0.02) {
    const bg = toHex(rgb.map((c) => c * (1 - k)) as [number, number, number]);
    if (contrast(bg, "#ffffff") >= 4.5) return { bg, fg: "#ffffff" };
  }
  return { bg: "#000000", fg: "#ffffff" };
}

/** Text colour to put on the accent background. */
export function onAccent(accent: string): string {
  return accentPair(accent).fg;
}

/** GNOME's default accent (blue) when the user has not chosen one. */
export const DEFAULT_ACCENT = "#3584e4";

let systemAccent: string | null = null;

/** Sets the desktop's accent, used while the user's own choice is empty. */
export function setSystemAccent(hex: string | null): void {
  systemAccent = hex && parseHex(hex) ? hex : null;
}

export function apply(s: Pick<Settings, "theme" | "accent" | "fontSize" | "readableWidth">, root: HTMLElement = document.documentElement): void {
  const mode = resolveMode(s);
  root.dataset.theme = mode;
  const accent = parseHex(s.accent) ? s.accent : (systemAccent ?? DEFAULT_ACCENT);
  const pair = accentPair(accent);
  root.style.setProperty("--accent", accent);
  root.style.setProperty("--accent-bg", pair.bg);
  root.style.setProperty("--on-accent", pair.fg);
  root.style.setProperty("--font-size", `${s.fontSize}px`);
  root.classList.toggle("readable", s.readableWidth);
}

/** Calls `cb` when the system switches between light and dark. */
export function watchSystem(cb: () => void): () => void {
  const mq = window.matchMedia?.("(prefers-color-scheme: dark)");
  if (!mq) return () => undefined;
  mq.addEventListener("change", cb);
  return () => mq.removeEventListener("change", cb);
}
