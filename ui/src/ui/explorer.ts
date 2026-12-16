// File explorer: a keyboard-navigable tree (ARIA tree pattern) of the vault.

import type { FileInfo, Listing } from "../api";
import { t } from "../i18n";
import { basename, clear, h } from "./dom";
import { icon } from "./icons";

export interface ExplorerHost {
  open(path: string, newTab: boolean): void;
  menu(path: string, isFolder: boolean, x: number, y: number): void;
  move(from: string, toFolder: string): void;
}

interface Node {
  name: string;
  path: string;
  folder: boolean;
  file?: FileInfo;
  children: Node[];
}

export type ExplorerSort = "name" | "modified";

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

export function buildTree(listing: Listing, sort: ExplorerSort = "name"): Node {
  const root: Node = { name: "", path: "", folder: true, children: [] };
  const folders = new Map<string, Node>([["", root]]);
  const folder = (path: string): Node => {
    const got = folders.get(path);
    if (got) return got;
    const i = path.lastIndexOf("/");
    const parent = folder(i < 0 ? "" : path.slice(0, i));
    const n: Node = { name: path.slice(i + 1), path, folder: true, children: [] };
    parent.children.push(n);
    folders.set(path, n);
    return n;
  };
  for (const f of listing.folders) folder(f);
  for (const f of listing.files) {
    const i = f.path.lastIndexOf("/");
    folder(i < 0 ? "" : f.path.slice(0, i)).children.push({ name: f.path.slice(i + 1), path: f.path, folder: false, file: f, children: [] });
  }
  const order = (n: Node) => {
    n.children.sort((a, b) => {
      if (a.folder !== b.folder) return a.folder ? -1 : 1;
      if (sort === "modified" && !a.folder) return (b.file?.mtime ?? 0) - (a.file?.mtime ?? 0);
      return collator.compare(a.name, b.name);
    });
    n.children.forEach(order);
  };
  order(root);
  return root;
}

const counts = new WeakMap<Node, number>();
/** Notes in a folder and its sub-folders. */
function countNotes(n: Node): number {
  let k = counts.get(n);
  if (k === undefined) {
    // Every file the tree shows, in the folder and its subfolders (DESIGN.md §5).
    k = n.children.reduce((sum, c) => sum + (c.folder ? countNotes(c) : c.file ? 1 : 0), 0);
    counts.set(n, k);
  }
  return k;
}

export class Explorer {
  readonly el: HTMLElement;
  private tree: HTMLElement;
  private mark: HTMLElement;
  /** The note the highlight was last drawn on, and where. */
  private marked: { path: string | null; top: number } = { path: null, top: -1 };
  private expanded = new Set<string>();
  private active: string | null = null;
  private focusPath: string | null = null;
  private listing: Listing = { files: [], folders: [] };
  sort: ExplorerSort = "name";

  constructor(private host: ExplorerHost) {
    this.tree = h("ul", { class: "tree", role: "tree", "aria-label": t("explorer.title") });
    // The selected note's highlight is one shape that glides from row to row.
    this.mark = h("div", { class: "tree-mark", "aria-hidden": "true" });
    this.el = h("div", { class: "explorer" }, this.mark, this.tree);
    this.tree.addEventListener("keydown", (e) => this.onKey(e));
    this.tree.addEventListener("dragover", (e) => {
      if ((e.target as HTMLElement).closest("[data-folder]") || e.target === this.tree) e.preventDefault();
    });
    this.tree.addEventListener("drop", (e) => {
      e.preventDefault();
      const from = e.dataTransfer?.getData("text/x-tessella-path");
      if (!from) return;
      const target = (e.target as HTMLElement).closest<HTMLElement>("[data-path]");
      const folder = target ? (target.dataset.folder !== undefined ? target.dataset.path! : target.dataset.path!.replace(/\/?[^/]*$/, "")) : "";
      this.host.move(from, folder);
    });
  }

  setListing(listing: Listing): void {
    this.listing = listing;
    this.render();
  }

  setActive(path: string | null): void {
    this.active = path;
    if (path) {
      const parts = path.split("/");
      for (let i = 1; i < parts.length; i++) this.expanded.add(parts.slice(0, i).join("/"));
    }
    this.render();
  }

  toggle(path: string, open?: boolean): void {
    if (open ?? !this.expanded.has(path)) this.expanded.add(path);
    else this.expanded.delete(path);
    this.render();
  }

  collapseAll(): void {
    this.expanded.clear();
    this.render();
  }

