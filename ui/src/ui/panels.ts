// Side panels: search, tags, links (backlinks, outgoing, unlinked mentions),
// outline, properties and version history.

import { api, propText, type DiffHunk, type MentionHit, type PropKind, type PropValue, type PropertyInfo, type Sort } from "../api";
import { icon } from "./icons";
import { t, formatTime, currentLanguage } from "../i18n";
import { basename, clear, dirname, h, highlightedReadable, shownName, typeBadge } from "./dom";
import { excerpt, outgoingEntries, readable, type OutEntry, type Piece } from "./linkentries";
import { confirm, notice, prompt } from "./modal";
import { openMenu } from "./menu";
import type { NoteView } from "./note";
import { footnotes } from "./footnotes";

export interface PanelHost {
  open(path: string, at?: { line?: number; sub?: string; newTab?: boolean }): Promise<void>;
  current(): NoteView | null;
  /** Link text for a note as it should be written from `from`. */
  linkText(path: string): string;
  /** Renames the heading on a line of the current note and the links to it. */
  renameHeading?(line: number): Promise<void>;
  /** Bookmarks the search (or removes its bookmark). */
  bookmarkSearch?(query: string): void;
  replaceInVault?(query: string): void;
  /** Shows a search in the search panel. */
  searchFor?(query: string): void;
  /** Renames a property in every note that has it. */
  renamePropertyEverywhere?(name: string): Promise<void>;
  /** The aliases of a note, from its properties. */
  aliasesOf?(path: string): string[];
  /** Follows a link as a click would: opens its note or creates it. */
  followLink?(target: string, sub: string | null, newTab: boolean): Promise<void>;
}

export interface Panel {
  readonly el: HTMLElement;
  readonly id: string;
  title(): string;
  /** Called when the panel becomes visible or the current note changes. */
  refresh(): Promise<void> | void;
}

function section(title: string, count: number | null, body: Node): HTMLElement {
  return h("section", { class: "panel-section" }, h("h3", {}, title, count === null ? null : h("span", { class: "count" }, ` ${count}`)), body);
}

/** Entries drawn at once in a list of the links panel. */
export const LINKS_PAGE = 100;

/**
 * Draws the first entries of a long list, then a button that draws the next
 * ones: a note with thousands of links keeps a light panel, and typing in it
 * stays fast, as every entry left out of the page is one the browser does not
 * lay out again at each key. Nothing is left out for good.
 */
export function pagedList<T>(list: HTMLElement, items: readonly T[], build: (item: T) => Node): void {
  let shown = 0;
  const more = h("button", { type: "button", class: "link-more" });
  const step = (focus: boolean) => {
    // One entry left over is drawn at once rather than behind a button.
    const end = items.length - shown <= LINKS_PAGE + 1 ? items.length : shown + LINKS_PAGE;
    const added: Node[] = [];
    for (; shown < end; shown++) added.push(build(items[shown]!));
    more.remove();
    list.append(...added);
    if (shown < items.length) {
      more.textContent = t("links.more", { n: Math.min(LINKS_PAGE, items.length - shown), left: items.length - shown });
      list.append(more);
    }
    // The keyboard goes on from the first entry just drawn.
    const first = added[0];
    if (focus && first instanceof HTMLElement) (first.matches("button") ? first : (first.querySelector("button") ?? first)).focus();
  };
  more.addEventListener("click", () => step(true));
  step(false);
}

function lineButton(text: string, onClick: (e: MouseEvent) => void, extra?: Node): HTMLElement {
  const b = h("button", { type: "button", class: "result-line" }, text, extra);
  b.addEventListener("click", onClick);
  return b;
}

/**
 * One entry of the links panel: the note's title (14 px), its folder under it
 * (12 px, secondary), and room for sub-lines. The hover covers the whole entry.
 */
