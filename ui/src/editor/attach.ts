// Files pasted or dropped into the editor are saved in the vault and a link
// to each is inserted where they landed.

import { EditorSelection, type Extension } from "@codemirror/state";
import { EditorView } from "@codemirror/view";

/** Saves one file and gives the text to insert (`![[name.png]]`…). */
export type SaveAttachment = (name: string, bytes: Uint8Array) => Promise<string>;

const MIME_EXT: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
  "image/avif": "avif",
  "image/bmp": "bmp",
  "image/svg+xml": "svg",
  "application/pdf": "pdf",
  "audio/mpeg": "mp3",
  "audio/ogg": "ogg",
  "audio/wav": "wav",
  "video/mp4": "mp4",
  "video/webm": "webm",
  "text/plain": "txt",
};

function pad(n: number, w = 2): string {
  return String(n).padStart(w, "0");
}

/** "2026-12-13 091502", the local time a file was pasted. */
export function stamp(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

/**
 * The name to save a file under. Files from the clipboard often carry a
 * generic name ("image.png") or none: they get `prefix` and the time.
 */
export function attachmentName(file: { name: string; type: string }, pasted: boolean, prefix: { image: string; file: string }, now: Date): string {
  const generic = !file.name || (pasted && /^image\.[a-z0-9]+$/i.test(file.name));
  if (!generic) return file.name;
  const fromName = /\.([a-z0-9]+)$/i.exec(file.name)?.[1];
  const ext = fromName ?? MIME_EXT[file.type] ?? "bin";
  const word = file.type.startsWith("image/") ? prefix.image : prefix.file;
  return `${word} ${stamp(now)}.${ext}`;
}

function filesOf(list: FileList | null | undefined): File[] {
  return list ? Array.from(list) : [];
}

/**
 * Handles paste and drop of files. Text pasted or dragged keeps its usual
 * behaviour: a paste that also holds text is left to the editor.
 */
export function fileDrops(save: SaveAttachment, prefix: () => { image: string; file: string }, failed: (name: string, e: unknown) => void): Extension {
  const insert = async (view: EditorView, files: File[], pos: number, pasted: boolean) => {
    const links: string[] = [];
    const now = new Date();
    for (const f of files) {
      const name = attachmentName(f, pasted, prefix(), now);
      try {
        links.push(await save(name, new Uint8Array(await f.arrayBuffer())));
      } catch (e) {
        failed(name, e);
      }
    }
    if (!links.length) return;
    const at = Math.min(pos, view.state.doc.length);
    const text = links.join("\n");
    view.dispatch({
      changes: { from: at, insert: text },
      selection: EditorSelection.cursor(at + text.length),
      userEvent: pasted ? "input.paste" : "input.drop",
      scrollIntoView: true,
    });
  };
  return EditorView.domEventHandlers({
    paste(e, view) {
      const files = filesOf(e.clipboardData?.files);
      if (!files.length || view.state.readOnly) return false;
      if (e.clipboardData?.getData("text/plain")) return false;
      e.preventDefault();
      const r = view.state.selection.main;
      if (!r.empty) view.dispatch({ changes: { from: r.from, to: r.to }, selection: EditorSelection.cursor(r.from) });
      void insert(view, files, view.state.selection.main.head, true);
      return true;
    },
    dragover(e, view) {
      if (!e.dataTransfer?.types.includes("Files") || view.state.readOnly) return false;
      e.preventDefault();
      e.dataTransfer.dropEffect = "copy";
      return false;
    },
    drop(e, view) {
      const files = filesOf(e.dataTransfer?.files);
      if (!files.length || view.state.readOnly) return false;
      e.preventDefault();
      const pos = view.posAtCoords({ x: e.clientX, y: e.clientY }) ?? view.state.selection.main.head;
      void insert(view, files, pos, false);
      return true;
    },
  });
}
