// Settings dialog. Every change is applied and saved at once.

import { api, type Period, type Settings, type VaultSettings } from "../api";
import { t } from "../i18n";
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
    // The help is read as the field's description, not as part of its name.
    if (help) field.setAttribute("aria-describedby", `${id}-help`);
    return h("div", { class: "setting" }, h("label", { for: id }, label, help ? h("span", { class: "setting-help", id: `${id}-help`, "aria-hidden": "true" }, help) : null), control);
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
  const font = h("input", { type: "number", min: "10", max: "32", step: "1" });
  font.value = String(s.fontSize);
  font.addEventListener("change", () => void update({ fontSize: Math.max(10, Math.min(32, Number(font.value) || 17)) }));
  const autosave = h("input", { type: "number", min: "100", max: "10000", step: "100" });
  autosave.value = String(s.autosaveMs);
  autosave.addEventListener("change", () => void update({ autosaveMs: Math.max(100, Math.min(10000, Number(autosave.value) || 600)) }));

  const sections: Section[] = [
    {
      id: "appearance",
      title: t("settings.appearance"),
      nodes: [
        row(t("settings.language"), select(s.language, [["auto", t("settings.languageAuto")], ["fr", "Français"], ["en", "English"]], (v) => void update({ language: v as Settings["language"] }))),
        row(t("settings.theme"), select(s.theme, [["system", t("settings.themeSystem")], ["light", t("settings.themeLight")], ["dark", t("settings.themeDark")]], (v) => void update({ theme: v as Settings["theme"] }))),
        row(t("settings.fontSize"), font),
        row(t("settings.readableWidth"), toggle(s.readableWidth, (v) => void update({ readableWidth: v }))),
        row(t("settings.focusMode"), toggle(s.focusMode, (v) => void update({ focusMode: v }))),
      ],
    },
    {
      id: "editor",
      title: t("settings.editor"),
      nodes: [
        row(t("settings.lineNumbers"), toggle(s.lineNumbers, (v) => void update({ lineNumbers: v }))),
        row(t("settings.spellcheck"), toggle(s.spellcheck, (v) => void update({ spellcheck: v }))),
        row(t("settings.vim"), toggle(s.vim, (v) => void update({ vim: v })), t("settings.vimHelp")),
        row(t("settings.autosave"), autosave, t("settings.autosaveHelp")),
        row(t("settings.exactMatch"), toggle(s.exactMatch === true, (v) => void update({ exactMatch: v })), t("settings.exactMatchHelp")),
        ...(editKeys ? [row(t("keys.title"), h("button", { type: "button", onclick: () => editKeys() }, t("keys.customize")))] : []),
      ],
    },
    {
      id: "git",
      title: t("settings.git"),
      nodes: [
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
      ],
    },
    {
      id: "privacy",
      title: t("settings.privacy"),
      nodes: [row(t("settings.remoteMedia"), toggle(s.remoteMedia, (v) => void update({ remoteMedia: v })), t("settings.remoteMediaHelp")), h("p", { class: "muted small" }, t("settings.noTelemetry"))],
    },
  ];
  if (vault) sections.push(...vaultSections(vault, row, select, toggle));
  if (snippets) sections.push({ id: "snippets", title: t("snippets.title"), nodes: [untitled(snippetsSection(snippets))] });
  if (plugins) sections.push({ id: "plugins", title: t("plugins.title"), nodes: [untitled(pluginsSection(plugins))] });
  const { body, search } = layout(sections);
  show(t("settings.title"), body, true);
  search.focus();
}

/** One category of the dialog: its name in the list, the page it shows. */
interface Section {
  id: string;
  title: string;
  /** Shorter name for the list, when the page's title is long. */
  nav?: string;
  nodes: Node[];
  /** Class of the page, kept for the parts that style or test it. */
  cls?: string;
}

/** The category's own page gives the title: drop the part's heading. */
function untitled(el: HTMLElement): HTMLElement {
  el.querySelector(":scope > h3")?.remove();
  return el;
}

let lastSection = "appearance";

/** Lower case, accents dropped, so "theme" finds "Thème". */
const fold = (x: string) => x.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

/**
 * The categories on the left, one page on the right, and a search field over
 * the list that shows the matching settings of every page at once. The list
 * is a vertical tab list: arrows, Home and End move between categories.
 */