function noteEntry(path: string, onClick: (e: MouseEvent) => void, o?: OutEntry): HTMLElement {
  const folder = o ? o.folder : dirname(path);
  const title = o ? o.title : basename(path);
  const head = h(
    "button",
    { type: "button", class: "link-entry-head", title: path },
    h("span", { class: "link-entry-title" }, title),
    o && !o.exists ? h("span", { class: "link-entry-new" }, t("links.toCreate")) : null,
    // The type sits at the end, so every title starts on the same edge.
    o && o.kind !== "note" ? h("span", { class: "link-entry-type", title: t(`links.kind.${o.kind}`) }, icon(o.kind === "image" ? "image" : "document", 14)) : null,
    folder ? h("span", { class: "link-entry-folder" }, folder) : null,
  );
  head.addEventListener("click", onClick);
  const entry = h("div", { class: "link-entry" }, head);
  if (o && !o.exists) entry.classList.add("missing");
  return entry;
}

/** An excerpt read as text, the cited name stronger; two lines at most. */
function excerptButton(pieces: Piece[], onClick: (e: MouseEvent) => void): HTMLElement {
  const b = h("button", { type: "button", class: "link-excerpt" }, ...pieces.map((p) => (p.cited ? h("strong", {}, p.text) : document.createTextNode(p.text))));
  b.addEventListener("click", onClick);
  return b;
}

/**
 * Turns mentions (UTF-8 byte ranges of `text`) into wikilinks to `name`, keeping
 * the words as they were written. Overlapping mentions after the first are left.
 */
export function linkMentions(text: string, hits: { start: number; end: number }[], name: string): string {
  const spans = hits
    .map((m) => ({ from: byteToIndex(text, m.start), to: byteToIndex(text, m.end) }))
    .sort((a, b) => a.from - b.from)
    .filter((m, i, all) => i === 0 || m.from >= all[i - 1]!.to);
  let out = text;
  for (const { from, to } of spans.reverse()) {
    const shown = text.slice(from, to);
    out = out.slice(0, from) + (name === shown ? `[[${name}]]` : `[[${name}|${shown}]]`) + out.slice(to);
  }
  return out;
}

/** Converts a UTF-8 byte offset into a JS string index. */
export function byteToIndex(text: string, byte: number): number {
  const enc = new TextEncoder();
  let b = 0;
  let i = 0;
  for (const ch of text) {
    if (b >= byte) break;
    b += enc.encode(ch).length;
    i += ch.length;
  }
  return i;
}

/** Excerpts shown at first under each note found. */
export const SEARCH_EXCERPTS = 3;

