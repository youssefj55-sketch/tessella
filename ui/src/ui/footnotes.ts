// Footnotes of a note (F52): each label with its definition and the lines that
// refer to it. Code blocks are skipped.

export interface Footnote {
  label: string;
  /** 0-based line of the definition, or -1 when it is missing. */
  line: number;
  text: string;
  /** 0-based lines that refer to it. */
  refs: number[];
}

export function footnotes(text: string): Footnote[] {
  const byLabel = new Map<string, Footnote>();
  const get = (label: string): Footnote => {
    let f = byLabel.get(label);
    if (!f) byLabel.set(label, (f = { label, line: -1, text: "", refs: [] }));
    return f;
  };
  let fence: string | null = null;
  const lines = text.split("\n");
  lines.forEach((raw, i) => {
    const open = /^\s{0,3}(`{3,}|~{3,})/.exec(raw);
    if (fence) {
      if (open && open[1]!.startsWith(fence[0]!) && open[1]!.length >= fence.length) fence = null;
      return;
    }
    if (open) {
      fence = open[1]!;
      return;
    }
    const line = raw.replace(/`[^`]*`/g, "");
    const def = /^\s{0,3}\[\^([^\]\s]+)\]:\s?(.*)$/.exec(line);
    if (def) {
      const f = get(def[1]!);
      if (f.line < 0) {
        f.line = i;
        f.text = def[2]!.trim();
      }
    }
    const body = def ? line.slice(def[0].length - def[2]!.length) : line;
    for (const m of body.matchAll(/\[\^([^\]\s]+)\](?!:)/g)) get(m[1]!).refs.push(i);
  });
  return [...byLabel.values()].sort((a, b) => (a.refs[0] ?? a.line) - (b.refs[0] ?? b.line));
}
