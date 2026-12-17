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
    // A note or a part of one embedded alone on its line; not a picture, not an embed inside a sentence.
    expect(
      findPreviewBlocks(Text.of(["![[Plan Atlas#Jalons]]", "![[Livres]]  ", "![[carte.png|240]]", "Voir ![[Livres]] ici", "- ![[Livres]]", "```", "![[Code]]", "```"])).map((b) => [b.kind, b.src]),
    ).toEqual([
      ["embed", "![[Plan Atlas#Jalons]]"],
      ["embed", "![[Livres]]  "],
    ]);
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
              return '<pre class="mermaid">graph</pre>';
            },
            enhance: async () => undefined,
            openHref: () => undefined,
          }),
        ],
      }),
    });
    await settle();
    await settle();
    // The diagram is drawn; the callout stays text, drawn as a card.
    expect(view.dom.querySelectorAll(".cm-block-preview")).toHaveLength(1);
    expect(rendered).toEqual(["```mermaid\ngraph TD; A-->B\n```"]);
    const lines = [...view.dom.querySelectorAll<HTMLElement>(".cm-line.cm-callout")];
    expect(lines.map((l) => l.dataset.callout)).toEqual(["warning", "warning", "warning"]);
    expect(lines[0]!.classList.contains("cm-callout-first")).toBe(true);
    expect(lines[2]!.classList.contains("cm-callout-last")).toBe(true);
    // Away from the cursor, "[!warning]-" is hidden; its title stays.
    expect(lines[0]!.textContent).toBe("> Attention");
    expect(view.dom.querySelector(".cm-callout-title")?.textContent).toBe("Attention");
    // In the callout, its marker shows, on the same lines.
    view.dispatch({ selection: { anchor: view.state.doc.line(3).from + 4 } });
    const shown = [...view.dom.querySelectorAll<HTMLElement>(".cm-line.cm-callout")];
    expect(shown).toHaveLength(3);
    expect(shown[0]!.querySelector(".cm-callout-marker")?.textContent).toBe("[!warning]- ");
    // An untitled callout is named by its kind.
    view.dispatch({ changes: { from: view.state.doc.line(2).from, to: view.state.doc.line(2).to, insert: "> [!tip]" }, selection: { anchor: 0 } });
    expect(view.dom.querySelector(".cm-callout-kind")?.textContent).toBe("Tip");
    // Clicking the diagram opens its source.
    view.dom.querySelector<HTMLElement>(".cm-block-mermaid .cm-block-body")!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }));
    expect(view.dom.querySelectorAll(".cm-block-preview")).toHaveLength(0);
    expect(view.state.doc.lineAt(view.state.selection.main.head).text).toBe("```mermaid");
  });
});