export class SearchPanel implements Panel {
  readonly id = "search";
  readonly el: HTMLElement;
  readonly input: HTMLInputElement;
  private results: HTMLElement;
  private summary: HTMLElement;
  private sort: HTMLSelectElement;
  private explaining = false;
  private help: HTMLElement;
  private explained: HTMLElement;
  private seq = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(private host: PanelHost) {
    this.input = h("input", { type: "search", class: "panel-input", placeholder: t("search.placeholder"), "aria-label": t("search.title"), spellcheck: "false" });
    this.sort = h(
      "select",
      { "aria-label": t("search.sort") },
      ...(["name-asc", "name-desc", "modified-desc", "modified-asc"] as Sort[]).map((s) => h("option", { value: s }, t(`sort.${s}`))),
    );
    this.summary = h("div", { class: "panel-summary", role: "status", "aria-live": "polite" });
    this.results = h("div", { class: "panel-results" });
    const mark = host.bookmarkSearch ? h("button", { type: "button", class: "icon", "aria-label": t("cmd.bookmark-search"), title: t("cmd.bookmark-search") }, icon("star")) : null;
    mark?.addEventListener("click", () => {
      const q = this.input.value.trim();
      if (q) host.bookmarkSearch?.(q);
      else notice(t("bookmarks.noSearch"), "error");
    });
    const repl = host.replaceInVault ? h("button", { type: "button", class: "icon", "aria-label": t("cmd.vault-replace"), title: t("cmd.vault-replace") }, icon("replace")) : null;
    repl?.addEventListener("click", () => host.replaceInVault?.(this.input.value.trim()));
    // Syntax help and the query's explanation are options of the search, in one menu.
    this.help = h("pre", { class: "search-help", hidden: true }, t("search.help"));
    this.explained = h("p", { class: "search-explain muted small", hidden: true });
    const options = h("button", { type: "button", class: "icon", "aria-label": t("search.options"), title: t("search.options"), "aria-haspopup": "menu", "aria-expanded": "false" }, icon("more"));
    options.addEventListener("click", () => {
      const r = options.getBoundingClientRect();
      options.setAttribute("aria-expanded", "true");
      openMenu(
        [
          { id: "search-help", label: t("search.helpTitle"), checked: !this.help.hidden, run: () => (this.help.hidden = !this.help.hidden) },
          {
            id: "search-explain",
            label: t("search.explain"),
            checked: this.explaining,
            run: () => {
              this.explaining = !this.explaining;
              void this.refresh();
            },
          },
        ],
        r.right - 220,
        r.bottom + 4,
        t("search.options"),
        () => options.setAttribute("aria-expanded", "false"),
      );
    });
    this.el = h(
      "div",
      { class: "panel search-panel" },
      h("div", { class: "panel-toolbar" }, this.input, this.sort, mark, repl, options),
      this.help,
      this.explained,
      this.summary,
      this.results,
    );
    this.input.addEventListener("input", () => {
      if (this.timer) clearTimeout(this.timer);
      this.timer = setTimeout(() => void this.refresh(), 120);
    });
    this.input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        (this.results.querySelector("button") as HTMLElement | null)?.focus();
      }
    });
    this.sort.addEventListener("change", () => void this.refresh());
  }

  title(): string {
    return t("search.title");
  }

  setQuery(q: string): void {
    this.input.value = q;
    void this.refresh();
  }

  async refresh(): Promise<void> {
    const q = this.input.value.trim();
    const mine = ++this.seq;
    this.explained.hidden = true;
    if (!q) {
      clear(this.results);
      this.summary.textContent = "";
      return;
    }
    if (this.explaining) {
      api.explainQuery(q, currentLanguage() === "fr").then(
        (text) => {
          if (mine !== this.seq) return;
          this.explained.textContent = text;
          this.explained.hidden = false;
        },
        () => undefined,
      );
    }
    let res;
    try {
      res = await api.search(q, this.sort.value as Sort, 300);
    } catch (e) {
      if (mine !== this.seq) return;
      clear(this.results);
      this.summary.textContent = t("search.error", { error: String(e) });
      return;
    }
    if (mine !== this.seq) return;
    this.summary.textContent = t("search.count", { n: res.total });
    clear(this.results);
    for (const hit of res.hits) {
      const lines = h("div", { class: "result-lines" });
      const line = (m: (typeof hit.matches)[number]) => lineButton("", (e) => void this.host.open(hit.path, { line: m.line, newTab: e.ctrlKey }), highlightedReadable(m.text, m.spans, readable));
      // Three excerpts per note; the rest on demand. A single one left over is
      // shown at once: a button for it would take as much room as the line.
      const shown = hit.matches.length === SEARCH_EXCERPTS + 1 ? hit.matches.length : SEARCH_EXCERPTS;
      for (const m of hit.matches.slice(0, shown)) lines.append(line(m));
      const rest = hit.matches.slice(shown);
      if (rest.length) {
        const more = h("button", { type: "button", class: "link-more" }, t("search.moreLines", { n: rest.length }));
        more.addEventListener("click", () => {
          const added = rest.map(line);
          more.replaceWith(...added);
          added[0]?.focus();
        });
        lines.append(more);
      }
      const title = h("button", { type: "button", class: "result-file" }, shownName(hit.path), typeBadge(hit.path), h("span", { class: "result-path" }, hit.path.includes("/") ? ` ${hit.path.slice(0, hit.path.lastIndexOf("/"))}` : ""));
      title.addEventListener("click", (e) => void this.host.open(hit.path, { newTab: e.ctrlKey }));
      this.results.append(h("div", { class: "result" }, title, hit.matches.length ? lines : null));
    }
    if (res.total > res.hits.length) this.results.append(h("p", { class: "muted" }, t("search.more", { n: res.total - res.hits.length })));
  }
}

