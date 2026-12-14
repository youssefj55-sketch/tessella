// @ts-check
// A ```progress``` block holds one line per bar: "done/total label",
// for example "3/8 Chapters". No permission is needed: the plugin only
// turns the block's text into Markdown.

const WIDTH = 20;

/** @param {string} line */
function bar(line) {
  const m = /^\s*(\d+(?:\.\d+)?)\s*\/\s*(\d+(?:\.\d+)?)\s*(.*)$/.exec(line);
  if (!m) return null;
  const done = Number(m[1]);
  const total = Number(m[2]);
  const share = total > 0 ? Math.max(0, Math.min(1, done / total)) : 0;
  const full = Math.round(share * WIDTH);
  const label = (m[3] ?? "").trim().replace(/[\\`*_[\]<>|]/g, (c) => "\\" + c);
  return `\`${"█".repeat(full)}${"░".repeat(WIDTH - full)}\` **${Math.round(share * 100)} %** ${label} (${m[1]}/${m[2]})`;
}

tessella.codeBlocks.register("progress", (source) => {
  const lines = source.split("\n").filter((l) => l.trim());
  const out = lines.map((l) => bar(l) ?? `*${l.replace(/[\\`*_[\]<>|]/g, (c) => "\\" + c)}*: not "done/total label"`);
  return out.join("\n\n") || "*Empty progress block*";
});
