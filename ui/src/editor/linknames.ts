// What a wikilink shows in the editor: the note's name ("Plan Atlas"), not
// the path written in the file ("Projets/Atlas/Plan Atlas"), unless another
// file has the same name. The file itself is never changed. The rules follow
// the Rust resolver (Index::resolve_id), so the editor and the reading view
// agree on which links lead somewhere.

const fold = (s: string): string => s.normalize("NFC").toLowerCase();
const fileName = (p: string): string => p.slice(p.lastIndexOf("/") + 1);
const stem = (p: string): string => fileName(p).replace(/\.md$/i, "");
const dir = (p: string): string => (p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "");

/** Files by every name a link may use for them (the note's stem and file name). */
export class LinkNames {
  private byName = new Map<string, string[]>();
  private paths: Set<string>;

  constructor(files: readonly string[]) {
    this.paths = new Set(files);
    for (const p of files) {
      const keys = new Set([fold(fileName(p))]);
      if (/\.md$/i.test(p)) keys.add(fold(stem(p)));
      for (const k of keys) {
        const list = this.byName.get(k);
        if (list) list.push(p);
        else this.byName.set(k, [p]);
      }
    }
  }

  /** Vault path a link target leads to, or null when no file answers to it. */
  resolve(target: string, from = ""): string | null {
    let t = target.trim().replace(/^(\.\/)+/, "");
    if (!t) return from || null;
    const exact = (p: string): string | null => (this.paths.has(p) ? p : this.paths.has(`${p}.md`) ? `${p}.md` : null);
    if (t.startsWith("/")) {
      const hit = exact(t.replace(/^\/+/, ""));
      if (hit) return hit;
      t = t.replace(/^\/+/, "");
    }
    if (t.startsWith("../")) {
      const parts = dir(from).split("/").filter(Boolean);
      for (const seg of t.split("/")) {
        if (seg === "..") parts.pop();
        else if (seg !== ".") parts.push(seg);
      }
      const hit = exact(parts.join("/"));
      if (hit) return hit;
    }
    const direct = exact(t);
    if (direct) return direct;
    const key = fold(fileName(t.replace(/\/+$/, "")));
    const ft = fold(t);
    const ftMd = ft.endsWith(".md") ? ft : `${ft}.md`;
    const hasDir = ft.includes("/");
    let best: string | null = null;
    for (const p of this.byName.get(key) ?? []) {
      const fp = fold(p);
      const ok = hasDir ? [ft, ftMd].some((s) => fp === s || fp.endsWith(`/${s}`)) : fold(fileName(p)) === ft || (/\.md$/i.test(p) && fold(stem(p)) === ft);
      if (ok && (best === null || better(p, best, dir(from)))) best = p;
    }
    return best;
  }

  /** True when several files answer to the last part of `target`. */
  shared(target: string): boolean {
    return (this.byName.get(fold(fileName(target.trim().replace(/\/+$/, "")))) ?? []).length > 1;
  }

  /** Text a link without its own words shows for `target`. */
  label(target: string): string {
    const t = target.trim().replace(/\/+$/, "");
    const last = fileName(t);
    const shown = last.length === t.length || this.shared(t) ? t : last;
    return shown.replace(/\.md$/i, "");
  }
}

/** Same folder as the source first, then fewer folders, then shorter, then by name. */
function better(a: string, b: string, from: string): boolean {
  const sa = dir(a) === from;
  const sb = dir(b) === from;
  if (sa !== sb) return sa;
  const da = a.split("/").length;
  const db = b.split("/").length;
  if (da !== db) return da < db;
  if (a.length !== b.length) return a.length < b.length;
  return a < b;
}
