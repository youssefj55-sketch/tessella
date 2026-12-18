// Find and replace in the note: the panel above the text, in the app's own
// controls and words, in place of CodeMirror's (bare system fields and
// buttons, English labels, a "×" character for its close button).

import { closeSearchPanel, findNext, findPrevious, getSearchQuery, replaceAll, replaceNext, SearchQuery, setSearchQuery } from "@codemirror/search";
import { EditorState } from "@codemirror/state";
import type { EditorView, Panel, ViewUpdate } from "@codemirror/view";
import { t } from "../i18n";
import { h } from "../ui/dom";
import { iconButton } from "../ui/icons";

/** Matches counted at most: past that the count says "1000+". */
export const COUNT_MAX = 1000;

/** Where the selection is among the matches of `q` (1-based, 0 if not on one), and how many there are. */
export function matchCount(state: EditorState, q: SearchQuery): { current: number; total: number; more: boolean } {
  if (!q.valid || !q.search) return { current: 0, total: 0, more: false };
  const sel = state.selection.main;
  const cursor = q.getCursor(state);
  let total = 0;
  let current = 0;
  for (let m = cursor.next(); !m.done; m = cursor.next()) {
    total++;
    if (m.value.from === sel.from && m.value.to === sel.to) current = total;
    if (total >= COUNT_MAX) return { current, total, more: !cursor.next().done };
  }
  return { current, total, more: false };
}

export function findPanel(view: EditorView): Panel {
  const q0 = getSearchQuery(view.state);
  const field = h("input", { type: "text", class: "find-field", name: "search", spellcheck: "false", placeholder: t("find.field"), "aria-label": t("find.field") });
  // CodeMirror focuses (and selects) the element marked main-field when the panel opens.
  field.setAttribute("main-field", "true");
  field.value = q0.search;
  const repl = h("input", { type: "text", class: "find-field", name: "replace", spellcheck: "false", placeholder: t("find.replaceWith"), "aria-label": t("find.replaceWith") });
  repl.value = q0.replace;
  const option = (label: string, on: boolean) => h("button", { type: "button", class: "small find-option", "aria-pressed": String(on) }, label);
  const cased = option(t("find.case"), q0.caseSensitive);
  const word = option(t("find.word"), q0.wholeWord);
  const regex = option(t("find.regex"), q0.regexp);
  const count = h("span", { class: "find-count", role: "status" });
  const pressed = (b: HTMLElement) => b.getAttribute("aria-pressed") === "true";

  const query = () => new SearchQuery({ search: field.value, replace: repl.value, caseSensitive: pressed(cased), wholeWord: pressed(word), regexp: pressed(regex) });
  const commit = () => {
    const q = query();
    if (!q.eq(getSearchQuery(view.state))) view.dispatch({ effects: setSearchQuery.of(q) });
  };
  let shown = "";
  const showCount = (state: EditorState) => {
    const q = getSearchQuery(state);
    let text = "";
    if (q.search && !q.valid) text = t("find.invalid");
    else if (q.search) {
      const c = matchCount(state, q);
      const total = c.more ? `${c.total}+` : String(c.total);
      text = c.total === 0 ? t("find.none") : c.current ? t("find.position", { i: c.current, n: total }) : t("find.total", { n: total });
    }
    if (text !== shown) count.textContent = shown = text;
    field.toggleAttribute("aria-invalid", text === t("find.none") || text === t("find.invalid"));
  };

  for (const el of [field, repl]) el.addEventListener("input", commit);
  for (const b of [cased, word, regex]) {
    b.addEventListener("click", () => {
      b.setAttribute("aria-pressed", String(!pressed(b)));
      commit();
    });
  }
  const prev = iconButton("up", t("find.previous"), () => findPrevious(view), "Shift+Enter");
  const next = iconButton("down", t("find.next"), () => findNext(view), "Enter");
  const close = iconButton("close", t("find.close"), () => closeSearchPanel(view), "Escape");
  const one = h("button", { type: "button", class: "small" }, t("find.replace"));
  one.addEventListener("click", () => replaceNext(view));
  const all = h("button", { type: "button", class: "small" }, t("find.replaceAll"));
  all.addEventListener("click", () => replaceAll(view));

  const replaceRow = h("div", { class: "find-row" }, repl, one, all);
  const dom = h(
    "div",
    { class: "find-panel", role: "search", "aria-label": t("find.title") },
    h("div", { class: "find-row" }, field, count, prev, next, cased, word, regex, close),
    replaceRow,
  );
  dom.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      e.preventDefault();
      closeSearchPanel(view);
    } else if (e.key === "Enter" && e.target === field) {
      e.preventDefault();
      (e.shiftKey ? findPrevious : findNext)(view);
    } else if (e.key === "Enter" && e.target === repl) {
      e.preventDefault();
      (e.ctrlKey || e.metaKey ? replaceAll : replaceNext)(view);
    }
  });
  const readOnly = (state: EditorState) => state.readOnly;
  replaceRow.hidden = readOnly(view.state);

  return {
    dom,
    top: true,
    mount: () => showCount(view.state),
    update(u: ViewUpdate) {
      for (const tr of u.transactions) {
        for (const e of tr.effects) {
          if (e.is(setSearchQuery) && !e.value.eq(query())) {
            field.value = e.value.search;
            repl.value = e.value.replace;
            cased.setAttribute("aria-pressed", String(e.value.caseSensitive));
            word.setAttribute("aria-pressed", String(e.value.wholeWord));
            regex.setAttribute("aria-pressed", String(e.value.regexp));
          }
        }
      }
      replaceRow.hidden = readOnly(u.state);
      if (u.docChanged || u.selectionSet || u.transactions.some((tr) => tr.effects.some((e) => e.is(setSearchQuery)))) showCount(u.state);
    },
  };
}
