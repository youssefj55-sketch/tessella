import { describe, expect, it } from "vitest";
import { arrowHead, bounds, cssColor, drawable, edgePath, firstHeading, edgeSides, groupMembers, newId, parseCanvas, readingOrder, removeNodes, serializeCanvas, sideToward, validEdge } from "../src/canvas/model";

const sample = `{
\t"nodes":[
\t\t{"id":"a","type":"text","text":"Hi","x":0,"y":0,"width":200,"height":100,"future":{"k":[1,2]}},
\t\t{"id":"g","type":"group","label":"G","x":-50,"y":-50,"width":600,"height":400},
\t\t{"id":"b","type":"file","file":"n.md","x":300,"y":0,"width":200,"height":100,"color":"3"},
\t\t{"id":"bad","type":"text"}
\t],
\t"edges":[{"id":"e","fromNode":"a","toNode":"b","toEnd":"arrow","x-app":"kept"},{"id":"e2","fromNode":"a","toNode":"gone"}],
\t"x-top":true
}
`;

describe("JSON Canvas model", () => {
  it("keeps unknown keys and the file's layout", () => {
    const { doc, layout } = parseCanvas(sample);
    expect(layout).toEqual({ indent: "\t", newline: true });
    const back = JSON.parse(serializeCanvas(doc, layout));
    expect(back).toEqual(JSON.parse(sample));
    doc.nodes[0]!.x = 20;
    const after = JSON.parse(serializeCanvas(doc, layout));
    expect(after.nodes[0].future).toEqual({ k: [1, 2] });
    expect(after.edges[0]["x-app"]).toBe("kept");
    expect(after["x-top"]).toBe(true);
    expect(serializeCanvas(parseCanvas('{"nodes":[],"edges":[]}').doc, parseCanvas('{"nodes":[],"edges":[]}').layout)).toBe('{"nodes":[],"edges":[]}');
    expect(parseCanvas('{\n  "nodes": []\n}').layout.indent).toBe(2);
  });

  it("accepts an empty file and refuses what is not a canvas", () => {
    expect(parseCanvas("").doc).toEqual({ nodes: [], edges: [] });
    expect(parseCanvas("{}").doc).toEqual({ nodes: [], edges: [] });
    expect(() => parseCanvas("[1]")).toThrow();
    expect(() => parseCanvas('{"nodes":3}')).toThrow();
    expect(() => parseCanvas("{")).toThrow();
  });

  it("tells drawable nodes and valid edges apart", () => {
    const { doc } = parseCanvas(sample);
    const nodes = doc.nodes.filter(drawable);
    expect(nodes.map((n) => n.id)).toEqual(["a", "g", "b"]);
    const known = new Set(nodes.map((n) => n.id));
    expect(doc.edges.filter((e) => validEdge(e, known)).map((e) => e.id)).toEqual(["e"]);
  });

  it("colours, ids and geometry", () => {
    expect(cssColor("3")).toBe("var(--canvas-color-3)");
    expect(cssColor("#a0B")).toBe("#a0B");
    expect(cssColor("red; x")).toBeNull();
    expect(cssColor(7)).toBeNull();
    const id = newId(new Set());
    expect(id).toMatch(/^[0-9a-f]{16}$/);
    const a = { x: 0, y: 0, width: 100, height: 100 };
    const b = { x: 300, y: 0, width: 100, height: 100 };
    expect(sideToward(a, { x: 500, y: 50 })).toBe("right");
    expect(sideToward(a, { x: 50, y: -400 })).toBe("top");
    expect(edgeSides({ id: "e", fromNode: "a", toNode: "b" }, a, b)).toEqual(["right", "left"]);
    expect(edgeSides({ id: "e", fromNode: "a", toNode: "b", fromSide: "bottom", toSide: "top" }, a, b)).toEqual(["bottom", "top"]);
    const p = edgePath(a, "right", b, "left");
    expect(p.d.startsWith("M100,50 C")).toBe(true);
    expect(p.end).toEqual({ x: 300, y: 50 });
    expect(p.mid.x).toBeCloseTo(200);
    expect(bounds([a, b])).toEqual({ x: 0, y: 0, width: 400, height: 100 });
    expect(bounds([])).toBeNull();
  });

  it("groups, removal and reading order", () => {
    const { doc } = parseCanvas(sample);
    const g = doc.nodes.find((n) => n.id === "g")!;
    expect(groupMembers(doc, g).map((n) => n.id)).toEqual(["a", "b"]);
    const gone = removeNodes(doc, new Set(["a"]));
    expect(gone.edges.map((e) => e.id)).toEqual(["e", "e2"]);
    expect(doc.edges).toEqual([]);
    expect(readingOrder(doc.nodes.filter(drawable)).map((n) => n.id)).toEqual(["g", "b"]);
  });
});

describe("canvas: arrowheads and card names", () => {
  it("draws the arrowhead as a triangle whose point is the edge's end", () => {
    const d = arrowHead({ x: 100, y: 50 }, { x: 1, y: 0 }, 10);
    expect(d.startsWith("M100,50 ")).toBe(true);
    expect(d).toContain("L90,54.5");
    expect(d).toContain("L90,45.5");
  });

  it("finds a note's first heading after its properties and outside code", () => {
    expect(firstHeading("---\ntitle: x\n---\n\n# Plan Atlas\n")).toBe("Plan Atlas");
    expect(firstHeading("```\n# not this\n```\n## Second ##\n")).toBe("Second");
    expect(firstHeading("no heading")).toBeNull();
  });
});
