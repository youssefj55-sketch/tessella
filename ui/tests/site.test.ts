// The script of published sites: search, folder tree, graph, page touches.
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/site/load", async (orig) => {
  const real = await orig<typeof import("../src/site/load")>();
  return {
    ...real,
    loadScript: vi.fn(async (name: string) => {
      if (name === "missing.js") throw new Error("cannot load");
    }),
  };
});

import { decodeIds, fold, prepare, search, shardFile, shardKey, snippet, terms, wordHits } from "../src/site/text";
import { buildTree, setupNav } from "../src/site/nav";
import { setupSearch } from "../src/site/searchui";
import { GraphWidget, neighbourhood, setupGraphs } from "../src/site/sitegraph";
import { enhance, foldCallouts } from "../src/site/content";
import { loadScript, loadStyle } from "../src/site/load";
import { strings } from "../src/site/strings";

const RAW: [string, string, string, string][] = [
  ["Café.html", "Café", "Recette · Grains", "Le café se prépare avec de l'eau chaude et des grains moulus."],
  ["docs/Thé.html", "Thé", "", "Le thé vert infuse moins longtemps que le café."],
  ["Eau.html", "Eau", "", "Rien à voir."],
];

describe("site search", () => {
  it("folds accents and case, needs every word, ranks titles first", () => {
    expect(fold("ÉtÉ Ça")).toBe("ete ca");
    expect(terms("  Café, thé! ")).toEqual(["cafe", "the"]);
    const docs = prepare(RAW);
    const r = search(docs, "cafe");
    expect(r.total).toBe(2);
    expect(r.hits[0]!.doc.title).toBe("Café");
    expect(search(docs, "cafe vert").hits.map((h) => h.doc.title)).toEqual(["Thé"]);
    expect(search(docs, "grains").hits[0]!.doc.title).toBe("Café");
    expect(search(docs, "   ").total).toBe(0);
    expect(search(docs, "zzz").total).toBe(0);
  });

  it("cuts a passage around the match and marks it, accents included", () => {
    const text = "x ".repeat(200) + "Un très bon café crème " + "y ".repeat(200);
    const s = snippet(text, ["cafe"]);
    expect(s.text.startsWith("…")).toBe(true);
    expect(s.text.endsWith("…")).toBe(true);
    const [a, b] = s.marks[0]!;
    expect(s.text.slice(a, b)).toBe("café");
    const short = snippet("Thé et café", ["the", "cafe"]);
    expect(short.marks.map(([x, y]) => short.text.slice(x, y))).toEqual(["Thé", "café"]);
  });
});

function page(body: string, attrs: Record<string, string> = {}): void {
  document.documentElement.lang = attrs.lang ?? "fr";
  document.body.innerHTML = body;
  document.body.dataset.root = attrs.root ?? "../";
  document.body.dataset.page = attrs.page ?? "docs/Thé.html";
  document.body.dataset.search = "true";
  document.body.dataset.graph = attrs.graph ?? "true";
  document.body.className = "";
}

describe("word index of large sites", () => {
  it("reads shard names and note numbers as the exporter writes them", () => {
    expect(shardKey(terms("Été")[0]!)).toBe("et");
    expect(shardKey("日本語")).toBe("日本");
    expect(shardKey("a")).toBeNull();
    expect(shardFile("el")).toBe("656c");
    expect(shardFile("日本")).toBe("e697a5e69cac");
    expect(decodeIds("0,1,10z")).toEqual([0, 1, 1332]);
    expect([...wordHits({ elephant: "0", elephants: "1", elan: "5" }, "eleph")].sort()).toEqual([0, 1]);
    const docs = prepare(RAW);
    expect(search(docs, "zebre").total).toBe(0);
    expect(search(docs, "zebre", 30, () => new Set([1])).hits.map((h) => h.doc.title)).toEqual(["Thé"]);
    expect(search(docs, "café zebre", 30, (t) => (t === "zebre" ? new Set([0, 2]) : undefined)).hits.map((h) => h.doc.title)).toEqual(["Café"]);
  });
});

