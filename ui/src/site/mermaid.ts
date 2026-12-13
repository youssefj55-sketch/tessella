// Diagrams of the published site (loaded only on pages with diagrams).
import mermaid from "mermaid";

let id = 0;
window.TessellaMermaid = async (els: HTMLElement[], dark: boolean) => {
  mermaid.initialize({ startOnLoad: false, securityLevel: "strict", theme: dark ? "dark" : "default" });
  for (const el of els) {
    if (el.dataset.done) continue;
    el.dataset.done = "1";
    const src = el.textContent ?? "";
    try {
      const { svg } = await mermaid.render(`site-mermaid-${++id}`, src);
      el.innerHTML = svg;
      el.setAttribute("role", "img");
      el.setAttribute("aria-label", src.split("\n")[0] ?? "diagram");
    } catch (e) {
      el.classList.add("error");
      el.textContent = `${src}\n\n${e instanceof Error ? e.message : String(e)}`;
    }
  }
};
