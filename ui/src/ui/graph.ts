// The graph tab (the whole vault, with its settings) and the local graph
// panel (the notes around the current one).

import { api, type GraphData, type GraphOptions, type GraphPrefs, type GroupRule } from "../api";
import { icon } from "./icons";
import { GraphCanvas, type GraphCanvasHost, type GraphCanvasOptions } from "../graph/view";
import { formatNumber, t } from "../i18n";
import { clear, h } from "./dom";
import type { Panel } from "./panels";

/** The tab path of the graph view: never the path of a file in a vault. */
export const GRAPH_PATH = "tessella://graph";

export interface GraphHost extends GraphCanvasHost {
  graphPrefs(): GraphPrefs;
  saveGraphPrefs(p: GraphPrefs): void;
  /** Path of the note shown in the active tab, if any. */
  currentPath(): string | null;
  /** Options for the canvases (tests swap the renderer and the layout runner). */
  canvasOptions?(): Partial<GraphCanvasOptions>;
}

/** The query sent to the core for the global graph. */
export function globalOptions(p: GraphPrefs): GraphOptions {
  return { filter: p.filter, attachments: p.attachments, unresolved: p.unresolved, orphans: p.orphans, tags: p.tags, groups: p.groups, local: null };
}

/** The query for the local graph of `path`. */
export function localOptions(p: GraphPrefs, path: string): GraphOptions {
  return {
    filter: "",
    attachments: false,
    unresolved: true,
    orphans: true,
    tags: p.localTags,
    groups: p.groups,
    local: { path, depth: p.localDepth, incoming: p.localIncoming, outgoing: p.localOutgoing },
  };
}

/** A palette for new groups, picked to stay readable on light and dark backgrounds. */
const GROUP_COLORS = ["#e5484d", "#2f9e44", "#d9822b", "#7c5cff", "#0b9bb5", "#c2255c", "#8a7a00"];

let uid = 0;

function check(label: string, value: boolean, onChange: (v: boolean) => void): HTMLElement {
  const id = `graph-c${++uid}`;
  const box = h("input", { type: "checkbox", id });
  box.checked = value;
  box.addEventListener("change", () => onChange(box.checked));
  return h("div", { class: "graph-check" }, box, h("label", { for: id }, label));
}

function range(label: string, value: number, min: number, max: number, stepBy: number, onChange: (v: number) => void): HTMLElement {
  const id = `graph-r${++uid}`;
  const input = h("input", { type: "range", id, min, max, step: stepBy });
  input.value = String(value);
  const out = h("output", { for: id }, value.toFixed(2).replace(/\.?0+$/, ""));
  input.addEventListener("input", () => {
    out.textContent = Number(input.value).toFixed(2).replace(/\.?0+$/, "");
    onChange(Number(input.value));
  });
  return h("div", { class: "graph-range" }, h("label", { for: id }, label), input, out);
}

export class GraphView {
  readonly path = GRAPH_PATH;
  readonly el: HTMLElement;
  readonly canvas: GraphCanvas;
  private aside: HTMLElement;
  private summary: HTMLElement;
  private error: HTMLElement;
  private groupList: HTMLElement;
  private toggle: HTMLButtonElement;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private saveTimer: ReturnType<typeof setTimeout> | null = null;
  private seq = 0;
  /** Resolves when the first graph is on screen (tests). */
  readonly ready: Promise<void>;
  private loaded = false;

  constructor(private host: GraphHost) {
    this.canvas = new GraphCanvas(host, { local: false, ...(host.canvasOptions?.() ?? {}) });
    this.summary = h("p", { class: "graph-summary muted", role: "status" });
    this.error = h("p", { class: "graph-error", role: "alert", hidden: true });
    this.groupList = h("div", { class: "graph-groups" });
    // Closed at first so the graph has the whole tab; an error opens it.
    this.aside = h("aside", { class: "graph-controls", id: `graph-controls-${++uid}`, "aria-label": t("graph.settings"), hidden: true });
    this.toggle = h("button", { type: "button", class: "graph-toggle", "aria-expanded": "false", "aria-controls": this.aside.id }, t("graph.settings"));
    this.toggle.addEventListener("click", () => this.showControls(this.aside.hidden));
    this.buildControls();
    this.el = h("div", { class: "graph-view" }, this.canvas.el, h("div", { class: "graph-side" }, this.toggle, this.aside));
    this.ready = this.reload();
  }

  private prefs(): GraphPrefs {
    return this.host.graphPrefs();
  }

  /** Saves the settings soon (sliders send many changes). */
  private change(patch: Partial<GraphPrefs>, reload: boolean): void {
    const p = { ...this.prefs(), ...patch };
    this.host.saveGraphPrefs(p);
    if (reload) this.refresh(250);
    else this.canvas.setPrefs(p);
  }

