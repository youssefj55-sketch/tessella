// Math of the published site (loaded only on pages with formulas).
import katex from "katex";
import "katex/dist/katex.min.css";

window.TessellaKatex = (els: HTMLElement[]) => {
  for (const el of els) {
    if (el.dataset.done) continue;
    el.dataset.done = "1";
    katex.render(el.textContent ?? "", el, { throwOnError: false, displayMode: el.classList.contains("math-display"), trust: false, strict: "ignore" });
  }
};
