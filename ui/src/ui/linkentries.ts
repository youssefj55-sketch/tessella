// What the links panel shows, worked out from the raw links: one entry per
// linked file, with its headings and blocks under it, and excerpts read as text
// (no "[[ ]]", "!", "#^" or ".md"), the cited name marked.

import type { OutLink } from "../api";
import { basename, dirname, extension, shownName } from "./dom";

export type EntryKind = "note" | "image" | "pdf" | "file";

export interface OutSub {
  kind: "heading" | "block";
  /** What is shown: the heading's text, or the block's name. */
  label: string;
  /** The link's subpath, to open it. */
  sub: string;
}

export interface OutEntry {
  /** The resolved path, or the target as written when the note does not exist. */
  path: string;
  exists: boolean;
  kind: EntryKind;
  title: string;
  folder: string;
  subs: OutSub[];
}

const IMAGE = new Set(["png", "jpg", "jpeg", "gif", "webp", "svg", "bmp", "avif"]);

export function kindOf(path: string): EntryKind {
  const ext = extension(path).toLowerCase();
  if (ext === "" || ext === "md") return "note";
  if (IMAGE.has(ext)) return "image";
  if (ext === "pdf") return "pdf";
  return "file";
}

/** One entry per linked file, in the order the note first links to it. */
export function outgoingEntries(links: OutLink[]): OutEntry[] {
  const byKey = new Map<string, OutEntry>();
  for (const l of links) {
    const raw = l.resolved ?? l.target;
    const key = l.resolved ?? l.target.replace(/\.md$/i, "").toLowerCase();
    let e = byKey.get(key);
    if (!e) {
      const kind = kindOf(raw);
      const name = raw.slice(raw.lastIndexOf("/") + 1);
      e = {
        path: l.resolved ?? (kind === "note" && !raw.toLowerCase().endsWith(".md") ? `${raw}.md` : raw),
        exists: l.resolved !== null,
        kind,
        // The entry's icon gives the type, so the name drops its extension.
        title: kind === "note" ? basename(name) : shownName(name),
        folder: dirname(raw),
        subs: [],
      };
      byKey.set(key, e);
    }
    if (l.subpath && !e.subs.some((s) => s.sub === l.subpath)) e.subs.push(subOf(l.subpath));
  }
  return [...byKey.values()];
}

function subOf(sub: string): OutSub {
  if (sub.startsWith("^")) return { kind: "block", label: sub.slice(1), sub };
  // A nested heading path ("Plan#Jalons") reads as its last heading.
  const parts = sub.split("#").filter((p) => p.trim() !== "");
  return { kind: "heading", label: parts[parts.length - 1] ?? sub, sub };
}

export interface Piece {
  text: string;
  /** The name the excerpt cites: drawn stronger. */
  cited: boolean;
}

/** Leading Markdown marks of a line: lists, tasks, quotes, callout heads, headings. */
const LEAD = /^\s*(?:>\s*)*(?:\[![^\]]*\][+-]?\s*)?(?:#{1,6}\s+|[-*+]\s+(?:\[.\]\s+)?|\d+[.)]\s+(?:\[.\]\s+)?)?/;

/**
 * An excerpt as text: links read as what they show, the ones to `names` (the
 * note's name, path and aliases, any case) marked as cited, and nothing but
 * spaces and punctuation around them means there is nothing to show: null.
 */
export function excerpt(context: string, names: string[]): Piece[] | null {
  const wanted = new Set(names.map((n) => n.replace(/\.md$/i, "").toLowerCase()));
  const line = context.replace(LEAD, "");
  const pieces: Piece[] = [];
  const push = (text: string, cited: boolean) => {
    if (!text) return;
    const last = pieces[pieces.length - 1];
    if (last && last.cited === cited) last.text += text;
    else pieces.push({ text, cited });
  };
  const re = /!?\[\[([^\]|]+?)(?:\|([^\]]*))?\]\]|!?\[([^\]]*)\]\(([^)]*)\)/g;
  let at = 0;
  let any = false;
  for (let m = re.exec(line); m; m = re.exec(line)) {
    push(plain(line.slice(at, m.index)), false);
    at = m.index + m[0].length;
    if (m[1] !== undefined) {
      const [target = "", sub = ""] = m[1].split("#");
      const t = target.trim().replace(/\.md$/i, "");
      const name = t.slice(t.lastIndexOf("/") + 1);
      const shown = m[2]?.trim() || (name || sub.replace(/^\^/, ""));
      const cited = wanted.has(t.toLowerCase()) || wanted.has(name.toLowerCase());
      push(shown, cited);
      any ||= cited;
    } else {
      const href = decodeURI(m[4] ?? "").replace(/\.md$/i, "");
      const cited = wanted.has(href.toLowerCase()) || wanted.has(href.slice(href.lastIndexOf("/") + 1).toLowerCase());
      push(m[3] ?? "", cited);
      any ||= cited;
    }
  }
  push(plain(line.slice(at)), false);
  if (!any) markNames(pieces, names);
  const rest = pieces.filter((p) => !p.cited).map((p) => p.text).join("");
  if (!/[\p{L}\p{N}]/u.test(rest)) return null;
  return trimEnds(pieces);
}

