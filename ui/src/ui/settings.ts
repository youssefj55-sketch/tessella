// Settings dialog. Every change is applied and saved at once.

import type { Settings } from "../api";
import { t } from "../i18n";
import { h } from "./dom";
import { show } from "./modal";

export function settingsDialog(current: Settings, apply: (s: Settings) => Promise<void>): void {
  let s = { ...current };
  const update = async (patch: Partial<Settings>) => {
    s = { ...s, ...patch };
    await apply(s);
  };
  const row = (label: string, control: HTMLElement, help?: string) => {
    const id = `set-${Math.random().toString(36).slice(2)}`;
    control.id = id;
    return h("div", { class: "setting" }, h("label", { for: id }, label, help ? h("span", { class: "setting-help" }, help) : null), control);
  };
  const select = (value: string, options: [string, string][], on: (v: string) => void) => {
    const el = h("select", {}, ...options.map(([v, label]) => h("option", { value: v, selected: v === value }, label)));
    el.addEventListener("change", () => on(el.value));
    return el;
  };
  const toggle = (value: boolean, on: (v: boolean) => void) => {
    const el = h("input", { type: "checkbox", role: "switch" });
    el.checked = value;
    el.addEventListener("change", () => on(el.checked));
    return el;
  };
  const accent = h("input", { type: "color" });
  accent.value = /^#[0-9a-f]{6}$/i.test(s.accent) ? s.accent : "#3584e4";
  accent.addEventListener("change", () => void update({ accent: accent.value }));
  const systemAccent = h("button", { type: "button", class: "small" }, t("settings.accentSystem"));
  systemAccent.addEventListener("click", () => void update({ accent: "" }));
  const font = h("input", { type: "number", min: "10", max: "32", step: "1" });
  font.value = String(s.fontSize);
  font.addEventListener("change", () => void update({ fontSize: Math.max(10, Math.min(32, Number(font.value) || 16)) }));
  const autosave = h("input", { type: "number", min: "100", max: "10000", step: "100" });
  autosave.value = String(s.autosaveMs);
  autosave.addEventListener("change", () => void update({ autosaveMs: Math.max(100, Math.min(10000, Number(autosave.value) || 600)) }));

  const body = h(
    "div",
    { class: "settings" },
    h("h3", {}, t("settings.appearance")),
    row(t("settings.language"), select(s.language, [["auto", t("settings.languageAuto")], ["fr", "Français"], ["en", "English"]], (v) => void update({ language: v as Settings["language"] }))),
    row(t("settings.theme"), select(s.theme, [["system", t("settings.themeSystem")], ["light", t("settings.themeLight")], ["dark", t("settings.themeDark")]], (v) => void update({ theme: v as Settings["theme"] }))),
    row(t("settings.accent"), h("span", { class: "inline" }, accent, systemAccent)),
    row(t("settings.fontSize"), font),
    row(t("settings.readableWidth"), toggle(s.readableWidth, (v) => void update({ readableWidth: v }))),
    h("h3", {}, t("settings.editor")),
    row(t("settings.lineNumbers"), toggle(s.lineNumbers, (v) => void update({ lineNumbers: v }))),
    row(t("settings.spellcheck"), toggle(s.spellcheck, (v) => void update({ spellcheck: v }))),
    row(t("settings.autosave"), autosave, t("settings.autosaveHelp")),
    h("h3", {}, t("settings.git")),
    row(
      t("settings.gitAuto"),
      select(
        String(s.gitAutoCommitMinutes),
        [["0", t("settings.gitAutoOff")], ...[...new Set([5, 15, 30, 60, s.gitAutoCommitMinutes])].filter((n) => n > 0).sort((a, b) => a - b).map((n): [string, string] => [String(n), t("settings.gitAutoEvery", { n })])],
        (v) => void update({ gitAutoCommitMinutes: Number(v) }),
      ),
      t("settings.gitAutoHelp"),
    ),
    row(t("settings.gitAutoSync"), toggle(s.gitAutoSync, (v) => void update({ gitAutoSync: v }))),
    h("h3", {}, t("settings.privacy")),
    row(t("settings.remoteMedia"), toggle(s.remoteMedia, (v) => void update({ remoteMedia: v })), t("settings.remoteMediaHelp")),
    h("p", { class: "muted small" }, t("settings.noTelemetry")),
  );
  show(t("settings.title"), body);
}