export class TagsPanel implements Panel {
  readonly id = "tags";
  readonly el = h("div", { class: "panel tags-panel" });
  /** Only the newest refresh draws; an older one still waiting is dropped. */
  private seq = 0;
  constructor(private search: (q: string) => void) {}
  title(): string {
    return t("tags.title");
  }
  async refresh(): Promise<void> {
    const mine = ++this.seq;
    const tags = await api.tags();
    if (mine !== this.seq) return;
    clear(this.el);
    if (tags.length === 0) {
      this.el.append(h("p", { class: "muted" }, t("tags.none")));
      return;
    }
    // Nested tags (#a/b) are shown under their parent.
    const list = h("ul", { class: "tag-list" });
    for (const tag of tags) {
      const depth = tag.tag.split("/").length - 1;
      const b = h("button", { type: "button", class: "tag-item", style: `--level:${depth}` }, h("span", {}, `#${tag.tag}`), h("span", { class: "count" }, String(tag.count)));
      b.addEventListener("click", () => this.search(`tag:#${tag.tag}`));
      list.append(h("li", {}, b));
    }
    this.el.append(list);
  }
}

/**
 * Links that lead nowhere, across the vault (P30): each target with the
 * notes that use it, and a button that creates the note.
 */
export class UnresolvedPanel implements Panel {
  readonly id = "unresolved";
  readonly el = h("div", { class: "panel unresolved-panel" });
  private seq = 0;
  constructor(private host: PanelHost) {}
  title(): string {
    return t("unresolved.title");
  }
  async refresh(): Promise<void> {
    const mine = ++this.seq;
    const all = await api.unresolvedLinks();
    if (mine !== this.seq) return;
    clear(this.el);
    if (all.length === 0) {
      this.el.append(h("p", { class: "muted" }, t("unresolved.none")));
      return;
    }
    this.el.append(h("p", { class: "muted small" }, t("unresolved.count", { n: all.length })));
    const list = h("ul", { class: "unresolved-list" });
    for (const u of all) {
      const isNote = !/\.[a-z0-9]{1,5}$/i.test(u.target) || u.target.toLowerCase().endsWith(".md");
      const create = h("button", { type: "button", class: "unresolved-create", title: t("unresolved.createTitle", { name: u.target }) }, t("unresolved.create"));
      create.disabled = !isNote || !this.host.followLink;
      create.addEventListener("click", async () => {
        await this.host.followLink?.(u.target, null, false);
        await this.refresh();
      });
      const sources = h("ul", { class: "unresolved-sources" });
      for (const src of u.sources) sources.append(h("li", {}, lineButton(src.replace(/\.md$/, ""), () => void this.host.open(src))));
      const details = h("details", {}, h("summary", {}, h("span", { class: "unresolved-target" }, u.target), h("span", { class: "count" }, ` ${u.sources.length}`)), sources);
      list.append(h("li", { class: "unresolved-item" }, details, create));
    }
    this.el.append(list);
  }
}

export class LinksPanel implements Panel {
  readonly id = "links";
  readonly el = h("div", { class: "panel links-panel" });
  /** Only the newest refresh draws; an older one still waiting is dropped. */
  private seq = 0;
  constructor(private host: PanelHost) {}
  title(): string {
    return t("links.title");
  }
  async refresh(): Promise<void> {
    const mine = ++this.seq;
    const note = this.host.current();
    clear(this.el);
    if (!note) {
      this.el.append(h("p", { class: "muted" }, t("panel.noNote")));
      return;
    }
    const path = note.path;
    const [back, out, unlinked] = await Promise.all([api.backlinks(path), api.outgoing(path), api.unlinked(path)]);
    if (mine !== this.seq || this.host.current()?.path !== path) return;
    const names = [path.replace(/\.md$/, ""), basename(path), ...(this.host.aliasesOf?.(path) ?? [])];
    const backList = h("div", { class: "link-entries" });
    const bySource = new Map<string, typeof back>();
    for (const b of back) bySource.set(b.source, [...(bySource.get(b.source) ?? []), b]);
    pagedList(backList, [...bySource], ([source, hits]) => {
      const entry = noteEntry(source, (e) => void this.host.open(source, { newTab: e.ctrlKey }));
      // Two links on one line are one excerpt.
      const lines = new Set<number>();
      for (const hit of hits) {
        if (lines.has(hit.line)) continue;
        lines.add(hit.line);
        const pieces = excerpt(hit.context, names);
        if (pieces) entry.append(excerptButton(pieces, (e) => void this.host.open(source, { line: hit.line, newTab: e.ctrlKey })));
      }
      return entry;
    });
    const outList = h("div", { class: "link-entries" });
    const outEntries = outgoingEntries(out);
    pagedList(outList, outEntries, (o) => this.outEntry(o));
    const unlinkedList = h("div", { class: "link-entries" });
    if (unlinked.length > 1) {
      const all = h("button", { type: "button", class: "small" }, t("links.linkAll", { n: unlinked.length }));
      all.addEventListener("click", async () => {
        const sources = new Set(unlinked.map((m) => m.source));
        const ok = await confirm(t("links.linkAllTitle"), t("links.linkAllBody", { n: unlinked.length, files: sources.size }), t("links.linkAllYes"));
        if (ok) await this.link(unlinked, path);
      });
      unlinkedList.append(h("div", { class: "panel-actions" }, all));
    }
    pagedList(unlinkedList, unlinked, (m) => this.mention(m, path, names));
    // Only the sections that hold something; one quiet line when none does.
    if (back.length) this.el.append(section(t("links.backlinks"), bySource.size, backList));
    if (out.length) this.el.append(section(t("links.outgoing"), outEntries.length, outList));
    if (unlinked.length) this.el.append(section(t("links.unlinked"), unlinked.length, unlinkedList));
    if (!back.length && !out.length && !unlinked.length) this.el.append(h("p", { class: "panel-empty" }, t("links.none")));
  }

