// Settings dialog. Every change is applied and saved at once.

import { api, type Period, type Settings, type VaultSettings } from "../api";
import { t } from "../i18n";
import { resolveMode, THEME_ACCENT } from "../theme";
import { h } from "./dom";
import { show } from "./modal";
import { clock } from "./periodic";
import { pluginsSection, type PluginsPart } from "./pluginsettings";
import { snippetsSection, type SnippetsPart } from "./snippets";

export interface VaultSettingsPart {
  settings: VaultSettings;
  templates: string[];
  apply: (v: VaultSettings) => Promise<void>;
}

export function settingsDialog(current: Settings, apply: (s: Settings) => Promise<void>, vault?: VaultSettingsPart, plugins?: PluginsPart, snippets?: SnippetsPart, editKeys?: () => void): void {
  let s = { ...current };
  const update = async (patch: Partial<Settings>) => {
    s = { ...s, ...patch };
    await apply(s);
  };
  const row = (label: string, control: HTMLElement, help?: string) => {
    const id = `set-${Math.random().toString(36).slice(2)}`;
    // The label must name the field itself, also when the field sits in a
    // wrapper with a button or a preview next to it.
    const field = control.matches("input, select, textarea") ? control : (control.querySelector("input, select, textarea") ?? control);
    field.id = id;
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
  // Tessella's accent, the desktop's, or a colour of one's own (shown only then).
  const custom = /^#[0-9a-f]{6}$/i.test(s.accent);
  const accent = h("input", { type: "color", "aria-label": t("settings.accentPick") });
  accent.value = custom ? s.accent : THEME_ACCENT[resolveMode(s)];
  accent.hidden = !custom;
  accent.addEventListener("change", () => void update({ accent: accent.value }));
  const accentKind = select(custom ? "custom" : s.accent === "system" ? "system" : "", [["", t("settings.accentTheme")], ["system", t("settings.accentDesktop")], ["custom", t("settings.accentCustom")]], (v) => {
    accent.hidden = v !== "custom";
    void update({ accent: v === "custom" ? accent.value : v });
  });
  const font = h("input", { type: "number", min: "10", max: "32", step: "1" });
  font.value = String(s.fontSize);
  font.addEventListener("change", () => void update({ fontSize: Math.max(10, Math.min(32, Number(font.value) || 17)) }));
  const autosave = h("input", { type: "number", min: "100", max: "10000", step: "100" });
  autosave.value = String(s.autosaveMs);
  autosave.addEventListener("change", () => void update({ autosaveMs: Math.max(100, Math.min(10000, Number(autosave.value) || 600)) }));

  const body = h(
    "div",
    { class: "settings" },
    h("h3", {}, t("settings.appearance")),
    row(t("settings.language"), select(s.language, [["auto", t("settings.languageAuto")], ["fr", "Français"], ["en", "English"]], (v) => void update({ language: v as Settings["language"] }))),
    row(t("settings.theme"), select(s.theme, [["system", t("settings.themeSystem")], ["light", t("settings.themeLight")], ["dark", t("settings.themeDark")]], (v) => void update({ theme: v as Settings["theme"] }))),
    row(t("settings.accent"), h("span", { class: "inline" }, accentKind, accent)),
    row(t("settings.fontSize"), font),
    row(t("settings.readableWidth"), toggle(s.readableWidth, (v) => void update({ readableWidth: v }))),
    row(t("settings.focusMode"), toggle(s.focusMode, (v) => void update({ focusMode: v }))),
    h("h3", {}, t("settings.editor")),
    row(t("settings.lineNumbers"), toggle(s.lineNumbers, (v) => void update({ lineNumbers: v }))),
    row(t("settings.spellcheck"), toggle(s.spellcheck, (v) => void update({ spellcheck: v }))),
    row(t("settings.vim"), toggle(s.vim, (v) => void update({ vim: v })), t("settings.vimHelp")),
    row(t("settings.autosave"), autosave, t("settings.autosaveHelp")),
    row(t("settings.exactMatch"), toggle(s.exactMatch === true, (v) => void update({ exactMatch: v })), t("settings.exactMatchHelp")),
    ...(editKeys ? [row(t("keys.title"), h("button", { type: "button", onclick: () => editKeys() }, t("keys.customize")))] : []),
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
    row(t("settings.systemNotifications"), toggle(s.systemNotifications !== false, (v) => void update({ systemNotifications: v })), t("settings.systemNotificationsHelp")),
    h("h3", {}, t("settings.privacy")),
    row(t("settings.remoteMedia"), toggle(s.remoteMedia, (v) => void update({ remoteMedia: v })), t("settings.remoteMediaHelp")),
    h("p", { class: "muted small" }, t("settings.noTelemetry")),
  );
  if (vault) body.append(vaultSection(vault, row, select, toggle));
  if (snippets) body.append(snippetsSection(snippets));
  if (plugins) body.append(pluginsSection(plugins));
  show(t("settings.title"), body);
}

type Row = (label: string, control: HTMLElement, help?: string) => HTMLElement;
type Select = (value: string, options: [string, string][], on: (v: string) => void) => HTMLSelectElement;
type Toggle = (value: boolean, on: (v: boolean) => void) => HTMLInputElement;

/** Settings stored for the open vault (outside it): periodic notes and templates. */
function vaultSection(part: VaultSettingsPart, row: Row, select: Select, toggle: Toggle): HTMLElement {
  const v: VaultSettings = structuredClone(part.settings);
  const save = async () => {
    await part.apply(v);
  };
  const listId = `tpl-${Math.random().toString(36).slice(2)}`;
  const datalist = h("datalist", { id: listId }, ...part.templates.map((p) => h("option", { value: p })));
  const text = (value: string, on: (x: string) => void, placeholder = "", list?: string) => {
    const el = h("input", { type: "text", spellcheck: "false", placeholder, list });
    el.value = value;
    el.addEventListener("change", () => on(el.value.trim()));
    return el;
  };
  const preview = (fmt: () => string) => {
    const out = h("output", { class: "setting-preview", "aria-live": "polite" });
    const update = async () => {
      try {
        out.textContent = t("settings.formatPreview", { text: await api.formatPreview(fmt(), clock()) });
      } catch {
        out.textContent = "";
      }
    };
    void update();
    return { out, update };
  };
  const box = h("div", { class: "settings-vault" }, datalist, h("h3", {}, t("settings.periodic")));
  box.append(
    row(
      t("settings.weekStart"),
      select(v.periodic.weekStart, [["monday", t("settings.monday")], ["sunday", t("settings.sunday")]], (x) => {
        v.periodic.weekStart = x as "monday" | "sunday";
        void save();
      }),
    ),
    row(
      t("settings.openOnStart"),
      toggle(v.periodic.openOnStart, (x) => {
        v.periodic.openOnStart = x;
        void save();
      }),
    ),
  );
  for (const p of ["day", "week", "month", "quarter", "year"] as Period[]) {
    const set = v.periodic[p];
    const pv = preview(() => set.format);
    const fieldset = h(
      "fieldset",
      { class: "setting-group" },
      h("legend", {}, t(`periodic.${p}Notes`)),
      row(
        t("settings.enabled"),
        toggle(set.enabled, (x) => {
          set.enabled = x;
          void save();
        }),
      ),
      row(
        t("settings.folder"),
        text(set.folder, (x) => {
          set.folder = x;
          void save();
        }, t("settings.rootFolder")),
      ),
      row(
        t("settings.format"),
        h(
          "span",
          { class: "stack" },
          text(set.format, (x) => {
            set.format = x;
            void pv.update();
            void save();
          }),
          pv.out,
        ),
        t("settings.formatHelp"),
      ),
      row(
        t("settings.template"),
        text(set.template, (x) => {
          set.template = x;
          void save();
        }, t("settings.noTemplate"), listId),
      ),
    );
    box.append(fieldset);
  }
  box.append(
    h("h3", {}, t("settings.templates")),
    row(
      t("settings.templateFolder"),
      text(v.templates.folder, (x) => {
        v.templates.folder = x;
        void save();
      }),
    ),
    row(
      t("settings.dateFormat"),
      text(v.templates.dateFormat, (x) => {
        v.templates.dateFormat = x;
        void save();
      }, "YYYY-MM-DD"),
      t("settings.templateHelp"),
    ),
    row(
      t("settings.timeFormat"),
      text(v.templates.timeFormat, (x) => {
        v.templates.timeFormat = x;
        void save();
      }, "HH:mm"),
    ),
    h("h3", {}, t("settings.attachments")),
    row(
      t("settings.attachFolder"),
      text(v.attachments.folder, (x) => {
        v.attachments.folder = x;
        void save();
      }, t("settings.rootFolder")),
      t("settings.attachFolderHelp"),
    ),
    row(
      t("settings.linkStyle"),
      select(v.attachments.linkStyle, [["wiki", t("settings.linkWiki")], ["markdown", t("settings.linkMarkdown")]], (x) => {
        v.attachments.linkStyle = x as VaultSettings["attachments"]["linkStyle"];
        void save();
      }),
    ),
    h("p", { class: "muted small" }, t("settings.vaultStored")),
  );
  return box;
}
