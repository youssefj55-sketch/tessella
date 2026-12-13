// Code colours of the published site (loaded only on pages with code).
import { LanguageDescription } from "@codemirror/language";
import { languages } from "@codemirror/language-data";
import { classHighlighter, highlightCode } from "@lezer/highlight";

window.TessellaHighlight = async (els: HTMLElement[]) => {
  await Promise.all(
    els.map(async (code) => {
      if (code.dataset.done) return;
      code.dataset.done = "1";
      const lang = /language-([\w+#.-]+)/.exec(code.className)?.[1];
      const desc = lang ? LanguageDescription.matchLanguageName(languages, lang, true) : null;
      if (!desc) return;
      const support = await desc.load();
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
};
