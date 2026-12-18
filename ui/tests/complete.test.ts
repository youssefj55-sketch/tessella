import { CompletionContext } from "@codemirror/autocomplete";
import { EditorState } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import { closeMatch, linkCompletion, type CompletionSource } from "../src/editor/complete";

const LONG = "Projets/Archives/2025/Été/Un titre de note vraiment très long qui ne tient pas sur une seule ligne de la liste des fichiers.md";

const src: CompletionSource = {
  notes: () => ["Accueil.md", LONG],
  tags: () => [],
  headings: async () => [],
  linkText: (p) => p.replace(/\.md$/, "").split("/").pop() ?? p,
  aliases: () => [["Home", "Accueil.md"]],
};

async function labels(doc: string): Promise<string[]> {
  const state = EditorState.create({ doc });
  const result = await linkCompletion(src)(new CompletionContext(state, doc.length, false));
  return result?.options.map((o) => o.label) ?? [];
}

describe("link completion", () => {
  it("puts an alias that matches well above a note that barely matches", async () => {
    expect((await labels("Voir [[Hom"))[0]).toBe("Home");
  });

  it("inserts the note with the alias as its text", async () => {
    const state = EditorState.create({ doc: "Voir [[Hom" });
    const result = await linkCompletion(src)(new CompletionContext(state, state.doc.length, false));
    const home = result?.options.find((o) => o.label === "Home");
    expect(home?.apply).toBe("Accueil|Home]]");
  });

  it("leaves out a note whose name only holds the typed letters scattered", async () => {
    expect(await labels("Voir [[Hom")).toEqual(["Home"]);
  });

  it("keeps names that contain the typed text or whose words start with it", () => {
    expect(closeMatch("atl", "Projets/Atlas/Plan Atlas")).toBe(true);
    expect(closeMatch("pla atl", "Plan Atlas")).toBe(true);
    expect(closeMatch("ete", "Été 2025")).toBe(true);
    expect(closeMatch("n lon", "Un titre de note vraiment très long")).toBe(true);
    expect(closeMatch("hom", "Un titre de note vraiment très long")).toBe(false);
    expect(closeMatch("", "Tout")).toBe(true);
  });
});