  /** A linked file: its title and folder, its headings and blocks under it. */
  private outEntry(o: OutEntry): HTMLElement {
    const go = (sub?: string) => (e: MouseEvent) => {
      if (o.exists) void this.host.open(o.path, { sub, newTab: e.ctrlKey });
      else if (this.host.followLink) void this.host.followLink(o.path.replace(/\.md$/, ""), sub ?? null, e.ctrlKey);
      else void this.host.open(o.path, { newTab: e.ctrlKey });
    };
    const entry = noteEntry(o.path, go(), o);
    for (const s of o.subs) {
      const b = h("button", { type: "button", class: "link-sub" }, s.kind === "block" ? t("links.block", { name: s.label }) : s.label);
      b.addEventListener("click", go(s.sub));
      entry.append(b);
    }
    return entry;
  }

  /** Links mentions, one save per note; the positions are from the last refresh. */
  private async link(mentions: MentionHit[], target: string): Promise<void> {
    const name = this.host.linkText(target);
    const bySource = new Map<string, MentionHit[]>();
    for (const m of mentions) bySource.set(m.source, [...(bySource.get(m.source) ?? []), m]);
    for (const [source, hits] of bySource) {
      const data = await api.read(source);
      const out = await api.save(source, linkMentions(data.text, hits, name), data.text);
      if (out.status === "conflict-copy") notice(t("save.conflict", { copy: out.copy }), "error");
    }
    await this.refresh();
  }

  private mention(m: MentionHit, target: string, names: string[]): HTMLElement {
    const link = h("button", { type: "button", class: "small" }, t("links.link"));
    link.addEventListener("click", () => void this.link([m], target));
    const entry = noteEntry(m.source, (e) => void this.host.open(m.source, { newTab: e.ctrlKey }));
    const pieces = excerpt(m.context, names) ?? [{ text: m.context.trim(), cited: false }];
    entry.append(h("div", { class: "mention" }, excerptButton(pieces, (e) => void this.host.open(m.source, { line: m.line, newTab: e.ctrlKey })), link));
    return entry;
  }

}