/** Inline marks that read as noise in an excerpt: emphasis, code, highlights, comments. */
function plain(s: string): string {
  return s
    .replace(/%%.*?%%/g, "")
    .replace(/\*\*|__|==|~~|`/g, "")
    .replace(/(^|[^\p{L}\p{N}])[*_](?=\S)|(?<=\S)[*_](?=$|[^\p{L}\p{N}])/gu, "$1");
}

/** For unlinked mentions: the name written as plain words, marked where it appears. */
function markNames(pieces: Piece[], names: string[]): void {
  const words = names.map((n) => n.slice(n.lastIndexOf("/") + 1).replace(/\.md$/i, "")).filter((n) => n.length > 1);
  if (!words.length) return;
  const esc = words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
  const re = new RegExp(`(${esc})`, "giu");
  const out: Piece[] = [];
  for (const p of pieces) {
    if (p.cited) {
      out.push(p);
      continue;
    }
    for (const [i, part] of p.text.split(re).entries()) if (part) out.push({ text: part, cited: i % 2 === 1 });
  }
  pieces.splice(0, pieces.length, ...out);
}

function trimEnds(pieces: Piece[]): Piece[] {
  if (pieces.length) {
    pieces[0]!.text = pieces[0]!.text.trimStart();
    pieces[pieces.length - 1]!.text = pieces[pieces.length - 1]!.text.trimEnd();
  }
  return pieces.filter((p) => p.text !== "");
}

/**
 * A source line as it reads, for search results: link targets, "!", "#^",
 * ".md", emphasis marks, comments and block ids hidden. Each character kept
 * comes with its index in `line` (-1 for the " › " put between a note and its
 * heading), so the highlights of the match follow the text.
 */
export function readable(line: string): { text: string; from: number[] } {
  let text = "";
  const from: number[] = [];
  const keep = (a: number, b: number) => {
    for (let i = a; i < b; i++) {
      text += line[i];
      from.push(i);
    }
  };
  const put = (s: string) => {
    text += s;
    for (let i = 0; i < s.length; i++) from.push(-1);
  };
  const re =
    /%%.*?%%|!?\[\[([^\]|]+?)(?:\|([^\]]*))?\]\]|!?\[([^\]]*)\]\(([^)]*)\)|\*\*|__|==|~~|`|\s\^[\w-]+\s*$|(?<=^|[^\p{L}\p{N}])[*_](?=\S)|(?<=\S)[*_](?=$|[^\p{L}\p{N}])/gu;
  let at = LEAD.exec(line)?.[0].length ?? 0;
  re.lastIndex = at;
  for (let m = re.exec(line); m; m = re.exec(line)) {
    keep(at, m.index);
    at = m.index + m[0].length;
    const bang = m[0].startsWith("!") ? 1 : 0;
    if (m[1] !== undefined) {
      const inner = m.index + bang + 2;
      if (m[2] !== undefined && m[2].trim()) {
        const bar = m.index + m[0].indexOf("|") + 1;
        keep(bar, bar + m[2].length);
        continue;
      }
      const hash = m[1].indexOf("#");
      const target = hash < 0 ? m[1] : m[1].slice(0, hash);
      const nameStart = inner + target.lastIndexOf("/") + 1;
      const nameEnd = inner + target.length - (/\.md$/i.test(target) ? 3 : 0);
      keep(nameStart, nameEnd);
      if (hash >= 0) {
        const sub = inner + hash + 1;
        if (line[sub] === "^") {
          if (nameEnd === nameStart) keep(sub + 1, inner + m[1].length);
        } else {
          if (nameEnd > nameStart) put(" › ");
          keep(sub, inner + m[1].length);
        }
      }
    } else if (m[3] !== undefined) {
      const start = m.index + bang + 1;
      keep(start, start + m[3].length);
    }
  }
  keep(at, line.length);
  let a = 0;
  let b = text.length;
  while (a < b && /\s/.test(text[a]!)) a++;
  while (b > a && /\s/.test(text[b - 1]!)) b--;
  if (a === b) return { text: line, from: [...line].map((_, i) => i) };
  return { text: text.slice(a, b), from: from.slice(a, b) };
}
