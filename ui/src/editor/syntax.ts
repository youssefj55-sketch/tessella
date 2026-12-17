// Markdown syntax extensions for the editor, written for Tessella on top of
// @lezer/markdown: [[wikilinks]] and ![[embeds]], ==highlights==, #tags,
// %%comments%% and $math$. The Rust parser is the reference; these only
// drive highlighting and live preview, so they work on one line at a time.

import type { BlockContext, InlineContext, LeafBlock, LeafBlockParser, MarkdownConfig } from "@lezer/markdown";
import { Tag, tags as t } from "@lezer/highlight";

const BRACKET = 91; // [
const BANG = 33; // !
const EQ = 61; // =
const HASH = 35; // #
const PERCENT = 37; // %
const DOLLAR = 36; // $
const PIPE = 124; // |
const BACKSLASH = 92;

function lineEnd(cx: InlineContext, pos: number): number {
  const nl = cx.slice(pos, cx.end).indexOf("\n");
  return nl < 0 ? cx.end : pos + nl;
}

function wikiLink(cx: InlineContext, next: number, pos: number): number {
  let start: number;
  if (next === BANG) {
    if (cx.char(pos + 1) !== BRACKET || cx.char(pos + 2) !== BRACKET) return -1;
    start = pos + 3;
  } else if (next === BRACKET) {
    if (cx.char(pos + 1) !== BRACKET) return -1;
    start = pos + 2;
  } else {
    return -1;
  }
  const end = lineEnd(cx, start);
  const body = cx.slice(start, end);
  const close = body.indexOf("]]");
  if (close <= 0 || body.slice(0, close).includes("[[")) return -1;
  const inner = start + close;
  const children = [cx.elt("WikiMark", pos, start)];
  let pipe = -1;
  for (let i = start; i < inner; i++) {
    if (cx.char(i) === PIPE && cx.char(i - 1) !== BACKSLASH) {
      pipe = i;
      break;
    }
  }
  if (pipe >= 0) {
    children.push(cx.elt("WikiTarget", start, pipe), cx.elt("WikiMark", pipe, pipe + 1));
    if (pipe + 1 < inner) children.push(cx.elt("WikiAlias", pipe + 1, inner));
  } else {
    children.push(cx.elt("WikiTarget", start, inner));
  }
  children.push(cx.elt("WikiMark", inner, inner + 2));
  return cx.addElement(cx.elt(next === BANG ? "Embed" : "WikiLink", pos, inner + 2, children));
}

function paired(name: string, mark: string, ch: number, width: number) {
  return (cx: InlineContext, next: number, pos: number): number => {
    if (next !== ch) return -1;
    for (let i = 1; i < width; i++) if (cx.char(pos + i) !== ch) return -1;
    if (cx.char(pos + width) === ch) return -1;
    const from = pos + width;
    const end = lineEnd(cx, from);
    const body = cx.slice(from, end);
    const close = body.indexOf(String.fromCharCode(ch).repeat(width));
    if (close <= 0) return -1;
    if (ch === DOLLAR && (/^\s/.test(body) || /\s$/.test(body.slice(0, close)))) return -1;
    const to = from + close;
    return cx.addElement(cx.elt(name, pos, to + width, [cx.elt(mark, pos, from), cx.elt(mark, to, to + width)]));
  };
}

const TAG_CHAR = /[\p{L}\p{N}_\-/]/u;

