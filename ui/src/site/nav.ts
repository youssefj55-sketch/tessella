// The list of published notes beside every page, as a folder tree. Folders
// are filled when opened, so a site of 100 000 notes stays light.

import { loadScript, siteRoot } from "./load";
import { strings } from "./strings";

interface Folder {
  name: string;
  folders: Map<string, Folder>;
  notes: [string, string][];
}

export function buildTree(entries: [string, string][]): Folder {
  const root: Folder = { name: "", folders: new Map(), notes: [] };
  for (const [path, url] of entries) {
    const parts = path.split("/");
    let f = root;
    for (const p of parts.slice(0, -1)) {
      let next = f.folders.get(p);
      if (!next) {
        next = { name: p, folders: new Map(), notes: [] };
        f.folders.set(p, next);
      }
      f = next;
    }
    f.notes.push([parts[parts.length - 1]!, url]);
  }
  return root;
}

function list(folder: Folder, current: string, depth: number): HTMLUListElement {
  const ul = document.createElement("ul");
  ul.className = "nav-list";
  const names = [...folder.folders.keys()].sort((a, b) => a.localeCompare(b));
  for (const name of names) {
    const sub = folder.folders.get(name)!;
    const li = document.createElement("li");
    const det = document.createElement("details");
    const sum = document.createElement("summary");
    sum.textContent = name;
    det.append(sum);
    const contains = (f: Folder): boolean => f.notes.some(([, u]) => u === current) || [...f.folders.values()].some(contains);
    const fill = () => {
      if (!det.dataset.filled) {
        det.dataset.filled = "1";
        det.append(list(sub, current, depth + 1));
      }
    };
    if (contains(sub)) {
      det.open = true;
      fill();
    }
    det.addEventListener("toggle", fill);
    li.append(det);
    ul.append(li);
  }
  for (const [name, url] of folder.notes.sort((a, b) => a[0].localeCompare(b[0]))) {
    const li = document.createElement("li");
    const a = document.createElement("a");
    a.href = siteRoot() + url.split("/").map(encodeURIComponent).join("/");
    a.textContent = name;
    if (url === current) a.setAttribute("aria-current", "page");
    li.append(a);
    ul.append(li);
  }
  return ul;
}

export async function setupNav(): Promise<void> {
  const nav = document.querySelector<HTMLElement>(".site-nav");
  const toggle = document.querySelector<HTMLButtonElement>(".nav-toggle");
  if (toggle && nav) {
    toggle.textContent = strings().menu;
    toggle.addEventListener("click", () => {
      const open = !document.body.classList.contains("nav-open");
      document.body.classList.toggle("nav-open", open);
      toggle.setAttribute("aria-expanded", String(open));
    });
  }
  if (!nav) return;
  try {
    await loadScript("nav-data.js");
  } catch {
    return; // The link to the list of all notes stays.
  }
  const entries = window.TESSELLA_NAV ?? [];
  const tree = list(buildTree(entries), document.body.dataset.page ?? "", 0);
  nav.append(tree);
  nav.querySelector<HTMLElement>('[aria-current="page"]')?.scrollIntoView?.({ block: "nearest" });
}
