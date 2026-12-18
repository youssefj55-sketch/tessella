// The search box of the published site: opened with its button, "/" or
// Ctrl+K, results update as one types, arrows and Enter pick one.

import { loadScript, siteRoot } from "./load";
import { prepare, search, shardFile, shardKey, snippet, terms, wordHits, type Doc, type WordShard } from "./text";
import { strings } from "./strings";
import { icon } from "../ui/icons";

let docs: Doc[] | null = null;
const wordCache = new Map<string, Set<number>>();

/**
 * On large sites, the notes whose text past its start holds a word that
 * starts with each query term; the shards are loaded as needed.
 */
async function moreHits(ts: string[]): Promise<(t: string) => Set<number> | undefined> {
  if (!window.TESSELLA_SEARCH_WORDS) return () => undefined;
  await Promise.all(
    ts.map(async (t) => {
      const key = shardKey(t);
      if (!key || wordCache.has(t)) return;
      try {
        await loadScript(`words/${shardFile(key)}.js`);
      } catch {
        // No note has a word starting with these two characters.
      }
      const shard: WordShard | undefined = window.TESSELLA_WORDS?.[key];
      wordCache.set(t, shard ? wordHits(shard, t) : new Set());
    }),
  );
  return (t) => wordCache.get(t);
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

export function setupSearch(): void {
  const slot = document.querySelector<HTMLElement>(".site-search");
  if (!slot || document.body.dataset.search === "false") return;
  const s = strings();
  const open = el("button", "search-open", s.search);
  open.type = "button";
  open.setAttribute("aria-haspopup", "dialog");
  open.append(el("kbd", undefined, "/"));
  slot.append(open);

  const overlay = el("div", "search-overlay");
  overlay.hidden = true;
  const box = el("div", "search-dialog");
  box.setAttribute("role", "dialog");
  box.setAttribute("aria-modal", "true");
  box.setAttribute("aria-label", s.search);
  const input = el("input", "search-input");
  input.type = "search";
  input.placeholder = s.searchPlaceholder;
  input.setAttribute("aria-label", s.searchPlaceholder);
  input.setAttribute("role", "combobox");
  input.setAttribute("aria-expanded", "true");
  input.setAttribute("aria-controls", "search-results");
  input.setAttribute("aria-autocomplete", "list");
  input.autocomplete = "off";
  const close = el("button", "search-close");
  close.append(icon("close"));
  close.type = "button";
  close.setAttribute("aria-label", s.searchClose);
  const status = el("p", "search-status");
  status.setAttribute("role", "status");
  const results = el("ul", "search-results");
  results.id = "search-results";
  results.setAttribute("role", "listbox");
  const row = el("div", "search-row");
  row.append(input, close);
  box.append(row, status, results);
  overlay.append(box);
  document.body.append(overlay);

  let active = -1;
  let timer = 0;
  const items = () => [...results.querySelectorAll<HTMLElement>("[role=option]")];
  const setActive = (i: number) => {
    const all = items();
    if (!all.length) return;
    active = (i + all.length) % all.length;
    all.forEach((o, k) => o.setAttribute("aria-selected", String(k === active)));
    input.setAttribute("aria-activedescendant", all[active]!.id);
    all[active]!.scrollIntoView?.({ block: "nearest" });
  };
  let seq = 0;
  const render = async () => {
    const mine = ++seq;
    if (!docs) return;
    const q = input.value;
    const ts = terms(q);
    const more = ts.length ? await moreHits(ts) : () => undefined;
    if (mine !== seq) return;
    results.replaceChildren();
    active = -1;
    input.removeAttribute("aria-activedescendant");
    if (!ts.length) {
      status.textContent = "";
      return;
    }
    const { hits, total } = search(docs, q, 30, more);
    status.textContent = total ? s.results(total) : s.noResults;
    hits.forEach((h, i) => {
      const li = el("li", "search-hit");
      li.id = `search-hit-${i}`;
      li.setAttribute("role", "option");
      li.setAttribute("aria-selected", "false");
      const a = el("a", "search-title", h.doc.title);
      a.href = siteRoot() + h.doc.url.split("/").map(encodeURIComponent).join("/");
      a.tabIndex = -1;
      const sn = snippet(h.doc.text, ts);
      const p = el("p", "search-snippet");
      let at = 0;
      for (const [x, y] of sn.marks) {
        p.append(sn.text.slice(at, x), el("mark", undefined, sn.text.slice(x, y)));
        at = y;
      }
      p.append(sn.text.slice(at));
      li.append(a, p);
      li.addEventListener("click", () => a.click());
      results.append(li);
    });
  };
  const show = async () => {
    overlay.hidden = false;
    document.body.classList.add("search-shown");
    input.focus();
    if (!docs) {
      status.textContent = s.loading;
      try {
        await loadScript("search-data.js");
        docs = prepare(window.TESSELLA_SEARCH ?? []);
        status.textContent = "";
        await render();
      } catch {
        status.textContent = s.loadFailed;
      }
    }
  };
  const hide = () => {
    overlay.hidden = true;
    document.body.classList.remove("search-shown");
    open.focus();
  };
  open.addEventListener("click", () => void show());
  close.addEventListener("click", hide);
  overlay.addEventListener("mousedown", (e) => {
    if (e.target === overlay) hide();
  });
  input.addEventListener("input", () => {
    window.clearTimeout(timer);
    timer = window.setTimeout(() => void render(), docs && docs.length > 5000 ? 120 : 40);
  });
  input.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActive(active + 1);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive(active - 1);
    } else if (e.key === "Enter") {
      e.preventDefault();
      window.clearTimeout(timer);
      void (async () => {
        if (active < 0) await render();
        items()[Math.max(active, 0)]?.querySelector("a")?.click();
      })();
    }
  });
  box.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      e.preventDefault();
      hide();
    } else if (e.key === "Tab") {
      // Keep the focus inside the dialog.
      e.preventDefault();
      (document.activeElement === input ? close : input).focus();
    }
  });
  document.addEventListener("keydown", (e) => {
    const t = e.target as HTMLElement | null;
    const typing = t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName));
    if (!overlay.hidden) return;
    if ((e.key === "/" && !typing) || (e.key.toLowerCase() === "k" && (e.ctrlKey || e.metaKey))) {
      e.preventDefault();
      void show();
    }
  });
}
