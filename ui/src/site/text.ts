// Search over the published notes, in the reader's browser: accents and case
// are ignored, every word must appear, the title counts most.

export interface Doc {
  url: string;
  title: string;
  heads: string;
  text: string;
  fTitle: string;
  fHeads: string;
  fText: string;
}

export interface Hit {
  doc: Doc;
  score: number;
}

export function fold(s: string): string {
  return s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
}

export function prepare(raw: [string, string, string, string][]): Doc[] {
  return raw.map(([url, title, heads, text]) => ({
    url,
    title,
    heads,
    text,
    fTitle: fold(title),
    fHeads: fold(heads),
    fText: fold(text),
  }));
}

export function terms(query: string): string[] {
  return fold(query)
    .split(/[\s,;:!?()[\]{}"«»]+/u)
    .filter((t) => t.length > 0);
}

function atWordStart(hay: string, i: number): boolean {
  return i === 0 || !/[\p{L}\p{N}]/u.test(hay[i - 1] ?? "");
}

/**
 * Notes found by `query` (every word must appear; the title counts most).
 * `more`, on large sites, gives for a query word the notes whose text past
 * the part kept in `Doc.text` holds a word starting with it.
 */
export function search(docs: Doc[], query: string, limit = 30, more?: (term: string) => Set<number> | undefined): { hits: Hit[]; total: number } {
  const ts = terms(query);
  if (!ts.length) return { hits: [], total: 0 };
  const extra = ts.map((t) => more?.(t));
  const hits: Hit[] = [];
  for (const [n, doc] of docs.entries()) {
    let score = 0;
    let all = true;
    for (const [k, t] of ts.entries()) {
      const it = doc.fTitle.indexOf(t);
      const ih = it < 0 ? doc.fHeads.indexOf(t) : -1;
      const ix = it < 0 && ih < 0 ? doc.fText.indexOf(t) : -1;
      if (it < 0 && ih < 0 && ix < 0) {
        if (extra[k]?.has(n)) {
          score += 2;
          continue;
        }
        all = false;
        break;
      }
      if (it >= 0) score += atWordStart(doc.fTitle, it) ? 12 : 6;
      else if (ih >= 0) score += atWordStart(doc.fHeads, ih) ? 5 : 3;
      else score += atWordStart(doc.fText, ix) ? 2 : 1;
    }
    if (!all) continue;
    if (doc.fTitle === ts.join(" ")) score += 20;
    hits.push({ doc, score });
  }
  hits.sort((a, b) => b.score - a.score || a.doc.title.localeCompare(b.doc.title));
  return { hits: hits.slice(0, limit), total: hits.length };
}

/**
 * A short passage of `text` around the first of `ts`, with the matched
 * ranges (code unit offsets into the passage) to highlight.
 */
export function snippet(text: string, ts: string[], width = 160): { text: string; marks: [number, number][] } {
  // Fold character by character to map folded offsets back to the text.
  let folded = "";
  const map: number[] = [];
  for (let i = 0; i < text.length; ) {
    const cp = text.codePointAt(i) ?? 0;
    const ch = String.fromCodePoint(cp);
    const f = fold(ch);
    for (let k = 0; k < f.length; k++) map.push(i);
    folded += f;
    i += ch.length;
  }
  map.push(text.length);
  let first = -1;
  for (const t of ts) {
    const i = folded.indexOf(t);
    if (i >= 0 && (first < 0 || i < first)) first = i;
  }
  const at = first < 0 ? 0 : map[first]!;
  let start = Math.max(0, at - Math.floor(width / 3));
  if (start > 0) {
    const sp = text.lastIndexOf(" ", start);
    if (sp >= 0 && at - sp < width / 2) start = sp + 1;
  }
  let end = Math.min(text.length, start + width);
  if (end < text.length) {
    const sp = text.indexOf(" ", end);
    if (sp >= 0 && sp - end < 20) end = sp;
  }
  const piece = text.slice(start, end);
  const marks: [number, number][] = [];
  for (const t of ts) {
    let from = 0;
    for (;;) {
      const i = folded.indexOf(t, from);
      if (i < 0) break;
      from = i + t.length;
      const a = map[i]!;
      const b = map[i + t.length] ?? text.length;
      if (a >= start && b <= end) marks.push([a - start, b - start]);
    }
  }
  marks.sort((x, y) => x[0] - y[0]);
  const merged: [number, number][] = [];
  for (const m of marks) {
    const last = merged[merged.length - 1];
    if (last && m[0] <= last[1]) last[1] = Math.max(last[1], m[1]);
    else merged.push([m[0], m[1]]);
  }
  return { text: (start > 0 ? "…" : "") + piece + (end < text.length ? "…" : ""), marks: merged.map(([a, b]) => (start > 0 ? [a + 1, b + 1] : [a, b])) };
}

/** A shard of the word index: word → note numbers as base-36 differences. */
export type WordShard = Record<string, string>;

/** The first two characters of a folded word: the shard that holds it. */
export function shardKey(term: string): string | null {
  const cs = [...term];
  return cs.length >= 2 ? cs[0]! + cs[1]! : null;
}

/** File name of a shard: its key's UTF-8 bytes in hexadecimal. */
export function shardFile(key: string): string {
  return [...new TextEncoder().encode(key)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function decodeIds(s: string): number[] {
  const out: number[] = [];
  let at = 0;
  for (const part of s.split(",")) {
    at += parseInt(part, 36);
    out.push(at);
  }
  return out;
}

/** Notes holding a word that starts with `term`, from its shard. */
export function wordHits(shard: WordShard, term: string): Set<number> {
  const set = new Set<number>();
  for (const [w, ids] of Object.entries(shard)) if (w.startsWith(term)) for (const id of decodeIds(ids)) set.add(id);
  return set;
}