  private buildControls(): void {
    const p = this.prefs();
    const filterId = `graph-f${++uid}`;
    const filter = h("input", { type: "search", id: filterId, class: "panel-input", spellcheck: "false", placeholder: t("graph.filterPlaceholder") });
    filter.value = p.filter;
    filter.addEventListener("input", () => {
      if (this.saveTimer) clearTimeout(this.saveTimer);
      this.saveTimer = setTimeout(() => this.change({ filter: filter.value }, true), 300);
    });
    const fitBtn = h("button", { type: "button" }, t("graph.fit"));
    fitBtn.addEventListener("click", () => this.canvas.refit());
    const relayout = h("button", { type: "button" }, t("graph.relayout"));
    relayout.addEventListener("click", () => this.canvas.reheat());
    const addGroup = h("button", { type: "button", class: "small" }, t("graph.addGroup"));
    addGroup.addEventListener("click", () => {
      const groups = [...this.prefs().groups, { query: "", color: GROUP_COLORS[this.prefs().groups.length % GROUP_COLORS.length]! }];
      this.host.saveGraphPrefs({ ...this.prefs(), groups });
      this.renderGroups(true);
    });
    this.renderGroups(false);
    this.aside.append(
      this.summary,
      this.error,
      h(
        "section",
        {},
        h("h3", {}, t("graph.filters")),
        h("label", { for: filterId, class: "graph-label" }, t("graph.filter")),
        filter,
        check(t("graph.tags"), p.tags, (v) => this.change({ tags: v }, true)),
        check(t("graph.attachments"), p.attachments, (v) => this.change({ attachments: v }, true)),
        check(t("graph.unresolved"), p.unresolved, (v) => this.change({ unresolved: v }, true)),
        check(t("graph.orphans"), p.orphans, (v) => this.change({ orphans: v }, true)),
      ),
      h("section", {}, h("h3", {}, t("graph.groups")), this.groupList, addGroup),
      h(
        "section",
        {},
        h("h3", {}, t("graph.display")),
        range(t("graph.nodeSize"), p.nodeSize, 0.3, 3, 0.1, (v) => this.change({ nodeSize: v }, false)),
        range(t("graph.labelZoom"), p.labelZoom, 0.1, 4, 0.1, (v) => this.change({ labelZoom: v }, false)),
      ),
      h(
        "section",
        {},
        h("h3", {}, t("graph.forces")),
        range(t("graph.repel"), p.repel, 0.1, 5, 0.1, (v) => this.change({ repel: v }, false)),
        range(t("graph.linkDistance"), p.linkDistance, 0.2, 4, 0.1, (v) => this.change({ linkDistance: v }, false)),
        range(t("graph.gravity"), p.gravity, 0, 5, 0.1, (v) => this.change({ gravity: v }, false)),
      ),
      h("div", { class: "graph-buttons" }, fitBtn, relayout),
      h("p", { class: "muted graph-keys" }, t("graph.keys")),
    );
  }

  private renderGroups(focusLast: boolean): void {
    clear(this.groupList);
    const groups = this.prefs().groups;
    groups.forEach((g, i) => {
      const set = (patch: Partial<GroupRule>, reload: boolean) => {
        const next = this.prefs().groups.map((x, j) => (j === i ? { ...x, ...patch } : x));
        this.change({ groups: next }, reload);
      };
      const q = h("input", { type: "search", class: "panel-input", spellcheck: "false", "aria-label": t("graph.groupQuery", { n: i + 1 }), placeholder: t("graph.filterPlaceholder") });
      q.value = g.query;
      q.addEventListener("change", () => set({ query: q.value }, true));
      const color = h("input", { type: "color", "aria-label": t("graph.groupColor", { n: i + 1 }) });
      color.value = /^#[0-9a-f]{6}$/i.test(g.color) ? g.color : "#888888";
      color.addEventListener("input", () => set({ color: color.value }, false));
      const remove = h("button", { type: "button", class: "icon", "aria-label": t("graph.removeGroup", { n: i + 1 }) }, icon("close"));
      remove.addEventListener("click", () => {
        this.host.saveGraphPrefs({ ...this.prefs(), groups: this.prefs().groups.filter((_, j) => j !== i) });
        this.renderGroups(false);
        this.refresh(0);
      });
      this.groupList.append(h("div", { class: "graph-group" }, color, q, remove));
    });
    if (focusLast) this.groupList.querySelector<HTMLInputElement>(".graph-group:last-child input[type=search]")?.focus();
  }

  /** Set when the vault changed while the tab was hidden: reloaded when shown. */
  stale = false;