function tag(cx: InlineContext, next: number, pos: number): number {
  if (next !== HASH) return -1;
  const before = pos > cx.offset ? cx.slice(pos - 1, pos) : " ";
  if (!/[\s(,;]/.test(before) && pos !== cx.offset) return -1;
  let end = pos + 1;
  let sawNonDigit = false;
  const text = cx.slice(pos + 1, Math.min(cx.end, pos + 200));
  for (const ch of text) {
    if (!TAG_CHAR.test(ch)) break;
    if (!/\d/.test(ch)) sawNonDigit = true;
    end += ch.length;
  }
  if (end === pos + 1 || !sawNonDigit) return -1;
  return cx.addElement(cx.elt("Tag", pos, end, [cx.elt("TagMark", pos, pos + 1)]));
}

function blockMath(cx: InlineContext, next: number, pos: number): number {
  if (next !== DOLLAR || cx.char(pos + 1) !== DOLLAR) return -1;
  const close = cx.slice(pos + 2, cx.end).indexOf("$$");
  if (close < 0) return -1;
  const to = pos + 2 + close;
  return cx.addElement(cx.elt("BlockMath", pos, to + 2, [cx.elt("MathMark", pos, pos + 2), cx.elt("MathMark", to, to + 2)]));
}

/** Highlighting tag for #tags (Markdown already uses labelName for a code
 * block's language, which must not look like a tag). */
export const hashtag = Tag.define();

/** A task marked with any other character than a space or x, such as
 * `- [/] doing` or `- [-] dropped`: done, as Obsidian counts it. GFM's own
 * parser only knows `[ ]` and `[x]`, so the line would show its raw markup. */
class AnyTaskParser implements LeafBlockParser {
  nextLine(): boolean {
    return false;
  }
  finish(cx: BlockContext, leaf: LeafBlock): boolean {
    cx.addLeafElement(
      leaf,
      cx.elt("Task", leaf.start, leaf.start + leaf.content.length, [cx.elt("TaskMarker", leaf.start, leaf.start + 3), ...cx.parser.parseInline(leaf.content.slice(3), leaf.start + 3)]),
    );
    return true;
  }
}

export const tessellaMarkdown: MarkdownConfig = {
  parseBlock: [
    {
      name: "AnyTask",
      leaf: (cx, leaf) => (/^\[[^\s[\]xX]\][ \t]/u.test(leaf.content) && cx.parentType().name === "ListItem" ? new AnyTaskParser() : null),
      before: "TaskList",
    },
  ],
  defineNodes: [
    { name: "WikiLink", style: t.link },
    { name: "Embed", style: t.link },
    { name: "WikiMark", style: t.processingInstruction },
    { name: "WikiTarget", style: t.link },
    { name: "WikiAlias", style: t.link },
    { name: "Highlight", style: t.special(t.emphasis) },
    { name: "HighlightMark", style: t.processingInstruction },
    { name: "Tag", style: hashtag },
    { name: "TagMark", style: hashtag },
    { name: "Comment", style: t.comment },
    { name: "CommentMark", style: t.comment },
    { name: "InlineMath", style: t.special(t.string) },
    { name: "BlockMath", style: t.special(t.string) },
    { name: "MathMark", style: t.processingInstruction },
  ],
  parseInline: [
    { name: "WikiLink", parse: wikiLink, before: "Link" },
    { name: "Highlight", parse: paired("Highlight", "HighlightMark", EQ, 2) },
    { name: "Comment", parse: paired("Comment", "CommentMark", PERCENT, 2), before: "Emphasis" },
    { name: "BlockMath", parse: blockMath, before: "Escape" },
    { name: "InlineMath", parse: paired("InlineMath", "MathMark", DOLLAR, 1) },
    { name: "Tag", parse: tag },
  ],
};

/** Target and alias of a wikilink's inner text: "Note#Head|shown". */
export function splitWiki(inner: string): { target: string; sub: string | null; alias: string | null } {
  const pipe = inner.search(/(?<!\\)\|/);
  const left = pipe >= 0 ? inner.slice(0, pipe).replace(/\\$/, "") : inner;
  const alias = pipe >= 0 ? inner.slice(pipe + 1) : null;
  const hash = left.indexOf("#");
  return hash >= 0 ? { target: left.slice(0, hash).trim(), sub: left.slice(hash + 1).trim(), alias } : { target: left.trim(), sub: null, alias };
}