describe("site navigation", () => {
  beforeEach(() => {
    window.TESSELLA_NAV = [
      ["Café", "Café.html"],
      ["docs/Thé", "docs/Thé.html"],
      ["docs/deep/Eau", "docs/deep/Eau.html"],
    ];
  });

  it("builds the folder tree, opens the current folder, fills others on demand", async () => {
    const t = buildTree(window.TESSELLA_NAV!);
    expect([...t.folders.keys()]).toEqual(["docs"]);
    expect(t.folders.get("docs")!.folders.get("deep")!.notes).toEqual([["Eau", "docs/deep/Eau.html"]]);
    page('<header><button class="nav-toggle" aria-expanded="false"></button></header><nav class="site-nav"></nav>');
    await setupNav();
    const cur = document.querySelector<HTMLAnchorElement>('[aria-current="page"]')!;
    expect(cur.textContent).toBe("Thé");
    expect(cur.getAttribute("href")).toBe("../docs/Th%C3%A9.html");
    const details = [...document.querySelectorAll("details")];
    expect(details[0]!.open).toBe(true);
    const deep = details[1]!;
    expect(deep.open).toBe(false);
    expect(deep.querySelector("ul")).toBeNull();
    deep.open = true;
    deep.dispatchEvent(new Event("toggle"));
    expect(deep.querySelector("a")!.textContent).toBe("Eau");
    const toggle = document.querySelector<HTMLButtonElement>(".nav-toggle")!;
    expect(toggle.textContent).toBe("Menu");
    toggle.click();
    expect(document.body.classList.contains("nav-open")).toBe(true);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
  });
});

describe("site search box", () => {
  beforeEach(() => {
    window.TESSELLA_SEARCH = RAW;
    vi.useFakeTimers();
  });

  it("opens with /, shows ranked results with marked passages, picks with the keyboard", async () => {
    page('<header><span class="site-search"></span></header>', { root: "./", page: "index.html" });
    setupSearch();
    const open = document.querySelector<HTMLButtonElement>(".search-open")!;
    expect(open.textContent).toContain("Rechercher");
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "/", bubbles: true }));
    await vi.runAllTimersAsync();
    const overlay = document.querySelector<HTMLElement>(".search-overlay")!;
    expect(overlay.hidden).toBe(false);
    const input = document.querySelector<HTMLInputElement>(".search-input")!;
    expect(document.activeElement).toBe(input);
    input.value = "café";
    input.dispatchEvent(new Event("input"));
    await vi.advanceTimersByTimeAsync(100);
    const hits = [...document.querySelectorAll<HTMLElement>(".search-hit")];
    expect(hits.map((h) => h.querySelector("a")!.textContent)).toEqual(["Café", "Thé"]);
    expect(document.querySelector(".search-status")!.textContent).toBe("2 notes");
    expect(hits[1]!.querySelector("mark")!.textContent).toBe("café");
    expect(hits[0]!.querySelector("a")!.getAttribute("href")).toBe("./Caf%C3%A9.html");
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown" }));
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown" }));
    expect(hits[1]!.getAttribute("aria-selected")).toBe("true");
    expect(input.getAttribute("aria-activedescendant")).toBe("search-hit-1");
    const clicked = vi.fn((e: Event) => e.preventDefault());
    hits[1]!.querySelector("a")!.addEventListener("click", clicked);
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
    expect(clicked).toHaveBeenCalled();
    input.value = "rien du tout zz";
    input.dispatchEvent(new Event("input"));
    await vi.advanceTimersByTimeAsync(100);
    expect(document.querySelector(".search-status")!.textContent).toBe("Aucune note ne correspond.");
    document.querySelector(".search-dialog")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(overlay.hidden).toBe(true);
    expect(document.activeElement).toBe(open);
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "k", ctrlKey: true, bubbles: true }));
    expect(overlay.hidden).toBe(false);
    vi.useRealTimers();
  });

  it("on large sites, finds words past the start of a note through the word index", async () => {
    vi.mocked(loadScript).mockImplementation(async (name: string) => {
      if (name === `words/${shardFile("gr")}.js`) window.TESSELLA_WORDS = { gr: { grenier: "2", grain: "0" } };
      else if (name.startsWith("words/")) throw new Error("no such shard");
    });
    window.TESSELLA_SEARCH_WORDS = true;
    page('<header><span class="site-search"></span></header>', { root: "./", page: "index.html" });
    setupSearch();
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "/", bubbles: true }));
    await vi.runAllTimersAsync();
    const input = document.querySelector<HTMLInputElement>(".search-input")!;
    input.value = "gren";
    input.dispatchEvent(new Event("input"));
    await vi.advanceTimersByTimeAsync(100);
    expect([...document.querySelectorAll(".search-hit a")].map((a) => a.textContent)).toEqual(["Eau"]);
    expect(vi.mocked(loadScript)).toHaveBeenCalledWith(`words/${shardFile("gr")}.js`);
    input.value = "qq";
    input.dispatchEvent(new Event("input"));
    await vi.advanceTimersByTimeAsync(100);
    expect(document.querySelector(".search-status")!.textContent).toBe("Aucune note ne correspond.");
    window.TESSELLA_SEARCH_WORDS = undefined;
    vi.useRealTimers();
  });

  it("is absent when the site was exported without search", () => {
    page('<header><span class="site-search"></span></header>');
    document.body.dataset.search = "false";
    setupSearch();
    expect(document.querySelector(".search-open")).toBeNull();
    vi.useRealTimers();
  });
});

