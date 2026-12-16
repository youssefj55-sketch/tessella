import { describe, expect, it } from "vitest";
import { excerpt, outgoingEntries } from "../src/ui/linkentries";
import type { OutLink } from "../src/api";

const link = (target: string, resolved: string | null, subpath: string | null = null, embed = false): OutLink => ({ target, resolved, subpath, embed, line: 0 });

describe("outgoing entries", () => {
  it("lists each file once, with its headings and blocks under it", () => {
    const e = outgoingEntries([
      link("Projets/Atlas/Plan Atlas", "Projets/Atlas/Plan Atlas.md"),
      link("Projets/Atlas/Plan Atlas", "Projets/Atlas/Plan Atlas.md", "Jalons"),
      link("Projets/Atlas/Plan Atlas", "Projets/Atlas/Plan Atlas.md", "^decision"),
      link("Projets/Atlas/Plan Atlas", "Projets/Atlas/Plan Atlas.md", "Jalons"),
      link("Images/carte.png", "Images/carte.png", null, true),
      link("Documents/Guide.pdf", "Documents/Guide.pdf", null, true),
      link("Idée à écrire", null),
      link("idée à écrire.md", null),
      link("Lectures/Livres.md", "Lectures/Livres.md"),
    ]);
    expect(e.map((x) => [x.title, x.folder, x.kind, x.exists])).toEqual([
      ["Plan Atlas", "Projets/Atlas", "note", true],
      ["carte.png", "Images", "image", true],
      ["Guide.pdf", "Documents", "pdf", true],
      ["Idée à écrire", "", "note", false],
      ["Livres", "Lectures", "note", true],
    ]);
    expect(e[0]!.subs).toEqual([
      { kind: "heading", label: "Jalons", sub: "Jalons" },
      { kind: "block", label: "decision", sub: "^decision" },
    ]);
    expect(e[3]!.path).toBe("Idée à écrire.md");
  });

  it("shows the last heading of a nested heading path", () => {
    expect(outgoingEntries([link("A", "A.md", "Plan#Jalons")])[0]!.subs[0]!.label).toBe("Jalons");
  });
});

describe("excerpts", () => {
  const names = ["Accueil", "Home"];
  it("reads links as text and marks the cited name", () => {
    expect(excerpt("- Point 1 : voir [[Accueil]] pour le détail.", names)).toEqual([
      { text: "Point 1 : voir ", cited: false },
      { text: "Accueil", cited: true },
      { text: " pour le détail.", cited: false },
    ]);
  });
  it("uses a link's shown text, and other links as plain text", () => {
    expect(excerpt("Voir [[Accueil|la page d'accueil]] et ![[Images/carte.png]] puis [[Plan#^x]].", names)).toEqual([
      { text: "Voir ", cited: false },
      { text: "la page d'accueil", cited: true },
      { text: " et carte.png puis Plan.", cited: false },
    ]);
  });
  it("hides an excerpt that holds only the link", () => {
    expect(excerpt("- [[Accueil]]", names)).toBeNull();
    expect(excerpt("> [[Home]] !", names)).toBeNull();
    expect(excerpt("- [ ] [[Accueil#Tâches]]", names)).toBeNull();
  });
  it("marks a plain mention of the name", () => {
    expect(excerpt("On en parle sur l'accueil du coffre.", names)).toEqual([
      { text: "On en parle sur l'", cited: false },
      { text: "accueil", cited: true },
      { text: " du coffre.", cited: false },
    ]);
  });
  it("drops emphasis and comment marks", () => {
    expect(excerpt("**Gras** et ==fort== %%caché%% vers [[Accueil]]", names)?.map((p) => p.text).join("")).toBe("Gras et fort  vers Accueil");
  });
});
