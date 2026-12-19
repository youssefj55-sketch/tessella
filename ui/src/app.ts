// The application shell: sidebars, tabs, the welcome screen, commands, and the
// glue between the views and the Rust side.

import { loadVim } from "./editor/vimload";
import { countText } from "./ui/count";
import { api, DEFAULT_GRAPH, type FileInfo, type GraphPrefs, type Listing, type OpenInfo, type Period, type PlanView, type PropValue, type SaveOutcome, type Restored, writeError, type Bookmark, type Settings, type SwitchItem, type SyncStatus, type UriOutcome, type VaultSettings } from "./api";
import { LinkNames } from "./editor/linknames";
import * as commands from "./commands";
import { rank, setExactMatch } from "./fuzzy";
import { currentLanguage, setLanguage, t } from "./i18n";
import * as theme from "./theme";
import { basename, clear, dirname, extension, h, highlighted, shownName, typeBadge } from "./ui/dom";
import { Explorer } from "./ui/explorer";
import { openMenu, type MenuItem } from "./ui/menu";
import { splitter } from "./ui/splitter";
import { icon, iconButton, type IconName } from "./ui/icons";
import { announce, closeModal, confirm, errorText, isModalOpen, notice, pick, prompt, show } from "./ui/modal";
import { NoteView, type NoteHost, type ViewMode } from "./ui/note";
import { GitPanel, reportSync } from "./ui/git";
import type { PdfHost, PdfView } from "./pdf/view";
import { openUnusedAttachments } from "./ui/unused";
import { statusLine, SyncPanel, syncNotice } from "./ui/sync";
import { HistoryPanel, LinksPanel, OutlinePanel, type Panel, type PanelHost, PropertiesPanel, SearchPanel, TagsPanel, UnresolvedPanel } from "./ui/panels";
import { settingsDialog } from "./ui/settings";
import { askPrompts, CalendarPanel, clock, isoDate } from "./ui/periodic";
import { localDate, wantsDoneDate } from "./ui/tql";
import { ViewFile, type ViewFileHost } from "./ui/views";
import { GRAPH_PATH, type GraphHost, GraphView, LocalGraphPanel } from "./ui/graph";
import { KIND_TAG, KIND_UNRESOLVED } from "./graph/view";
import { openPublishDialog } from "./ui/publish";
import { PluginHost } from "./plugins/host";
import { HoverPreview, linkAt } from "./ui/hover";
import { openReplaceDialog, undoReplace } from "./ui/replace";
import { SnippetStyles, type SnippetState } from "./ui/snippets";
import { CanvasView, type CanvasHost } from "./canvas/view";
import { openShortcutEditor } from "./ui/shortcuts";
import * as layouts from "./ui/layouts";
import * as recorder from "./ui/recorder";
import { stamp } from "./editor/attach";
import { shareListGeometry } from "./editor/livepreview";
import { enhanceReading } from "./ui/reading";
import { Presentation, printHtml, splitSlides } from "./ui/slides";
import { divider, MirrorView } from "./ui/mirror";
import { bookmark, BookmarksPanel, moveInBookmarks, renameHeadingInBookmarks, toggleBookmark } from "./ui/bookmarks";

export interface Platform {
  pickFolder(title: string, defaultPath?: string): Promise<string | null>;
  /** Asks where to save a new file (`name` proposed, `ext` without the dot). Absent in tests. */
  pickSaveFile?(title: string, name: string, ext: string): Promise<string | null>;
  openUrl(url: string): Promise<void>;
  setTitle(title: string): void;
  onVaultChanged(cb: (paths: string[]) => void): void;
  /** Status pushed by the sync thread (optional: absent in tests). */
  onSyncStatus?(cb: (status: SyncStatus) => void): void;
  /** Opens another window on the open vault. */
  openWindow?(path: string | null): Promise<void>;
  /** In a window opened by openWindow: the file it should show. */
  attached?(): { open: string | null } | null;
  /** Sends an event to the other windows, and listens to theirs. */
  broadcast?(event: string, payload: Record<string, unknown>): void;
  onPeer?(event: string, cb: (payload: Record<string, unknown>) => void): void;
  closeWindow?(): void;
  /** Called when a CSS snippet is added, removed or edited (optional: absent in tests). */
  onSnippetsChanged?(cb: () => void): void;
  /** Called when a later launch hands over a file or a tessella:// link. */
  onLaunch?(cb: (what: { uri?: UriOutcome; file?: [string, string | null] }) => void): void;
  /** The window's own buttons, drawn in the tab row (the window has no title bar). */
  frame?: { minimize(): void; toggleMaximize(): void; close(): void };
}

class FileView {
  readonly el: HTMLElement;
  /** Set for a PDF, which has its own viewer with highlights (P07). */
  readonly pdf: PdfView | null = null;
  constructor(public path: string, file: FileInfo | undefined, url: string, pdf: PdfView | null = null) {
    const kind = file?.kind ?? "file";
    let body: HTMLElement;
    if (kind === "image") body = h("img", { src: url, alt: basename(path), class: "file-image" });
    else if (kind === "audio") body = h("audio", { src: url, controls: true });
    else if (kind === "video") body = h("video", { src: url, controls: true, class: "file-video" });
    else if (kind === "pdf" && pdf) {
      this.pdf = pdf;
      body = pdf.el;
    } else body = h("p", { class: "muted" }, t("file.noPreview", { ext: extension(path) || "?" }));
    this.el = h("div", { class: kind === "pdf" ? "file-view file-view-pdf" : "file-view", tabindex: "0", "aria-label": basename(path) }, body);
  }
  moved(path: string): void {
    this.path = path;
    if (this.pdf) this.pdf.path = path;
  }
  focus(): void {
    this.el.focus();
  }
  destroy(): void {
    this.pdf?.destroy();
    this.el.remove();
  }
}

type View = NoteView | FileView | ViewFile | GraphView | CanvasView;

/** The name shown for a view in its tab and the window title. */
function viewTitle(v: View): string {
  return v instanceof GraphView ? t("graph.title") : shownName(v.path);
}

interface Tab {
  id: number;
  view: View;
  button: HTMLElement;
  back: string[];
  forward: string[];
}

/**
 * A side bar: one row of icon tabs for its main panels, then a "…" menu for the
 * others. A panel picked from the menu shows its name at the top.
 */
/**
 * A file found by the quick switcher or the palette, drawn the same in both:
 * its icon, its name (a note's without ".md", another file's without its
 * extension, which goes in a badge as in the file list), then its folder in
 * grey, or for an alias the note it stands for.
 */
function fileHit(label: string, path: string, positions: number[], alias: boolean): HTMLElement {
  const folder = alias ? null : dirname(path);
  const note = /\.md$/i.test(path);
  const name = alias ? label : note ? basename(label).replace(/\.md$/i, "") : shownName(label);
  const skip = alias ? 0 : label.length - basename(label).length;
  return h(
    "span",
    { class: "bar-item" },
    icon(note ? "note" : /^(png|jpe?g|gif|webp|svg|bmp|avif)$/.test(extension(path)) ? "image" : "document"),
    h("span", { class: "bar-label" }, highlighted(name, positions.map((p) => p - skip).filter((p) => p >= 0 && p < name.length))),
    note ? null : typeBadge(path),
    folder ? h("span", { class: "bar-path" }, folder) : alias ? h("span", { class: "bar-path" }, `→ ${path.replace(/\.md$/, "")}`) : null,
  );
}

class Sidebar {
  readonly el: HTMLElement;
  /** The border to drag between this bar and the editor. */
  readonly handle: HTMLElement;
  /** Called when the bar is shown or hidden. */
  onToggle: () => void = () => undefined;
  /** The bar's top row: its tabs, then its actions. */
  readonly head: HTMLElement;
  private tabs: HTMLElement;
  private more: HTMLButtonElement;
  private body: HTMLElement;
  active: Panel;
  constructor(
    private side: "left" | "right",
    private panels: Panel[],
    private icons: Record<string, IconName>,
    /** How many panels get a tab; the rest are in the "…" menu. */
    private primary: number,
    /** Buttons that sit just before "…", tools listed at the top of its menu, and
     * the shortcut shown in a panel tab's tooltip. */
    private extra: { actions?: HTMLElement[]; tools?: () => MenuItem[]; keys?: (panel: string) => string | undefined } = {},
  ) {
    this.active = panels[0]!;
    const label = t(side === "left" ? "sidebar.left" : "sidebar.right");
    this.tabs = h("div", { class: "sidebar-tabs", role: "tablist", "aria-label": label });
    this.more = iconButton("more", t("sidebar.more"), () => this.openMore());
    this.more.classList.add("sidebar-more");
    this.more.id = `more-${side}`;
    this.more.setAttribute("aria-haspopup", "menu");
    this.more.setAttribute("aria-expanded", "false");
    this.body = h("div", { class: "sidebar-body" });
    this.head = h("div", { class: "sidebar-head", "data-tauri-drag-region": "deep" }, this.tabs, h("div", { class: "sidebar-actions" }, ...(extra.actions ?? []), this.more));
    this.el = h("aside", { class: `sidebar ${side}`, "aria-label": label }, this.head, this.body);
    this.handle = splitter(this.el, side);
    this.tabs.addEventListener("keydown", (e) => {
      const main = this.panels.slice(0, this.primary);
      const i = main.indexOf(this.active);
      if (e.key === "ArrowRight" || e.key === "ArrowDown") this.show(main[(i + 1) % main.length]!.id, true);
      else if (e.key === "ArrowLeft" || e.key === "ArrowUp") this.show(main[(i - 1 + main.length) % main.length]!.id, true);
      else if (e.key === "Home") this.show(main[0]!.id, true);
      else if (e.key === "End") this.show(main[main.length - 1]!.id, true);
      else return;
      e.preventDefault();
    });
    this.render();
  }
  private get inMenu(): boolean {
    return this.panels.indexOf(this.active) >= this.primary;
  }
  render(): void {
    clear(this.tabs);
    const main = this.panels.slice(0, this.primary);
    for (const p of main) {
      const selected = p === this.active;
      // With a menu panel shown, the first tab keeps the tab stop.
      const stop = selected || (this.inMenu && p === main[0]);
      const b = h("button", { type: "button", role: "tab", class: "icon", "aria-selected": String(selected), tabindex: stop ? "0" : "-1", "aria-controls": `panel-${p.id}`, id: `tab-${p.id}`, "aria-label": p.title(), "data-tip": p.title() }, icon(this.icons[p.id] ?? "files"));
      const keys = this.extra.keys?.(p.id);
      if (keys) b.dataset.tipKeys = keys;
      b.addEventListener("click", () => this.show(p.id));
      this.tabs.append(b);
    }
    this.more.classList.toggle("selected", this.inMenu);
    this.more.setAttribute("aria-label", this.inMenu ? `${t("sidebar.more")} (${this.active.title()})` : t("sidebar.more"));
    this.more.dataset.tip = t("sidebar.more");
    clear(this.body);
    const heading = this.inMenu ? h("h2", { class: "panel-heading", id: `heading-${this.active.id}`, tabindex: "-1" }, this.active.title()) : null;
    const wrap = h("div", { role: "tabpanel", id: `panel-${this.active.id}`, "aria-labelledby": heading ? heading.id : `tab-${this.active.id}`, class: "panel-wrap" }, heading, this.active.el);
    this.body.append(wrap);
  }
  private openMore(): void {
    const r = this.more.getBoundingClientRect();
    this.more.setAttribute("aria-expanded", "true");
    const panels: MenuItem[] = this.panels.slice(this.primary).map((p) => ({ id: p.id, label: p.title(), icon: this.icons[p.id], checked: p === this.active, run: () => this.show(p.id, false, true) }));
    const tools = this.extra.tools?.() ?? [];
    const items: (MenuItem | "-")[] = tools.length ? [...tools, "-", ...panels] : panels;
    openMenu(items, this.side === "left" ? r.left : r.right - 220, r.bottom + 4, t("sidebar.more"), () => this.more.setAttribute("aria-expanded", "false"));
  }
  show(id: string, focusTab = false, focusPanel = false): void {
    const p = this.panels.find((x) => x.id === id);
    if (!p) return;
    this.active = p;
    this.render();
    if (focusTab) this.tabs.querySelector<HTMLElement>("[aria-selected=true]")?.focus();
    // A panel picked from the "…" menu: focus its title, so that a screen
    // reader names it and no control lights up before the user moves on.
    if (focusPanel) (this.body.querySelector<HTMLElement>(".panel-heading") ?? this.body.querySelector<HTMLElement>("button, input, select, textarea, [tabindex='0']"))?.focus();
    void p.refresh();
    this.onShow();
  }
  /** Called once a panel is on screen (it can measure itself then). */
  onShow: () => void = () => undefined;
  refresh(): void {
    void this.active.refresh();
  }
  get hidden(): boolean {
    return this.el.hidden;
  }
  set hidden(v: boolean) {
    this.el.hidden = v;
    this.handle.hidden = v;
    this.onToggle();
  }
}

/**
 * The empty page's drawing: the three tiles of Tessella's mark, in outline,
 * with the honeycomb they belong to traced faintly around them.
 */
function mosaic(): SVGSVGElement {
  const NS = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(NS, "svg");
  svg.setAttribute("class", "mosaic");
  svg.setAttribute("viewBox", "0 0 120 120");
  svg.setAttribute("width", "120");
  svg.setAttribute("height", "120");
  svg.setAttribute("aria-hidden", "true");
  const r = 18;
  const w = Math.sqrt(3) * r;
  const hex = (cx: number, cy: number) =>
    [0, 1, 2, 3, 4, 5]
      .map((i) => {
        const a = (Math.PI / 3) * i - Math.PI / 2;
        return `${(cx + r * Math.cos(a)).toFixed(2)},${(cy + r * Math.sin(a)).toFixed(2)}`;
      })
      .join(" ");
  // The mark's three tiles, then the six around them.
  const cx = 60;
  const cy = 60;
  const tiles: [number, number, boolean][] = [
    [cx, cy - 13.5, true],
    [cx - w / 2, cy + 13.5, true],
    [cx + w / 2, cy + 13.5, true],
    [cx - w, cy - 13.5, false],
    [cx + w, cy - 13.5, false],
    [cx - w / 2, cy - 40.5, false],
    [cx + w / 2, cy - 40.5, false],
    [cx, cy + 40.5, false],
  ];
  tiles.forEach(([x, y, main], i) => {
    const p = document.createElementNS(NS, "polygon");
    p.setAttribute("points", hex(x, y));
    p.setAttribute("class", main ? "tile main" : "tile");
    p.style.setProperty("--i", String(i));
    svg.append(p);
  });
  return svg;
}

/** The side bars' last state, for a vault opened for the first time. */
const PANELS_KEY = "tessella.panels";

function lastPanels(): { left: boolean; right: boolean } {
  try {
    const v = JSON.parse(localStorage.getItem(PANELS_KEY) ?? "{}") as { left?: unknown; right?: unknown };
    return { left: v.left !== false, right: v.right === true };
  } catch {
    return { left: true, right: false };
  }
}

function savePanels(left: boolean, right: boolean): void {
  try {
    localStorage.setItem(PANELS_KEY, JSON.stringify({ left, right }));
  } catch {
    /* storage may be unavailable */
  }
}