  /** Reloads the graph from the vault, soon (after a change in the vault or the settings). */
  refresh(delay = 400): void {
    this.stale = false;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.reload();
    }, delay);
  }

  private showControls(open: boolean): void {
    this.aside.hidden = !open;
    this.toggle.setAttribute("aria-expanded", String(open));
  }

  async reload(): Promise<void> {
    const mine = ++this.seq;
    const p = this.prefs();
    let data: GraphData;
    try {
      data = await api.graph(globalOptions(p));
    } catch (e) {
      if (mine !== this.seq) return;
      this.error.hidden = false;
      this.error.textContent = t("graph.filterError", { error: String(e) });
      this.showControls(true);
      return;
    }
    if (mine !== this.seq) return;
    const errors = data.group_errors.map(([i, msg]) => t("graph.groupError", { n: i + 1, error: msg }));
    this.error.hidden = errors.length === 0;
    this.error.textContent = errors.join("\n");
    if (errors.length) this.showControls(true);
    this.canvas.setData(data, p);
    const nodes = data.ids.length;
    const links = data.edges.length / 2;
    this.summary.textContent = t("graph.summary", { n: formatNumber(nodes), m: formatNumber(links) });
    if (!this.loaded) {
      this.loaded = true;
      const cur = this.host.currentPath();
      if (cur) this.canvas.setCenter(cur);
    }
  }

  /** Re-reads colours after a theme change. */
  restyle(): void {
    this.canvas.restyle();
  }

  focus(): void {
    this.canvas.focus();
  }

  moved(): void {
    // The graph tab has no file.
  }

  destroy(): void {
    if (this.timer) clearTimeout(this.timer);
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.canvas.destroy();
    this.el.remove();
  }
}

/** The notes linked to the current note, a few links deep, in the right sidebar. */
export class LocalGraphPanel implements Panel {
  readonly id = "localgraph";
  readonly el: HTMLElement;
  private canvas: GraphCanvas | null = null;
  private body: HTMLElement;
  private note: HTMLElement;
  private seq = 0;
  private shown: string | null = null;

  constructor(private host: GraphHost) {
    const p = host.graphPrefs();
    const depthId = `graph-d${++uid}`;
    const depth = h("input", { type: "number", id: depthId, min: 1, max: 6, class: "graph-depth" });
    depth.value = String(p.localDepth);
    depth.addEventListener("change", () => {
      const v = Math.min(6, Math.max(1, Math.round(Number(depth.value) || 1)));
      depth.value = String(v);
      this.save({ localDepth: v });
    });
    const fitBtn = h("button", { type: "button", class: "small" }, t("graph.fit"));
    fitBtn.addEventListener("click", () => this.canvas?.refit());
    this.note = h("p", { class: "muted", hidden: true }, t("panel.noNote"));
    this.body = h("div", { class: "local-graph-body" });
    this.el = h(
      "div",
      { class: "panel local-graph-panel" },
      h(
        "div",
        { class: "local-graph-tools" },
        h("label", { for: depthId }, t("graph.depth")),
        depth,
        check(t("graph.incoming"), p.localIncoming, (v) => this.save({ localIncoming: v })),
        check(t("graph.outgoing"), p.localOutgoing, (v) => this.save({ localOutgoing: v })),
        check(t("graph.tags"), p.localTags, (v) => this.save({ localTags: v })),
        fitBtn,
      ),
      this.note,
      this.body,
    );
  }

  title(): string {
    return t("graph.local");
  }

  private save(patch: Partial<GraphPrefs>): void {
    this.host.saveGraphPrefs({ ...this.host.graphPrefs(), ...patch });
    void this.refresh(true);
  }

  get graph(): GraphCanvas | null {
    return this.canvas;
  }

  /** Stops the layout worker and frees the GPU resources. */
  destroy(): void {
    this.seq++;
    this.canvas?.destroy();
    this.canvas = null;
  }

  async refresh(force = false): Promise<void> {
    const mine = ++this.seq;
    const path = this.host.currentPath();
    this.note.hidden = path !== null;
    if (!path) {
      this.canvas?.el.setAttribute("hidden", "");
      this.shown = null;
      return;
    }
    if (!this.canvas) {
      this.canvas = new GraphCanvas(this.host, { local: true, ...(this.host.canvasOptions?.() ?? {}) });
      this.body.append(this.canvas.el);
    }
    this.canvas.el.removeAttribute("hidden");
    const p = this.host.graphPrefs();
    const data = await api.graph(localOptions(p, path)).catch(() => null);
    if (mine !== this.seq || !data || !this.canvas) return;
    const moved = this.shown !== path;
    this.shown = path;
    this.canvas.setData(data, p);
    this.canvas.setCenter(path);
    if (moved || force) this.canvas.refit();
  }
}
