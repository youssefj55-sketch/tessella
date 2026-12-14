// CSS snippets (F97): style sheets kept in one folder outside every vault and
// turned on per vault. Each one turned on becomes a <style> element after the
// app's own sheets, in the order the user chose, and is read again whenever
// the folder changes.

import { api, type SnippetInfo } from "../api";
import { t } from "../i18n";
import { h } from "./dom";

export interface SnippetState {
  name: string;
  /** Rules taken out because they would load something from outside. */
  removed: number;
  error?: string;
}

export class SnippetStyles {
  private els = new Map<string, HTMLStyleElement>();
  state: SnippetState[] = [];
  private seq = 0;

  constructor(private doc: Document = document) {}

  /** Applies exactly `names`, reading each one from disk again. */
  async apply(names: string[]): Promise<SnippetState[]> {
    const run = ++this.seq;
    const read = await Promise.all(
      names.map(async (name) => {
        try {
          const r = await api.snippetsRead(name);
          return { name, css: r.css, removed: r.removed };
        } catch (e) {
          return { name, css: "", removed: 0, error: String(e) };
        }
      }),
    );
    // A newer call won while this one was reading.
    if (run !== this.seq) return this.state;
    for (const [name, el] of this.els) {
      if (!names.includes(name)) {
        el.remove();
        this.els.delete(name);
      }
    }
    for (const r of read) {
      let el = this.els.get(r.name);
      if (!el) {
        el = this.doc.createElement("style");
        el.dataset.snippet = r.name;
        this.els.set(r.name, el);
      }
      if (el.textContent !== r.css) el.textContent = r.css;
      // Appending again moves it to the end, which keeps the chosen order.
      this.doc.head.append(el);
    }
    this.state = read.map(({ name, removed, error }) => (error ? { name, removed, error } : { name, removed }));
    return this.state;
  }

  clear(): void {
    this.seq++;
    for (const el of this.els.values()) el.remove();
    this.els.clear();
    this.state = [];
  }
}

export interface SnippetsPart {
  enabled: string[];
  set(names: string[]): Promise<SnippetState[]>;
}

/** The "CSS snippets" part of the settings dialog. */
export function snippetsSection(part: SnippetsPart): HTMLElement {
  let enabled = [...part.enabled];
  const list = h("ul", { class: "snippet-list plain-list", "aria-label": t("snippets.title") });
  const where = h("p", { class: "muted small" });
  const open = h("button", { type: "button", class: "small" }, t("snippets.openFolder"));
  const reload = h("button", { type: "button", class: "small" }, t("snippets.reload"));
  open.addEventListener("click", () => void api.snippetsOpenFolder().catch((e: unknown) => (where.textContent = String(e))));
  reload.addEventListener("click", () => void render());

  const describe = (s: SnippetInfo, state?: SnippetState): string => {
    if (state?.error) return state.error;
    if (state?.removed) return t("snippets.removed", { n: state.removed });
    return t("snippets.size", { kb: Math.max(1, Math.round(s.size / 1024)) });
  };

  async function render(states?: SnippetState[]): Promise<void> {
    let items: SnippetInfo[] = [];
    try {
      const r = await api.snippetsList();
      items = r.items;
      where.textContent = t("snippets.where", { dir: r.dir });
    } catch (e) {
      where.textContent = String(e);
    }
    const st = states ?? (await part.set(enabled));
    list.replaceChildren();
    if (!items.length) list.append(h("li", { class: "muted" }, t("snippets.none")));
    for (const s of items) {
      const box = h("input", { type: "checkbox", role: "switch", "aria-label": s.name });
      box.checked = enabled.includes(s.name);
      box.addEventListener("change", async () => {
        enabled = box.checked ? [...enabled.filter((n) => n !== s.name), s.name] : enabled.filter((n) => n !== s.name);
        await render(await part.set(enabled));
      });
      const state = st.find((x) => x.name === s.name);
      list.append(h("li", { class: "snippet" }, h("label", {}, box, ` ${s.name}`), h("span", { class: state?.error ? "error small" : "muted small" }, describe(s, state))));
    }
    // A snippet turned on whose file is gone stays listed, so it can be turned off.
    for (const name of enabled.filter((n) => !items.some((s) => s.name === n))) {
      const off = h("button", { type: "button", class: "small" }, t("snippets.turnOff"));
      off.addEventListener("click", async () => {
        enabled = enabled.filter((n) => n !== name);
        await render(await part.set(enabled));
      });
      list.append(h("li", { class: "snippet missing" }, h("span", {}, name), h("span", { class: "muted small" }, t("snippets.missing")), off));
    }
  }
  void render();
  return h("div", { class: "settings-snippets" }, h("h3", {}, t("snippets.title")), h("p", { class: "muted small" }, t("snippets.help")), list, h("div", { class: "inline" }, open, reload), where);
}