function layout(sections: Section[]): { body: HTMLElement; search: HTMLInputElement } {
  const uid = Math.random().toString(36).slice(2);
  const search = h("input", { type: "search", class: "settings-search", placeholder: t("settings.searchShort"), "aria-label": t("settings.search"), spellcheck: "false" });
  const nav = h("div", { class: "settings-nav", role: "tablist", "aria-orientation": "vertical", "aria-label": t("settings.categories") });
  const empty = h("p", { class: "settings-empty muted", hidden: true, role: "status" });
  const pane = h("div", { class: "settings-pane" });
  const tabs: HTMLButtonElement[] = [];
  const pages: HTMLElement[] = [];
  for (const sec of sections) {
    const tab = h("button", { type: "button", role: "tab", class: "settings-tab", id: `set-tab-${sec.id}-${uid}`, "aria-controls": `set-page-${sec.id}-${uid}` }, sec.nav ?? sec.title);
    const page = h("section", { class: `settings-page${sec.cls ? ` ${sec.cls}` : ""}`, role: "tabpanel", id: `set-page-${sec.id}-${uid}`, "aria-labelledby": `set-tab-${sec.id}-${uid}`, "data-section": sec.id }, h("h3", { class: "settings-page-title" }, sec.title), ...sec.nodes);
    tab.addEventListener("click", () => {
      if (search.value) {
        search.value = "";
        filter();
      }
      select(sec.id);
    });
    tabs.push(tab);
    pages.push(page);
    nav.append(tab);
    pane.append(page);
  }
  pane.append(empty);
  const select = (id: string, focus = false) => {
    if (!sections.some((x) => x.id === id)) id = sections[0]!.id;
    lastSection = id;
    sections.forEach((sec, i) => {
      const on = sec.id === id;
      tabs[i]!.setAttribute("aria-selected", String(on));
      tabs[i]!.tabIndex = on ? 0 : -1;
      pages[i]!.hidden = !on;
      if (on && focus) tabs[i]!.focus();
    });
    pane.scrollTop = 0;
  };
  nav.addEventListener("keydown", (e) => {
    const i = tabs.indexOf(document.activeElement as HTMLButtonElement);
    if (i < 0) return;
    const to = e.key === "ArrowDown" ? (i + 1) % tabs.length : e.key === "ArrowUp" ? (i - 1 + tabs.length) % tabs.length : e.key === "Home" ? 0 : e.key === "End" ? tabs.length - 1 : -1;
    if (to < 0) return;
    e.preventDefault();
    tabs[to]!.click();
    tabs[to]!.focus();
  });
  // A search shows every page, each with only its matching settings; a page
  // whose name matches is shown whole.
  const filter = () => {
    const q = fold(search.value.trim());
    let found = 0;
    sections.forEach((sec, i) => {
      const page = pages[i]!;
      const all = !q || fold(`${sec.title} ${sec.nav ?? ""}`).includes(q);
      let any = all;
      for (const el of page.children) {
        if (!(el instanceof HTMLElement) || el.classList.contains("settings-page-title")) continue;
        const show = all || fold(el.textContent ?? "").includes(q);
        el.hidden = !show;
        // Inside a group, keep only the matching settings unless its name matches.
        if (el.matches("fieldset") && show && !all && !fold(el.querySelector("legend")?.textContent ?? "").includes(q)) {
          for (const r of el.querySelectorAll<HTMLElement>(":scope > .setting")) r.hidden = !fold(r.textContent ?? "").includes(q);
        } else if (el.matches("fieldset")) {
          for (const r of el.querySelectorAll<HTMLElement>(":scope > .setting")) r.hidden = false;
        }
        if (show) any = true;
      }
      tabs[i]!.classList.toggle("no-match", Boolean(q) && !any);
      if (q) page.hidden = !any;
      if (any) found++;
    });
    empty.hidden = !q || found > 0;
    empty.textContent = q && !found ? t("settings.noMatch", { q: search.value.trim() }) : "";
    if (!q) select(lastSection);
    else for (const tab of tabs) tab.setAttribute("aria-selected", "false");
  };
  search.addEventListener("input", filter);
  search.addEventListener("keydown", (e) => {
    // Enter or Down: to the first setting found (or the list with no search).
    if (e.key !== "Enter" && e.key !== "ArrowDown") return;
    e.preventDefault();
    if (!search.value.trim()) return void tabs.find((x) => x.tabIndex === 0)?.focus();
    const first = [...pane.querySelectorAll<HTMLElement>("input, select, textarea, button")].find((x) => !x.closest("[hidden]"));
    first?.focus();
  });
  select(lastSection);
  const body = h("div", { class: "settings" }, h("div", { class: "settings-side" }, search, nav), pane);
  return { body, search };
}

type Row = (label: string, control: HTMLElement, help?: string) => HTMLElement;
type Select = (value: string, options: [string, string][], on: (v: string) => void) => HTMLSelectElement;
type Toggle = (value: boolean, on: (v: boolean) => void) => HTMLInputElement;

/** Settings stored for the open vault (outside it): periodic notes, templates, attachments. */
function vaultSections(part: VaultSettingsPart, row: Row, select: Select, toggle: Toggle): Section[] {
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
  const periodic: Node[] = [datalist];
  periodic.push(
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
    periodic.push(fieldset);
  }
  const stored = () => h("p", { class: "muted small" }, t("settings.vaultStored"));
  const templates: Node[] = [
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
    stored(),
  ];
  const attachments: Node[] = [
    row(
      t("settings.newNotesFolder"),
      text(v.newNotesFolder ?? "", (x) => {
        v.newNotesFolder = x.trim().replace(/^\/+|\/+$/g, "");
        void save();
      }, t("settings.openNoteFolder")),
      t("settings.newNotesFolderHelp"),
    ),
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
    stored(),
  ];
  periodic.push(stored());
  return [
    { id: "periodic", title: t("settings.periodic"), nav: t("settings.navPeriodic"), nodes: periodic, cls: "settings-vault" },
    { id: "templates", title: t("settings.templates"), nav: t("settings.navTemplates"), nodes: templates, cls: "settings-vault" },
    { id: "attachments", title: t("settings.attachments"), nav: t("settings.navAttachments"), nodes: attachments, cls: "settings-vault" },
  ];
}
