// @ts-check
// Shows "≈ N min read" for the open note, refreshed when a note is opened or
// saved. Needs "editor" to read the open note and "vault:read" for the events.

const WORDS_PER_MINUTE = 230;

/** @param {string} text */
function words(text) {
  const body = text.replace(/^---\n[\s\S]*?\n---\n/, "");
  return (body.match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu) ?? []).length;
}

async function refresh() {
  const text = await tessella.editor.getText();
  if (text === null) {
    tessella.statusBar.set("");
    return;
  }
  const minutes = Math.max(1, Math.round(words(text) / WORDS_PER_MINUTE));
  tessella.statusBar.set(`≈ ${minutes} min read`);
}

tessella.commands.add({
  id: "count-selection",
  name: "Count the words of the selection",
  run: async () => {
    const sel = (await tessella.editor.getSelection()) ?? "";
    const n = words(sel);
    tessella.notice(n === 1 ? "1 word selected" : `${n} words selected`);
  },
});

void tessella.events.on("note-open", refresh);
void tessella.events.on("note-save", refresh);
void refresh();
tessella.onUnload(() => tessella.statusBar.set(""));
