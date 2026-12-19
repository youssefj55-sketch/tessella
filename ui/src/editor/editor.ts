// The Markdown editor: CodeMirror 6 with Tessella's syntax, live preview,
// completion and Markdown-aware commands.

import { autocompletion, closeBrackets, closeBracketsKeymap, completionKeymap } from "@codemirror/autocomplete";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { markdown, markdownKeymap, markdownLanguage } from "@codemirror/lang-markdown";
import { languages } from "@codemirror/language-data";
import { bracketMatching, foldGutter, foldKeymap, HighlightStyle, indentOnInput, syntaxHighlighting } from "@codemirror/language";
import { highlightSelectionMatches, search, searchKeymap } from "@codemirror/search";

/** Editor bindings left to the application's own commands. */
const APP_KEYS = new Set(["Mod-g", "Mod-Shift-l"]);
import { Annotation, Compartment, EditorSelection, EditorState, type Extension, type StateCommand, type Transaction } from "@codemirror/state";
import { drawSelection, dropCursor, EditorView, keymap, lineNumbers, placeholder, rectangularSelection, crosshairCursor, highlightSpecialChars } from "@codemirror/view";
import { tags as t } from "@lezer/highlight";
import { linkCompletion, tagCompletion, type CompletionSource } from "./complete";
import { rhythm } from "./rhythm";
import { frontmatterPreview, frontmatterRange, linkClicks, livePreview, previewHost, type PreviewHost } from "./livepreview";
import { blockPreview } from "./blockpreview";
import { queryPreview } from "./querypreview";
import { hashtag, tessellaMarkdown } from "./syntax";
import { loadVim, vimLoaded, vimMode } from "./vimload";
import { slashCompletion } from "./slash";
import { outsideMath, plainBracketsInMath } from "./math";
import { hiddenComments } from "./comments";
import { findPanel } from "./findpanel";
import { t as tr } from "../i18n";

export type Mode = "live" | "source";

/** Marks changes that came from disk rather than from typing. */
export const remoteChange = Annotation.define<boolean>();

export interface EditorOptions {
  mode: Mode;
  lineNumbers: boolean;
  spellcheck: boolean;
  /** Vim key bindings. */
  vim: boolean;
  readOnly: boolean;
  /** Translated aria-label of the editing area. */
  label: string;
}

const highlight = HighlightStyle.define([
  { tag: t.heading, fontWeight: "600" },
  { tag: t.strong, fontWeight: "700" },
  { tag: t.emphasis, fontStyle: "italic" },
  { tag: t.strikethrough, textDecoration: "line-through" },
  { tag: t.link, class: "tk-link" },
  { tag: t.url, class: "tk-url" },
  { tag: t.monospace, class: "tk-code" },
  { tag: hashtag, class: "tk-tag" },
  { tag: t.labelName, class: "tk-info" },
  { tag: t.comment, class: "tk-comment" },
  { tag: t.processingInstruction, class: "tk-mark" },
  { tag: t.special(t.emphasis), class: "tk-highlight" },
  { tag: t.special(t.string), class: "tk-math" },
  { tag: t.quote, class: "tk-quote" },
  { tag: t.keyword, class: "tk-keyword" },
  { tag: [t.string, t.regexp], class: "tk-string" },
  { tag: [t.number, t.bool, t.atom], class: "tk-number" },
  { tag: [t.definition(t.variableName), t.function(t.variableName)], class: "tk-def" },
  { tag: t.meta, class: "tk-meta" },
]);

/** Wraps the selection in `mark` (or removes it when already wrapped). */
export function toggleWrap(mark: string): StateCommand {
  return ({ state, dispatch }) => {
    const tr = state.changeByRange((range) => {
      const before = state.sliceDoc(range.from - mark.length, range.from);
      const after = state.sliceDoc(range.to, range.to + mark.length);
      if (before === mark && after === mark) {
        return {
          changes: [
            { from: range.from - mark.length, to: range.from },
            { from: range.to, to: range.to + mark.length },
          ],
          range: EditorSelection.range(range.from - mark.length, range.to - mark.length),
        };
      }
      return {
        changes: [
          { from: range.from, insert: mark },
          { from: range.to, insert: mark },
        ],
        range: EditorSelection.range(range.from + mark.length, range.to + mark.length),
      };
    });
    dispatch(state.update(tr, { scrollIntoView: true, userEvent: "input" }));
    return true;
  };
}

