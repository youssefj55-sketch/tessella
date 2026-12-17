// Small DOM helpers. Text is always set with textContent, never innerHTML;
// the only HTML inserted as markup is what the Rust side has sanitized.

type Child = Node | string | null | undefined | false;
type Attrs = Record<string, string | number | boolean | null | undefined | EventListener>;

export function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Attrs = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === null || v === undefined || v === false) continue;
    if (typeof v === "function") {
      el.addEventListener(k.replace(/^on/, "").toLowerCase(), v);
    } else if (k === "class") {
      el.className = String(v);
    } else if (v === true) {
      el.setAttribute(k, "");
    } else {
      el.setAttribute(k, String(v));
    }
  }
  append(el, ...children);
  return el;
}

export function append(el: Element, ...children: Child[]): void {
  for (const c of children) {
    if (c === null || c === undefined || c === false) continue;
    el.append(typeof c === "string" ? document.createTextNode(c) : c);
  }
}

export function clear(el: Element): void {
  while (el.firstChild) el.firstChild.remove();
}

/** Text with the characters at `positions` (code point indices) wrapped in <mark>. */
export function highlighted(text: string, positions: Iterable<number>): DocumentFragment {
  const set = new Set(positions);
  const frag = document.createDocumentFragment();
  let run = "";
  let marked = false;
  let i = 0;
  const flush = () => {
    if (!run) return;
    frag.append(marked ? h("mark", {}, run) : document.createTextNode(run));
    run = "";
  };
  for (const ch of text) {
    const m = set.has(i);
    if (m !== marked) {
      flush();
      marked = m;
    }
    run += ch;
    i++;
  }
  flush();
  return frag;
}

/** Text with UTF-8 byte ranges (as produced by the Rust index) wrapped in <mark>. */
export function highlightedBytes(text: string, spans: [number, number][]): DocumentFragment {
  const enc = new TextEncoder();
  const positions: number[] = [];
  let byte = 0;
  let cp = 0;
  for (const ch of text) {
    const len = enc.encode(ch).length;
    if (spans.some(([s, e]) => byte >= s && byte < e)) positions.push(cp);
    byte += len;
    cp++;
  }
  return highlighted(text, positions);
}

/**
 * A search hit's line as it reads (see `readable`), with the characters of
 * the UTF-8 byte ranges `spans` wrapped in <mark>.
 */
export function highlightedReadable(line: string, spans: [number, number][], readable: (l: string) => { text: string; from: number[] }): DocumentFragment {
  const enc = new TextEncoder();
  const hit = new Set<number>();
  let byte = 0;
  let i = 0;
  for (const ch of line) {
    const on = spans.some(([s, e]) => byte >= s && byte < e);
    if (on) for (let k = 0; k < ch.length; k++) hit.add(i + k);
    byte += enc.encode(ch).length;
    i += ch.length;
  }
  const r = readable(line);
  const frag = document.createDocumentFragment();
  let run = "";
  let marked = false;
  const flush = () => {
    if (!run) return;
    frag.append(marked ? h("mark", {}, run) : document.createTextNode(run));
    run = "";
  };
  for (let k = 0; k < r.text.length; k++) {
    const m = hit.has(r.from[k] ?? -1);
    if (m !== marked) {
      flush();
      marked = m;
    }
    run += r.text[k];
  }
  flush();
  return frag;
}

export function basename(path: string): string {
  const name = path.slice(path.lastIndexOf("/") + 1);
  return name.endsWith(".md") ? name.slice(0, -3) : name;
}

/**
 * A file's name as shown next to its type: without its extension, which
 * `typeBadge` shows instead (notes have no badge and no ".md").
 */
export function shownName(path: string): string {
  const name = path.slice(path.lastIndexOf("/") + 1);
  const i = name.lastIndexOf(".");
  return i > 0 ? name.slice(0, i) : name;
}

/** The small type badge ("PNG", "CANVAS") for any file that is not a note. */
export function typeBadge(path: string): HTMLElement | null {
  const ext = extension(path);
  return ext && ext !== "md" ? h("span", { class: "tree-ext" }, ext) : null;
}

export function dirname(path: string): string {
  const i = path.lastIndexOf("/");
  return i < 0 ? "" : path.slice(0, i);
}

export function extension(path: string): string {
  const name = path.slice(path.lastIndexOf("/") + 1);
  const i = name.lastIndexOf(".");
  return i <= 0 ? "" : name.slice(i + 1).toLowerCase();
}
