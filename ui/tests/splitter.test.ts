import { beforeEach, describe, expect, it } from "vitest";
import { splitter, SIDEBAR_DEFAULT_WIDTH, SIDEBAR_MIN_WIDTH } from "../src/ui/splitter";

function key(el: HTMLElement, k: string): void {
  el.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true }));
}

describe("sidebar splitter", () => {
  beforeEach(() => {
    localStorage.clear();
    Object.defineProperty(window, "innerWidth", { value: 1600, configurable: true });
  });

  it("starts at the default width and is a separator", () => {
    const panel = document.createElement("aside");
    const sep = splitter(panel, "left");
    expect(panel.style.width).toBe(`${SIDEBAR_DEFAULT_WIDTH}px`);
    expect(sep.getAttribute("role")).toBe("separator");
    expect(sep.getAttribute("aria-valuenow")).toBe(String(SIDEBAR_DEFAULT_WIDTH));
  });

  it("moves with the arrow keys, in the right direction for each side, and remembers it", () => {
    const left = document.createElement("aside");
    const l = splitter(left, "left");
    key(l, "ArrowRight");
    expect(left.style.width).toBe(`${SIDEBAR_DEFAULT_WIDTH + 16}px`);
    const right = document.createElement("aside");
    const r = splitter(right, "right");
    key(r, "ArrowRight");
    expect(right.style.width).toBe(`${SIDEBAR_DEFAULT_WIDTH - 16}px`);
    expect(localStorage.getItem("tessella.sidebar.left")).toBe(String(SIDEBAR_DEFAULT_WIDTH + 16));
    // A new window reads the saved width.
    const again = document.createElement("aside");
    splitter(again, "left");
    expect(again.style.width).toBe(`${SIDEBAR_DEFAULT_WIDTH + 16}px`);
  });

  it("stays between the minimum and 40 % of the window", () => {
    const panel = document.createElement("aside");
    const sep = splitter(panel, "left");
    key(sep, "Home");
    expect(panel.style.width).toBe(`${SIDEBAR_MIN_WIDTH}px`);
    key(sep, "End");
    expect(panel.style.width).toBe("640px");
    localStorage.setItem("tessella.sidebar.left", "5000");
    const big = document.createElement("aside");
    splitter(big, "left");
    expect(big.style.width).toBe("640px");
  });

  it("double-click puts the default width back", () => {
    const panel = document.createElement("aside");
    const sep = splitter(panel, "left");
    key(sep, "Home");
    sep.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    expect(panel.style.width).toBe(`${SIDEBAR_DEFAULT_WIDTH}px`);
  });
});