/** Cycles the current lines through "- [ ] ", "- [x] " and plain. */
export const toggleTask: StateCommand = ({ state, dispatch }) => {
  const changes: { from: number; to: number; insert: string }[] = [];
  const seen = new Set<number>();
  for (const r of state.selection.ranges) {
    for (let pos = r.from; pos <= r.to; ) {
      const line = state.doc.lineAt(pos);
      pos = line.to + 1;
      if (seen.has(line.number)) continue;
      seen.add(line.number);
      const m = /^(\s*)(?:([-*+]|\d+[.)]) )?(\[(.)\] )?/.exec(line.text)!;
      const indent = m[1]!;
      const bullet = m[2];
      const box = m[4];
      const start = line.from + indent.length;
      const end = line.from + m[0].length;
      let insert: string;
      if (box === undefined) insert = `${bullet ?? "-"} [ ] `;
      else if (box === " ") insert = `${bullet ?? "-"} [x] `;
      else insert = "";
      changes.push({ from: start, to: end, insert });
    }
  }
  dispatch(state.update({ changes, userEvent: "input" }));
  return true;
};

/** Sets the heading level of the current line (0 removes it). */
export function setHeading(level: number): StateCommand {
  return ({ state, dispatch }) => {
    const line = state.doc.lineAt(state.selection.main.head);
    const m = /^#{1,6} /.exec(line.text);
    const insert = level > 0 ? `${"#".repeat(level)} ` : "";
    dispatch(state.update({ changes: { from: line.from, to: line.from + (m ? m[0].length : 0), insert }, userEvent: "input" }));
    return true;
  };
}

/** Puts [[ ]] around the selection, or inserts them at the cursor. */
export const insertLink: StateCommand = ({ state, dispatch }) => {
  const tr = state.changeByRange((r) => ({
    changes: [
      { from: r.from, insert: "[[" },
      { from: r.to, insert: "]]" },
    ],
    range: r.empty ? EditorSelection.cursor(r.from + 2) : EditorSelection.range(r.from + 2, r.to + 2),
  }));
  dispatch(state.update(tr, { userEvent: "input" }));
  return true;
};

// The properties block is at the very top: its start is enough to find it.
const liveRhythm = rhythm((state) => frontmatterRange(state.doc.sliceString(0, Math.min(state.doc.length, 1 << 16))));

function modeExtensions(mode: Mode): Extension {
  return mode === "live" ? [livePreview(true), hiddenComments, frontmatterPreview, queryPreview, blockPreview, liveRhythm] : livePreview(false);
}

/** Proportional text in the editor (CodeMirror defaults to monospace). */
const baseTheme = EditorView.theme({
  "&": { fontSize: "var(--font-size)" },
  ".cm-scroller": { fontFamily: "var(--font-text)", lineHeight: "1.65" },
  // Here rather than in styles.css: CodeMirror's own padding would win there.
  ".cm-content": { padding: "var(--page-top) var(--page-side) 40vh" },
});

export interface Editor {
  view: EditorView;
  setMode(mode: Mode): void;
  setOptions(o: Partial<EditorOptions>): void;
  setText(text: string, keepCursor?: boolean): void;
  text(): string;
  scrollToLine(line: number, select?: boolean): void;
  focus(): void;
  destroy(): void;
}

