import { CompletionContext, type Completion } from "@codemirror/autocomplete";
import { markdown } from "@codemirror/lang-markdown";
import { ensureSyntaxTree } from "@codemirror/language";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { describe, expect, it } from "vitest";
import { slashCommands, slashCompletion } from "../src/editor/slash";

function at(doc: string, ran: string[] = []) {
  const state = EditorState.create({
    doc,
    extensions: [markdown(), slashCommands.of(() => [{ id: "x:y", name: "Insert template", run: () => void ran.push("x:y") }])],
  });
  ensureSyntaxTree(state, state.doc.length, 1000);
  return { state, res: slashCompletion(new CompletionContext(state, doc.length, true)) };
}

function apply(doc: string, pick: (o: Completion) => boolean, ran: string[] = []) {
  const { state, res } = at(doc, ran);
  const view = new EditorView({ state });
  const opt = res!.options.find(pick)!;
  expect(opt).toBeDefined();
  if (typeof opt.apply === "function") opt.apply(view, opt, res!.from, doc.length);
  const text = view.state.doc.toString();
  view.destroy();
  return text;
}

describe("slash commands", () => {
  it("only starts after a space or at the start of a line, and not in code", () => {
    expect(at("/").res).not.toBeNull();
    expect(at("text /ta").res).not.toBeNull();
    expect(at("a/b").res).toBeNull();
    expect(at("https://x").res).toBeNull();
    expect(at("```\n/ta").res).toBeNull();
    expect(at("`/ta").res).toBeNull();
  });

  it("ranks by what was typed and inserts blocks in place of the /word", () => {
    const { res } = at("/tab");
    expect(res!.options[0]!.label).toBe("Table");
    expect(apply("Intro /h2", (o) => o.detail === "h2")).toBe("Intro ## ");
    expect(apply("/task", (o) => o.detail === "task")).toBe("- [ ] ");
    expect(apply("/date", (o) => o.label === "Today's date")).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it("runs app commands after removing the /word", () => {
    const ran: string[] = [];
    expect(apply("Hi /templ", (o) => o.label === "Insert template", ran)).toBe("Hi ");
    expect(ran).toEqual(["x:y"]);
  });
});
