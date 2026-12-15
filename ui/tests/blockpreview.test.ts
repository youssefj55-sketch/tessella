import { EditorState, Text } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { describe, expect, it } from "vitest";
import { blockHost, blockPreview, findPreviewBlocks, foldableCallouts } from "../src/editor/blockpreview";

const noRects = () => Object.assign([], { item: () => null }) as unknown as DOMRectList;
Range.prototype.getClientRects ??= noRects;
Range.prototype.getBoundingClientRect ??= () => new DOMRect();

const settle = () => new Promise((r) => setTimeout(r, 0));

const DOC = [
  "Intro",
  "> [!warning]- Attention",
  "> - [ ] vérifier",
  "> fin",
  "",
  "> simple citation",
  "```js",
  "> [!note] pas un encadré, du code",
  "```",
  "```mermaid",
  "graph TD; A-->B",
  "```",
  "Après",
].join("\n");

describe("block preview", () => {
  it("finds callouts and Mermaid blocks, not quotes or code", () => {
    const blocks = findPreviewBlocks(Text.of(DOC.split("\n")));
    expect(blocks.map((b) => [b.kind, b.src])).toEqual([
      ["callout", "> [!warning]- Attention\n> - [ ] vérifier\n> fin"],
      ["mermaid", "```mermaid\ngraph TD; A-->B\n```"],
    ]);
    // A table: header, delimiter and rows, up to the first line without a pipe.
    expect(findPreviewBlocks(Text.of(["Texte", "| a | b |", "|---|--:|", "| 1 | 2 |", "", "x | y", "---"])).map((b) => [b.kind, b.src])).toEqual([["table", "| a | b |\n|---|--:|\n| 1 | 2 |"]]);
    // An unclosed fence hides everything after it.
    expect(findPreviewBlocks(Text.of(["```", "> [!note] x"]))).toEqual([]);
  });

  it("folds callouts marked + or - from their title", () => {
    const root = document.createElement("div");
    root.innerHTML =
      '<div class="callout" data-fold="-"><div class="callout-title">A</div><div class="callout-content">x</div></div>' +
      '<div class="callout" data-fold="+"><div class="callout-title">B</div><div class="callout-content">y</div></div>' +
      '<div class="callout" data-fold=""><div class="callout-title">C</div></div>';
    foldableCallouts(root);
    foldableCallouts(root); // twice is harmless
    const [a, b, c] = [...root.querySelectorAll<HTMLElement>(".callout")];
    const title = (el: HTMLElement) => el.querySelector<HTMLElement>(".callout-title")!;
    expect(a!.classList.contains("is-collapsed")).toBe(true);
    expect(title(a!).getAttribute("aria-expanded")).toBe("false");
    expect(b!.classList.contains("is-collapsed")).toBe(false);
    expect(title(c!).getAttribute("role")).toBeNull();
    title(a!).click();
    expect(a!.classList.contains("is-collapsed")).toBe(false);
    title(b!).dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(b!.classList.contains("is-collapsed")).toBe(true);
    expect(title(b!).getAttribute("aria-expanded")).toBe("false");
  });

  it("draws blocks away from the cursor and shows the source under it", async () => {
    const rendered: string[] = [];
    const hrefs: string[] = [];
    const parent = document.createElement("div");
    document.body.append(parent);
    const view = new EditorView({
      parent,
      state: EditorState.create({
        doc: DOC,
        selection: { anchor: 0 },
        extensions: [
          blockPreview,
          blockHost.of({
            render: async (src) => {
              rendered.push(src);
              return src.startsWith(">")
                ? '<div class="callout" data-callout="warning" data-fold="-"><div class="callout-title">Attention</div><div class="callout-content"><ul><li data-line="1"><input type="checkbox" class="task-box" data-task="1"> vérifier <a href="Cible">lien</a></li></ul></div></div>'
                : '<pre class="mermaid">graph</pre>';
            },
            enhance: async () => undefined,
            openHref: (href) => hrefs.push(href),
          }),
        ],
      }),
    });
    await settle();
    await settle();
    expect(view.dom.querySelectorAll(".cm-block-preview")).toHaveLength(2);
    expect(rendered).toHaveLength(2);
    const callout = view.dom.querySelector<HTMLElement>(".cm-block-callout")!;
    expect(callout.querySelector(".callout.is-collapsed")).not.toBeNull();
    // A link is followed, not edited.
    const link = new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 });
    callout.querySelector("a")!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }));
    callout.querySelector("a")!.dispatchEvent(link);
    expect(hrefs).toEqual(["Cible"]);
    expect(link.defaultPrevented).toBe(true);
    expect(view.dom.querySelectorAll(".cm-block-preview")).toHaveLength(2);
    // The task box ticks the line in the note itself.
    callout.querySelector("input")!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 }));
    expect(view.state.doc.line(3).text).toBe("> - [x] vérifier");
    // Clicking elsewhere in the block opens its source.
    view.dom.querySelector<HTMLElement>(".cm-block-mermaid .cm-block-body")!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }));
    expect(view.dom.querySelectorAll(".cm-block-preview")).toHaveLength(1);
    expect(view.state.doc.lineAt(view.state.selection.main.head).text).toBe("```mermaid");
  });
});
