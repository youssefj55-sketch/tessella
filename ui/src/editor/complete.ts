// Autocompletion of [[links]] (note names, then #headings), #tags and
// frontmatter-free property names.

import type { Completion, CompletionContext, CompletionResult } from "@codemirror/autocomplete";
import { rank } from "../fuzzy";
import { basename } from "../ui/dom";

export interface CompletionSource {
  notes(): string[];
  tags(): string[];
  headings(path: string): Promise<string[]>;
  /** Link text to insert for a note: shortest unambiguous name. */
  linkText(path: string): string;
}

export function linkCompletion(src: CompletionSource) {
  return async (cx: CompletionContext): Promise<CompletionResult | null> => {
    const before = cx.matchBefore(/!?\[\[[^\]\n[]*$/);
    if (!before) return null;
    const open = before.text.indexOf("[[") + 2;
    const typed = before.text.slice(open);
    const from = before.from + open;
    const hash = typed.indexOf("#");
    const closing = cx.state.sliceDoc(cx.pos, cx.pos + 2) === "]]" ? "" : "]]";
    if (hash >= 0) {
      const target = typed.slice(0, hash);
      const notes = src.notes();
      const path = target ? notes.find((p) => p === `${target}.md` || basename(p) === target || p === target) : undefined;
      if (target && !path) return null;
      const heads = path ? await src.headings(path) : [];
      const q = typed.slice(hash + 1);
      const options: Completion[] = rank(q, heads, (x) => x).slice(0, 50).map(({ item }) => ({ label: item, apply: `${item}${closing}`, type: "text" }));
      return { from: from + hash + 1, options, filter: false };
    }
    if (typed.includes("|")) return null;
    const notes = src.notes();
    const ranked = rank(typed, notes, (p) => p.replace(/\.md$/, "")).slice(0, 60);
    const options: Completion[] = ranked.map(({ item, match }) => ({
      label: basename(item),
      detail: item.includes("/") ? item.slice(0, item.lastIndexOf("/")) : undefined,
      apply: `${src.linkText(item)}${closing}`,
      boost: Math.max(-99, Math.min(99, Math.round(match.score / 10))),
      type: item.endsWith(".md") ? "text" : "file",
    }));
    return { from, options, filter: false };
  };
}

export function tagCompletion(src: CompletionSource) {
  return (cx: CompletionContext): CompletionResult | null => {
    const m = cx.matchBefore(/(^|[\s(,;])#[\p{L}\p{N}_\-/]*$/u);
    if (!m) return null;
    const hashAt = m.from + m.text.indexOf("#");
    const line = cx.state.doc.lineAt(cx.pos);
    if (hashAt === line.from && /^#+$/.test(m.text.trim()) && !cx.explicit) return null;
    const q = cx.state.sliceDoc(hashAt + 1, cx.pos);
    const options = rank(q, src.tags(), (x) => x)
      .slice(0, 50)
      .map(({ item }) => ({ label: item, type: "keyword" }));
    return { from: hashAt + 1, options, filter: false };
  };
}
