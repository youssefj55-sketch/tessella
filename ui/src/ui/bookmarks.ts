// Bookmarks (F66): notes, headings, searches and folders, in the user's own
// order. They are kept with the vault's settings, outside the vault.

import type { Bookmark } from "../api";
import { icon, type IconName } from "./icons";
import { t } from "../i18n";
import { basename, clear, h } from "./dom";
import type { Panel } from "./panels";

export interface BookmarkHost {
  bookmarks(): Bookmark[];
  setBookmarks(list: Bookmark[]): void;
  exists(path: string): boolean;
  openNote(path: string, sub: string | null, newTab: boolean): void;
  searchFor(query: string): void;
  revealFolder(path: string): void;
}

export function bookmark(kind: Bookmark["kind"], path: string, sub = "", query = ""): Bookmark {
  return { kind, path, sub, query, title: "" };
}

export function sameBookmark(a: Bookmark, b: Bookmark): boolean {
  return a.kind === b.kind && a.path === b.path && a.sub === b.sub && a.query === b.query;
}

/** Adds `b` at the end, or removes it if it is already there. Returns whether it is now kept. */
export function toggleBookmark(list: Bookmark[], b: Bookmark): { list: Bookmark[]; added: boolean } {
  const i = list.findIndex((x) => sameBookmark(x, b));
  if (i >= 0) return { list: list.filter((_, j) => j !== i), added: false };
  return { list: [...list, b], added: true };
}

/** Follows a renamed or moved file or folder. */
export function moveInBookmarks(list: Bookmark[], from: string, to: string): Bookmark[] {
  return list.map((b) => {
    if (b.kind === "search") return b;
    if (b.path === from) return { ...b, path: to };
    if (b.path.startsWith(`${from}/`)) return { ...b, path: to + b.path.slice(from.length) };
    return b;
  });
}

/** Follows a renamed heading. */
export function renameHeadingInBookmarks(list: Bookmark[], path: string, from: string, to: string): Bookmark[] {
  return list.map((b) => (b.kind === "heading" && b.path === path && b.sub === from ? { ...b, sub: to } : b));
}

export function bookmarkLabel(b: Bookmark): string {
  if (b.title) return b.title;
  switch (b.kind) {
    case "search":
      return b.query;
    case "heading":
      return `${basename(b.path)} › ${b.sub}`;
    case "folder":
      return `${b.path}/`;
    default:
      return basename(b.path);
  }
}

const ICONS: Record<Bookmark["kind"], IconName> = { note: "note", heading: "outline", search: "search", folder: "files" };

export class BookmarksPanel implements Panel {
  readonly id = "bookmarks";
  readonly el = h("div", { class: "panel bookmarks-panel" });
  constructor(private host: BookmarkHost) {}
  title(): string {
    return t("bookmarks.title");
  }
  refresh(): void {
    clear(this.el);
    const list = this.host.bookmarks();
    if (list.length === 0) {
      this.el.append(h("p", { class: "muted" }, t("bookmarks.none")));
      return;
    }
    const ul = h("ul", { class: "bookmark-list" });
    list.forEach((b, i) => {
      const missing = b.kind !== "search" && !this.host.exists(b.path);
      const kind = t(`bookmarks.kind.${b.kind}`);
      const open = h(
        "button",
        { type: "button", class: `bookmark-open${missing ? " missing" : ""}`, title: missing ? t("bookmarks.missing") : b.kind === "search" ? b.query : b.path, "aria-label": `${kind} : ${bookmarkLabel(b)}${missing ? ` (${t("bookmarks.missing")})` : ""}` },
        h("span", { class: "bookmark-icon", "aria-hidden": "true" }, icon(ICONS[b.kind], 14)),
        h("span", { class: "bookmark-label" }, bookmarkLabel(b)),
      );
      open.addEventListener("click", (e) => this.go(b, e.ctrlKey || e.metaKey || e.button === 1));
      const move = (step: number) => {
        const next = [...list];
        const j = i + step;
        if (j < 0 || j >= next.length) return;
        [next[i], next[j]] = [next[j]!, next[i]!];
        this.host.setBookmarks(next);
        this.refresh();
        this.el.querySelectorAll<HTMLElement>(".bookmark-open")[j]?.focus();
      };
      open.addEventListener("keydown", (e) => {
        if (e.altKey && e.key === "ArrowUp") move(-1);
        else if (e.altKey && e.key === "ArrowDown") move(1);
        else if (e.key === "Delete") this.remove(i);
        else return;
        e.preventDefault();
      });
      const up = h("button", { type: "button", class: "icon", "aria-label": t("bookmarks.up", { name: bookmarkLabel(b) }), title: t("bookmarks.upHint") }, icon("up"));
      up.disabled = i === 0;
      up.addEventListener("click", () => move(-1));
      const down = h("button", { type: "button", class: "icon", "aria-label": t("bookmarks.down", { name: bookmarkLabel(b) }), title: t("bookmarks.downHint") }, icon("down"));
      down.disabled = i === list.length - 1;
      down.addEventListener("click", () => move(1));
      const del = h("button", { type: "button", class: "icon", "aria-label": t("bookmarks.remove", { name: bookmarkLabel(b) }), title: t("bookmarks.removeHint") }, icon("close"));
      del.addEventListener("click", () => this.remove(i));
      ul.append(h("li", { class: "bookmark", "data-kind": b.kind }, open, h("span", { class: "bookmark-actions" }, up, down, del)));
    });
    this.el.append(ul, h("p", { class: "muted small" }, t("bookmarks.help")));
  }
  private remove(i: number): void {
    const list = this.host.bookmarks().filter((_, j) => j !== i);
    this.host.setBookmarks(list);
    this.refresh();
    const items = this.el.querySelectorAll<HTMLElement>(".bookmark-open");
    items[Math.min(i, items.length - 1)]?.focus();
  }
  private go(b: Bookmark, newTab: boolean): void {
    if (b.kind === "search") this.host.searchFor(b.query);
    else if (b.kind === "folder") this.host.revealFolder(b.path);
    else this.host.openNote(b.path, b.kind === "heading" ? b.sub : null, newTab);
  }
}
