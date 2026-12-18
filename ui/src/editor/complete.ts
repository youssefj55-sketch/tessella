// Autocompletion of [[links]] (note names, then #headings), #tags and
// frontmatter-free property names.

import { pickedCompletion, type Completion, type CompletionContext, type CompletionResult } from "@codemirror/autocomplete";
import type { EditorView } from "@codemirror/view";
import { rank } from "../fuzzy";
import { basename } from "../ui/dom";

export interface CompletionSource {
  notes(): string[];
  tags(): string[];
  headings(path: string): Promise<string[]>;
  /** Link text to insert for a note: shortest unambiguous name. */
  linkText(path: string): string;
  /** Every alias with its note, as [alias, path]: a pick inserts [[note|alias]]. */
  aliases?(): [string, string][];
}

/** What a pick inserts. When the brackets are already closed after the cursor,
 * the cursor lands after them, so typing goes on outside the link. */
function linkApply(text: string, closing: string): Completion["apply"] {
  if (closing) return `${text}${closing}`;
  return (view: EditorView, completion: Completion, from: number, to: number) => {
    view.dispatch({
      changes: { from, to, insert: text },
      selection: { anchor: from + text.length + 2 },
      annotations: pickedCompletion.of(completion),
      userEvent: "input.complete",
    });
  };
}

const foldText = (s: string): string => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

/**
 * Whether a link suggestion is close enough to what was typed: the name holds
 * the typed text as it is, or each typed word starts a word of the name.
 * Letters scattered across a long name ("Hom" in "…très long…") do not count.
 */
export function closeMatch(typed: string, name: string): boolean {
  const q = foldText(typed).trim().replace(/\s+/g, " ");
  if (!q) return true;
  const n = foldText(name);
  if (n.includes(q)) return true;
  const words = n.split(/[\s\-_/.:()[\],;'’"]+/).filter(Boolean);
  return q.split(" ").every((w) => words.some((x) => x.startsWith(w)));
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
      const options: Completion[] = rank(q, heads, (x) => x).slice(0, 50).map(({ item }) => ({ label: item, apply: linkApply(item, closing), type: "text" }));
      return { from: from + hash + 1, options, filter: false };
    }
    if (typed.includes("|")) return null;
    const notes = src.notes();
    const ranked = rank(typed, notes, (p) => p.replace(/\.md$/, ""))
      .filter(({ item }) => closeMatch(typed, item.replace(/\.md$/, "")))
      .slice(0, 60);
    const options: Completion[] = ranked.map(({ item, match }) => ({
      label: basename(item),
      detail: item.includes("/") ? item.slice(0, item.lastIndexOf("/")) : undefined,
      apply: linkApply(src.linkText(item), closing),
      boost: Math.max(-99, Math.min(99, Math.round(match.score / 10))),
      type: item.endsWith(".md") ? "text" : "file",
    }));
    const aliases = typed.trim() && src.aliases ? rank(typed, src.aliases(), ([alias]) => alias).filter(({ item: [alias] }) => closeMatch(typed, alias)).slice(0, 20) : [];
    for (const { item: [alias, path], match } of aliases) {
      options.push({
        label: alias,
        detail: `→ ${basename(path)}`,
        apply: linkApply(`${src.linkText(path)}|${alias}`, closing),
        boost: Math.max(-99, Math.min(99, Math.round(match.score / 10))) - 1,
        type: "text",
      });
    }
    // With filter off, the list keeps this array's order: notes and aliases are
    // ranked together, so an alias that matches well is not left below a poor note match.
    options.sort((a, b) => (b.boost ?? 0) - (a.boost ?? 0));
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
