import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { describe, expect, it } from "vitest";
import { attachmentName, fileDrops, stamp } from "../src/editor/attach";

// jsdom has no layout: CodeMirror measures text ranges when scrolling.
const noRects = () => Object.assign([], { item: () => null }) as unknown as DOMRectList;
Range.prototype.getClientRects ??= noRects;
Range.prototype.getBoundingClientRect ??= () => new DOMRect();

const prefix = { image: "Image", file: "Fichier" };
const when = new Date(2026, 11, 13, 9, 5, 2);

function fakeFile(name: string, type: string, bytes: number[]) {
  return { name, type, arrayBuffer: async () => new Uint8Array(bytes).buffer };
}

function editor(doc: string, saved: [string, number[]][], failures: string[] = [], readOnly = false) {
  const parent = document.createElement("div");
  document.body.append(parent);
  const view = new EditorView({
    parent,
    state: EditorState.create({
      doc,
      selection: { anchor: doc.length },
      extensions: [
        EditorState.readOnly.of(readOnly),
        fileDrops(
          async (name, bytes) => {
            if (name.startsWith("boom")) throw new Error("disk full");
            saved.push([name, [...bytes]]);
            return `![[${name}]]`;
          },
          () => prefix,
          (name) => failures.push(name),
        ),
      ],
    }),
  });
  return view;
}

function fire(view: EditorView, type: "paste" | "drop", files: unknown[], text = "") {
  const ev = new Event(type, { bubbles: true, cancelable: true });
  const data = { files, getData: (k: string) => (k === "text/plain" ? text : ""), types: ["Files"] };
  Object.defineProperty(ev, type === "paste" ? "clipboardData" : "dataTransfer", { value: data });
  view.contentDOM.dispatchEvent(ev);
  return ev;
}

const settle = () => new Promise((r) => setTimeout(r, 0));

describe("attachments", () => {
  it("names pasted files that have no real name", () => {
    expect(stamp(when)).toBe("2026-12-13 090502");
    expect(attachmentName({ name: "image.png", type: "image/png" }, true, prefix, when)).toBe("Image 2026-12-13 090502.png");
    expect(attachmentName({ name: "", type: "image/jpeg" }, true, prefix, when)).toBe("Image 2026-12-13 090502.jpg");
    expect(attachmentName({ name: "", type: "application/x-thing" }, false, prefix, when)).toBe("Fichier 2026-12-13 090502.bin");
    expect(attachmentName({ name: "Plan.pdf", type: "application/pdf" }, true, prefix, when)).toBe("Plan.pdf");
    // A file dropped from the file manager keeps its name, even "image.png".
    expect(attachmentName({ name: "image.png", type: "image/png" }, false, prefix, when)).toBe("image.png");
  });

  it("saves pasted files and inserts their links at the cursor", async () => {
    const saved: [string, number[]][] = [];
    const view = editor("Avant ", saved);
    const ev = fire(view, "paste", [fakeFile("photo.png", "image/png", [1, 2, 3]), fakeFile("notes.txt", "text/plain", [65])]);
    expect(ev.defaultPrevented).toBe(true);
    await settle();
    await settle();
    expect(saved).toEqual([
      ["photo.png", [1, 2, 3]],
      ["notes.txt", [65]],
    ]);
    expect(view.state.doc.toString()).toBe("Avant ![[photo.png]]\n![[notes.txt]]");
    expect(view.state.selection.main.head).toBe(view.state.doc.length);
  });

  it("leaves text pastes, read-only notes and plain drags alone", async () => {
    const saved: [string, number[]][] = [];
    const view = editor("x", saved);
    // The editor pastes the text itself; no file is saved.
    fire(view, "paste", [fakeFile("a.png", "image/png", [1])], " du texte");
    fire(view, "drop", []);
    const ro = editor("y", saved, [], true);
    fire(ro, "paste", [fakeFile("a.png", "image/png", [1])]);
    await settle();
    await settle();
    expect(saved).toEqual([]);
    expect(view.state.doc.toString()).toBe("x du texte");
    expect(ro.state.doc.toString()).toBe("y");
  });

  it("reports a file that could not be saved and keeps the others", async () => {
    const saved: [string, number[]][] = [];
    const failures: string[] = [];
    const view = editor("", saved, failures);
    fire(view, "drop", [fakeFile("boom.png", "image/png", [9]), fakeFile("ok.png", "image/png", [7])]);
    await settle();
    await settle();
    expect(failures).toEqual(["boom.png"]);
    expect(view.state.doc.toString()).toBe("![[ok.png]]");
  });
});
