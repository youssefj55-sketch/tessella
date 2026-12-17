import { describe, expect, it } from "vitest";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";
import { EditorSelection, EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { CompletionContext } from "@codemirror/autocomplete";
import { splitWiki, tessellaMarkdown } from "../src/editor/syntax";
import { buildDecorations, frontmatterPreview, frontmatterRange, previewHost, shownProps } from "../src/editor/livepreview";
import { bodyStart, setHeading, toggleTask, toggleWrap, insertLink } from "../src/editor/editor";
import { getStyleTags } from "@lezer/highlight";
import { hashtag } from "../src/editor/syntax";
import { linkCompletion, tagCompletion, type CompletionSource } from "../src/editor/complete";
import { LinkNames } from "../src/editor/linknames";

const NAMES = new LinkNames(["Projets/Atlas/Plan Atlas.md", "Note.md", "A/Twin.md", "B/Twin.md", "Accueil.md", "carte.png"]);

function state(doc: string, cursor = 0) {
  const s = EditorState.create({
    doc,
    selection: EditorSelection.cursor(cursor),
    extensions: [markdown({ base: markdownLanguage, extensions: [tessellaMarkdown] }), previewHost.of({ openLink: () => undefined, openUrl: () => undefined, resolveFile: async () => null, remoteMedia: () => false, linkInfo: (t) => ({ label: NAMES.label(t), path: NAMES.resolve(t) }) })],
  });
  ensureSyntaxTree(s, s.doc.length, 5000);
  return s;
}

function nodes(doc: string): string[] {
  const out: string[] = [];
  syntaxTree(state(doc)).iterate({ enter: (n) => void out.push(`${n.name}:${doc.slice(n.from, n.to)}`) });
  return out;
}

describe("syntax", () => {
  it("parses wikilinks, embeds, highlights, tags, comments and math", () => {
    const n = nodes("See [[Note#Head|shown]] and ![[img.png|200]] ==hi== #tag/sub %%secret%% $x^2$ $$y$$");
    expect(n).toContain("WikiLink:[[Note#Head|shown]]");
    expect(n).toContain("WikiTarget:Note#Head");
    expect(n).toContain("WikiAlias:shown");
    expect(n).toContain("Embed:![[img.png|200]]");
    expect(n).toContain("Highlight:==hi==");
    expect(n).toContain("Tag:#tag/sub");
    expect(n).toContain("Comment:%%secret%%");
    expect(n).toContain("InlineMath:$x^2$");
    expect(n).toContain("BlockMath:$$y$$");
  });
  it("gives #tags their own style, apart from a code block's language", () => {
    const s = state("#tag\n\n```rust\nx\n```\n");
    let tagStyled = false;
    let infoStyled = false;
    syntaxTree(s).iterate({
      enter: (n) => {
        const tags = getStyleTags(n.node)?.tags ?? [];
        if (n.name === "Tag") tagStyled = tags.includes(hashtag);
        if (n.name === "CodeInfo") infoStyled = tags.includes(hashtag);
      },
    });
    expect(tagStyled).toBe(true);
    expect(infoStyled).toBe(false);
  });
  it("does not see tags or links where they are not", () => {
    const n = nodes("a#notatag #123 `[[code]]` [[]] $ not math $");
    expect(n.some((x) => x.startsWith("Tag:"))).toBe(false);
    expect(n.some((x) => x.startsWith("WikiLink:"))).toBe(false);
    expect(n.some((x) => x.startsWith("InlineMath:"))).toBe(false);
  });
  it("splits link text", () => {
    expect(splitWiki("Note#Head|shown")).toEqual({ target: "Note", sub: "Head", alias: "shown" });
    expect(splitWiki("#^block")).toEqual({ target: "", sub: "^block", alias: null });
    expect(splitWiki("a\\|b")).toEqual({ target: "a\\|b", sub: null, alias: null });
  });
});

function decoText(doc: string, cursor: number, live = true): string {
  const s = state(doc, cursor);
  const set = buildDecorations(s, [{ from: 0, to: s.doc.length }], { live, focused: true });
  // Rebuild what the user sees: replaced ranges vanish or become widget text.
  const parts: string[] = [];
  let pos = 0;
  const iter = set.iter();
  while (iter.value) {
    const spec = iter.value.spec as { widget?: { text?: string; target?: string; tex?: string; checked?: boolean } };
    if (iter.from > pos) {
      parts.push(doc.slice(pos, iter.from));
      pos = iter.from;
    }
    if (iter.from >= pos && iter.to > iter.from) {
      const w = spec.widget;
      if (w) parts.push((w as { width?: number }).width !== undefined ? "<w>" : w.text !== undefined ? `<${w.text}>` : w.tex !== undefined ? `<math:${w.tex}>` : w.checked !== undefined ? (w.checked ? "<x>" : "<_>") : "<w>");
      else if ((iter.value.spec as { class?: string }).class) parts.push(doc.slice(iter.from, iter.to));
      pos = iter.to;
    }
    iter.next();
  }
  parts.push(doc.slice(pos));
  return parts.join("");
}

describe("properties block", () => {
  it("finds the front matter and starts the cursor after it", () => {
    const doc = "---\ntags: [a]\nk: v\n---\n# Body\n";
    const r = frontmatterRange(doc)!;
    expect(doc.slice(r.from, r.to)).toBe("---\ntags: [a]\nk: v\n---");
    expect(doc.slice(bodyStart(doc))).toBe("# Body\n");
    expect(frontmatterRange("---\nno end\n")).toBeNull();
    expect(frontmatterRange("text\n---\na: 1\n---\n")).toBeNull();
    expect(bodyStart("no properties")).toBe(0);
    expect(bodyStart("---\na: 1\n---\r\nx")).toBe("---\na: 1\n---\r\n".length);
    expect(frontmatterRange("\uFEFF---\n---\n")).not.toBeNull();
  });
  it("reads lists as lists, for pills, and leaves values as written", () => {
    expect(shownProps(["tags: [demo, accueil]", "aliases:", "  - Home", "  - 'Point de départ'", "cssclasses:", "- large", "statut: en cours", "fait: true", "vide:", "# commentaire", "lien: \"[[Plan]]\""])).toEqual([
      { key: "tags", value: ["demo", "accueil"] },
      { key: "aliases", value: ["Home", "Point de départ"] },
      { key: "cssclasses", value: ["large"] },
      { key: "statut", value: "en cours" },
      { key: "fait", value: "true" },
      { key: "vide", value: "" },
      { key: "lien", value: "[[Plan]]" },
    ]);
  });

  it("draws the properties as a table until the cursor enters them", () => {
    const doc = "---\ntags: [a]\nlist:\n  - x\n---\nbody";
    const at = (cursor: number) => {
      const s = EditorState.create({ doc, selection: EditorSelection.cursor(cursor), extensions: [frontmatterPreview] });
      const deco = s.field(frontmatterPreview);
      const out: number[] = [];
      deco.between(0, doc.length, (from, to) => void out.push(from, to));
      return out;
    };
    expect(at(bodyStart(doc))).toEqual([0, doc.indexOf("body") - 1]);
    expect(at(5)).toEqual([]);
  });
});

describe("link names", () => {
  it("resolves like the vault index and names links by their note", () => {
    expect(NAMES.resolve("Plan Atlas")).toBe("Projets/Atlas/Plan Atlas.md");
    expect(NAMES.resolve("atlas/plan atlas")).toBe("Projets/Atlas/Plan Atlas.md");
    expect(NAMES.resolve("Twin", "B/x.md")).toBe("B/Twin.md");
    expect(NAMES.resolve("Twin")).toBe("A/Twin.md");
    expect(NAMES.resolve("carte.png")).toBe("carte.png");
    expect(NAMES.resolve("Missing")).toBeNull();
    expect(NAMES.label("Projets/Atlas/Plan Atlas")).toBe("Plan Atlas");
    expect(NAMES.label("B/Twin")).toBe("B/Twin");
    expect(NAMES.label("Note.md")).toBe("Note");
  });
});

describe("live preview", () => {
  it("hides markup away from the cursor and shows it on the cursor's line", () => {
    const doc = "# Title\n\nSome **bold** and [[Note|alias]] and [web](https://x.org) or <https://y.org>.\n\n- [x] done\n- item\n1. first\n\n$a+b$";
    const far = decoText(doc, doc.length);
    expect(far).toContain("Title\n");
    expect(far).not.toContain("# Title");
    expect(far).toContain("Some bold and <alias> and web or https://y.org.");
    // A task shows its box alone, a bullet becomes a dot, a number stays.
    expect(far).toContain("\n<x> done\n<w> item\n1. first");
    // Cursor on the paragraph: its markup comes back.
    const near = decoText(doc, doc.indexOf("Some"));
    expect(near).toContain("Some **bold** and [[Note|alias]]");
    // A block id is a label: hidden away from the cursor, shown on its line.
    const ids = "First ^one\n\n- item ^two\n\nlast";
    expect(decoText(ids, ids.length)).toBe("First\n\n<w> item\n\nlast");
    expect(decoText(ids, 2)).toContain("First ^one");
    // Any other mark than a space is a done task too, as Obsidian counts it.
    const marks = "- [/] doing\n- [-] dropped\n- [ ] open\n- [[Note]] link\n\nend";
    expect(decoText(marks, marks.length)).toBe("<x> doing\n<x> dropped\n<_> open\n<w> <Note> link\n\nend");
    // A link shows the note's name, not the path written in the file; the
    // path stays when two notes share the name.
    const paths = "[[Projets/Atlas/Plan Atlas#Jalons]] [[Projets/Atlas/Plan Atlas]] [[A/Twin]] [[Accueil|Home]] [[Nowhere/Gone]]\n\nend";
    expect(decoText(paths, paths.length)).toBe("<Plan Atlas › Jalons> <Plan Atlas> <A/Twin> <Home> <Gone>\n\nend");
    // Source mode never hides anything.
    expect(decoText(doc, doc.length, false)).toBe(doc);
  });
});

function run(cmd: (t: { state: EditorState; dispatch: (tr: import("@codemirror/state").Transaction) => void }) => boolean, doc: string, from: number, to = from): string {
  let s = EditorState.create({ doc, selection: EditorSelection.range(from, to) });
  cmd({ state: s, dispatch: (tr) => (s = tr.state) });
  return s.doc.toString();
}

describe("editing commands", () => {
  it("wraps and unwraps", () => {
    expect(run(toggleWrap("**"), "a word b", 2, 6)).toBe("a **word** b");
    expect(run(toggleWrap("**"), "a **word** b", 4, 8)).toBe("a word b");
  });
  it("cycles tasks and headings and inserts links", () => {
    expect(run(toggleTask, "buy milk", 0)).toBe("- [ ] buy milk");
    expect(run(toggleTask, "- [ ] buy milk", 0)).toBe("- [x] buy milk");
    expect(run(toggleTask, "- [x] buy milk", 0)).toBe("buy milk");
    expect(run(toggleTask, "  * item", 0)).toBe("  * [ ] item");
    expect(run(setHeading(2), "# Title", 0)).toBe("## Title");
    expect(run(setHeading(0), "### Title", 0)).toBe("Title");
    expect(run(insertLink, "see Note here", 4, 8)).toBe("see [[Note]] here");
  });
});

describe("completion", () => {
  const src: CompletionSource = {
    notes: () => ["Projects/Alpha.md", "Beta.md", "Projects/Beta.md", "pic.png"],
    tags: () => ["project", "project/alpha", "reading"],
    headings: async () => ["Intro", "Plan"],
    linkText: (p) => (p === "Projects/Beta.md" ? "Projects/Beta" : p.replace(/\.md$/, "").replace(/^.*\//, "")),
  };
  const ctx = (doc: string) => new CompletionContext(EditorState.create({ doc }), doc.length, true);
  it("completes note names after [[", async () => {
    const r = await linkCompletion(src)(ctx("see [[alp"));
    expect(r?.from).toBe(6);
    expect(r?.options[0]?.apply).toBe("Alpha]]");
    const b = await linkCompletion(src)(ctx("[[beta"));
    expect(b?.options.map((o) => o.apply)).toEqual(expect.arrayContaining(["Beta]]", "Projects/Beta]]"]));
  });
  it("offers aliases and links them as [[note|alias]]", async () => {
    const withAliases: CompletionSource = { ...src, aliases: () => [["Home", "Projects/Alpha.md"], ["Zeta", "Beta.md"]] };
    const r = await linkCompletion(withAliases)(ctx("[[ho"));
    const home = r?.options.find((o) => o.label === "Home");
    expect(home?.apply).toBe("Alpha|Home]]");
    expect(home?.detail).toBe("→ Alpha");
    expect(r?.options.some((o) => o.label === "Zeta")).toBe(false);
  });
  it("puts the cursor after brackets that are already closed", async () => {
    const view = new EditorView({ state: EditorState.create({ doc: "see [[alp]] then", selection: { anchor: 9 } }) });
    const r = await linkCompletion(src)(new CompletionContext(view.state, 9, true));
    const pick = r!.options[0]!;
    expect(typeof pick.apply).toBe("function");
    (pick.apply as (v: EditorView, c: typeof pick, f: number, t: number) => void)(view, pick, r!.from, 9);
    expect(view.state.doc.toString()).toBe("see [[Alpha]] then");
    expect(view.state.selection.main.head).toBe(13);
    view.destroy();
  });
  it("completes headings after #", async () => {
    const r = await linkCompletion(src)(ctx("[[Alpha#pl"));
    expect(r?.options.map((o) => o.label)).toEqual(["Plan"]);
  });
  it("completes tags", () => {
    const r = tagCompletion(src)(ctx("text #proj"));
    expect(r?.from).toBe(6);
    expect(r?.options.map((o) => o.label)).toEqual(["project", "project/alpha"]);
    expect(tagCompletion(src)(new CompletionContext(EditorState.create({ doc: "a#b" }), 3, false))).toBeNull();
  });
});
