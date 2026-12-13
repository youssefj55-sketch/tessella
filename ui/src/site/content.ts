// Finishing touches on a published page: foldable callouts, named task
// boxes, and the libraries (math, diagrams, code colours) loaded only on the
// pages that need them.

import { loadScript, loadStyle } from "./load";

export function foldCallouts(root: ParentNode): void {
  for (const c of root.querySelectorAll<HTMLElement>('.callout[data-fold="+"], .callout[data-fold="-"]')) {
    const title = c.querySelector<HTMLElement>(":scope > .callout-title");
    if (!title || title.dataset.ready) continue;
    title.dataset.ready = "1";
    title.setAttribute("role", "button");
    title.tabIndex = 0;
    const set = (open: boolean) => {
      c.classList.toggle("is-collapsed", !open);
      title.setAttribute("aria-expanded", String(open));
    };
    set(c.dataset.fold === "+");
    const flip = (e: Event) => {
      e.preventDefault();
      set(c.classList.contains("is-collapsed"));
    };
    title.addEventListener("click", flip);
    title.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") flip(e);
    });
  }
}

export function nameTasks(root: ParentNode): void {
  for (const box of root.querySelectorAll<HTMLInputElement>("input.task-box")) {
    box.disabled = true;
    if (!box.getAttribute("aria-label")) {
      const text = (box.closest("li")?.textContent ?? "").trim().replace(/\s+/g, " ");
      if (text) box.setAttribute("aria-label", text.slice(0, 140));
    }
  }
}

export async function enhance(root: HTMLElement): Promise<void> {
  foldCallouts(root);
  nameTasks(root);
  const jobs: Promise<unknown>[] = [];
  const math = [...root.querySelectorAll<HTMLElement>(".math")];
  if (math.length) loadStyle("katex.css");
  if (math.length) jobs.push(loadScript("katex.js").then(() => window.TessellaKatex?.(math)));
  const diagrams = [...root.querySelectorAll<HTMLElement>(".mermaid")];
  if (diagrams.length) {
    const dark = window.matchMedia?.("(prefers-color-scheme: dark)").matches ?? false;
    jobs.push(loadScript("mermaid.js").then(() => window.TessellaMermaid?.(diagrams, dark)));
  }
  const code = [...root.querySelectorAll<HTMLElement>("pre > code[class*='language-']")];
  if (code.length) jobs.push(loadScript("highlight.js").then(() => window.TessellaHighlight?.(code)));
  await Promise.allSettled(jobs);
}