export class OutlinePanel implements Panel {
  readonly id = "outline";
  readonly el = h("div", { class: "panel outline-panel" });
  /** Only the newest refresh draws; an older one still waiting is dropped. */
  private seq = 0;
  constructor(private host: PanelHost) {}
  title(): string {
    return t("outline.title");
  }
  async refresh(): Promise<void> {
    const mine = ++this.seq;
    const note = this.host.current();
    clear(this.el);
    if (!note) {
      this.el.append(h("p", { class: "muted" }, t("panel.noNote")));
      return;
    }
    const heads = await api.outline(note.text());
    if (mine !== this.seq) return;
    const notes = footnotes(note.text());
    if (notes.length) {
      const list = h("ul", { class: "plain-list footnotes" });
      for (const f of notes) {
        const go = (line: number) => {
          note.scrollToLine(line);
          note.focus();
        };
        const label = `[^${f.label}]`;
        const b = f.line >= 0 ? lineButton(`${label} ${f.text}`, () => go(f.line)) : h("span", { class: "result-line unresolved" }, `${label} ${t("footnotes.missing")}`);
        const refs = f.refs.map((r, i) => {
          const back = h("button", { type: "button", class: "icon", "aria-label": t("footnotes.ref", { label, n: i + 1 }), title: t("footnotes.ref", { label, n: i + 1 }) }, icon("back"));
          back.addEventListener("click", () => go(r));
          return back;
        });
        list.append(h("li", { class: "footnote" }, b, ...refs, f.refs.length === 0 ? h("span", { class: "muted small" }, ` ${t("footnotes.unused")}`) : null));
      }
      this.el.append(section(t("footnotes.title"), notes.length, list));
    }
    if (heads.length === 0) {
      this.el.prepend(h("p", { class: "muted" }, t("outline.none")));
      return;
    }
    const min = Math.min(...heads.map((x) => x.level));
    const nav = h("nav", { "aria-label": t("outline.title") });
    const list = h("ul", { class: "outline" });
    for (const head of heads) {
      const b = lineButton(head.text, () => {
        note.scrollToLine(head.line);
        note.focus();
      });
      if (this.host.renameHeading) {
        const rename = () => void this.host.renameHeading?.(head.line);
        b.title = t("outline.renameHint");
        b.addEventListener("contextmenu", (e) => {
          e.preventDefault();
          rename();
        });
        b.addEventListener("keydown", (e) => {
          if (e.key === "F2") {
            e.preventDefault();
            rename();
          }
        });
      }
      list.append(h("li", { style: `--level:${head.level - min}` }, b));
    }
    nav.append(list);
    this.el.prepend(nav);
  }
}

function inputFor(kind: PropKind, value: PropValue): { el: HTMLInputElement; read: () => PropValue | null } {
  const text = propText(value);
  switch (kind) {
    case "Checkbox": {
      const el = h("input", { type: "checkbox" });
      el.checked = value.t === "Bool" && value.v;
      return { el, read: () => ({ t: "Bool", v: el.checked }) };
    }
    case "Number": {
      const el = h("input", { type: "number", step: "any" });
      el.value = text;
      return { el, read: () => (el.value === "" ? { t: "Null" } : Number.isFinite(Number(el.value)) ? { t: "Number", v: Number(el.value) } : null) };
    }
    case "Date": {
      const el = h("input", { type: "date" });
      el.value = text;
      return { el, read: () => (el.value ? { t: "Text", v: el.value } : { t: "Null" }) };
    }
    case "DateTime": {
      const el = h("input", { type: "datetime-local" });
      el.value = text.slice(0, 16);
      return { el, read: () => (el.value ? { t: "Text", v: el.value } : { t: "Null" }) };
    }
    case "List": {
      const el = h("input", { type: "text" });
      el.value = text;
      return {
        el,
        read: () => ({
          t: "List",
          v: el.value
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean)
            .map((v) => ({ t: "Text", v })),
        }),
      };
    }
    default: {
      const el = h("input", { type: "text" });
      el.value = text;
      return { el, read: () => (el.value === "" ? { t: "Null" } : { t: "Text", v: el.value }) };
    }
  }
}

