// Reading view finishing touches on the sanitized HTML from Rust: math with
// KaTeX, diagrams with Mermaid and code highlighting. Each library is loaded
// only when a note needs it.

import { LanguageDescription } from "@codemirror/language";
import { classHighlighter, highlightCode } from "@lezer/highlight";
import { renderQueryBlock, type QueryHost } from "./tql";
import { foldableCallouts } from "../editor/blockpreview";

let mermaidId = 0;

/** Runs (or re-runs) the query blocks of a reading view. */
export function runQueries(root: HTMLElement, host: QueryHost): Promise<void>[] {
  const jobs: Promise<void>[] = [];
  for (const el of root.querySelectorAll<HTMLElement>(".tql-block[data-lang]")) {
    const src = el.dataset.src ?? el.querySelector(".tql-src")?.textContent ?? "";
    el.dataset.src = src;
    jobs.push(renderQueryBlock(el, el.dataset.lang ?? "tql", src.replace(/\n$/, ""), host));
  }
  return jobs;
}

export async function enhanceReading(root: HTMLElement, queries?: QueryHost): Promise<void> {
  foldableCallouts(root);
  // A task's box is named by its text, for screen readers.
  for (const box of root.querySelectorAll<HTMLInputElement>("input.task-box:not([aria-label])")) {
    const text = (box.closest("li")?.textContent ?? "").trim().replace(/\s+/g, " ");
    if (text) box.setAttribute("aria-label", text.slice(0, 140));
  }
  const jobs: Promise<void>[] = queries ? runQueries(root, queries) : [];
  const math = root.querySelectorAll<HTMLElement>(".math");
  if (math.length) {
    jobs.push(
      import("katex").then(({ default: katex }) => {
        for (const el of math) {
          if (el.dataset.done) continue;
          el.dataset.done = "1";
          katex.render(el.textContent ?? "", el, { throwOnError: false, displayMode: el.classList.contains("math-display"), trust: false, strict: "ignore" });
        }
      }),
    );
  }
  const diagrams = root.querySelectorAll<HTMLElement>(".mermaid");
  if (diagrams.length) {
    jobs.push(
      import("mermaid").then(async ({ default: mermaid }) => {
        const dark = document.documentElement.dataset.theme === "dark";
        mermaid.initialize({ startOnLoad: false, securityLevel: "strict", theme: dark ? "dark" : "default" });
        for (const el of diagrams) {
          if (el.dataset.done) continue;
          el.dataset.done = "1";
          const src = el.textContent ?? "";
          try {
            const { svg } = await mermaid.render(`tessella-mermaid-${++mermaidId}`, src);
            el.innerHTML = svg;
            el.setAttribute("role", "img");
            el.setAttribute("aria-label", src.split("\n")[0] ?? "diagram");
          } catch (e) {
            el.classList.add("error");
            el.textContent = `${src}\n\n${e instanceof Error ? e.message : String(e)}`;
          }
        }
      }),
    );
  }
  const blocks = root.querySelectorAll<HTMLElement>("pre > code[class*='language-']");
  if (blocks.length) {
    const { languages } = await import("@codemirror/language-data");
    for (const code of blocks) {
      const lang = /language-([\w+#.-]+)/.exec(code.className)?.[1];
      const desc = lang ? LanguageDescription.matchLanguageName(languages, lang, true) : null;
      if (!desc) continue;
      jobs.push(
        desc.load().then((support) => {
          const text = code.textContent ?? "";
          const frag = document.createDocumentFragment();
          highlightCode(
            text,
            support.language.parser.parse(text),
            classHighlighter,
            (txt, cls) => {
              if (cls) {
                const s = document.createElement("span");
                s.className = cls;
                s.textContent = txt;
                frag.append(s);
              } else frag.append(txt);
            },
            () => frag.append("\n"),
          );
          code.replaceChildren(frag);
        }),
      );
    }
  }
  await Promise.all(jobs);
}
