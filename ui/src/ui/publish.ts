// The "publish as a static site" dialog: which notes, how the site looks,
// where it goes. It shows how many notes will be published before anything
// is written, and opens the result afterwards.

import { api, type PublishOptions, type PublishReport, type VaultSettings } from "../api";
import { currentLanguage, formatNumber, t } from "../i18n";
import { h } from "./dom";
import { show } from "./modal";

export interface PublishHost {
  pickFolder(title: string): Promise<string | null>;
  vaultSettings(): VaultSettings | null;
  saveVaultSettings(v: VaultSettings): Promise<void>;
  noteNames(): string[];
}

export const DEFAULT_PUBLISH: PublishOptions = {
  selection: "flagged",
  filter: "",
  title: "",
  home: "",
  lang: "en",
  baseUrl: "",
  properties: true,
  backlinks: true,
  graph: true,
  search: true,
};

let uid = 0;

export function reportText(r: PublishReport): string {
  const parts = [t("publish.done", { n: r.notes, notes: formatNumber(r.notes), files: formatNumber(r.attachments) })];
  if (r.privateLinks) parts.push(t("publish.private", { n: r.privateLinks }));
  if (r.unresolvedLinks) parts.push(t("publish.unresolved", { n: r.unresolvedLinks }));
  if (r.queryErrors) parts.push(t("publish.queryErrors", { n: r.queryErrors }));
  if (r.searchCut) parts.push(t("publish.searchCut", { n: r.searchCut, count: formatNumber(r.searchCut) }));
  return parts.join(" ");
}

export function openPublishDialog(host: PublishHost): void {
  const vs = host.vaultSettings();
  const opts: PublishOptions = { ...DEFAULT_PUBLISH, lang: currentLanguage(), ...(vs?.publish ?? {}) };
  let dir = vs?.publishDir ?? "";
  const id = (s: string) => `pub-${++uid}-${s}`;
  const field = (label: string, control: HTMLElement, hint?: string) => {
    const hintId = hint ? id("hint") : null;
    if (hintId) control.setAttribute("aria-describedby", hintId);
    return h("div", { class: "setting" }, h("label", { for: control.id }, label), control, hint ? h("p", { class: "setting-help", id: hintId }, hint) : null);
  };
  const text = (key: keyof PublishOptions, placeholder = "") => {
    const i = h("input", { id: id(key), type: "text", placeholder, spellcheck: "false" });
    i.value = String(opts[key] ?? "");
    i.addEventListener("input", () => {
      (opts as unknown as Record<string, string>)[key] = i.value;
      if (key === "filter") schedule();
    });
    return i;
  };
  const check = (key: "search" | "graph" | "backlinks" | "properties") => {
    const c = h("input", { id: id(key), type: "checkbox" });
    c.checked = opts[key];
    c.addEventListener("change", () => (opts[key] = c.checked));
    return h("div", { class: "setting check" }, c, h("label", { for: c.id }, t(`publish.${key}`)));
  };
  const radio = (value: "flagged" | "all") => {
    const r = h("input", { id: id(value), type: "radio", name: id("sel"), value });
    r.checked = opts.selection === value;
    r.addEventListener("change", () => {
      if (r.checked) {
        opts.selection = value;
        schedule();
      }
    });
    return h("div", { class: "setting check" }, r, h("label", { for: r.id }, t(`publish.sel-${value}`)));
  };

  const homeList = h("datalist", { id: id("notes") }, ...host.noteNames().map((n) => h("option", { value: n })));
  const home = text("home");
  home.setAttribute("list", homeList.id);
  const lang = h("select", { id: id("lang") }, h("option", { value: "fr" }, "Français"), h("option", { value: "en" }, "English"));
  lang.value = opts.lang === "fr" ? "fr" : "en";
  lang.addEventListener("change", () => (opts.lang = lang.value));
  const dirInput = h("input", { id: id("dir"), type: "text", spellcheck: "false", placeholder: t("publish.noFolder"), "aria-label": t("publish.folder") });
  dirInput.value = dir;
  dirInput.addEventListener("input", () => {
    dir = dirInput.value.trim();
    update();
  });
  const choose = h("button", { type: "button" }, t("publish.choose"));
  choose.addEventListener("click", async () => {
    const d = await host.pickFolder(t("publish.folder"));
    if (d) {
      dir = d;
      dirInput.value = d;
      update();
    }
  });
  const preview = h("p", { class: "publish-preview", role: "status" });
  const result = h("p", { class: "publish-result", role: "status" });
  const go = h("button", { type: "submit", class: "primary" }, t("publish.go"));
  const openSite = h("button", { type: "button", hidden: true }, t("publish.open"));
  const cancel = h("button", { type: "button" }, t("common.close"));

  let count = 0;
  let valid = true;
  let busy = false;
  let timer = 0;
  let seq = 0;
  const update = () => {
    go.disabled = busy || !valid || count === 0 || !dir;
  };
  const refresh = async () => {
    const mine = ++seq;
    try {
      const p = await api.publishPlan(opts);
      if (mine !== seq) return;
      valid = true;
      count = p.notes.length;
      preview.classList.remove("error");
      preview.textContent = count
        ? t("publish.preview", { n: count, count: formatNumber(count), left: formatNumber(p.leftOut) })
        : opts.selection === "flagged"
          ? t("publish.noneFlagged")
          : t("publish.none");
    } catch (e) {
      if (mine !== seq) return;
      valid = false;
      preview.classList.add("error");
      preview.textContent = `${t("publish.badFilter")} ${e instanceof Error ? e.message : String(e)}`;
    }
    update();
  };
  function schedule(): void {
    window.clearTimeout(timer);
    timer = window.setTimeout(() => void refresh(), 200);
  }

  const form = h(
    "form",
    { class: "publish-form" },
    h("fieldset", { class: "setting-group" }, h("legend", {}, t("publish.which")), radio("flagged"), radio("all"), field(t("publish.filter"), text("filter", "tag:#public"), t("publish.filterHint"))),
    h("fieldset", { class: "setting-group" }, h("legend", {}, t("publish.look")), field(t("publish.title"), text("title")), field(t("publish.home"), home), homeList, field(t("publish.lang"), lang), field(t("publish.baseUrl"), text("baseUrl", "https://"), t("publish.baseUrlHint")), check("search"), check("graph"), check("backlinks"), check("properties")),
    h("fieldset", { class: "setting-group" }, h("legend", {}, t("publish.folder")), h("div", { class: "publish-dir" }, dirInput, choose), h("p", { class: "setting-help" }, t("publish.folderHint"))),
    preview,
    result,
    h("div", { class: "modal-buttons" }, cancel, openSite, go),
  );
  const close = show(t("publish.dialog"), form, true);
  cancel.addEventListener("click", () => close());
  openSite.addEventListener("click", () => void api.publishOpen(dir).catch((e: unknown) => (result.textContent = String(e))));
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (go.disabled) return;
    busy = true;
    update();
    result.classList.remove("error");
    result.textContent = t("publish.working");
    try {
      const cur = host.vaultSettings();
      if (cur) await host.saveVaultSettings({ ...cur, publish: { ...opts }, publishDir: dir });
      const offset = -new Date().getTimezoneOffset();
      const r = await api.publishSite(opts, dir, offset);
      result.textContent = reportText(r);
      openSite.hidden = false;
      openSite.focus();
    } catch (err) {
      result.classList.add("error");
      result.textContent = err instanceof Error ? err.message : String(err);
    } finally {
      busy = false;
      update();
    }
  });
  update();
  void refresh();
}
