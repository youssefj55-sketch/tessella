import { describe, expect, it } from "vitest";
import { MAX_SCALE, MIN_SCALE, zoomable, zoomAt } from "../src/ui/zoompan";

describe("diagram zoom", () => {
  it("keeps the point under the pointer still and stays in bounds", () => {
    const s = zoomAt({ scale: 1, x: 0, y: 0 }, 2, 100, 50);
    expect(s).toEqual({ scale: 2, x: -100, y: -50 });
    // The frame point (100, 50) still shows content point (100, 50).
    expect((100 - s.x) / s.scale).toBe(100);
    expect(zoomAt({ scale: 1, x: 0, y: 0 }, 1000, 0, 0).scale).toBe(MAX_SCALE);
    expect(zoomAt({ scale: 1, x: 0, y: 0 }, 0.0001, 0, 0).scale).toBe(MIN_SCALE);
  });

  it("zooms with buttons and keys, pans with arrows, and resets", () => {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    const wrap = zoomable(svg, "graph TD");
    document.body.append(wrap);
    const frame = wrap.querySelector<HTMLElement>(".zoom-frame")!;
    const stage = wrap.querySelector<HTMLElement>(".zoom-stage")!;
    const level = wrap.querySelector(".zoom-level")!;
    expect(frame.getAttribute("aria-label")).toBe("graph TD");
    expect(stage.style.transform).toBe("");
    const [out, zin, reset] = [...wrap.querySelectorAll<HTMLButtonElement>(".zoom-bar button")];
    zin!.click();
    expect(level.textContent).toBe("125 %");
    expect(frame.classList.contains("zoomed")).toBe(true);
    out!.click();
    expect(level.textContent).toBe("100 %");
    const key = (k: string) => frame.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true }));
    key("+");
    key("ArrowRight");
    expect(stage.style.transform).toContain("scale(1.25)");
    expect(stage.style.transform).toMatch(/translate\(-40px/);
    key("0");
    expect(stage.style.transform).toBe("");
    zin!.click();
    reset!.click();
    expect(frame.classList.contains("zoomed")).toBe(false);
    wrap.remove();
  });

  it("zooms with Ctrl+wheel only", () => {
    const wrap = zoomable(document.createElement("div"), "d");
    const frame = wrap.querySelector<HTMLElement>(".zoom-frame")!;
    const level = wrap.querySelector(".zoom-level")!;
    frame.dispatchEvent(new WheelEvent("wheel", { deltaY: -300, cancelable: true }));
    expect(level.textContent).toBe("100 %");
    frame.dispatchEvent(new WheelEvent("wheel", { deltaY: -300, ctrlKey: true, cancelable: true }));
    expect(level.textContent).toBe("272 %");
  });
});
