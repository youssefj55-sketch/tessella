import { describe, expect, it } from "vitest";
import { LINKS_PAGE, pagedList } from "../src/ui/panels";

describe("long lists of the links panel", () => {
  const draw = (n: number) => {
    const list = document.createElement("div");
    document.body.append(list);
    pagedList(list, Array.from({ length: n }, (_, i) => i), (i) => Object.assign(document.createElement("button"), { textContent: `entry ${i}` }));
    return list;
  };
  const entries = (list: HTMLElement) => list.querySelectorAll("button:not(.link-more)").length;

  it("draws a short list whole, with no button", () => {
    const list = draw(40);
    expect(entries(list)).toBe(40);
    expect(list.querySelector(".link-more")).toBeNull();
  });

  it("draws a long list a page at a time, and the button draws the rest", () => {
    const n = LINKS_PAGE * 2 + 50;
    const list = draw(n);
    expect(entries(list)).toBe(LINKS_PAGE);
    const more = list.querySelector<HTMLButtonElement>(".link-more")!;
    expect(more.textContent).toBe(`Show ${LINKS_PAGE} more (${n - LINKS_PAGE} left)`);
    more.click();
    expect(entries(list)).toBe(LINKS_PAGE * 2);
    // The keyboard goes on from the first entry just drawn.
    expect(document.activeElement?.textContent).toBe(`entry ${LINKS_PAGE}`);
    expect(list.lastElementChild).toBe(more);
    expect(more.textContent).toBe("Show 50 more (50 left)");
    more.click();
    expect(entries(list)).toBe(n);
    expect(list.querySelector(".link-more")).toBeNull();
  });
});