  render(): void {
    const tree = buildTree(this.listing, this.sort);
    clear(this.tree);
    const visible: string[] = [];
    const add = (n: Node, parent: HTMLElement, level: number) => {
      for (const c of n.children) {
        visible.push(c.path);
        const isOpen = c.folder && this.expanded.has(c.path);
        // A badge names the type, so the name drops its extension: « Suivi » + BASE.
        const badged = !c.folder && !!c.file && c.file.kind !== "note";
        const label = c.folder ? c.name : badged ? c.name.replace(/\.[^.]+$/, "") || c.name : basename(c.name);
        const count = c.folder ? countNotes(c) : 0;
        const labelEl = h("span", { class: "tree-label" }, label);
        // A name cut short shows in full when pointed at.
        labelEl.addEventListener("pointerenter", () => {
          if (labelEl.scrollWidth > labelEl.clientWidth) labelEl.dataset.tip = label;
          else delete labelEl.dataset.tip;
        });
        const row = h(
          "div",
          { class: "tree-row", style: `--level:${level}` },
          // A folder's arrow before its name; a file keeps the same room, so that names line up.
          c.folder ? h("span", { class: `chevron${isOpen ? " open" : ""}`, "aria-hidden": "true" }, icon("chevron")) : h("span", { class: "chevron-room", "aria-hidden": "true" }),
          labelEl,
          badged ? h("span", { class: "tree-ext" }, c.name.slice(c.name.lastIndexOf(".") + 1)) : null,
          count ? h("span", { class: "tree-count", "aria-hidden": "true" }, String(count)) : null,
        );
        const li = h("li", {
          role: "treeitem",
          "aria-level": level + 1,
          "aria-selected": String(c.path === this.active),
          "aria-expanded": c.folder ? String(isOpen) : null,
          tabindex: (this.focusPath ?? this.active) === c.path ? "0" : "-1",
          "data-path": c.path,
          "data-folder": c.folder ? "" : null,
          "aria-description": c.folder ? t("explorer.count", { n: count }) : null,
          draggable: "true",
        }, row);
        li.addEventListener("click", (e) => {
          e.stopPropagation();
          this.focusPath = c.path;
          if (c.folder) this.toggle(c.path);
          else this.host.open(c.path, e.ctrlKey || e.metaKey);
        });
        li.addEventListener("auxclick", (e) => {
          if (e.button === 1 && !c.folder) {
            e.stopPropagation();
            this.host.open(c.path, true);
          }
        });
        li.addEventListener("contextmenu", (e) => {
          e.preventDefault();
          e.stopPropagation();
          this.host.menu(c.path, c.folder, e.clientX, e.clientY);
        });
        li.addEventListener("dragstart", (e) => {
          e.stopPropagation();
          e.dataTransfer?.setData("text/x-tessella-path", c.path);
          e.dataTransfer?.setData("text/plain", c.folder ? c.path : `[[${basename(c.path)}]]`);
        });
        parent.append(li);
        if (isOpen) {
          const group = h("ul", { role: "group" });
          li.append(group);
          add(c, group, level + 1);
        }
      }
    };
    add(tree, this.tree, 0);
    this.placeMark();
    if (!this.tree.querySelector("[tabindex='0']")) this.tree.querySelector("li")?.setAttribute("tabindex", "0");
    if (this.listing.files.length === 0 && this.listing.folders.length === 0) {
      this.tree.append(h("li", { class: "empty", role: "presentation" }, t("explorer.empty")));
    }
  }

  /**
   * Moves the highlight onto the selected row: it glides when the selection
   * changes, and follows at once when only the rows move (a folder opened).
   */
  placeMark(): void {
    const row = this.active ? this.tree.querySelector<HTMLElement>(`li[aria-selected="true"] > .tree-row`) : null;
    if (!row || !row.offsetHeight) {
      this.mark.classList.remove("shown");
      this.el.classList.remove("marked");
      this.marked = { path: null, top: -1 };
      return;
    }
    const top = row.offsetTop;
    const glide = this.marked.path !== null && this.marked.path !== this.active && this.marked.top >= 0;
    this.mark.classList.toggle("gliding", glide);
    this.mark.style.transform = `translateY(${top}px)`;
    this.mark.style.height = `${row.offsetHeight}px`;
    this.mark.classList.add("shown");
    this.el.classList.add("marked");
    this.marked = { path: this.active, top };
  }

  focus(): void {
    (this.tree.querySelector<HTMLElement>("[tabindex='0']") ?? this.tree).focus();
  }

  private onKey(e: KeyboardEvent): void {
    const items = [...this.tree.querySelectorAll<HTMLElement>("li[role=treeitem]")];
    const cur = (document.activeElement as HTMLElement | null)?.closest<HTMLElement>("li[role=treeitem]");
    const i = cur ? items.indexOf(cur) : -1;
    const go = (j: number) => {
      const el = items[Math.max(0, Math.min(items.length - 1, j))];
      if (!el) return;
      items.forEach((x) => x.setAttribute("tabindex", "-1"));
      el.setAttribute("tabindex", "0");
      this.focusPath = el.dataset.path ?? null;
      el.focus();
    };
    const path = cur?.dataset.path;
    const isFolder = cur?.dataset.folder !== undefined;
    switch (e.key) {
      case "ArrowDown":
        go(i + 1);
        break;
      case "ArrowUp":
        go(i - 1);
        break;
      case "Home":
        go(0);
        break;
      case "End":
        go(items.length - 1);
        break;
      case "ArrowRight":
        if (path && isFolder) {
          if (!this.expanded.has(path)) {
            this.focusPath = path;
            this.toggle(path, true);
            this.focus();
          } else go(i + 1);
        }
        break;
      case "ArrowLeft":
        if (path && isFolder && this.expanded.has(path)) {
          this.focusPath = path;
          this.toggle(path, false);
          this.focus();
        } else if (path?.includes("/")) {
          const parent = path.slice(0, path.lastIndexOf("/"));
          go(items.findIndex((x) => x.dataset.path === parent));
        }
        break;
      case "Enter":
      case " ":
        if (!path) return;
        if (isFolder) {
          this.focusPath = path;
          this.toggle(path);
          this.focus();
        } else this.host.open(path, e.ctrlKey || e.metaKey);
        break;
      case "ContextMenu":
      case "F10":
        if (e.key === "F10" && !e.shiftKey) return;
        if (path && cur) {
          const r = cur.getBoundingClientRect();
          this.host.menu(path, isFolder, r.left + 20, r.bottom);
        }
        break;
      default:
        return;
    }
    e.preventDefault();
  }
}