export class App implements NoteHost, PanelHost {
  settings: Settings;
  info: OpenInfo | null = null;
  listing: Listing = { files: [], folders: [] };
  private tagList: string[] = [];
  private aliasList: [string, string][] = [];
  private tabs: Tab[] = [];
  private activeTab: Tab | null = null;
  private nextId = 1;
  private root: HTMLElement;
  private tabBar!: HTMLElement;
  private views!: HTMLElement;
  private header!: HTMLElement;
  private status!: HTMLElement;
  private explorer!: Explorer;
  private search!: SearchPanel;
  private left!: Sidebar;
  private pageRoom: ResizeObserver | null = null;
  private right!: Sidebar;
  private listingTimer: ReturnType<typeof setTimeout> | null = null;
  private git!: GitPanel;
  private syncPanel!: SyncPanel;
  private syncState: SyncStatus | null = null;
  private lastSaveState = "";
  private gitTimer: ReturnType<typeof setInterval> | null = null;
  /** The second pane, beside or below the tabs. */
  private side: { view: View | MirrorView; el: HTMLElement } | null = null;
  private panes!: HTMLElement;
  private mainPane!: HTMLElement;
  /** This window joined a vault that another window opened. */
  private attachedMode = false;
  private lastMode: ViewMode = "live";
  private vaultSet: VaultSettings | null = null;
  private calendarPanel!: CalendarPanel;
  private localGraph!: LocalGraphPanel;
  readonly plugins: PluginHost;
  private hover: HoverPreview;
  private snippets = new SnippetStyles();

  constructor(
    root: HTMLElement,
    settings: Settings,
    private platform: Platform,
    /** Start-up phases, for the benchmarks only. */
    private phase: (label: string) => void = () => undefined,
  ) {
    this.root = root;
    this.settings = settings;
    commands.setOverrides(settings.keys);
    setExactMatch(settings.exactMatch === true);
    setLanguage(settings.language);
    if (settings.vim) void loadVim();
    this.applyTheme();
    theme.watchSystem(() => this.applyTheme());
    this.registerCommands();
    this.hover = new HoverPreview(
      {
        resolve: (target) => api.resolve(target, this.current()?.path ?? ""),
        read: async (p) => {
          const v = this.tabs.find((x) => x.view instanceof NoteView && x.view.path === p)?.view;
          return v instanceof NoteView ? v.text() : (await api.read(p)).text;
        },
        render: (p, text) => api.render(p, text),
        open: (p, sub) => void this.open(p, { sub: sub ?? undefined }),
      },
      root,
    );
    this.plugins = new PluginHost({
      activeEditor: () => {
        const v = this.current();
        if (!v) return null;
        const ev = v.editor.view;
        return {
          path: v.path,
          getText: () => ev.state.doc.toString(),
          getSelection: () => ev.state.sliceDoc(ev.state.selection.main.from, ev.state.selection.main.to),
          replaceSelection: (text) => ev.dispatch(ev.state.replaceSelection(text)),
        };
      },
      openText: (p) => {
        const v = this.tabs.find((x) => x.view instanceof NoteView && x.view.path === p)?.view;
        return v instanceof NoteView ? v.text() : null;
      },
      files: () => this.listing.files,
      writeNote: (p, text) => this.writeFromPlugin(p, text),
      deleteFile: async (p) => {
        await api.delete(p);
        await this.reloadListing();
        this.plugins.emit("vault-change", { paths: [p] });
      },
      statusChanged: () => this.updateStatus(this.lastSaveState),
      blocksChanged: () => this.refreshAllQueries(0),
      notice: (text, kind) => notice(text, kind, kind === "error" ? 8000 : 4000),
    });
    document.addEventListener("keydown", (e) => {
      if (isModalOpen()) return;
      commands.handleKey(e);
    });
    // Vim's key map stops the keys it takes before they reach the listener
    // above, so in a Vim editor the app's shortcuts are looked at first.
    document.addEventListener(
      "keydown",
      (e) => {
        if (isModalOpen() || !(e.target instanceof Element) || !e.target.closest(".cm-vimMode")) return;
        commands.handleKeyInVim(e);
      },
      true,
    );
    platform.onVaultChanged((paths) => void this.onExternalChange(paths));
    platform.onPeer?.("tessella:wrote", (p) => void this.onPeerWrote(p.paths));
    platform.onPeer?.("tessella:vault-closed", () => {
      if (this.attachedMode) {
        this.info = null;
        platform.closeWindow?.();
      }
    });
    platform.onLaunch?.((what) => {
      if (what.uri) void this.handleUri(what.uri);
      else if (what.file) void this.openVault(what.file[0], what.file[1]);
    });
    platform.onSnippetsChanged?.(() => {
      if (this.info) void this.applySnippets();
    });
    const since = Date.now();
    platform.onSyncStatus?.((st) => {
      const notice = syncNotice(this.syncState, st, since);
      if (notice && this.settings.systemNotifications !== false && !document.hasFocus()) void api.notify(notice.summary, notice.body);
      this.syncState = st;
      this.syncPanel?.update(st);
      this.updateStatus(this.lastSaveState);
    });
    window.addEventListener("beforeunload", () => void this.saveAll());
    this.focusMode();
  }

  /**
   * Focus mode: after a few keys typed into a note, the panels, tabs and status
   * bar fade away. A move of the pointer, a shortcut or the keyboard leaving the
   * text brings them back. Only a class changes: the fade is the browser's, off
   * the typing path.
   */
  private focusMode(): void {
    const root = document.documentElement;
    let typed = 0;
    let moved = 0;
    const wake = () => {
      typed = 0;
      moved = 0;
      if (root.classList.contains("focus-typing")) root.classList.remove("focus-typing");
    };
    document.addEventListener(
      "keydown",
      (e) => {
        const inText = e.target instanceof Element && e.target.closest(".note-view .cm-content") !== null;
        const plain = !e.ctrlKey && !e.metaKey && !e.altKey && (e.key.length === 1 || e.key === "Enter" || e.key === "Backspace" || e.key === "Delete");
        if (!inText || !plain || !this.settings.focusMode || isModalOpen()) return wake();
        if (++typed >= 3 && !root.classList.contains("focus-typing")) root.classList.add("focus-typing");
      },
      true,
    );
    document.addEventListener(
      "pointermove",
      (e) => {
        if (!root.classList.contains("focus-typing")) return;
        moved += Math.abs(e.movementX) + Math.abs(e.movementY);
        if (moved > 6) wake();
      },
      { passive: true },
    );
    document.addEventListener("pointerdown", wake, { passive: true });
    document.addEventListener("focusin", (e) => {
      if (!(e.target instanceof Element && e.target.closest(".note-view .cm-editor"))) wake();
    });
    window.addEventListener("blur", wake);
  }

  // ---------- NoteHost / PanelHost ----------

  bookmarks(): Bookmark[] {
    return this.vaultSet?.bookmarks ?? [];
  }

  setBookmarks(list: Bookmark[]): void {
    if (!this.vaultSet) return;
    void this.persistVault({ ...this.vaultSet, bookmarks: list }).catch((e: unknown) => notice(String(e), "error"));
    if (this.left?.active.id === "bookmarks") this.left.refresh();
  }

  replaceInVault(query: string): void {
    openReplaceDialog(this.replaceHost(), query);
  }

  bookmarkSearch(query: string): void {
    this.toggleBookmark(bookmark("search", "", "", query));
  }

  /** Adds or removes a bookmark and says which. */
  toggleBookmark(b: Bookmark): void {
    const { list, added } = toggleBookmark(this.bookmarks(), b);
    this.setBookmarks(list);
    notice(t(added ? "bookmarks.added" : "bookmarks.removed"), "info", 2500);
  }

  private bookmarksPanel(): BookmarksPanel {
    return new BookmarksPanel({
      bookmarks: () => this.bookmarks(),
      setBookmarks: (l) => this.setBookmarks(l),
      exists: (p) => this.listing.files.some((f) => f.path === p) || this.listing.folders.includes(p),
      openNote: (p, sub, newTab) => void this.open(p, { sub: sub ?? undefined, newTab }),
      searchFor: (q) => this.searchFor(q),
      revealFolder: (p) => {
        this.left.show("files");
        this.explorer.toggle(p, true);
        this.explorer.setActive(p);
        this.explorer.focus();
      },
    });
  }

  slashCommands(): { id: string; name: string; run: () => void | Promise<void> }[] {
    return commands
      .all()
      .filter((c) => c.id !== "app:palette")
      .map((c) => ({ id: c.id, name: c.name(), run: c.run }));
  }

  closeNote(view: NoteView): void {
    const tab = this.tabs.find((x) => x.view === view);
    if (tab) void this.closeTab(tab);
  }

  editorSettings(): { autosaveMs: number; lineNumbers: boolean; spellcheck: boolean; vim: boolean } {
    return this.settings;
  }

  remoteMedia(): boolean {
    return this.settings.remoteMedia;
  }

  notes(): string[] {
    return this.listing.files.filter((f) => f.kind !== "file").map((f) => f.path);
  }

  tags(): string[] {
    return this.tagList;
  }

  async headings(path: string): Promise<string[]> {
    const open = this.tabs.find((x) => x.view.path === path)?.view;
    const text = open instanceof NoteView ? open.text() : (await api.read(path)).text;
    return (await api.outline(text)).map((x) => x.text);
  }

  /** Every alias (from the notes' `aliases` property) with its note. Kept with
   * the file list, so link suggestions never wait on the backend. */
  aliases(): [string, string][] {
    return this.aliasList;
  }

  /** Shortest name that still resolves to `path` (like the Rust refactorer does). */
  aliasesOf(path: string): string[] {
    return this.aliasList.filter(([, p]) => p === path).map(([a]) => a);
  }

  linkText(path: string): string {
    const name = path.replace(/\.md$/, "");
    const base = basename(path);
    const file = path.endsWith(".md") ? base : path.slice(path.lastIndexOf("/") + 1);
    const same = this.listing.files.filter((f) => f.path.slice(f.path.lastIndexOf("/") + 1).replace(/\.md$/, "") === (path.endsWith(".md") ? base : file.replace(/\.md$/, "")));
    if (same.length <= 1) return path.endsWith(".md") ? base : file;
    return name;
  }

  private names: { files: FileInfo[]; names: LinkNames } | null = null;

  linkInfo(target: string): { label: string; path: string | null } {
    const files = this.listing.files;
    if (this.names?.files !== files) this.names = { files, names: new LinkNames(files.map((f) => f.path)) };
    const names = this.names.names;
    return { label: names.label(target), path: names.resolve(target, this.current()?.path ?? "") };
  }

  async resolveFile(target: string): Promise<string | null> {
    const from = this.current()?.path ?? "";
    const p = (await api.resolve(target, from)) ?? (await api.resolve(target, from, true));
    return p ? api.fileUrl(p) : null;
  }

  openLink(target: string, sub: string | null, newTab: boolean): void {
    void this.followLink(target, sub, newTab);
  }

  async openUrl(url: string): Promise<void> {
    try {
      await this.platform.openUrl(url);
    } catch (e) {
      notice(String(e), "error");
    }
  }

  openHref(href: string, newTab: boolean): void {
    if (href.startsWith("tessella://open")) {
      const u = new URL(href);
      const file = u.searchParams.get("file");
      if (file) void this.open(file, { sub: u.searchParams.get("sub") ?? undefined, newTab });
    } else if (href.startsWith("tag:")) {
      this.searchFor(`tag:#${href.slice(4).replace(/^#/, "")}`);
    } else if (/^(https?|mailto|tel):/i.test(href)) {
      void this.openUrl(href);
    } else if (href && !/^[a-z][a-z0-9+.-]*:/i.test(href)) {
      const [target, sub] = decodeURIComponent(href).split("#");
      void (async () => {
        const p = await api.resolve(target ?? "", this.current()?.path ?? "", true);
        if (p) await this.open(p, { sub: sub ?? undefined, newTab });
        else notice(t("link.missing", { target: target ?? "" }), "error");
      })();
    }
  }

  openPath(path: string, line: number | null, newTab: boolean): void {
    void this.open(path, { line: line ?? undefined, newTab });
  }

  async toggleTaskIn(path: string, line: number, text: string, doneDate: string | null): Promise<void> {
    for (const tab of this.tabs) if ((tab.view instanceof NoteView || tab.view instanceof CanvasView) && tab.view.path === path) await tab.view.save();
    try {
      await api.toggleTask(path, line, text, doneDate);
    } catch (e) {
      notice(t("tql.taskChanged", { error: e instanceof Error ? e.message : String(e) }), "error", 6000);
    }
    await this.onExternalChange([path]);
    this.refreshAllQueries();
  }

  async setPropertyIn(path: string, key: string, value: PropValue | null): Promise<void> {
    for (const tab of this.tabs) if ((tab.view instanceof NoteView || tab.view instanceof CanvasView) && tab.view.path === path) await tab.view.save();
    await api.setProperty(path, key, value);
    await this.onExternalChange([path]);
    this.refreshAllQueries();
  }

  async imageFor(target: string, from: string): Promise<string | null> {
    const clean = target
      .replace(/^!?\[\[/, "").replace(/\]\]$/, "").split("|")[0]!.trim();
    if (!clean || /^[a-z][a-z0-9+.-]*:/i.test(clean)) return null;
    const p = (await api.resolve(clean, from)) ?? (await api.resolve(clean, from, true));
    const file = p ? this.listing.files.find((f) => f.path === p) : undefined;
    return p && file?.kind === "image" ? api.fileUrl(p) : null;
  }

  weekStartsSunday(): boolean {
    return this.vaultSet?.periodic.weekStart === "sunday";
  }

  async attach(path: string, name: string, bytes: Uint8Array): Promise<string> {
    const r = await api.attach(path, name, bytes);
    await this.reloadListing();
    return r.link;
  }

  private viewFileHost(): ViewFileHost {
    return {
      origin: () => "",
      openPath: (p, line, newTab) => this.openPath(p, line, newTab),
      toggleTask: async (row) => this.toggleTaskIn(row.path, row.line, row.text, wantsDoneDate(row.text) ? localDate() : null),
      setProperty: (p, k, v) => this.setPropertyIn(p, k, v),
      imageUrl: (target, from) => this.imageFor(target, from),
      weekStartsSunday: () => this.weekStartsSunday(),
      saveText: async (p, text, base) => {
        const out = await api.save(p, text, base);
        if (out.status === "conflict-copy") notice(t("view.changedOnDisk", { copy: out.copy }), "error", 8000);
      },
      createTql: async (from, text) => {
        const dir = from.includes("/") ? from.slice(0, from.lastIndexOf("/")) : "";
        const stem = basename(from).replace(/\.base$/i, "");
        const p = await api.uniquePath(dir, stem, "tql");
        await api.createNote(p, text);
        await this.reloadListing();
        await this.open(p, { newTab: true });
      },
    };
  }

  /** Creates a `.tql` view file with a first query and opens it. */
  private async newView(): Promise<void> {
    const dir = this.current()?.path.includes("/") ? this.current()!.path.slice(0, this.current()!.path.lastIndexOf("/")) : "";
    const p = await api.uniquePath(dir, t("view.newName"), "tql");
    await api.createNote(p, t("view.starter"));
    await this.reloadListing();
    await this.open(p);
  }

  private queryTimer: ReturnType<typeof setTimeout> | null = null;

  /** Re-runs the query blocks of every open note, soon. */
  private refreshAllQueries(delay = 0): void {
    if (this.queryTimer) clearTimeout(this.queryTimer);
    this.queryTimer = setTimeout(() => {
      this.queryTimer = null;
      for (const tab of this.tabs) {
        if (tab.view instanceof NoteView) tab.view.refreshQueries();
        else if (tab.view instanceof ViewFile && tab.view === this.activeTab?.view) void tab.view.refresh();
        else if (tab.view instanceof GraphView) {
          if (tab === this.activeTab) tab.view.refresh();
          else tab.view.stale = true;
        }
      }
      if (this.right.active === this.localGraph && !this.right.hidden) void this.localGraph.refresh();
    }, delay);
  }