describe("site graph", () => {
  const n: [string, string][] = [
    ["A.html", "A"],
    ["B.html", "B"],
    ["C.html", "C"],
    ["D.html", "D"],
  ];
  const e = [0, 1, 1, 2, 2, 3];

  it("keeps the notes around the current one", () => {
    const g = neighbourhood(n, e, 1, 1);
    expect(g.titles).toEqual(["B", "A", "C"]);
    expect([...g.edges]).toEqual([1, 0, 0, 2]);
    expect(neighbourhood(n, e, 0, 3).titles.length).toBe(4);
  });

  it("is a keyboard-usable canvas that announces the selected note", () => {
    page('<div class="host"></div>');
    const host = document.querySelector<HTMLElement>(".host")!;
    const w = new GraphWidget(host, { urls: ["A.html", "B.html", "C.html"], titles: ["A", "B", "C"], edges: Uint32Array.from([0, 1, 0, 2]), current: 0 }, "label");
    expect(w.settled).toBe(true);
    const c = host.querySelector("canvas")!;
    expect(c.getAttribute("aria-label")).toBe("label");
    c.focus();
    c.dispatchEvent(new FocusEvent("focus"));
    expect(host.querySelector(".sr-only")!.textContent).toBe("A, 2 liens");
    for (const key of ["ArrowRight", "ArrowLeft", "ArrowUp", "ArrowDown"]) c.dispatchEvent(new KeyboardEvent("keydown", { key }));
    expect(["A, 2 liens", "B, 1 lien", "C, 1 lien"]).toContain(host.querySelector(".sr-only")!.textContent);
    c.dispatchEvent(new KeyboardEvent("keydown", { key: "+" }));
    c.dispatchEvent(new KeyboardEvent("keydown", { key: "0" }));
  });

  it("puts the local graph in the side column and the whole graph on its page", async () => {
    window.TESSELLA_GRAPH = { n, e };
    page('<aside><section class="aside-graph" data-page="B.html"><h2>Graphe</h2></section></aside><div class="graph-host" data-global="true"></div>', { page: "B.html", root: "./" });
    await setupGraphs();
    expect(document.querySelectorAll("canvas").length).toBe(2);
    expect(document.querySelector(".graph-local canvas")!.getAttribute("aria-label")).toContain("3 notes autour de B");
    page('<section class="aside-graph" data-page="B.html"><h2>Graphe</h2></section>', { graph: "false" });
    await setupGraphs();
    expect(document.querySelector("canvas")).toBeNull();
  });
});

describe("page touches", () => {
  it("folds callouts, names and locks task boxes, loads libraries only when needed", async () => {
    page(
      '<article class="note"><div class="callout" data-fold="-"><div class="callout-title">Titre</div><div class="callout-content">x</div></div>' +
        '<ul><li><input type="checkbox" class="task-box"> acheter du pain</li></ul><span class="math">x^2</span></article>',
    );
    const art = document.querySelector<HTMLElement>("article")!;
    await enhance(art);
    const c = art.querySelector<HTMLElement>(".callout")!;
    const t = art.querySelector<HTMLElement>(".callout-title")!;
    expect(c.classList.contains("is-collapsed")).toBe(true);
    expect(t.getAttribute("aria-expanded")).toBe("false");
    t.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
    expect(c.classList.contains("is-collapsed")).toBe(false);
    foldCallouts(art);
    expect(art.querySelectorAll('[role="button"]').length).toBe(1);
    const box = art.querySelector<HTMLInputElement>("input")!;
    expect(box.disabled).toBe(true);
    expect(box.getAttribute("aria-label")).toBe("acheter du pain");
    expect(vi.mocked(loadScript)).toHaveBeenCalledWith("katex.js");
    expect(vi.mocked(loadScript)).not.toHaveBeenCalledWith("mermaid.js");
    expect(document.querySelector('link[href="../_site/katex.css"]')).not.toBeNull();
    loadStyle("katex.css");
    expect(document.querySelectorAll('link[href="../_site/katex.css"]').length).toBe(1);
  });

  it("speaks the language of the page", () => {
    expect(strings("en").search).toBe("Search");
    expect(strings("fr-FR").search).toBe("Rechercher");
    expect(strings("en").results(1)).toBe("1 note");
  });
});