export function createEditor(parent: HTMLElement, text: string, opts: EditorOptions, host: PreviewHost, src: CompletionSource, onChange: (tr: Transaction) => void, extra: Extension = []): Editor {
  const modeC = new Compartment();
  const numbersC = new Compartment();
  const attrsC = new Compartment();
  const roC = new Compartment();
  const vimC = new Compartment();
  let current = { ...opts };

  const attrs = (o: EditorOptions): Extension =>
    EditorView.contentAttributes.of({ spellcheck: o.spellcheck ? "true" : "false", "aria-label": o.label, "aria-multiline": "true", tabindex: "0" });

  const state = EditorState.create({
    doc: text,
    selection: { anchor: bodyStart(text) },
    extensions: [
      // First, so that Vim sees keys before the other key maps.
      vimC.of(vimMode(opts.vim)),
      previewHost.of(host),
      extra,
      baseTheme,
      modeC.of(modeExtensions(opts.mode)),
      numbersC.of(opts.lineNumbers ? [lineNumbers(), foldGutter()] : []),
      attrsC.of(attrs(opts)),
      roC.of([EditorState.readOnly.of(opts.readOnly), EditorView.editable.of(!opts.readOnly)]),
      history(),
      drawSelection(),
      // An empty note shows a quiet hint where the text will go.
      placeholder(tr("editor.placeholder")),
      dropCursor(),
      highlightSpecialChars(),
      EditorState.allowMultipleSelections.of(true),
      indentOnInput(),
      bracketMatching(),
      plainBracketsInMath,
      closeBrackets(),
      rectangularSelection(),
      crosshairCursor(),
      highlightSelectionMatches(),
      search({ top: true, createPanel: findPanel }),
      EditorView.lineWrapping,
      markdown({ base: markdownLanguage, codeLanguages: languages, extensions: [tessellaMarkdown], addKeymap: true }),
      syntaxHighlighting(highlight),
      autocompletion({ override: [linkCompletion(src), tagCompletion(src), slashCompletion].map(outsideMath), icons: false }),
      linkClicks,
      keymap.of([
        { key: "Mod-b", run: toggleWrap("**") },
        { key: "Mod-i", run: toggleWrap("*") },
        { key: "Mod-Shift-x", run: toggleWrap("~~") },
        { key: "Mod-Shift-h", run: toggleWrap("==") },
        { key: "Mod-`", run: toggleWrap("`") },
        { key: "Mod-l", run: toggleTask },
        { key: "Mod-Alt-k", run: insertLink },
        ...[0, 1, 2, 3, 4, 5, 6].map((n) => ({ key: `Mod-Alt-${n}`, run: setHeading(n) })),
        ...closeBracketsKeymap,
        ...markdownKeymap,
        ...defaultKeymap,
        // Ctrl+G and Ctrl+Shift+G open the graphs, Ctrl+Shift+L another command:
        // F3 and Shift+F3 still find the next and previous match.
        ...searchKeymap.filter((b) => !APP_KEYS.has(b.key ?? "")),
        ...historyKeymap,
        ...foldKeymap,
        ...completionKeymap,
        indentWithTab,
      ]),
      EditorView.updateListener.of((u) => {
        for (const tr of u.transactions) if (tr.docChanged) onChange(tr);
      }),
    ],
  });
  const view = new EditorView({ state, parent });
  // Vim asked for before its bindings were in: they come in as soon as loaded.
  const vimLater = (): void => {
    if (!current.vim || vimLoaded()) return;
    void loadVim().then(() => {
      if (current.vim && view.dom.isConnected) view.dispatch({ effects: vimC.reconfigure(vimMode(true)) });
    });
  };
  vimLater();

  return {
    view,
    setMode(mode) {
      current.mode = mode;
      view.dispatch({ effects: modeC.reconfigure(modeExtensions(mode)) });
    },
    setOptions(o) {
      const vimChanged = o.vim !== undefined && o.vim !== current.vim;
      current = { ...current, ...o };
      view.dispatch({
        effects: [
          ...(vimChanged ? [vimC.reconfigure(vimMode(current.vim))] : []),
          numbersC.reconfigure(current.lineNumbers ? [lineNumbers(), foldGutter()] : []),
          attrsC.reconfigure(attrs(current)),
          roC.reconfigure([EditorState.readOnly.of(current.readOnly), EditorView.editable.of(!current.readOnly)]),
        ],
      });
      if (vimChanged) vimLater();
    },
    setText(newText, keepCursor = true) {
      const old = view.state.doc.toString();
      if (old === newText) return;
      // Replace only the changed middle so the cursor and undo history stay sensible.
      let a = 0;
      while (a < old.length && a < newText.length && old[a] === newText[a]) a++;
      let b = 0;
      while (b < old.length - a && b < newText.length - a && old[old.length - 1 - b] === newText[newText.length - 1 - b]) b++;
      view.dispatch({
        changes: { from: a, to: old.length - b, insert: newText.slice(a, newText.length - b) },
        selection: keepCursor ? undefined : { anchor: bodyStart(newText) },
        annotations: remoteChange.of(true),
      });
    },
    text: () => view.state.doc.toString(),
    scrollToLine(line, select = true) {
      const l = view.state.doc.line(Math.max(1, Math.min(view.state.doc.lines, line + 1)));
      view.dispatch({ selection: select ? { anchor: l.from } : undefined, effects: EditorView.scrollIntoView(l.from, { y: "start", yMargin: 40 }) });
    },
    focus: () => view.focus(),
    destroy: () => view.destroy(),
  };
}

/** Where the cursor starts in a note: just after its properties block, so the
 * properties stay drawn as a table until the user moves into them. */
export function bodyStart(text: string): number {
  const r = frontmatterRange(text.slice(0, 20000));
  if (!r) return 0;
  return text.startsWith("\n", r.to) ? r.to + 1 : text.startsWith("\r\n", r.to) ? r.to + 2 : r.to;
}