  current(): NoteView | null {
    const v = this.activeTab?.view;
    return v instanceof NoteView ? v : null;
  }

  changed(view: NoteView): void {
    if (this.side?.view instanceof MirrorView && this.side.view.path === view.path) this.side.view.update(view.text());
    if (view !== this.current()) return;
    // While typing, only the save state changes at once; the counts, which read
    // the whole note, wait for a pause so that a keystroke stays cheap.
    if (this.lastSaveState !== t("status.editing")) {
      this.lastSaveState = t("status.editing");
      const el = this.status.querySelector(".save-state");
      if (!el) this.updateStatus(this.lastSaveState);
      else if (el.textContent !== this.lastSaveState) el.textContent = this.lastSaveState;
    }
    if (this.countTimer) clearTimeout(this.countTimer);
    this.countTimer = setTimeout(() => {
      this.countTimer = null;
      this.updateStatus(this.lastSaveState);
    }, 300);
    if (this.panelTimer) this.refreshPanelsAfterPause();
  }

  private panelTimer: ReturnType<typeof setTimeout> | null = null;
  private queriesAfterPause = false;

  /** Refreshes the right panels, and the query blocks if a save asked for it, once typing has paused. */
  private refreshPanelsAfterPause(): void {
    if (this.panelTimer) clearTimeout(this.panelTimer);
    this.panelTimer = setTimeout(() => {
      this.panelTimer = null;
      this.right.refresh();
      if (this.queriesAfterPause) {
        this.queriesAfterPause = false;
        this.refreshAllQueries(0);
      }
    }, 400);
  }

  saved(view: NoteView, out: SaveOutcome): void {
    if (out.status === "merged") notice(t("save.merged", { name: basename(view.path) }));
    if (out.status === "conflict-copy") {
      notice(t("save.conflict", { copy: out.copy }), "error", 8000);
      this.scheduleListing();
    }
    // While typing goes on (a save now comes at least once a second), only the
    // save state changes at once; the counts, the side panels and the query
    // blocks, which read whole notes, wait for a pause so that a keystroke stays cheap.
    const typing = view === this.current() && this.countTimer !== null;
    if (view === this.current()) {
      if (typing) {
        // Shown at the pause (the count timer): changing the status bar's
        // text now would make the page lay out again just before the next key.
        this.lastSaveState = t("status.saved");
        this.refreshPanelsAfterPause();
      } else {
        this.updateStatus(t("status.saved"));
        this.right.refresh();
      }
    }
    if (out.status !== "unchanged") {
      if (typing) {
        this.queriesAfterPause = true;
        this.refreshPanelsAfterPause();
      } else this.refreshAllQueries(400);
      this.plugins.emit("note-save", { path: view.path });
    }
  }

  /** A plugin writes a text file: open tabs are saved first, then reloaded from disk. */
  private async writeFromPlugin(path: string, text: string): Promise<void> {
    for (const tab of this.tabs) if ((tab.view instanceof NoteView || tab.view instanceof CanvasView) && tab.view.path === path) await tab.view.save();
    if (this.listing.files.some((f) => f.path === path)) await api.save(path, text, null);
    else {
      await api.createNote(path, text);
      await this.reloadListing();
    }
    await this.onExternalChange([path]);
  }

  failed(view: NoteView, e: unknown, first: boolean, kept: boolean): void {
    if (first) {
      const { code, message } = writeError(e);
      const name = basename(view.path);
      const why =
        code === "no-space" ? t("save.noSpace", { name }) : code === "read-only" ? t("save.readOnly", { name }) : code === "denied" ? t("save.denied", { name }) : t("save.failed", { name, error: errorText(message) });
      notice(`${why} ${kept ? t("save.kept") : t("save.notKept")}`, "error", 15000);
    }
    if (view === this.current()) this.updateStatus(t("status.failed"));
  }

  /** Writes back text that an earlier session could not save (disk full,
   * read-only…) and kept outside the vault. */
  private async restoreUnsaved(): Promise<void> {
    const done = await api.restoreUnsaved().catch(() => [] as Restored[]);
    if (!done.length) return;
    const ok = done.filter((r) => r.outcome);
    const bad = done.filter((r) => !r.outcome);
    if (ok.length) {
      notice(t("recovery.restored", { names: ok.map((r) => basename(r.path)).join(", ") }), "info", 12000);
      await this.onExternalChange(ok.map((r) => r.path));
      if (ok.some((r) => r.outcome?.status === "conflict-copy")) this.scheduleListing();
    }
    if (bad.length) notice(t("recovery.stillKept", { names: bad.map((r) => basename(r.path)).join(", ") }), "error", 15000);
  }

  resumed(view: NoteView): void {
    notice(t("save.resumed", { name: basename(view.path) }));
  }

  // ---------- Vault ----------

  async start(): Promise<void> {
    const attach = this.platform.attached?.();
    if (attach) {
      await this.joinVault(attach.open);
      return;
    }
    const link = await api.takePendingUri().catch(() => null);
    if (link) {
      if (await this.handleUri(link)) return;
    }
    const pending = await api.takePendingOpen().catch(() => null);
    if (pending) {
      await this.openVault(pending[0], pending[1]);
      return;
    }
    const last = this.settings.recentVaults[0];
    if (last) {
      try {
        await this.openVault(last.path);
        return;
      } catch {
        /* the folder may be gone: show the welcome screen */
      }
    }
    this.showWelcome();
  }

  /** Shows the vault that the main window has open, in this window. */
  private async joinVault(file: string | null): Promise<void> {
    const info = await api.vaultInfo();
    if (!info) {
      this.platform.closeWindow?.();
      return;
    }
    this.attachedMode = true;
    this.info = info;
    this.settings = await api.settingsGet();
    commands.setOverrides(this.settings.keys);
    setExactMatch(this.settings.exactMatch === true);
    this.vaultSet = await api.vaultSettingsGet();
    void this.applySnippets();
    this.buildLayout();
    await this.reloadListing();
    if (file && this.listing.files.some((f) => f.path === file)) await this.open(file);
    if (!this.activeTab) this.renderEmpty();
    this.setTitle();
  }

  /** Another window changed files: show the change here too. */
  private async onPeerWrote(paths: unknown): Promise<void> {
    if (!this.info) return;
    const list = Array.isArray(paths) ? paths.filter((p): p is string => typeof p === "string") : this.tabs.map((x) => x.view.path);
    await this.reloadListing();
    this.left?.refresh();
    this.right?.refresh();
    await this.onExternalChange(list);
  }

  showWelcome(): void {
    clear(this.root);
    this.platform.setTitle("Tessella");
    const openBtn = h("button", { type: "button", class: "primary big" }, t("welcome.open"));
    openBtn.addEventListener("click", () => void this.chooseVault());
    const recent = h("ul", { class: "recent" });
    for (const v of this.settings.recentVaults) {
      const b = h("button", { type: "button", class: "recent-vault" }, h("strong", {}, basename(v.path)), h("span", { class: "muted" }, v.path));
      b.addEventListener("click", () =>
        void this.openVault(v.path).catch((e: unknown) => notice(t("vault.openFailed", { error: String(e) }), "error")),
      );
      recent.append(h("li", {}, b));
    }
    const logo = h("img", { src: "/logo.svg", alt: "", class: "welcome-logo" });
    // No tab row here: a bar of its own moves the window and holds its buttons.
    const frame = this.windowControls();
    if (frame) this.root.append(h("div", { class: "welcome-bar", "data-tauri-drag-region": "deep" }, frame));
    this.root.append(
      h(
        "main",
        { class: "welcome" },
        logo,
        h("h1", {}, "Tessella"),
        h("p", { class: "muted" }, t("welcome.tagline")),
        openBtn,
        this.settings.recentVaults.length ? h("h2", {}, t("welcome.recent")) : null,
        recent,
        h("p", { class: "muted small" }, t("welcome.private")),
      ),
    );
    openBtn.focus();
  }

  async chooseVault(): Promise<void> {
    // Start in the folder that holds the open vault (or the last one), so the
    // dialog shows real folders rather than an empty "Recent" list.
    const near = this.info?.root ?? this.settings.recentVaults[0]?.path;
    const dir = await this.platform.pickFolder(t("welcome.open"), near ? dirname(near) || near : undefined);
    if (!dir) return;
    try {
      await this.openVault(dir);
    } catch (e) {
      notice(t("vault.openFailed", { error: String(e) }), "error");
    }
  }

  async openVault(path: string, file?: string | null): Promise<void> {
    await this.closeVault();
    this.phase("vault-ask");
    const info = await api.vaultOpen(path);
    this.phase("vault-open");
    this.info = info;
    this.settings = await api.settingsGet();
    commands.setOverrides(this.settings.keys);
    setExactMatch(this.settings.exactMatch === true);
    this.vaultSet = await api.vaultSettingsGet();
    void this.applySnippets();
    this.buildLayout();
    this.phase("layout");
    await this.reloadListing();
    this.phase("listing");
    announce(t("vault.opened", { name: info.name, n: info.notes, ms: info.ms.toFixed(0) }));
    void this.restoreUnsaved();
    const saved = this.loadWorkspace();
    // Vim's bindings are loaded on demand: in before the first note for those who use them.
    if (this.settings.vim) await loadVim();
    if (file) await this.open(file);
    else if (saved.length) for (const p of saved) await this.open(p, { newTab: true, focus: false });
    this.phase("notes");
    if (!file && this.vaultSet.periodic.openOnStart && this.vaultSet.periodic.day.enabled) await this.openPeriodic("day", isoDate(new Date()), false);
    if (!this.activeTab) this.renderEmpty();
    this.setTitle();
    this.scheduleGit();
    void this.plugins.start();
  }

  async closeVault(): Promise<void> {
    if (!this.info) return;
    if (this.gitTimer) clearInterval(this.gitTimer);
    this.gitTimer = null;
    await this.saveAll();
    this.saveWorkspace();
    await this.plugins.stopAll();
    await this.closeSide();
    for (const tab of this.tabs) tab.view.destroy();
    this.tabs = [];
    this.activeTab = null;
    if (this.attachedMode) {
      this.info = null;
      return;
    }
    this.platform.broadcast?.("tessella:vault-closed", {});
    await api.vaultClose();
    this.info = null;
    this.snippets.clear();
  }

  private workspaceKey(): string {
    return `tessella.workspace:${this.info?.root ?? ""}`;
  }

  private saveWorkspace(): void {
    if (!this.info) return;
    const paths = this.tabs.map((x) => x.view.path);
    const active = this.activeTab?.view.path;
    const ordered = active ? [...paths.filter((p) => p !== active), active] : paths;
    try {
      localStorage.setItem(this.workspaceKey(), JSON.stringify({ tabs: ordered, left: !this.left.hidden, right: !this.right.hidden }));
      savePanels(!this.left.hidden, !this.right.hidden);
    } catch {
      /* storage may be unavailable; the workspace is a convenience */
    }
  }

  private loadWorkspace(): string[] {
    try {
      const raw = localStorage.getItem(this.workspaceKey());
      if (!raw) return [];
      const ws = JSON.parse(raw) as { tabs?: string[]; left?: boolean; right?: boolean };
      if (typeof ws.left === "boolean") this.left.hidden = !ws.left;
      if (typeof ws.right === "boolean") this.right.hidden = !ws.right;
      const exists = new Set(this.listing.files.map((f) => f.path));
      return (ws.tabs ?? []).filter((p) => exists.has(p)).slice(-20);
    } catch {
      return [];
    }
  }

  /**
   * Follows a tessella:// link. Returns whether a vault is open afterwards.
   * Creating a note always asks first: a web page can send such a link.
   */
  async handleUri(link: UriOutcome): Promise<boolean> {
    if (link.kind === "error") {
      const why = link.code ? t(`uri.why.${link.code}`, { arg: link.arg ?? "" }) : link.message;
      notice(t("uri.refused", { reason: why.startsWith("uri.why.") ? link.message : why }), "error");
      return false;
    }
    const r = link.request;
    try {
      if (this.info?.root !== r.vault) {
        if (this.attachedMode) return false;
        await this.openVault(r.vault);
      }
    } catch (e) {
      notice(t("uri.refused", { reason: String(e) }), "error");
      return false;
    }
    if (r.action === "open") {
      if (r.file) await this.open(r.file);
    } else if (r.action === "search") {
      this.searchFor(r.query);
    } else {
      const exists = this.listing.files.some((f) => f.path === r.name);
      if (exists) {
        announce(t("uri.exists", { name: r.name }));
        await this.open(r.name);
        return true;
      }
      const preview = h(
        "div",
        {},
        h("p", {}, t("uri.newBody", { name: r.name, vault: this.info?.name ?? "" })),
        r.content ? h("pre", { class: "uri-preview" }, r.content.length > 2000 ? `${r.content.slice(0, 2000)}…` : r.content) : h("p", { class: "muted" }, t("uri.empty")),
      );
      if (!(await confirm(t("uri.newTitle"), preview, t("uri.create")))) return true;
      await api.createNote(r.name, r.content);
      await this.reloadListing();
      await this.open(r.name);
    }
    return true;
  }

  /** Starts recording into the current note, or stops the recording under way. */
  private async toggleRecording(): Promise<void> {
    const running = recorder.current();
    if (running) {
      running.stop();
      return;
    }
    const view = this.current();
    if (!view) return;
    await recorder.Recording.start(recorder.browserDeps((on) => api.audioArm(on)), {
      save: (ext, bytes) => this.attach(view.path, `${t("recorder.prefix")} ${stamp(new Date())}.${ext}`, bytes),
      insert: (link) => {
        const open = this.tabs.some((x) => x.view === view) || this.side?.view === view;
        if (!open) {
          notice(t("recorder.notInserted", { link }), "info", 10000);
          return;
        }
        const ev = view.editor.view;
        const at = ev.state.selection.main.head;
        const line = ev.state.doc.lineAt(at);
        const text = (line.length && at === line.to ? "\n" : "") + link + "\n";
        ev.dispatch({ changes: { from: at, insert: text }, selection: { anchor: at + text.length }, userEvent: "input" });
      },
      notice: (text, kind) => notice(text, kind),
    });
  }

  /** The current arrangement of tabs, side pane and sidebars. */
  private currentLayout(): layouts.Layout {
    return {
      tabs: this.tabs.map((x) => x.view.path),
      active: this.activeTab?.view.path ?? null,
      side: this.side ? { path: this.side.view.path, dir: this.sideDir(), share: this.sideShare() } : null,
      left: { shown: !this.left.hidden, panel: this.left.active.id },
      right: { shown: !this.right.hidden, panel: this.right.active.id },
    };
  }

  private async saveLayoutAs(): Promise<void> {
    if (!this.info) return;
    const name = await prompt(t("layout.name"), "", t("layout.save"));
    if (!name?.trim()) return;
    try {
      layouts.saveLayout(localStorage, this.info.root, name, this.currentLayout());
      announce(t("layout.saved", { name: name.trim() }));
    } catch {
      notice(t("layout.full", { n: layouts.MAX_LAYOUTS }), "error");
    }
  }

  private async chooseLayout(then: (name: string, l: layouts.Layout) => Promise<void>): Promise<void> {
    if (!this.info) return;
    const all = [...layouts.readLayouts(localStorage, this.info.root)];
    if (!all.length) {
      notice(t("layout.none"));
      return;
    }
    let chosen: [string, layouts.Layout] | null = null;
    await pick({
      label: t("layout.choose"),
      placeholder: t("layout.filter"),
      items: (q) => all.filter(([n]) => n.toLowerCase().includes(q.trim().toLowerCase())),
      render: ([n]) => h("span", {}, n),
      hint: ([, l]) => t("layout.tabs", { n: l.tabs.length }),
      choose: (item) => {
        chosen = item;
      },
    });
    const c = chosen as [string, layouts.Layout] | null;
    if (c) await then(c[0], c[1]);
  }

