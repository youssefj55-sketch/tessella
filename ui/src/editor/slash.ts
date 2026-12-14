// Slash commands (F49): typing "/" at the start of a line or after a space
// offers blocks to insert and the app's commands. The typed "/word" is removed
// before the choice runs.

import { snippet, type Completion, type CompletionContext, type CompletionResult } from "@codemirror/autocomplete";
import { syntaxTree } from "@codemirror/language";
import { Facet } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { rank } from "../fuzzy";
import { t } from "../i18n";

/** An app command offered after "/". */
export interface SlashCommand {
  id: string;
  name: string;
  run(): void | Promise<void>;
}

export const slashCommands = Facet.define<() => SlashCommand[], () => SlashCommand[]>({ combine: (v) => v[0] ?? (() => []) });

/** Blocks inserted as snippets; ${} marks where the cursor goes, ${n} a field. */
const BLOCKS: [string, string][] = [
  ["h1", "# ${}"],
  ["h2", "## ${}"],
  ["h3", "### ${}"],
  ["bullet", "- ${}"],
  ["numbered", "1. ${}"],
  ["task", "- [ ] ${}"],
  ["quote", "> ${}"],
  ["callout", "> [!note] ${title}\n> ${}"],
  ["code", "```${lang}\n${}\n```"],
  ["math", "$$\n${}\n$$"],
  ["mermaid", "```mermaid\nflowchart LR\n  A --> ${B}\n```"],
  ["table", "| ${Column 1} | ${Column 2} |\n| --- | --- |\n| ${} |  |"],
  ["query", "```tql\nLIST FROM ${#tag}\n```"],
  ["rule", "---\n${}"],
  ["footnote", "[^${1}]"],
  ["comment", "%% ${} %%"],
  ["highlight", "==${}=="],
];

function today(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function inCode(cx: CompletionContext): boolean {
  for (let n: ReturnType<ReturnType<typeof syntaxTree>["resolveInner"]> | null = syntaxTree(cx.state).resolveInner(cx.pos, -1); n; n = n.parent) {
    if (/Code|Comment|HTMLBlock|Frontmatter/.test(n.name)) return true;
  }
  return false;
}

function remove(view: EditorView, from: number, to: number): void {
  view.dispatch({ changes: { from, to }, selection: { anchor: from } });
}

export function slashCompletion(cx: CompletionContext): CompletionResult | null {
  const before = cx.matchBefore(/(?:^|[ \t])\/[\p{L}\p{N}-]*$/u);
  if (!before) return null;
  const slash = before.text.lastIndexOf("/");
  const from = before.from + slash;
  if (inCode(cx)) return null;
  const query = before.text.slice(slash + 1);
  const blocks: Completion[] = [
    ...BLOCKS.map(([id, text]) => ({ label: t(`slash.${id}`), detail: id, type: "keyword", apply: snippet(text) })),
    { label: t("slash.date"), detail: today(), type: "keyword", apply: (v: EditorView, _c: Completion, f: number, to: number) => v.dispatch({ changes: { from: f, to, insert: today() }, selection: { anchor: f + 10 } }) },
  ];
  const cmds: Completion[] = cx.state.facet(slashCommands)().map((c) => ({
    label: c.name,
    type: "function",
    apply: (v: EditorView, _c: Completion, f: number, to: number) => {
      remove(v, f, to);
      void c.run();
    },
  }));
  const all = [...blocks, ...cmds];
  const ranked = query ? rank(query, all, (c) => `${c.label} ${c.detail ?? ""}`) : all.map((item) => ({ item }));
  return { from, options: ranked.slice(0, 80).map(({ item }, i) => ({ ...item, boost: -i / 100 })), filter: false };
}