export class PropertiesPanel implements Panel {
  readonly id = "properties";
  readonly el = h("div", { class: "panel properties-panel" });
  /** Only the newest refresh draws; an older one still waiting is dropped. */
  private seq = 0;
  constructor(private host: PanelHost) {}
  title(): string {
    return t("props.title");
  }
  async refresh(): Promise<void> {
    const mine = ++this.seq;
    const note = this.host.current();
    const all = await api.properties();
    if (mine !== this.seq) return;
    clear(this.el);
    if (!note) {
      this.el.append(h("p", { class: "muted" }, t("panel.noNote")));
      this.el.append(this.vaultProperties(all));
      return;
    }
    const meta = await api.meta(note.text());
    if (mine !== this.seq) return;
    if (meta.frontmatter_error) this.el.append(h("p", { class: "error", role: "alert" }, t("props.invalid", { error: meta.frontmatter_error })));
    const table = h("div", { class: "props", role: "table", "aria-label": t("props.title") });
    for (const [key, value, kind] of meta.props) {
      const { el, read } = inputFor(kind, value);
      el.setAttribute("aria-label", key);
      el.disabled = kind === "Map" || !note.utf8;
      el.addEventListener("change", () => void this.set(note, key, read()));
      const keyBtn = h("button", { type: "button", class: "prop-key", title: t("props.renameKey") }, key);
      keyBtn.addEventListener("click", async () => {
        const name = await prompt(t("props.renameKey"), key);
        if (name && name !== key) {
          await note.save();
          await api.renamePropertyKey(note.path, key, name);
          await note.reload();
          await this.refresh();
        }
      });
      const del = h("button", { type: "button", class: "icon", "aria-label": t("props.remove", { key }) }, icon("close"));
      del.addEventListener("click", () => void this.set(note, key, null));
      table.append(h("div", { class: "prop-row", role: "row" }, h("span", { role: "rowheader" }, keyBtn), h("span", { role: "cell" }, el), h("span", { role: "cell" }, del)));
    }
    const add = h("button", { type: "button", class: "small" }, t("props.add"));
    add.addEventListener("click", async () => {
      const key = await prompt(t("props.addName"), "");
      if (key?.trim()) await this.set(note, key.trim(), { t: "Null" });
    });
    this.el.append(table);
    if (note.utf8) this.el.append(add);
    this.el.append(h("p", { class: "muted small" }, t("props.words", { n: meta.words })));
    this.el.append(this.vaultProperties(all));
  }

  /** Every property of the vault with the number of notes using it (F33). */
  private vaultProperties(all: PropertyInfo[]): HTMLElement {
    const list = h("ul", { class: "plain-list vault-props", "aria-label": t("props.vault") });
    for (const p of [...all].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))) {
      const find = h("button", { type: "button", class: "prop-find", title: t("props.find", { name: p.name }) }, h("span", {}, p.name), h("span", { class: "muted small" }, ` ${t(`props.kind.${p.kind}`)}`), h("span", { class: "count" }, String(p.count)));
      find.addEventListener("click", () => this.host.searchFor?.(`[${p.name}]`));
      const ren = h("button", { type: "button", class: "icon", "aria-label": t("props.renameAll", { name: p.name }), title: t("props.renameAll", { name: p.name }) }, icon("pencil"));
      ren.addEventListener("click", () => void this.host.renamePropertyEverywhere?.(p.name).then(() => this.refresh()));
      list.append(h("li", { class: "vault-prop" }, find, ren));
    }
    if (all.length === 0) list.append(h("li", { class: "muted" }, t("props.vaultNone")));
    return section(t("props.vault"), all.length, list);
  }

  private async set(note: NoteView, key: string, value: PropValue | null): Promise<void> {
    try {
      await note.save();
      await api.setProperty(note.path, key, value);
      await note.reload();
    } catch (e) {
      notice(String(e), "error");
    }
    await this.refresh();
  }
}

export function renderDiff(hunks: DiffHunk[]): HTMLElement {
  const pre = h("pre", { class: "diff" });
  if (hunks.length === 0) pre.append(t("history.same"));
  for (const hunk of hunks) {
    pre.append(h("span", { class: "diff-hunk" }, `@@ -${hunk.old_start},${hunk.old_len} +${hunk.new_start},${hunk.new_len} @@\n`));
    for (const l of hunk.lines) {
      const sign = l.kind === "insert" ? "+" : l.kind === "delete" ? "-" : " ";
      pre.append(h("span", { class: `diff-${l.kind}` }, `${sign}${l.text.replace(/\n$/, "")}\n`));
    }
  }
  return pre;
}