  /** Replaces the open tabs, side pane and sidebars with a saved layout. */
  async applyLayout(saved: layouts.Layout): Promise<void> {
    if (!this.info) return;
    const files = new Set(this.listing.files.map((f) => f.path));
    const l = layouts.existing(saved, (p) => p === GRAPH_PATH || files.has(p));
    await this.saveAll();
    await this.closeSide();
    for (const tab of [...this.tabs]) await this.closeTab(tab);
    for (const p of l.tabs) await this.open(p, { newTab: true, focus: false });
    const front = l.active ? this.tabs.find((x) => x.view.path === l.active) : undefined;
    if (front) this.activate(front);
    this.left.hidden = !l.left.shown;
    this.right.hidden = !l.right.shown;
    this.left.show(l.left.panel);
    this.right.show(l.right.panel);
    if (l.side) {
      try {
        localStorage.setItem("tessella.paneDir", l.side.dir);
        localStorage.setItem("tessella.paneShare", String(Math.round(l.side.share)));
      } catch {
        /* a convenience only */
      }
      await this.openSide(l.side.path);
    }
    this.saveWorkspace();
    const missing = saved.tabs.length - l.tabs.length + (saved.side && !l.side ? 1 : 0);
    if (missing > 0) notice(t("layout.missing", { n: missing }));
  }

  async reloadListing(): Promise<void> {
    if (!this.info) return;
    const [listing, tags, aliases] = await Promise.all([api.list(), api.tags(), api.aliases().catch(() => [] as [string, string][])]);
    this.listing = listing;
    this.tagList = tags.map((x) => x.tag);
    this.aliasList = aliases;
    this.explorer.setListing(listing);
  }

  private scheduleListing(): void {
    if (this.listingTimer) clearTimeout(this.listingTimer);
    this.listingTimer = setTimeout(() => {
      void this.reloadListing();
      this.left.refresh();
      this.right.refresh();
    }, 150);
  }

  private async onExternalChange(paths: string[]): Promise<void> {
    if (!this.info) return;
    const changed = new Set(paths);
    const sv = this.side?.view;
    if (sv && changed.has(sv.path) && (sv instanceof NoteView || sv instanceof CanvasView || sv instanceof ViewFile)) await sv.reload().catch(() => undefined);
    for (const tab of this.tabs) {
      if ((tab.view instanceof ViewFile || tab.view instanceof CanvasView) && changed.has(tab.view.path)) await tab.view.reload().catch(() => undefined);
      if (tab.view instanceof FileView && tab.view.pdf) await tab.view.pdf.changed(paths);
      if (tab.view instanceof NoteView && changed.has(tab.view.path)) {
        try {
          await tab.view.reload();
        } catch {
          // Deleted or moved by another program: keep the text open, and kept
          // outside the vault too; saving recreates it.
          const kept = await tab.view.lost();
          notice(`${t("note.goneOnDisk", { name: basename(tab.view.path) })}${kept ? "" : ` ${t("save.notKept")}`}`, "error", 8000);
        }
      }
    }
    this.scheduleListing();
    this.refreshAllQueries(200);
    if (this.left.active === this.git) this.left.refresh();
    this.plugins.emit("vault-change", { paths });
  }

  // ---------- Git ----------

  /** Starts or stops the automatic commit timer to match the settings. */
  private scheduleGit(): void {
    if (this.gitTimer) clearInterval(this.gitTimer);
    this.gitTimer = null;
    const minutes = this.settings.gitAutoCommitMinutes;
    // Only the main window commits, so that two windows never race.
    if (!this.info || minutes <= 0 || this.attachedMode) return;
    this.gitTimer = setInterval(() => void this.autoCommit(), minutes * 60_000);
  }

  async autoCommit(): Promise<void> {
    if (!this.info) return;
    try {
      const state = await api.gitState();
      if (!state.repo) return;
      await this.saveAll();
      if (state.repo.changes.length) await api.gitCommit("");
      if (this.settings.gitAutoSync && state.repo.upstream) {
        const out = await api.gitSync();
        if (out.status === "done" && out.copies.length) reportSync(out);
      }
      if (this.left.active === this.git) this.left.refresh();
    } catch (e) {
      notice(t("git.failed", { error: String(e) }), "error", 10000);
    }
  }

  // ---------- Layout ----------

  private buildLayout(): void {
    // A rebuild (language change) keeps the bars as they were.
    const was = this.left && this.right && this.left.el.isConnected ? { left: !this.left.hidden, right: !this.right.hidden } : null;
    clear(this.root);
    this.explorer = new Explorer({
      open: (p, newTab) => void this.open(p, { newTab }),
      menu: (p, folder, x, y) => this.fileMenu(p, folder, x, y),
      move: (from, folder) => void this.moveTo(from, folder),
    });
    const newNote = iconButton("plus", t("cmd.note-new"), () => void commands.run("note:new"), this.keyTip("note:new"));
    newNote.id = "new-note";
    // The other file tools are in the "…" menu: the sort item says how the list is sorted now.
    const fileTools = (): MenuItem[] => [
      { id: "folder-new", label: t("cmd.folder-new"), icon: "folderPlus", run: () => void this.newFolder("") },
      {
        id: "sort",
        label: `${t("explorer.sort")} · ${t(this.explorer.sort === "name" ? "explorer.sortName" : "explorer.sortModified")}`,
        icon: "sort",
        run: () => {
      this.explorer.sort = this.explorer.sort === "name" ? "modified" : "name";
      this.explorer.render();
          announce(t(this.explorer.sort === "name" ? "explorer.sortName" : "explorer.sortModified"));
    },
      },
      { id: "collapse", label: t("explorer.collapse"), icon: "collapse", run: () => this.explorer.collapseAll() },
    ];
    const filesPanel: Panel = { id: "files", el: this.explorer.el, title: () => t("explorer.title"), refresh: () => undefined };
    this.search = new SearchPanel(this);
    const tagsPanel = new TagsPanel((q) => this.searchFor(q));
    this.git = new GitPanel(this, () => this.saveAll());
    this.syncPanel = new SyncPanel(this, () => this.saveAll());
    this.left = new Sidebar(
      "left",
      [filesPanel, this.search, this.bookmarksPanel(), tagsPanel, new UnresolvedPanel(this), this.git, this.syncPanel],
      { files: "files", search: "search", bookmarks: "bookmark", tags: "tag", unresolved: "unlinked", git: "git", sync: "sync" },
      4,
      { actions: [newNote], tools: fileTools, keys: (id) => this.keyTip(({ files: "view:files", search: "app:search", bookmarks: "view:bookmarks", tags: "view:tags" } as Record<string, string>)[id] ?? "") },
    );
    this.calendarPanel = new CalendarPanel({
      openPeriodic: (p, d, newTab) => this.openPeriodic(p, d, newTab),
      vaultSettings: () => this.vaultSet,
      currentPath: () => this.activeTab?.view.path ?? null,
    });
    // The panel of a previous layout (language change) stops its worker.
    this.localGraph?.destroy();
    this.localGraph = new LocalGraphPanel(this.graphHost());
    this.right = new Sidebar(
      "right",
      [new LinksPanel(this), new OutlinePanel(this), new PropertiesPanel(this), new HistoryPanel(this), this.calendarPanel, this.localGraph],
      { links: "links", outline: "outline", properties: "properties", history: "history", calendar: "calendar", localgraph: "graph" },
      4,
      { keys: (id) => this.keyTip(({ links: "note:backlinks", outline: "note:outline", properties: "note:properties", history: "note:history" } as Record<string, string>)[id] ?? "") },
    );
    this.tabBar = h("div", { class: "tabbar", role: "tablist", "aria-label": t("tabs.label") });
    // The view's own controls (Live preview / Source / Reading, and its menu) sit at the
    // right of the tab row, and the two side bars' switches at its ends.
    this.header = h("div", { class: "view-actions" });
    const toggle = (side: Sidebar, name: IconName, cmd: string) => {
      const c = commands.get(cmd)!;
      const keys = commands.keysOf(c)[0];
      const b = iconButton(name, c.name(), () => void commands.run(cmd), keys ? commands.keyLabel(keys) : undefined);
      b.classList.add("sidebar-toggle");
      const sync = () => b.setAttribute("aria-pressed", String(!side.hidden));
      side.onToggle = sync;
      sync();
      return b;
    };
    this.views = h("div", { class: "views" });
    this.status = h("footer", { class: "statusbar", role: "status", "aria-live": "off" });
    // The window has no title bar: its buttons open the top row, and the row's
    // empty parts move the window (a double click maximizes it).
    const frame = this.windowControls();
    const leftToggle = toggle(this.left, "sidebarLeft", "view:left");
    const strip = h("div", { class: "tabstrip", "data-tauri-drag-region": "deep" }, leftToggle, this.tabBar, this.header, toggle(this.right, "sidebarRight", "view:right"));
    this.left.onShow = () => this.explorer.placeMark();
    const leftSync = this.left.onToggle;
    this.left.onToggle = () => {
      leftSync();
      if (!this.left.hidden) this.explorer.placeMark();
    };
    if (frame) {
      // The buttons stay at the window's top left: in the left bar's row while it shows, else in the tab row.
      const place = () => (this.left.hidden ? strip.prepend(frame) : this.left.head.prepend(frame));
      const sync = this.left.onToggle;
      this.left.onToggle = () => {
        sync();
        place();
      };
      place();
    }
    // The right bar starts folded; afterwards each bar keeps the state the user chose.
    const shown = was ?? lastPanels();
    this.left.hidden = !shown.left;
    this.right.hidden = !shown.right;
    this.mainPane = h("div", { class: "pane-main" }, strip, this.views);
    this.panes = h("div", { class: "panes" }, this.mainPane);
    this.side = null;
    const center = h("main", { class: "center" }, this.panes);
    const layout = h("div", { class: "layout opening" }, this.left.el, this.left.handle, center, this.right.handle, this.right.el);
    this.root.append(layout, this.status);
    this.keepPageRoom(center);
    // The page settles in once as the vault opens; the class goes so that it never plays again.
    setTimeout(() => layout.classList.remove("opening"), 600);
  }

  /**
   * A small window, or text made large in the system's settings, can leave
   * too little room between the two side bars for the page: the bar opened
   * last stays and the other folds away, until there is room again.
   */
  private keepPageRoom(center: HTMLElement): void {
    const MIN_PAGE = 360;
    const fit = (keep: Sidebar | null) => {
      if (this.left.hidden || this.right.hidden || center.clientWidth >= MIN_PAGE) return;
      const other = keep === this.left ? this.right : this.left;
      other.hidden = true;
    };
    // The bar shown last is the one the person just asked for: it stays.
    let last: Sidebar = this.left;
    for (const bar of [this.left, this.right]) {
      const before = bar.onToggle;
      bar.onToggle = () => {
        before();
        if (!bar.hidden) {
          last = bar;
          requestAnimationFrame(() => fit(bar));
        }
      };
    }
    this.pageRoom?.disconnect();
    this.pageRoom = new ResizeObserver(() => fit(last));
    this.pageRoom.observe(center);
  }

  private keyTip(cmd: string): string | undefined {
    const c = commands.get(cmd);
    const keys = c ? commands.keysOf(c)[0] : undefined;
    return keys ? commands.keyLabel(keys) : undefined;
  }

  /** Close, minimize and maximize, as three small neutral dots, when the platform has a window. */
  private windowControls(): HTMLElement | null {
    const f = this.platform.frame;
    if (!f) return null;
    const b = (kind: "close" | "minimize" | "maximize", run: () => void) => {
      const btn = h("button", { type: "button", class: `wc wc-${kind}`, "aria-label": t(`window.${kind}`), "data-tip": t(`window.${kind}`), tabindex: "-1" }, icon(`wc${kind[0]!.toUpperCase()}${kind.slice(1)}` as IconName));
      btn.addEventListener("click", run);
      return btn;
    };
    return h(
      "div",
      { class: "window-controls", role: "group", "aria-label": t("window.controls") },
      b("close", () => f.close()),
      b("minimize", () => f.minimize()),
      b("maximize", () => f.toggleMaximize()),
    );
  }

  private renderEmpty(): void {
    clear(this.header);
    clear(this.views);
    const newNote = commands.get("note:new")!;
    const bar = commands.get("app:palette")!;
    const create = h("button", { type: "button", class: "empty-new" }, newNote.name());
    create.addEventListener("click", () => void newNote.run());
    const keys = commands.keysOf(bar)[0];
    const find = h("button", { type: "button", class: "empty-find" }, keys ? h("kbd", {}, commands.keyLabel(keys)) : null, t("empty.find"));
    find.addEventListener("click", () => void bar.run());
    this.views.append(h("div", { class: "empty-view" }, h("div", { class: "empty-inner" }, mosaic(), create, find)));
    this.updateStatus("");
    this.setTitle();
  }

  private setTitle(): void {
    // The window is just "Tessella": the note's name is already on its tab.
    this.platform.setTitle("Tessella");
  }

  private countTimer: ReturnType<typeof setTimeout> | null = null;

  private updateStatus(state: string): void {
    this.lastSaveState = state;
    const v = this.current();
    clear(this.status);
    if (v) {
      const { words, chars } = countText(v.text());
      this.status.append(h("span", {}, t("status.words", { n: words })), h("span", {}, t("status.chars", { n: chars })));
    }
    // Words and characters only; a failed save and a failed sync show here too, and
    // what an extension puts in the bar.
    if (state === t("status.failed")) this.status.append(h("span", { class: "save-state error" }, state));
    for (const item of this.plugins?.statusItems() ?? []) this.status.append(h("span", { class: "plugin-status", title: item.plugin }, item.text));
    if (this.syncState?.configured && this.info && this.syncState.last && !this.syncState.last.ok && !this.syncState.running) {
      const b = h("button", { type: "button", class: "sync-indicator error" }, statusLine(this.syncState));
      b.addEventListener("click", () => this.left.show("sync"));
      this.status.append(b);
    }
  }

  private renderTabs(): void {
    clear(this.tabBar);
    // Two tabs with the same name: each shows its folder after the name.
    const names = new Map<string, number>();
    for (const tab of this.tabs) names.set(viewTitle(tab.view), (names.get(viewTitle(tab.view)) ?? 0) + 1);
    for (const tab of this.tabs) {
      const selected = tab === this.activeTab;
      // A pointer target only: a control inside a tab is a nested control for
      // screen readers. From the keyboard, Delete (or Ctrl+W) closes the tab.
      const close = h("span", { class: "tab-close", "aria-hidden": "true", "data-tip": t("tabs.close", { name: viewTitle(tab.view) }) }, icon("close"));
      close.addEventListener("click", (e) => {
        e.stopPropagation();
        void this.closeTab(tab);
      });
      const btn = h("div", { role: "tab", class: "tab", "aria-selected": String(selected), "aria-keyshortcuts": "Delete", tabindex: selected ? "0" : "-1", title: tab.view instanceof GraphView ? viewTitle(tab.view) : tab.view.path }, h("span", { class: "tab-title" }, viewTitle(tab.view)), tab.view instanceof GraphView ? null : typeBadge(tab.view.path), !(tab.view instanceof GraphView) && (names.get(viewTitle(tab.view)) ?? 0) > 1 ? h("span", { class: "tab-folder" }, dirname(tab.view.path) || t("tabs.root")) : null, close);
      btn.addEventListener("click", () => this.activate(tab));
      btn.addEventListener("auxclick", (e) => {
        if (e.button === 1) void this.closeTab(tab);
      });
      btn.addEventListener("keydown", (e) => {
        const i = this.tabs.indexOf(tab);
        if (e.key === "ArrowRight") this.activate(this.tabs[(i + 1) % this.tabs.length]!, true);
        else if (e.key === "ArrowLeft") this.activate(this.tabs[(i - 1 + this.tabs.length) % this.tabs.length]!, true);
        else if (e.key === "Delete") void this.closeTab(tab);
        else if (e.key === "Enter") tab.view.focus();
        else return;
        e.preventDefault();
      });
      tab.button = btn;
      this.tabBar.append(btn);
    }
  }

