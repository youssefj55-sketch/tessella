// Vertical rhythm of live preview (DESIGN.md §2). The space between two blocks
// is carried by the blank line the file already has between them: that line
// takes the height the pair of blocks asks for (16 px between paragraphs, 40 px
// before a level-2 heading, 12 px after a heading, 24 px around an image), and
// stays a real line, so the cursor goes on it as before. A block with no blank
// line before or after it gets the same space as padding. The file is never
// changed for this.

import { syntaxTree } from "@codemirror/language";
import { type EditorState, type Range } from "@codemirror/state";
import { Decoration, type DecorationSet, EditorView, ViewPlugin, type ViewUpdate } from "@codemirror/view";

export type BlockKind = "para" | "h1" | "h2" | "h3" | "h4" | "image" | "list" | "other";

/** Space, as a CSS class suffix, before and after each kind of block. */
const BEFORE: Record<BlockKind, number> = { para: 16, list: 16, other: 16, image: 24, h1: 40, h2: 40, h3: 32, h4: 24 };
const AFTER: Record<BlockKind, number> = { para: 16, list: 16, other: 16, image: 24, h1: 12, h2: 12, h3: 12, h4: 12 };
/** Blocks whose first line can take the space as padding (no panel drawn behind it). */
const PADDABLE = new Set<BlockKind>(["para", "h1", "h2", "h3", "h4", "image", "list"]);

/** The space between two blocks: the larger of what each asks for. */
export function gapBetween(a: BlockKind, b: BlockKind): number {
  // After a heading the space is its own, short one, whatever comes next
  // (a heading after a heading keeps the space a heading asks for above it).
  if (a.startsWith("h") && !b.startsWith("h")) return AFTER[a];
  return Math.max(AFTER[a], BEFORE[b]);
}

const IMAGE_ONLY = /^\s*(?:!\[\[[^\]]+\.(?:png|jpe?g|gif|webp|svg|bmp|avif)(?:\|[^\]]*)?\]\]|!\[[^\]]*\]\([^)]+\))\s*$/i;

interface Block {
  kind: BlockKind;
  /** First and last line numbers. */
  first: number;
  last: number;
}

/** The top-level blocks of the note, in order, with their kind. */
export function blocks(state: EditorState): Block[] {
  const doc = state.doc;
  const out: Block[] = [];
  const tree = syntaxTree(state);
  const cursor = tree.topNode.cursor();
  if (!cursor.firstChild()) return out;
  do {
    const name = cursor.name;
    const first = doc.lineAt(cursor.from).number;
    const last = doc.lineAt(Math.max(cursor.from, cursor.to - (cursor.to > cursor.from && doc.sliceString(cursor.to - 1, cursor.to) === "\n" ? 1 : 0))).number;
    let kind: BlockKind = "other";
    const h = /^(?:ATX|Setext)Heading(\d)$/.exec(name);
    if (h) kind = (["h1", "h2", "h3", "h4", "h4", "h4"] as const)[Number(h[1]) - 1]!;
    else if (name === "Paragraph") kind = first === last && IMAGE_ONLY.test(doc.line(first).text) ? "image" : "para";
    else if (name === "BulletList" || name === "OrderedList") kind = "list";
    out.push({ kind, first, last });
  } while (cursor.nextSibling());
  return out;
}

const lineClass = new Map<string, Decoration>();
const deco = (cls: string) => {
  let d = lineClass.get(cls);
  if (!d) lineClass.set(cls, (d = Decoration.line({ class: cls })));
  return d;
};

/**
 * Line classes for the rhythm: on blank lines between blocks, and on blocks
 * that touch. `skip` is the properties block; `ranges`, the lines drawn.
 */
export function rhythmDecorations(state: EditorState, skip?: { from: number; to: number } | null, ranges?: readonly { from: number; to: number }[]): DecorationSet {
  const doc = state.doc;
  const out: Range<Decoration>[] = [];
  const shown = (l: number) => {
    if (!ranges) return true;
    const pos = doc.line(l).from;
    return ranges.some((r) => pos >= r.from && pos <= r.to);
  };
  const put = (l: number, cls: string) => {
    if (shown(l)) out.push(deco(cls).range(doc.line(l).from));
  };
  const blank = (l: number) => doc.line(l).text.trim() === "";
  const list = blocks(state).filter((b) => !skip || doc.line(b.last).to > skip.to);
  const skipLast = skip ? doc.lineAt(skip.to).number : 0;
  for (let i = 0; i < list.length; i++) {
    const b = list[i]!;
    const prev = list[i - 1];
    const firstFree = prev ? prev.last + 1 : skipLast + 1;
    // Blank lines before this block (after the previous one, or after the properties).
    const blanks: number[] = [];
    for (let l = firstFree; l < b.first; l++) if (blank(l)) blanks.push(l);
    if (prev) {
      const gap = gapBetween(prev.kind, b.kind);
      if (blanks.length) {
        put(blanks[0]!, `cm-gap cm-gap-${gap}`);
        for (const l of blanks.slice(1)) put(l, "cm-gap cm-gap-extra");
      } else if (PADDABLE.has(b.kind)) put(b.first, `cm-touch cm-touch-${gap}`);
      else if (PADDABLE.has(prev.kind)) put(prev.last, `cm-touch-after cm-touch-after-${gap}`);
    } else for (const l of blanks) if (l < doc.lines) put(l, "cm-gap cm-gap-extra");
    // A loose list: the blank lines between its items take the paragraph space.
    if (b.kind === "list") for (let l = b.first + 1; l < b.last; l++) if (blank(l)) put(l, "cm-gap cm-gap-16");
  }
  // Blank lines after the last block; the note's last line keeps its height,
  // as it is where one goes on writing.
  const end = list[list.length - 1];
  if (end) for (let l = end.last + 1; l < doc.lines; l++) if (blank(l)) put(l, "cm-gap cm-gap-extra");
  return Decoration.set(out, true);
}

/** Live preview's rhythm; source mode keeps one line per line. */
export function rhythm(skip: (state: EditorState) => { from: number; to: number } | null) {
  return ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;
      constructor(view: EditorView) {
        this.decorations = rhythmDecorations(view.state, skip(view.state), view.visibleRanges);
      }
      update(u: ViewUpdate) {
        if (u.docChanged || u.viewportChanged || syntaxTree(u.startState) !== syntaxTree(u.state)) this.decorations = rhythmDecorations(u.state, skip(u.state), u.view.visibleRanges);
      }
    },
    { decorations: (v) => v.decorations },
  );
}
