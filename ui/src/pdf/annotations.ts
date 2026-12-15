// PDF highlights (P07) live in an ordinary Markdown note next to the PDF,
// never in the PDF itself: `Paper.pdf` gets `Paper.annotations.md`. The
// note stays readable and editable by hand, and by any Markdown tool:
//
//   ---
//   annotation-target: "[[Paper.pdf]]"
//   ---
//   # Paper.pdf
//
//   ## Page 3
//
//   > The highlighted words, as the PDF has them.
//
//   An optional comment under the quote.
//
// A highlight is found again on its page by its words, so the note holds
// no coordinates. Edits touch only the lines they add or remove; the rest
// of the note keeps its bytes.

export interface Highlight {
  page: number;
  quote: string;
  comment: string;
}

/** The companion note of a PDF. */
export function companionPath(pdfPath: string): string {
  return `${pdfPath.replace(/\.pdf$/i, "")}.annotations.md`;
}

function fileName(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

const PAGE = /^##\s+(?:Page|page)\s+(\d+)\s*$/;

/** The highlights of a companion note, in the order they appear. */
export function parseHighlights(text: string): Highlight[] {
  const out: Highlight[] = [];
  let page = 0;
  let current: Highlight | null = null;
  let inQuote = false;
  let inFence = false;
  const lines = text.split(/\r?\n/);
  let i = 0;
  if (lines[0] === "---") {
    const end = lines.indexOf("---", 1);
    if (end > 0) i = end + 1;
  }
  for (; i < lines.length; i++) {
    const line = lines[i]!;
    if (/^(```|~~~)/.test(line)) inFence = !inFence;
    if (inFence) {
      if (current && !inQuote) current.comment += (current.comment ? "\n" : "") + line;
      continue;
    }
    const heading = PAGE.exec(line);
    if (heading) {
      page = Number(heading[1]);
      current = null;
      inQuote = false;
      continue;
    }
    if (/^#{1,6}\s/.test(line)) {
      current = null;
      inQuote = false;
      continue;
    }
    if (page > 0 && /^>/.test(line)) {
      const words = line.replace(/^>\s?/, "");
      if (inQuote && current) current.quote += (current.quote && words ? " " : "") + words;
      else {
        current = { page, quote: words, comment: "" };
        out.push(current);
        inQuote = true;
      }
      continue;
    }
    inQuote = false;
    if (current && line.trim() !== "") current.comment += (current.comment ? "\n" : "") + line;
    else if (current && current.comment && line.trim() === "") current.comment += "\n";
  }
  for (const h of out) {
    h.quote = h.quote.trim();
    h.comment = h.comment.trim();
  }
  return out.filter((h) => h.quote !== "");
}

/** A new companion note for `pdfPath`. */
export function newCompanion(pdfPath: string): string {
  const name = fileName(pdfPath);
  return `---\nannotation-target: "[[${name}]]"\n---\n# ${name}\n`;
}

function block(h: Highlight): string {
  const quote = h.quote
    .split(/\r?\n/)
    .map((l) => `> ${l}`.trimEnd())
    .join("\n");
  return h.comment.trim() ? `${quote}\n\n${h.comment.trim()}\n` : `${quote}\n`;
}

/**
 * Adds a highlight under its page's heading, creating the heading in page
 * order when the note has none for that page. Nothing else changes.
 */
export function addHighlight(text: string, h: Highlight): string {
  const nl = text.includes("\r\n") ? "\r\n" : "\n";
  const lines = text.split(/\r?\n/);
  const pages: { page: number; line: number }[] = [];
  lines.forEach((l, i) => {
    const m = PAGE.exec(l);
    if (m) pages.push({ page: Number(m[1]), line: i });
  });
  const add = block(h).replace(/\n/g, nl);
  const same = pages.find((p) => p.page === h.page);
  if (same) {
    // At the end of that page's section: before the next heading of any level.
    let end = lines.length;
    for (let i = same.line + 1; i < lines.length; i++) {
      if (/^#{1,6}\s/.test(lines[i]!)) {
        end = i;
        break;
      }
    }
    while (end > same.line + 1 && lines[end - 1]!.trim() === "") end--;
    const before = lines.slice(0, end).join(nl);
    const after = lines.slice(end).join(nl);
    return `${before}${nl}${nl}${add}${after.trim() === "" ? "" : nl + after.replace(/^(\r?\n)*/, "")}`;
  }
  const section = `## Page ${h.page}${nl}${nl}${add}`;
  const next = pages.find((p) => p.page > h.page);
  if (next) {
    const before = lines.slice(0, next.line).join(nl).replace(/(\r?\n)*$/, "");
    const after = lines.slice(next.line).join(nl);
    return `${before}${nl}${nl}${section}${nl}${after}`;
  }
  const body = text.replace(/(\r?\n)*$/, "");
  return `${body}${nl}${nl}${section}`;
}

/** Removes the first highlight of `page` with these words, with its comment. */
export function removeHighlight(text: string, page: number, quote: string): string {
  const nl = text.includes("\r\n") ? "\r\n" : "\n";
  const lines = text.split(/\r?\n/);
  let current = 0;
  for (let i = 0; i < lines.length; i++) {
    const m = PAGE.exec(lines[i]!);
    if (m) {
      current = Number(m[1]);
      continue;
    }
    if (current !== page || !/^>/.test(lines[i]!)) continue;
    let end = i;
    const words: string[] = [];
    while (end < lines.length && /^>/.test(lines[end]!)) words.push(lines[end++]!.replace(/^>\s?/, ""));
    if (normalize(words.join(" ")) !== normalize(quote)) {
      i = end - 1;
      continue;
    }
    // The comment: the paragraphs that follow, up to the next quote or heading.
    while (end < lines.length && !/^(>|#{1,6}\s)/.test(lines[end]!)) end++;
    while (end > i && lines[end - 1]!.trim() === "") end--;
    let from = i;
    while (from > 0 && lines[from - 1]!.trim() === "") from--;
    return [...lines.slice(0, from), ...lines.slice(end)].join(nl).replace(/^(\r?\n)+/, "") + (text.endsWith(nl) && end >= lines.length ? nl : "");
  }
  return text;
}

/** Whitespace folded, so that words match across line breaks. */
export function normalize(s: string): string {
  return s.replace(/\s+/g, " ").trim();
}

/**
 * Where `quote` sits among the pieces of a page's text (one per text-layer
 * span): the indices of the pieces it covers, or null. Whitespace is folded
 * on both sides, and pieces are joined with a space when neither side has
 * one, as a reader would see them.
 */
export function locate(pieces: string[], quote: string): number[] | null {
  const want = normalize(quote).toLowerCase();
  if (!want) return null;
  let text = "";
  const owner: number[] = [];
  pieces.forEach((p, i) => {
    const piece = p.replace(/\s+/g, " ");
    if (text && piece && !text.endsWith(" ") && !piece.startsWith(" ")) {
      text += " ";
      owner.push(-1);
    }
    for (let k = 0; k < piece.length; k++) owner.push(i);
    text += piece;
  });
  let folded = "";
  const map: number[] = [];
  for (let k = 0; k < text.length; k++) {
    const c = text[k]!;
    if (c === " " && (folded.endsWith(" ") || folded === "")) continue;
    folded += c.toLowerCase();
    map.push(owner[k]!);
  }
  const at = folded.indexOf(want);
  if (at < 0) return null;
  const hit = new Set<number>();
  for (let k = at; k < at + want.length && k < map.length; k++) if (map[k]! >= 0) hit.add(map[k]!);
  return [...hit].sort((a, b) => a - b);
}