  /** The view's controls at the right of the tab row: the view mode, then the note's menu. */
  private renderHeader(): void {
    clear(this.header);
    const v = this.activeTab?.view;
    if (!v || v instanceof GraphView) return;
    if (v instanceof NoteView) {
      const modes: [ViewMode, string][] = [
        ["live", t("mode.live")],
        ["source", t("mode.source")],
        ["reading", t("mode.reading")],
      ];
      const group = h("div", { class: "segmented", role: "radiogroup", "aria-label": t("mode.label") });
      const buttons: HTMLButtonElement[] = [];
      for (const [m, label] of modes) {
        const on = v.mode === m;
        const b = h("button", { type: "button", role: "radio", "aria-checked": String(on), tabindex: on ? "0" : "-1" }, label);
        b.addEventListener("click", () => this.setMode(m));
        buttons.push(b);
        group.append(b);
      }
      // A radio group: one tab stop, arrows move the choice.
      group.addEventListener("keydown", (e) => {
        const i = buttons.indexOf(document.activeElement as HTMLButtonElement);
        const step = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
        if (!step || i < 0) return;
        e.preventDefault();
        const next = (i + step + modes.length) % modes.length;
        this.setMode(modes[next]![0]);
        this.header.querySelectorAll<HTMLButtonElement>(".segmented [role=radio]")[next]?.focus();
      });
      this.header.append(group);
      this.glideMark(group, buttons, v.path);
      // In a narrow pane the three words do not fit beside the tabs: one button with
      // the mode's icon takes their place and lists the three (see .segmented in CSS).
      const iconOf: Record<ViewMode, IconName> = { live: "pencil", source: "source", reading: "reading" };
      const current = modes.find(([m]) => m === v.mode)!;
      const compact = iconButton(iconOf[v.mode], t("mode.current", { mode: current[1] }), () => {
        const r = compact.getBoundingClientRect();
        openMenu(
          modes.map(([m, label]) => ({ id: `mode-${m}`, label, icon: iconOf[m], checked: m === v.mode, run: () => this.setMode(m) })),
          r.right - 200,
          r.bottom + 4,
          t("mode.label"),
        );
      });
      compact.classList.add("mode-compact");
      compact.setAttribute("aria-haspopup", "menu");
      this.header.append(compact);
    }
    const more = iconButton("more", t("header.more"), () => {
      const r = more.getBoundingClientRect();
      this.fileMenu(v.path, false, r.right - 200, r.bottom + 4);
    });
    more.setAttribute("aria-haspopup", "menu");
    this.header.append(more);
  }

  /** Where the view-mode mark last stood, so a new choice glides from there. */
  private segAt: { path: string; x: number; w: number } | null = null;

  /** Draws the view-mode selection as one mark that glides from the old segment to the new one. */
  private glideMark(group: HTMLElement, buttons: HTMLButtonElement[], path: string): void {
    const mark = h("span", { class: "segmented-mark", "aria-hidden": "true" });
    group.prepend(mark);
    const at = (x: number, w: number) => {
      mark.style.width = `${w}px`;
      mark.style.transform = `translateX(${x}px)`;
    };
    const place = (): boolean => {
      const b = buttons.find((x) => x.getAttribute("aria-checked") === "true");
      if (!b || !b.offsetWidth) return false;
      at(b.offsetLeft, b.offsetWidth);
      this.segAt = { path, x: b.offsetLeft, w: b.offsetWidth };
      group.classList.add("marked");
      return true;
    };
    const from = this.segAt?.path === path ? this.segAt : null;
    if (from) {
      at(from.x, from.w);
      void mark.offsetWidth;
      mark.classList.add("gliding");
    }
    if (!place()) requestAnimationFrame(() => void place());
    // The font settles widths once it has loaded.
    if (document.fonts && document.fonts.status !== "loaded")
      void document.fonts.ready.then(() => {
        if (group.isConnected) {
          mark.classList.remove("gliding");
          place();
        }
      });
  }

  // ---------- Tabs and navigation ----------

  async open(path: string, at: { line?: number; sub?: string; newTab?: boolean; focus?: boolean; fromHistory?: boolean } = {}): Promise<void> {
    if (!this.info) return;
    const existing = this.tabs.find((x) => x.view.path === path);
    if (existing) {
      this.activate(existing, false, at.focus !== false);
      this.jump(existing.view, at);
      return;
    }
    const view = await this.makeView(path);
    if (!view) return;
    const reuse = !at.newTab && this.activeTab;
    let tab: Tab;
    if (reuse && this.activeTab) {
      tab = this.activeTab;
      const old = tab.view;
      if (old instanceof NoteView || old instanceof CanvasView) await old.save();
      if (!at.fromHistory) {
        tab.back.push(old.path);
        tab.forward = [];
      }
      old.destroy();
      tab.view = view;
    } else {
      tab = { id: this.nextId++, view, button: h("div"), back: [], forward: [] };
      const i = this.activeTab ? this.tabs.indexOf(this.activeTab) + 1 : this.tabs.length;
      this.tabs.splice(i, 0, tab);
    }
    this.views.append(view.el);
    this.activate(tab, false, at.focus !== false);
    this.jump(view, at);
    if (view instanceof NoteView) this.plugins.emit("note-open", { path });
  }

  /** The view that shows `path`, or null (with a notice) when it cannot be shown. */
  private async makeView(path: string): Promise<View | null> {
    const file = this.listing.files.find((f) => f.path === path);
    if (path === GRAPH_PATH) return new GraphView(this.graphHost());
    if (!file && !path.endsWith(".md")) {
      notice(t("link.missing", { target: path }), "error");
      return null;
    }
    if (file?.kind === "base") return new ViewFile(path, (await api.read(path)).text, this.viewFileHost());
    if (file?.kind === "canvas") return new CanvasView(path, (await api.read(path)).text, this.canvasHost());
    if (file?.kind === "pdf") {
      // pdf.js is loaded the first time a PDF opens, not at start-up.
      const { PdfView } = await import("./pdf/view");
      const url = await api.fileUrl(path);
      return new FileView(path, file, url, new PdfView(path, url, this.pdfHost()));
    }
    if (file && file.kind !== "note") return new FileView(path, file, await api.fileUrl(path));
    if (!file) {
      await api.createNote(path, "");
      await this.reloadListing();
    }
    const data = await api.read(path);
    return new NoteView(path, data.text, data.utf8, this.lastMode, this, data.hash);
  }

  // ---------- Second pane ----------

  private sideDir(): "right" | "below" {
    return localStorage.getItem("tessella.paneDir") === "below" ? "below" : "right";
  }

  private sideShare(): number {
    const v = Number(localStorage.getItem("tessella.paneShare"));
    return v >= 15 && v <= 85 ? v : 50;
  }

  /**
   * Shows `path` in a second pane. A note that is open for editing in a tab
   * is shown there as its reading view, kept up to date while it is typed.
   */
  async openSide(path: string): Promise<void> {
    if (!this.info) return;
    await this.closeSide();
    const editing = this.tabs.find((x) => x.view instanceof NoteView && x.view.path === path)?.view as NoteView | undefined;
    const view: View | MirrorView | null = editing
      ? new MirrorView(path, editing.text(), (p, text) => api.render(p, text, this.settings.remoteMedia), (el) => enhanceReading(el))
      : await this.makeView(path);
    if (!view) return;
    const below = this.sideDir() === "below";
    const title = h("span", { class: "pane-title" }, view instanceof GraphView ? t("graph.title") : shownName(path), view instanceof GraphView ? null : typeBadge(path));
    const close = h("button", { type: "button", class: "icon", "aria-label": t("pane.close"), title: t("pane.close") }, icon("close"));
    close.addEventListener("click", () => void this.closeSide());
    const swap = h("button", { type: "button", class: "icon", "aria-label": t("pane.toMain"), title: t("pane.toMain") }, icon("toMain"));
    swap.addEventListener("click", async () => {
      const p = view.path;
      await this.closeSide();
      await this.open(p, { newTab: true });
    });
    const el = h("section", { class: "pane-side", "aria-label": t("pane.label", { name: basename(path) }) }, h("div", { class: "pane-head" }, title, swap, close), h("div", { class: "pane-body" }, view.el));
    const share = this.sideShare();
    const apply = (v: number) => {
      this.mainPane.style.flex = `0 0 ${v}%`;
      try {
        localStorage.setItem("tessella.paneShare", String(Math.round(v)));
      } catch {
        /* a convenience only */
      }
    };
    this.panes.classList.toggle("below", below);
    this.panes.append(divider(!below, share, apply), el);
    apply(share);
    this.side = { view, el };
    view.focus();
  }

  async closeSide(): Promise<void> {
    const side = this.side;
    if (!side) return;
    this.side = null;
    if (side.view instanceof NoteView || side.view instanceof CanvasView) await side.view.save();
    side.view.destroy();
    side.el.remove();
    this.panes.querySelector(".pane-divider")?.remove();
    this.mainPane.style.flex = "";
  }

  /** Moves the focus between the tabs and the second pane. */
  private focusOtherPane(): void {
    if (!this.side) return;
    if (this.side.el.contains(document.activeElement)) this.activeTab?.view.focus();
    else this.side.view.focus();
  }

  private jump(view: View, at: { line?: number; sub?: string }): void {
    if (!(view instanceof NoteView)) return;
    if (at.line !== undefined) view.scrollToLine(at.line);
    else if (at.sub) view.scrollToSub(at.sub);
  }

  activate(tab: Tab, focusTab = false, focusView = true): void {
    this.activeTab = tab;
    // The empty state goes as soon as a tab shows, or it stays behind the page.
    this.views.querySelector(":scope > .empty-view")?.remove();
    if (tab.view instanceof GraphView) {
      if (tab.view.stale) tab.view.refresh(0);
      // The graph marks the note that was open last.
      tab.view.canvas.setCenter(this.lastNotePath);
    } else this.lastNotePath = tab.view.path;
    for (const x of this.tabs) x.view.el.hidden = x !== tab;
    if (!tab.view.el.isConnected) this.views.append(tab.view.el);
    this.renderTabs();
    this.renderHeader();
    this.explorer.setActive(tab.view.path);
    this.updateStatus("");
    this.setTitle();
    this.right.refresh();
    this.saveWorkspace();
    if (focusTab) tab.button.focus();
    else if (focusView) tab.view.focus();
  }

  async closeTab(tab: Tab): Promise<void> {
    if (tab.view instanceof NoteView || tab.view instanceof CanvasView) await tab.view.save();
    if (tab.view instanceof NoteView && tab.view.dirty) {
      // Still not saved (disk full, read-only…): closing loses nothing, the
      // text is kept and written back when the vault opens again, but say so.
      const name = basename(tab.view.path);
      if (!(await confirm(t("close.unsaved.title", { name }), t("close.unsaved.body", { name }), t("close.unsaved.ok")))) return;
    }
    const i = this.tabs.indexOf(tab);
    this.tabs.splice(i, 1);
    tab.view.destroy();
    if (this.activeTab === tab) {
      this.activeTab = null;
      const next = this.tabs[Math.min(i, this.tabs.length - 1)];
      if (next) this.activate(next);
      else {
        this.renderTabs();
        this.renderEmpty();
        this.explorer.setActive(null);
        this.right.refresh();
      }
    } else this.renderTabs();
    this.saveWorkspace();
  }

  private async navigate(dir: "back" | "forward"): Promise<void> {
    const tab = this.activeTab;
    if (!tab) return;
    const from = dir === "back" ? tab.back : tab.forward;
    const to = dir === "back" ? tab.forward : tab.back;
    const path = from.pop();
    if (!path) return;
    to.push(tab.view.path);
    await this.open(path, { fromHistory: true });
  }

  setMode(mode: ViewMode): void {
    const v = this.current();
    if (!v) return;
    if (mode !== "reading") this.lastMode = mode;
    v.setMode(mode);
    this.renderHeader();
    v.focus();
  }