export class HistoryPanel implements Panel {
  readonly id = "history";
  readonly el = h("div", { class: "panel history-panel" });
  /** Only the newest refresh draws; an older one still waiting is dropped. */
  private seq = 0;
  constructor(private host: PanelHost) {}
  title(): string {
    return t("history.title");
  }
  async refresh(): Promise<void> {
    const mine = ++this.seq;
    const note = this.host.current();
    clear(this.el);
    if (!note) {
      this.el.append(h("p", { class: "muted" }, t("panel.noNote")));
      return;
    }
    const [versions, commits] = await Promise.all([
      // Newest first, as the core lists them.
      api.versions(note.path),
      // Fails when the vault is not in a Git repository: no Git section then.
      api.gitLog(note.path, 50).catch(() => null),
    ]);
    if (mine !== this.seq) return;
    const detail = h("div", { class: "history-detail" });
    // Every earlier text of the note, local versions and Git commits alike,
    // so that any two can be compared (P17).
    const points: HistoryPoint[] = [
      ...versions.map((v): HistoryPoint => ({
        key: `v:${v.hash}`,
        label: `${formatTime(v.time)} · ${t(`reason.${v.reason}`)}`,
        when: formatTime(v.time),
        text: () => api.versionText(note.path, v.hash),
        restoreBody: t("history.restoreBody", { time: formatTime(v.time) }),
        restore: async () => {
          await api.restore(note.path, v.hash);
        },
      })),
      ...(commits ?? []).map((c): HistoryPoint => ({
        key: `g:${c.hash}`,
        label: `${formatTime(c.time * 1000)} · ${c.subject}`,
        when: formatTime(c.time * 1000),
        text: () => api.gitShow(c.hash, note.path),
        restoreBody: t("git.restoreBody", { subject: c.subject }),
        // The current text is the base, so the save writes the old text and
        // records the replaced one in the history.
        restore: async () => {
          await api.save(note.path, await api.gitShow(c.hash, note.path), note.text());
        },
      })),
    ];
    const button = (p: HistoryPoint): HTMLElement => lineButton(p.label, () => void this.show(note, p, points, detail));
    if (versions.length === 0) this.el.append(h("p", { class: "muted" }, t("history.none")));
    else {
      const list = h("ul", { class: "plain-list" });
      for (const p of points.slice(0, versions.length)) list.append(h("li", {}, button(p)));
      this.el.append(h("p", { class: "muted small" }, t("history.where")), list);
    }
    if (commits) {
      const list = h("ul", { class: "plain-list" });
      commits.forEach((c, i) => {
        const b = button(points[versions.length + i]!);
        b.title = `${c.hash.slice(0, 10)} · ${c.author}`;
        list.append(h("li", {}, b));
      });
      this.el.append(section(t("git.history"), commits.length, commits.length ? list : h("p", { class: "muted small" }, t("git.historyNone"))));
    }
    this.el.append(detail);
  }

  /** Shows what changed from `from` to the current text or to another earlier text. */
  private async show(note: NoteView, from: HistoryPoint, points: HistoryPoint[], detail: HTMLElement): Promise<void> {
    const old = await from.text();
    const against = h("select", { "aria-label": t("history.compareWith") }) as HTMLSelectElement;
    against.append(h("option", { value: "" }, t("history.current")));
    for (const p of points) if (p.key !== from.key) against.append(h("option", { value: p.key }, p.label));
    const title = h("h3", {});
    const body = h("div", {});
    const draw = async (): Promise<void> => {
      const other = points.find((p) => p.key === against.value);
      const hunks = await api.diff(old, other ? await other.text() : note.text());
      title.textContent = other ? t("history.diffBetween", { from: from.when, to: other.when }) : t("history.diffTitle", { time: from.when });
      clear(body);
      body.append(renderDiff(hunks));
    };
    against.addEventListener("change", () => void draw());
    const restore = h("button", { type: "button", class: "primary" }, t("history.restore"));
    restore.addEventListener("click", async () => {
      if (!(await confirm(t("history.restore"), from.restoreBody, t("history.restore")))) return;
      await note.save();
      await from.restore();
      await note.reload();
      notice(t("history.restored"), "info", 2500);
      await this.refresh();
    });
    clear(detail);
    detail.append(title, h("label", { class: "history-compare" }, t("history.compareWith"), " ", against), body, restore);
    await draw();
  }
}

/** One earlier text of a note: a local version or a Git commit. */
interface HistoryPoint {
  key: string;
  label: string;
  when: string;
  text(): Promise<string>;
  restoreBody: string;
  restore(): Promise<void>;
}