  async followLink(target: string, sub: string | null, newTab: boolean): Promise<void> {
    const from = this.current()?.path ?? "";
    if (!target && sub) {
      this.current()?.scrollToSub(sub);
      return;
    }
    const resolved = await api.resolve(target, from);
    if (resolved) {
      await this.open(resolved, { sub: sub ?? undefined, newTab });
      return;
    }
    // Unresolved link: create the note, like following a link to a page that doesn't exist yet.
    const clean = target.replace(/[\\:*?"<>|]/g, "").trim();
    if (!clean) return;
    const path = /\.[a-z0-9]{1,5}$/i.test(clean) && !clean.endsWith(".md") ? clean : clean.endsWith(".md") ? clean : `${clean}.md`;
    if (!path.endsWith(".md")) {
      notice(t("link.missing", { target }), "error");
      return;
    }
    await this.open(path, { newTab });
    announce(t("note.created", { name: basename(path) }));
  }

  /** What the PDF viewer needs: the companion note of highlights (P07). */
  private pdfHost(): PdfHost {
    return {
      readNote: async (p) => {
        try {
          return (await api.read(p)).text;
        } catch {
          return null;
        }
      },
      writeNote: async (p, text, base) => {
        if (base === null) {
          await api.createNote(p, text);
          await this.reloadListing();
        } else await api.save(p, text, base);
        await this.onExternalChange([p]);
      },
      open: (p) => this.open(p, { newTab: true }),
      ask: (label) => prompt(label, "", t("pdf.highlight")),
      notice: (text, error) => (error ? notice(text, "error") : announce(text)),
    };
  }

  private graphHostObj: GraphHost | null = null;
  /** The file shown before the graph tab was brought forward: the graph marks it. */
  private lastNotePath: string | null = null;

  /** What the graph tab and the local graph need from the application. */
  graphHost(): GraphHost {
    this.graphHostObj ??= {
      graphPrefs: () => ({ ...DEFAULT_GRAPH, ...(this.vaultSet?.graph ?? {}) }),
      saveGraphPrefs: (p: GraphPrefs) => this.saveGraphPrefs(p),
      currentPath: () => this.current()?.path ?? this.lastNotePath,
      activate: (id, kind, newTab) => {
        if (kind === KIND_TAG) this.searchFor(`tag:${id}`);
        else if (kind === KIND_UNRESOLVED) void this.followLink(id, null, newTab);
        else void this.open(id, { newTab: newTab || this.activeTab?.view instanceof GraphView });
      },
    };
    return this.graphHostObj;
  }

  private graphSaveTimer: ReturnType<typeof setTimeout> | null = null;

  /** Keeps the graph settings now, writes them to disk soon (sliders send many changes). */
  private saveGraphPrefs(p: GraphPrefs): void {
    if (!this.vaultSet) return;
    this.vaultSet = { ...this.vaultSet, graph: p };
    if (this.graphSaveTimer) clearTimeout(this.graphSaveTimer);
    this.graphSaveTimer = setTimeout(() => {
      this.graphSaveTimer = null;
      if (this.vaultSet) void this.persistVault(this.vaultSet).catch((e: unknown) => notice(String(e), "error"));
    }, 500);
  }

  /** Opens the graph of the vault in a tab of its own (or goes to it). */
  async openGraph(): Promise<void> {
    await this.open(GRAPH_PATH, { newTab: true });
  }

  /** The dialog that exports the published notes as a static site. */
  openPublish(): void {
    openPublishDialog({ pickFolder: (title) => this.platform.pickFolder(title), vaultSettings: () => this.vaultSet, saveVaultSettings: (v) => this.applyVaultSettings(v), noteNames: () => this.listing.files.filter((f) => f.kind === "note").map((f) => f.path.replace(/\.md$/, "")) });
  }

  searchFor(q: string): void {
    this.left.hidden = false;
    this.left.show("search");
    this.search.setQuery(q);
    this.search.input.focus();
    // Typing at once replaces the query shown; arrows keep it.
    this.search.input.select();
  }

  // ---------- File operations ----------

  private fileMenu(path: string, folder: boolean, x: number, y: number): void {
    const items: Parameters<typeof openMenu>[0] = [];
    if (folder) {
      items.push({ label: t("cmd.note-new"), run: () => void this.newNote(path) }, { label: t("cmd.canvas-new"), run: () => void this.newCanvas(path) }, { label: t("cmd.folder-new"), run: () => void this.newFolder(path) }, "-");
    } else {
      items.push({ label: t("menu.openNewTab"), run: () => void this.open(path, { newTab: true }) }, { label: t("menu.openSide"), run: () => void this.openSide(path) });
      if (this.platform.openWindow) items.push({ label: t("menu.openWindow"), run: () => void this.saveAll().then(() => this.platform.openWindow!(path)) });
      items.push("-");
    }
    const mark = bookmark(folder ? "folder" : "note", path);
    const marked = this.bookmarks().some((b) => b.kind === mark.kind && b.path === path);
    items.push({ label: t(marked ? "bookmarks.removeThis" : "bookmarks.addThis"), run: () => this.toggleBookmark(mark) }, "-", { label: t("menu.rename"), run: () => void this.renamePrompt(path) }, { label: t("menu.move"), run: () => void this.movePrompt(path) }, "-", { label: t("menu.delete"), danger: true, run: () => void this.deletePath(path, folder) });
    openMenu(items, x, y);
  }

  // ---------- Periodic notes and templates ----------

  /** Opens the note of the period holding `date`, creating it from its template (asking its questions) if needed. */
  async openPeriodic(period: Period, date: string, newTab = false): Promise<void> {
    await this.vaultSaved;
    if (!this.info || !this.vaultSet) return;
    if (!this.vaultSet.periodic[period].enabled) {
      notice(t("periodic.disabled", { period: t(`periodic.${period}`) }), "error");
      return;
    }
    const c = clock();
    try {
      const info = await api.periodicInfo(period, date, c);
      let answers: Record<string, string> = {};
      if (!info.exists) {
        const a = await askPrompts(t("template.questions"), info.prompts);
        if (a === null) return;
        answers = a;
      }
      const created = await api.periodicOpen(period, date, answers, c);
      if (!info.exists) {
        await this.reloadListing();
        if (created.missingTemplate) notice(t("template.missing", { path: created.missingTemplate }), "error", 8000);
      }
      await this.open(created.path, { newTab });
      if (created.cursor !== null) this.current()?.setCursor(created.cursor);
      void this.calendarPanel.refresh();
    } catch (e) {
      notice(t("periodic.failed", { error: String(e) }), "error", 8000);
    }
  }

  /** Opens the existing daily (or weekly…) note before or after the current one. */
  private async adjacentPeriodic(dir: number): Promise<void> {
    if (!this.info) return;
    await this.vaultSaved;
    const path = this.activeTab?.view.path ?? "";
    const target = await api.periodicAdjacent(path, isoDate(new Date()), dir, clock());
    if (target) await this.open(target);
    else notice(t(dir < 0 ? "periodic.noEarlier" : "periodic.noLater"));
  }

  /** Shifts the date of the current periodic note (or today) by `n` periods and opens that note. */
  private async shiftPeriodic(n: number): Promise<void> {
    await this.vaultSaved;
    const path = this.activeTab?.view.path;
    const kind = path ? await api.periodicClassify(path, clock()) : null;
    const [period, date] = kind ?? (["day", isoDate(new Date())] as [Period, string]);
    const d = new Date(`${date}T12:00:00`);
    if (period === "day") d.setDate(d.getDate() + n);
    else if (period === "week") d.setDate(d.getDate() + 7 * n);
    else d.setMonth(d.getMonth() + n * (period === "month" ? 1 : period === "quarter" ? 3 : 12));
    await this.openPeriodic(period, isoDate(d));
  }

  private async pickTemplate(): Promise<string | null> {
    await this.vaultSaved;
    const list = await api.templatesList();
    if (list.length === 0) {
      notice(t("template.none", { folder: this.vaultSet?.templates.folder || "—" }), "error", 8000);
      return null;
    }
    return new Promise((resolve) => {
      let chosen: string | null = null;
      void pick<string>({
        label: t("template.pick"),
        placeholder: t("template.pick"),
        items: (q) => (q ? rank(q, list, (x) => x).map((r) => r.item) : list),
        render: (x) => document.createTextNode(basename(x).replace(/\.md$/, "")),
        hint: (x) => dirname(x),
        choose: (item) => {
          chosen = item;
        },
      }).then(() => resolve(chosen));
    });
  }

  /** Inserts a template at the cursor of the current note. */
  async insertTemplate(): Promise<void> {
    const view = this.current();
    if (!view) return;
    const tpl = await this.pickTemplate();
    if (!tpl) return;
    try {
      const answers = await askPrompts(t("template.questions"), await api.templatePrompts(tpl));
      if (answers === null) return;
      const [text, cursor] = await api.templateInsert(tpl, view.path, view.text(), view.cursor(), answers, clock());
      view.applyText(text, cursor);
    } catch (e) {
      notice(t("template.failed", { error: String(e) }), "error", 8000);
    }
  }

  /** Creates a note from a template, asking its name and the template's questions. */
  async newFromTemplate(): Promise<void> {
    if (!this.info) return;
    const tpl = await this.pickTemplate();
    if (!tpl) return;
    const name = await prompt(t("template.newName"), t("note.untitled"), t("common.ok"));
    if (!name?.trim()) return;
    try {
      const answers = await askPrompts(t("template.questions"), await api.templatePrompts(tpl));
      if (answers === null) return;
      const dir = dirname(this.activeTab?.view.path ?? "");
      const path = await api.uniquePath(dir, name.trim().replace(/[\\/:]/g, "-"), "md");
      const created = await api.createFromTemplate(tpl, path, answers, clock());
      await this.reloadListing();
      await this.open(created.path, { newTab: true });
      if (created.cursor !== null) this.current()?.setCursor(created.cursor);
    } catch (e) {
      notice(t("template.failed", { error: String(e) }), "error", 8000);
    }
  }

  /** Applies the CSS snippets turned on for the open vault, and says once if one could not be read. */
  private async applySnippets(): Promise<SnippetState[]> {
    const states = await this.snippets.apply(this.vaultSet?.snippets ?? []);
    const bad = states.filter((s) => s.error).map((s) => s.name);
    if (bad.length) notice(t("snippets.failed", { names: bad.join(", ") }), "error", 8000);
    return states;
  }

  private async setSnippets(names: string[]): Promise<SnippetState[]> {
    if (!this.vaultSet) return [];
    await this.applyVaultSettings({ ...this.vaultSet, snippets: names });
    return this.snippets.apply(names);
  }

  private async applyVaultSettings(v: VaultSettings): Promise<void> {
    await this.persistVault(v);
    void this.calendarPanel.refresh();
  }

  /**
   * Saves the vault settings in order. The window uses `v` at once; a command that reads
   * them on the Rust side (daily notes, templates) waits for `vaultSaved` first.
   */
  private persistVault(next: VaultSettings): Promise<void> {
    // A copy: the settings dialog keeps changing the object it passes.
    const v = structuredClone(next);
    this.vaultSet = v;
    const n = ++this.vaultSaves;
    const done = this.vaultSaved.then(async () => {
      const stored = await api.vaultSettingsSet(v);
      if (n === this.vaultSaves) this.vaultSet = stored;
    });
    this.vaultSaved = done.catch(() => undefined);
    return done;
  }
  private vaultSaved: Promise<void> = Promise.resolve();
  private vaultSaves = 0;
  private windowMode: theme.Mode | null = null;

  /** Applies the theme to the page, and the matching light or dark variant to the window frame. */
  private applyTheme(): void {
    const mode = theme.apply(this.settings);
    shareListGeometry();
    if (mode !== this.windowMode) {
      this.windowMode = mode;
      void api.windowTheme(mode).catch(() => undefined);
    }
  }

  private replaceHost() {
    return {
      folders: () => this.listing.folders,
      saveAll: () => this.saveAll(),
      applied: async (paths: string[]) => {
        for (const tab of this.tabs) if (tab.view instanceof NoteView && paths.includes(tab.view.path)) await tab.view.reload();
        await this.reloadListing();
        this.right.refresh();
      },
    };
  }

  /** Moves the selection to a new note and leaves a link in its place (F53). */
  async extractSelection(): Promise<void> {
    const view = this.current();
    if (!view) return;
    const ev = view.editor.view;
    const { from, to } = ev.state.selection.main;
    const text = ev.state.sliceDoc(from, to);
    if (!text.trim()) {
      notice(t("extract.empty"), "error");
      return;
    }
    const first = text
      .trim()
      .split("\n")[0]!
      .replace(/^#+\s*/, "")
      .replace(/[\\/:*?"<>|#^[\]]/g, " ").replace(/\s+/g, " ").trim().slice(0, 60);
    const name = (await prompt(t("extract.title"), first || t("note.untitled")))?.trim();
    if (!name) return;
    try {
      const path = await api.uniquePath(dirname(view.path), name, "md");
      await api.createNote(path, text.endsWith("\n") ? text : `${text}\n`);
      await this.reloadListing();
      const link = `[[${this.linkText(path)}]]`;
      // The selection may have moved while the name was typed: replace it only if unchanged.
      if (ev.state.sliceDoc(from, to) === text) ev.dispatch({ changes: { from, to, insert: link }, selection: { anchor: from + link.length } });
      else ev.dispatch(ev.state.replaceSelection(link));
      await view.save();
      notice(t("extract.done", { name: basename(path) }), "info", 3000);
    } catch (e) {
      notice(String(e), "error");
    }
  }

  /** Merges the current note into another one (F53). */
  async mergeNote(): Promise<void> {
    const view = this.current();
    if (!view) return;
    const from = view.path;
    let into: string | null = null;
    await pick({
      label: t("merge.title", { name: basename(from) }),
      placeholder: t("switcher.placeholder"),
      items: async (q): Promise<SwitchItem[]> => (q.trim() ? await api.switcher(q, 50) : this.recentItems()).filter((x) => x.path !== from && x.path.endsWith(".md")),
      render: (item) => h("span", {}, highlighted(item.label.replace(/\.md$/, ""), item.positions)),
      choose: (item) => {
        into = item?.path ?? null;
      },
    });
    const target = into as string | null;
    if (!target) return;
    const ok = await confirm(t("merge.title", { name: basename(from) }), h("p", {}, t("merge.confirm", { from: basename(from), into: basename(target) })), t("merge.go"));
    if (!ok) return;
    if (await this.runPlan(() => api.planMerge(from, target))) {
      const tab = this.tabs.find((x) => x.view.path === from);
      if (tab) {
        tab.view.destroy();
        this.tabs.splice(this.tabs.indexOf(tab), 1);
        if (this.activeTab === tab) this.activeTab = null;
      }
      this.setBookmarks(moveInBookmarks(this.bookmarks(), from, target));
      await this.reloadListing();
      await this.open(target);
      notice(t("merge.done", { from: basename(from), into: basename(target) }), "info", 3000);
    }
  }

  /** Opens a note picked at random (F68). */
  async randomNote(): Promise<void> {
    const notes = this.listing.files.filter((f) => f.kind === "note" && f.path !== this.activeTab?.view.path);
    if (notes.length === 0) {
      notice(t("note.noOther"), "error");
      return;
    }
    const pick = notes[Math.floor(Math.random() * notes.length)]!;
    await this.open(pick.path);
  }

  /** Creates a note named after the current minute, YYYYMMDDHHmm (F69). */
  async uniqueNote(): Promise<void> {
    if (!this.info) return;
    const d = new Date();
    const p2 = (n: number) => String(n).padStart(2, "0");
    const stamp = `${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}${p2(d.getHours())}${p2(d.getMinutes())}`;
    const dir = dirname(this.activeTab?.view.path ?? "");
    const path = await api.uniquePath(dir, stamp, "md");
    await api.createNote(path, "");
    await this.reloadListing();
    await this.open(path, { newTab: true });
  }

  private canvasHost(): CanvasHost {
    return {
      save: async (p, text, base) => {
        const out = await api.save(p, text, base);
        if (out.status === "conflict-copy") notice(t("view.changedOnDisk", { copy: out.copy }), "error", 8000);
      },
      render: (p, text) => api.render(p, text, this.settings.remoteMedia),
      enhance: (el) => enhanceReading(el),
      read: async (p) => (await api.read(p)).text,
      fileUrl: (p) => api.fileUrl(p),
      kindOf: (p) => this.listing.files.find((f) => f.path === p)?.kind ?? null,
      open: (p, sub, newTab) => void this.open(p, { sub, newTab }),
      openUrl: (url) => void this.platform.openUrl(url),
      pickFile: async () => {
        let chosen: string | null = null;
        await pick({
          label: t("canvas.addFile"),
          placeholder: t("switcher.placeholder"),
          items: async (q): Promise<SwitchItem[]> => (q.trim() ? await api.switcher(q, 50) : this.recentItems()).filter((x) => !x.path.endsWith(".canvas")),
          render: (item) => h("span", {}, highlighted(item.label, item.positions)),
          choose: (item) => {
            chosen = item?.path ?? null;
          },
        });
        return chosen;
      },
      prompt: (label, value) => prompt(label, value),
      notice: (text, kind) => notice(text, kind ?? "info", kind === "error" ? 8000 : 4000),
    };
  }

  async newCanvas(folder?: string): Promise<void> {
    if (!this.info) return;
    const dir = folder ?? (this.vaultSet?.newNotesFolder || dirname(this.activeTab?.view.path ?? ""));
    const path = await api.uniquePath(dir, t("canvas.untitled"), "canvas");
    await api.createNote(path, '{\n\t"nodes":[],\n\t"edges":[]\n}\n');
    await this.reloadListing();
    await this.open(path, { newTab: true });
  }

  async newNote(folder?: string): Promise<void> {
    if (!this.info) return;
    const dir = folder ?? (this.vaultSet?.newNotesFolder || dirname(this.activeTab?.view.path ?? ""));
    const path = await api.uniquePath(dir, t("note.untitled"), "md");
    await api.createNote(path, "");
    await this.reloadListing();
    await this.open(path, { newTab: true });
    // Name it now: the name field opens with "Untitled" selected; Escape keeps it.
    await this.renamePrompt(path);
    this.current()?.focus();
  }

  async newFolder(parent: string): Promise<void> {
    const name = await prompt(t("cmd.folder-new"), t("folder.untitled"));
    if (!name?.trim()) return;
    try {
      await api.createFolder(`${parent ? `${parent}/` : ""}${name.trim()}`);
      await this.reloadListing();
    } catch (e) {
      notice(String(e), "error");
    }
  }

  private async renamePrompt(path: string): Promise<void> {
    const isNote = path.endsWith(".md");
    const name = path.slice(path.lastIndexOf("/") + 1);
    const typed = await prompt(t("menu.rename"), isNote ? name.slice(0, -3) : name);
    if (!typed?.trim()) return;
    const dir = dirname(path);
    await this.renameTo(path, `${dir ? `${dir}/` : ""}${typed.trim()}${isNote && !typed.trim().endsWith(".md") ? ".md" : ""}`);
  }

  private async movePrompt(path: string): Promise<void> {
    const folders = ["", ...this.listing.folders];
    await pick<string>({
      label: t("menu.move"),
      placeholder: t("move.placeholder"),
      items: (q) => rank(q, folders, (f) => f || "/").slice(0, 50).map((x) => x.item),
      render: (f) => document.createTextNode(f || t("move.root")),
      choose: (f) => {
        if (f !== null) void this.moveTo(path, f);
      },
    });
  }

  async moveTo(path: string, folder: string): Promise<void> {
    const name = path.slice(path.lastIndexOf("/") + 1);
    const to = `${folder ? `${folder}/` : ""}${name}`;
    if (to === path || folder === path || folder.startsWith(`${path}/`)) return;
    await this.renameTo(path, to);
  }

  async renameTo(from: string, to: string): Promise<void> {
    if (from === to) return;
    if (await this.runPlan(() => api.planRename(from, to))) this.setBookmarks(moveInBookmarks(this.bookmarks(), from, to));
  }

  /** Saves open notes, plans a refactoring, shows what cannot be updated, applies it. */
  private async runPlan(make: () => Promise<PlanView>, done?: (plan: PlanView) => string): Promise<boolean> {
    await this.saveAll();
    try {
      const plan = await make();
      if (plan.skipped.length) {
        const list = h("ul", {}, ...plan.skipped.map((s) => h("li", {}, `${s.path}:${s.line + 1} — ${s.reason}`)));
        const ok = await confirm(t("rename.title"), h("div", {}, h("p", {}, t("rename.skipped", { n: plan.skipped.length })), list), t("rename.go"));
        if (!ok) return false;
      }
      await api.applyPlan(plan.id);
      const sv = this.side?.view;
      if (sv) {
        for (const [a, b] of plan.moves) {
          if (sv.path === a) sv.moved(b);
          else if (sv.path.startsWith(`${a}/`)) sv.moved(b + sv.path.slice(a.length));
        }
        if (sv instanceof NoteView && plan.files.some((f) => f.new_path === sv.path)) await sv.reload();
      }
      for (const tab of this.tabs) {
        const p = tab.view.path;
        for (const [a, b] of plan.moves) {
          if (p === a) tab.view.moved(b);
          else if (p.startsWith(`${a}/`)) tab.view.moved(b + p.slice(a.length));
        }
        if (tab.view instanceof NoteView && plan.files.some((f) => f.new_path === tab.view.path)) await tab.view.reload();
      }
      await this.reloadListing();
      this.renderTabs();
      this.renderHeader();
      this.setTitle();
      this.explorer.setActive(this.activeTab?.view.path ?? null);
      this.right.refresh();
      if (done) notice(done(plan));
      else if (plan.links_updated > 0) notice(t("rename.done", { n: plan.links_updated, files: plan.files.length }));
      return true;
    } catch (e) {
      notice(String(e), "error", 8000);
      this.renderHeader();
      return false;
    }
  }

  /** The 0-based line of the cursor in the current note. */
  private cursorLine(view: NoteView): number {
    const st = view.editor.view.state;
    return st.doc.lineAt(st.selection.main.head).number - 1;
  }

  /** Renames the heading on `line` (the cursor's line by default) and every link to it. */
  async renameHeading(line?: number): Promise<void> {
    const view = this.current();
    if (!view) return;
    const at = line ?? this.cursorLine(view);
    const heads = await api.outline(view.text());
    const head = heads.find((x) => x.line === at);
    if (!head) {
      notice(t("heading.none"), "error");
      return;
    }
    const typed = (await prompt(t("heading.rename"), head.text))?.trim();
    if (!typed || typed === head.text) return;
    if (await this.runPlan(() => api.planRenameHeading(view.path, at, typed))) this.setBookmarks(renameHeadingInBookmarks(this.bookmarks(), view.path, head.text, typed));
  }

  /** Renames the block id (^id) on the cursor's line and every link to it. */
  async renameBlock(): Promise<void> {
    const view = this.current();
    if (!view) return;
    const text = view.editor.view.state.doc.line(this.cursorLine(view) + 1).text;
    const m = /\s\^([A-Za-z0-9-]+)\s*$/.exec(text);
    if (!m) {
      notice(t("block.none"), "error");
      return;
    }
    const old = m[1]!;
    const typed = (await prompt(t("block.rename"), old))?.trim().replace(/^\^/, "");
    if (!typed || typed === old) return;
    if (!/^[A-Za-z0-9-]+$/.test(typed)) {
      notice(t("block.invalid"), "error");
      return;
    }
    await this.runPlan(() => api.planRenameBlock(view.path, old, typed));
  }

  /** Renames a property in every note that has it. */
  async renamePropertyEverywhere(name?: string): Promise<void> {
    const props = await api.properties();
    const chosen =
      name ??
      (await new Promise<string | null>((resolve) => {
        void pick<(typeof props)[number]>({
          label: t("property.renameAll"),
          placeholder: t("property.pick"),
          items: (q) => rank(q, props, (p) => p.name).slice(0, 50).map((x) => x.item),
          render: (p) => document.createTextNode(`${p.name} (${p.count})`),
          choose: (p) => resolve(p ? p.name : null),
        });
      }));
    if (!chosen) return;
    const typed = (await prompt(t("property.renameAll"), chosen))?.trim();
    if (!typed || typed === chosen) return;
    await this.runPlan(
      () => api.planRenameProperty(chosen, typed),
      (plan) => t("property.renamed", { n: plan.files.length }),
    );
  }

  async deletePath(path: string, folder: boolean): Promise<void> {
    const ok = await confirm(t("delete.title"), t(folder ? "delete.folderBody" : "delete.body", { name: path }), t("menu.delete"), true);
    if (!ok) return;
    try {
      for (const tab of [...this.tabs]) {
        if (tab.view.path === path || tab.view.path.startsWith(`${path}/`)) {
          if (tab.view instanceof NoteView) tab.view.dirty = false;
          await this.closeTab(tab);
        }
      }
      await api.delete(path);
      await this.reloadListing();
      announce(t("delete.done", { name: basename(path) }));
    } catch (e) {
      notice(String(e), "error", 8000);
    }
  }

  async saveAll(): Promise<void> {
    const side = this.side?.view;
    await Promise.all([...this.tabs.map((x) => x.view), side].map((v) => (v instanceof NoteView || v instanceof CanvasView ? v.save() : undefined)));
  }

  // ---------- Dialogs ----------

  async switcher(): Promise<void> {
    if (!this.info) return;
    await pick({
      label: t("switcher.title"),
      placeholder: t("switcher.placeholder"),
      footer: document.createTextNode(t("modal.footer")),
      items: async (q) => (q.trim() ? api.switcher(q, 50) : this.recentItems()),
      render: (item) => fileHit(item.label, item.path, item.positions, item.is_alias),
      empty: (q) => t("switcher.create", { name: q }),
      choose: (item, q, mod) => {
        if (item) void this.open(item.path, { newTab: mod });
        else if (q.trim()) void this.followLink(q.trim(), null, mod);
      },
    });
  }

  private recentItems() {
    const open = this.tabs.map((x) => x.view.path);
    const recent = [...new Set([...open.reverse(), ...[...this.listing.files].sort((a, b) => b.mtime - a.mtime).map((f) => f.path)])].slice(0, 30);
    return recent.map((path) => ({ path, label: path, is_alias: false, positions: [], score: 0 }));
  }

  /**
   * The command bar (Ctrl+K): one field to find a note, create one or run any
   * command. Notes and commands are matched as one types, each with its keys.
   */
  async palette(): Promise<void> {
    type Item = { kind: "note"; path: string; label: string; positions: number[]; alias: boolean } | { kind: "command"; c: commands.Command } | { kind: "create"; name: string };
    const all = () => commands.all().filter((c) => c.id !== "app:palette" && c.when?.() !== false);
    const groupName = { note: t("palette.notes"), create: t("palette.notes"), command: t("palette.commands") };
    await pick<Item>({
      label: t("palette.title"),
      placeholder: this.info ? t("palette.placeholder") : t("palette.placeholderCommands"),
      footer: document.createTextNode(t(this.info ? "modal.footer" : "modal.footerChoose")),
      kind: "palette",
      items: async (q) => {
        const query = q.trim();
        const cmds: Item[] = (query ? rank(query, all(), (c) => c.name()).map((x) => x.item) : all().sort((a, b) => a.name().localeCompare(b.name()))).map((c) => ({ kind: "command", c }));
        if (!this.info) return cmds;
        const found = query ? await api.switcher(query, 6) : this.recentItems().slice(0, 5);
        const notes: Item[] = found.map((n) => ({ kind: "note", path: n.path, label: n.is_alias ? n.label : n.label.replace(/\.md$/, ""), positions: n.positions, alias: n.is_alias }));
        const exact = notes.some((n) => n.kind === "note" && basename(n.label).toLowerCase() === query.toLowerCase());
        if (query && !exact) notes.push({ kind: "create", name: query });
        // A command the words begin, with no note that begins the same way, comes first.
        const begins = (text: string) => text.toLowerCase().startsWith(query.toLowerCase());
        const first = cmds[0];
        const commandFirst = query && first?.kind === "command" && begins(first.c.name()) && !notes.some((n) => n.kind === "note" && begins(basename(n.label)));
        // With no note found, the commands come before the line that creates one.
        const none = !notes.some((n) => n.kind === "note");
        return commandFirst || (none && cmds.length) ? [...cmds.slice(0, 8), ...notes] : [...notes, ...(query ? cmds.slice(0, 8) : cmds)];
      },
      group: (item) => groupName[item.kind],
      render: (item) => {
        if (item.kind === "command") return h("span", { class: "bar-item" }, icon("command"), h("span", { class: "bar-label" }, item.c.name()));
        if (item.kind === "create") return h("span", { class: "bar-item" }, icon("plus"), h("span", { class: "bar-label" }, t("palette.create", { name: item.name })));
        return fileHit(item.label, item.path, item.positions, !!item.alias);
      },
      hint: (item) => (item.kind === "command" && commands.keysOf(item.c)[0] ? commands.keyLabel(commands.keysOf(item.c)[0]!) : null),
      empty: () => t("palette.nothing"),
      choose: (item, q, mod) => {
        if (!item) {
          if (this.info && q.trim()) void this.followLink(q.trim(), null, mod);
          return;
        }
        if (item.kind === "command") void item.c.run();
        else if (item.kind === "note") void this.open(item.path, { newTab: mod });
        else void this.followLink(item.name, null, mod);
      },
    });
  }

  private async applySettings(s: Settings): Promise<void> {
    const before = this.settings;
    this.settings = await api.settingsSet(s);
    commands.setOverrides(this.settings.keys);
    setExactMatch(this.settings.exactMatch === true);
    this.applyTheme();
    for (const tab of this.tabs) if (tab.view instanceof GraphView) tab.view.restyle();
    this.localGraph.graph?.restyle();
    if (before.gitAutoCommitMinutes !== this.settings.gitAutoCommitMinutes) this.scheduleGit();
    for (const tab of this.tabs) {
      if (tab.view instanceof NoteView) tab.view.editor.setOptions({ lineNumbers: this.settings.lineNumbers, spellcheck: this.settings.spellcheck, vim: this.settings.vim });
    }
    if (before.language !== this.settings.language) {
      setLanguage(this.settings.language);
      document.documentElement.lang = currentLanguage();
      // Close the settings first: a dialog opened while the tabs reopen must stay open.
      closeModal();
      if (this.info) {
        const paths = this.tabs.map((x) => x.view.path);
        const active = this.activeTab?.view.path;
        await this.saveAll();
        for (const tab of this.tabs) tab.view.destroy();
        this.tabs = [];
        this.activeTab = null;
        this.buildLayout();
        this.explorer.setListing(this.listing);
        for (const p of paths) await this.open(p, { newTab: true, focus: false });
        const a = this.tabs.find((x) => x.view.path === active);
        if (a) this.activate(a);
        else this.renderEmpty();
      } else this.showWelcome();
    }
  }

  private async about(): Promise<void> {
    const [version, licences] = await api.about();
    const body = h(
      "div",
      { class: "about" },
      h("p", {}, t("about.version", { version })),
      h("p", {}, t("about.licence")),
      h("p", {}, t("about.privacy")),
      h("details", {}, h("summary", {}, t("about.thirdParty")), h("pre", { class: "licences" }, licences)),
    );
    show(t("about.title"), body, true);
  }

  private shortcuts(): void {
    const rows = commands
      .all()
      .filter((c) => commands.keysOf(c).length)
      .map((c) => h("tr", {}, h("td", {}, c.name()), h("td", {}, ...commands.keysOf(c).map((k) => h("kbd", {}, commands.keyLabel(k))))));
    const editor: [string, string][] = [
      ["Ctrl+B", t("keys.bold")],
      ["Ctrl+I", t("keys.italic")],
      ["Ctrl+Shift+X", t("keys.strike")],
      ["Ctrl+Shift+H", t("keys.highlight")],
      ["Ctrl+`", t("keys.code")],
      ["Ctrl+Alt+K", t("keys.link")],
      ["Ctrl+L", t("keys.task")],
      ["Ctrl+Alt+1…6", t("keys.heading")],
      ["Ctrl+F", t("keys.find")],
      ["Ctrl+Z / Ctrl+Shift+Z", t("keys.undo")],
      ["Ctrl+clic", t("keys.ctrlClick")],
    ];
    const table = h("table", { class: "shortcuts" }, h("tbody", {}, ...rows, ...editor.map(([k, n]) => h("tr", {}, h("td", {}, n), h("td", {}, h("kbd", {}, k))))));
    const edit = h("button", { type: "button", onclick: () => this.editShortcuts() }, t("keys.customize"));
    show(t("cmd.app-shortcuts"), h("div", {}, edit, table), true);
  }

  private editShortcuts(): void {
    openShortcutEditor((keys) => this.applySettings({ ...this.settings, keys }));
  }

  // ---------- Commands ----------

  private registerCommands(): void {
    const vault = () => this.info !== null;
    const note = () => this.current() !== null;
    const tab = () => this.activeTab !== null;
    const fileTab = () => this.activeTab !== null && !(this.activeTab.view instanceof GraphView);
    commands.register(
      { id: "app:switcher", name: () => t("cmd.app-switcher"), keys: ["Mod+O"], when: vault, run: () => this.switcher() },
      { id: "app:palette", name: () => t("cmd.app-palette"), keys: ["Mod+K", "Mod+P", "Mod+Shift+P"], run: () => this.palette() },
      { id: "app:search", name: () => t("cmd.app-search"), keys: ["Mod+Shift+F"], when: vault, run: () => this.searchFor(this.search?.input.value ?? "") },
      {
        id: "app:settings",
        name: () => t("cmd.app-settings"),
        keys: ["Mod+,"],
        run: async () =>
          settingsDialog(
            this.settings,
            (s) => this.applySettings(s),
            this.info && this.vaultSet ? { settings: this.vaultSet, templates: await api.templatesList(), apply: (v) => this.applyVaultSettings(v) } : undefined,
            this.info ? { host: this.plugins, pickFolder: () => this.platform.pickFolder(t("plugins.pickFolder")) } : undefined,
            this.info && this.vaultSet ? { enabled: this.vaultSet.snippets ?? [], set: (names) => this.setSnippets(names) } : undefined,
            () => this.editShortcuts(),
          ),
      },
      { id: "app:shortcuts", name: () => t("cmd.app-shortcuts"), keys: ["F1"], run: () => this.shortcuts() },
      { id: "layout:save", name: () => t("cmd.layout-save"), when: vault, run: () => this.saveLayoutAs() },
      { id: "layout:load", name: () => t("cmd.layout-load"), when: vault, run: () => this.chooseLayout((_, l) => this.applyLayout(l)) },
      {
        id: "layout:delete",
        name: () => t("cmd.layout-delete"),
        when: vault,
        run: () =>
          this.chooseLayout(async (name) => {
            if (this.info && layouts.deleteLayout(localStorage, this.info.root, name)) announce(t("layout.deleted", { name }));
          }),
      },
      { id: "app:keys", name: () => t("cmd.app-keys"), run: () => this.editShortcuts() },
      { id: "app:about", name: () => t("cmd.app-about"), run: () => this.about() },
      { id: "vault:open", name: () => t("cmd.vault-open"), run: () => this.chooseVault() },
      {
        id: "vault:close",
        name: () => t("cmd.vault-close"),
        when: vault,
        run: async () => {
          await this.closeVault();
          this.showWelcome();
        },
      },
      {
        id: "git:commit",
        name: () => t("cmd.git-commit"),
        when: vault,
        run: async () => {
          this.left.show("git");
          await this.git.commit();
        },
      },
      {
        id: "git:sync",
        name: () => t("cmd.git-sync"),
        when: vault,
        run: async () => {
          this.left.show("git");
          await this.git.sync();
        },
      },
      {
        id: "sync:now",
        name: () => t("cmd.sync-now"),
        when: vault,
        run: async () => {
          this.left.show("sync");
          await this.syncPanel.syncNow();
        },
      },
      { id: "periodic:today", name: () => t("cmd.periodic-today"), keys: ["Alt+D"], when: vault, run: () => this.openPeriodic("day", isoDate(new Date())) },
      { id: "periodic:yesterday", name: () => t("cmd.periodic-yesterday"), when: vault, run: () => this.openPeriodic("day", isoDate(new Date(Date.now() - 86_400_000))) },
      { id: "periodic:tomorrow", name: () => t("cmd.periodic-tomorrow"), when: vault, run: () => this.openPeriodic("day", isoDate(new Date(Date.now() + 86_400_000))) },
      { id: "periodic:previous", name: () => t("cmd.periodic-previous"), keys: ["Alt+Shift+ArrowLeft"], when: vault, run: () => this.adjacentPeriodic(-1) },
      { id: "periodic:next", name: () => t("cmd.periodic-next"), keys: ["Alt+Shift+ArrowRight"], when: vault, run: () => this.adjacentPeriodic(1) },
      { id: "periodic:shift-back", name: () => t("cmd.periodic-shift-back"), when: vault, run: () => this.shiftPeriodic(-1) },
      { id: "periodic:shift-forward", name: () => t("cmd.periodic-shift-forward"), when: vault, run: () => this.shiftPeriodic(1) },
      ...(["week", "month", "quarter", "year"] as Period[]).map((p) => ({
        id: `periodic:${p}`,
        name: () => t(`cmd.periodic-${p}`),
        when: () => vault() && !!this.vaultSet?.periodic[p].enabled,
        run: () => this.openPeriodic(p, isoDate(new Date())),
      })),
      { id: "view:new", name: () => t("cmd.view-new"), when: vault, run: () => this.newView() },
      { id: "view:calendar", name: () => t("cmd.view-calendar"), when: vault, run: () => this.showRight("calendar") },
      { id: "graph:open", name: () => t("cmd.graph-open"), keys: ["Mod+G"], when: vault, run: () => this.openGraph() },
      { id: "publish:site", name: () => t("cmd.publish"), when: vault, run: () => this.openPublish() },
      { id: "graph:local", name: () => t("cmd.graph-local"), keys: ["Mod+Shift+G"], when: vault, run: () => this.showRight("localgraph") },
      { id: "template:insert", name: () => t("cmd.template-insert"), keys: ["Alt+T"], when: note, run: () => this.insertTemplate() },
      { id: "template:new-note", name: () => t("cmd.template-new-note"), keys: ["Alt+N"], when: vault, run: () => this.newFromTemplate() },
      { id: "note:new", name: () => t("cmd.note-new"), keys: ["Mod+N"], when: vault, run: () => this.newNote() },
      {
        id: "note:slides",
        name: () => t("cmd.note-slides"),
        when: note,
        run: () => {
          const view = this.current()!;
          const slides = splitSlides(view.text());
          const line = view.editor.view.state.doc.lineAt(view.editor.view.state.selection.main.head).number - 1;
          let at = 0;
          slides.forEach((s, i) => {
            if (s.line <= line) at = i;
          });
          new Presentation(slides, { render: (text) => api.render(view.path, text, this.settings.remoteMedia), enhance: (el) => enhanceReading(el) }, basename(view.path), at);
        },
      },
      {
        id: "note:record",
        name: () => t(recorder.current() ? "cmd.note-record-stop" : "cmd.note-record"),
        when: () => note() || recorder.current() !== null,
        run: () => this.toggleRecording(),
      },
      {
        id: "note:pdf",
        name: () => t("cmd.note-pdf"),
        when: note,
        run: async () => {
          const view = this.current()!;
          await view.save();
          const name = basename(view.path);
          const html = await api.render(view.path, view.text(), this.settings.remoteMedia);
          if (!this.platform.pickSaveFile) {
            await printHtml(html, name, (el) => enhanceReading(el));
            return;
          }
          const target = await this.platform.pickSaveFile(t("pdf.saveTitle"), `${name}.pdf`, "pdf");
          if (!target) return;
          try {
            await printHtml(html, name, (el) => enhanceReading(el), () => api.exportPdf(target));
            notice(t("pdf.saved", { name: target.split("/").pop() ?? target }), "info", 5000);
          } catch (e) {
            notice(t("pdf.failed", { error: String(e) }), "error", 8000);
          }
        },
      },
      {
        id: "window:new",
        name: () => t("cmd.window-new"),
        keys: ["Mod+Shift+N"],
        when: () => vault() && !!this.platform.openWindow,
        run: async () => {
          const v = this.activeTab?.view;
          await this.saveAll();
          await this.platform.openWindow!(v && !(v instanceof GraphView) ? v.path : null);
        },
      },
      { id: "pane:split", name: () => t("cmd.pane-split"), keys: ["Mod+\\"], when: () => this.activeTab !== null, run: () => this.openSide(this.activeTab!.view.path) },
      { id: "pane:close", name: () => t("cmd.pane-close"), when: () => this.side !== null, run: () => this.closeSide() },
      { id: "pane:focus", name: () => t("cmd.pane-focus"), keys: ["F6"], when: () => this.side !== null, run: () => this.focusOtherPane() },
      {
        id: "pane:flip",
        name: () => t("cmd.pane-flip"),
        when: () => this.side !== null,
        run: async () => {
          const p = this.side!.view.path;
          try {
            localStorage.setItem("tessella.paneDir", this.sideDir() === "right" ? "below" : "right");
          } catch {
            /* a convenience only */
          }
          await this.openSide(p);
        },
      },
      { id: "canvas:new", name: () => t("cmd.canvas-new"), when: vault, run: () => this.newCanvas() },
      { id: "folder:new", name: () => t("cmd.folder-new"), when: vault, run: () => this.newFolder(dirname(this.activeTab?.view.path ?? "")) },
      { id: "note:rename", name: () => t("cmd.note-rename"), keys: ["F2"], when: fileTab, run: () => this.renamePrompt(this.activeTab!.view.path) },
      { id: "heading:rename", name: () => t("cmd.heading-rename"), when: note, run: () => this.renameHeading() },
      { id: "block:rename", name: () => t("cmd.block-rename"), when: note, run: () => this.renameBlock() },
      { id: "property:rename-all", name: () => t("cmd.property-rename-all"), when: vault, run: () => this.renamePropertyEverywhere() },
      { id: "note:move", name: () => t("cmd.note-move"), when: fileTab, run: () => this.movePrompt(this.activeTab!.view.path) },
      { id: "note:delete", name: () => t("cmd.note-delete"), when: fileTab, run: () => this.deletePath(this.activeTab!.view.path, false) },
      { id: "note:toggle-reading", name: () => t("cmd.note-toggle-reading"), keys: ["Mod+E"], when: note, run: () => this.setMode(this.current()!.mode === "reading" ? this.lastMode : "reading") },
      { id: "note:toggle-source", name: () => t("cmd.note-toggle-source"), keys: ["Mod+Shift+E"], when: note, run: () => this.setMode(this.current()!.mode === "source" ? "live" : "source") },
      { id: "note:save", name: () => t("cmd.note-save"), keys: ["Mod+S"], when: note, run: () => this.current()!.save() },
      { id: "note:history", name: () => t("cmd.note-history"), when: note, run: () => this.showRight("history") },
      { id: "note:backlinks", name: () => t("cmd.note-backlinks"), when: note, run: () => this.showRight("links") },
      { id: "note:outline", name: () => t("cmd.note-outline"), when: note, run: () => this.showRight("outline") },
      { id: "note:properties", name: () => t("cmd.note-properties"), when: note, run: () => this.showRight("properties") },
      {
        id: "note:reveal",
        name: () => t("cmd.note-reveal"),
        when: tab,
        run: () => {
          this.left.hidden = false;
          this.left.show("files");
          this.explorer.setActive(this.activeTab!.view.path);
          this.explorer.focus();
        },
      },
      { id: "tab:close", name: () => t("cmd.tab-close"), keys: ["Mod+W", "Mod+F4"], when: tab, run: () => this.closeTab(this.activeTab!) },
      { id: "tab:next", name: () => t("cmd.tab-next"), keys: ["Mod+Tab", "Mod+PageDown"], when: tab, run: () => this.cycle(1) },
      { id: "tab:prev", name: () => t("cmd.tab-prev"), keys: ["Mod+Shift+Tab", "Mod+PageUp"], when: tab, run: () => this.cycle(-1) },
      { id: "nav:back", name: () => t("cmd.nav-back"), keys: ["Alt+ArrowLeft"], when: tab, run: () => this.navigate("back") },
      { id: "nav:forward", name: () => t("cmd.nav-forward"), keys: ["Alt+ArrowRight"], when: tab, run: () => this.navigate("forward") },
      { id: "view:left", name: () => t("cmd.view-left"), keys: ["F9"], when: vault, run: () => this.toggleSidebar(this.left) },
      { id: "view:right", name: () => t("cmd.view-right"), keys: ["Shift+F9"], when: vault, run: () => this.toggleSidebar(this.right) },
      {
        id: "view:files",
        name: () => t("cmd.view-files"),
        keys: ["Mod+Shift+L"],
        when: vault,
        run: () => {
          this.left.hidden = false;
          this.left.show("files");
          this.explorer.focus();
        },
      },
      { id: "view:tags", name: () => t("cmd.view-tags"), when: vault, run: () => this.showLeft("tags") },
      {
        id: "note:preview-link",
        name: () => t("cmd.note-preview-link"),
        when: tab,
        run: async () => {
          const focused = document.activeElement;
          if (focused instanceof HTMLElement && focused.matches("a.internal-link[data-href]")) {
            if (await this.hover.show(focused.dataset.href!, focused.getBoundingClientRect(), focused, true)) return;
          }
          const view = this.current();
          if (view && view.mode !== "reading") {
            const st = view.editor.view.state;
            const head = st.selection.main.head;
            const line = st.doc.lineAt(head);
            const raw = linkAt(line.text, head - line.from);
            const at = view.editor.view.coordsAtPos(head);
            if (raw && at && (await this.hover.show(raw, new DOMRect(at.left, at.top, 0, at.bottom - at.top), null, true))) return;
          }
          notice(t("hover.none"), "error");
        },
      },
      { id: "note:extract", name: () => t("cmd.note-extract"), when: note, run: () => this.extractSelection() },
      { id: "note:merge", name: () => t("cmd.note-merge"), when: note, run: () => this.mergeNote() },
      {
        id: "vault:replace",
        name: () => t("cmd.vault-replace"),
        when: vault,
        run: () => {
          const view = this.current();
          const sel = view ? view.editor.view.state.sliceDoc(view.editor.view.state.selection.main.from, view.editor.view.state.selection.main.to) : "";
          openReplaceDialog(this.replaceHost(), sel.includes("\n") ? "" : sel);
        },
      },
      { id: "vault:replace-undo", name: () => t("cmd.vault-replace-undo"), when: vault, run: () => undoReplace(this.replaceHost().applied) },
      {
        id: "vault:unused-attachments",
        name: () => t("cmd.vault-unused"),
        when: vault,
        run: () =>
          openUnusedAttachments({
            open: (p) => this.open(p),
            trashed: async (paths) => {
              for (const tab of [...this.tabs]) if (paths.includes(tab.view.path)) await this.closeTab(tab);
              await this.reloadListing();
            },
          }),
      },
      { id: "note:random", name: () => t("cmd.note-random"), when: vault, run: () => this.randomNote() },
      { id: "note:unique", name: () => t("cmd.note-unique"), when: vault, run: () => this.uniqueNote() },
      { id: "view:bookmarks", name: () => t("cmd.view-bookmarks"), when: vault, run: () => this.showLeft("bookmarks") },
      { id: "bookmark:note", name: () => t("cmd.bookmark-note"), keys: ["Mod+Shift+D"], when: tab, run: () => this.toggleBookmark(bookmark("note", this.activeTab!.view.path)) },
      {
        id: "bookmark:heading",
        name: () => t("cmd.bookmark-heading"),
        when: note,
        run: async () => {
          const view = this.current()!;
          const at = this.cursorLine(view);
          const head = (await api.outline(view.text())).filter((x) => x.line <= at).pop();
          if (!head) notice(t("heading.none"), "error");
          else this.toggleBookmark(bookmark("heading", view.path, head.text));
        },
      },
      {
        id: "bookmark:search",
        name: () => t("cmd.bookmark-search"),
        when: vault,
        run: () => {
          const q = this.search.input.value.trim();
          if (!q) {
            this.showLeft("search");
            notice(t("bookmarks.noSearch"), "error");
          } else this.bookmarkSearch(q);
        },
      },
      { id: "view:zoom-in", name: () => t("cmd.view-zoom-in"), keys: ["Mod+=", "Mod++"], run: () => this.applySettings({ ...this.settings, fontSize: Math.min(32, this.settings.fontSize + 1) }) },
      { id: "view:zoom-out", name: () => t("cmd.view-zoom-out"), keys: ["Mod+-"], run: () => this.applySettings({ ...this.settings, fontSize: Math.max(10, this.settings.fontSize - 1) }) },
      { id: "view:zoom-reset", name: () => t("cmd.view-zoom-reset"), keys: ["Mod+0"], run: () => this.applySettings({ ...this.settings, fontSize: 17 }) },
      {
        id: "view:theme",
        name: () => t("cmd.view-theme"),
        run: () => this.applySettings({ ...this.settings, theme: theme.resolveMode(this.settings) === "dark" ? "light" : "dark" }),
      },
    );
  }

  private showRight(id: string): void {
    this.right.hidden = false;
    this.right.show(id);
    this.saveWorkspace();
  }

  private showLeft(id: string): void {
    this.left.hidden = false;
    this.left.show(id);
    this.saveWorkspace();
  }

  private toggleSidebar(s: Sidebar): void {
    s.hidden = !s.hidden;
    if (!s.hidden) s.refresh();
    this.saveWorkspace();
    if (!this.info) savePanels(!this.left.hidden, !this.right.hidden);
  }

  private cycle(step: number): void {
    if (!this.activeTab || this.tabs.length < 2) return;
    const i = this.tabs.indexOf(this.activeTab);
    this.activate(this.tabs[(i + step + this.tabs.length) % this.tabs.length]!);
  }
}

