// One open note: the editor (live preview or source), the reading view, and
// saving. Saving sends the text the editor started from ("base"), so the Rust
// side can merge if another program changed the file meanwhile. While the
// file still holds the base, only the changes made since are sent: typing in
// a long note then never builds or sends the whole text.

import type { ChangeSet, Text } from "@codemirror/state";
import { api, type PropValue, type SaveOutcome } from "../api";
import { fileDrops } from "../editor/attach";
import { blockHost } from "../editor/blockpreview";
import { createEditor, remoteChange, type Editor, type Mode } from "../editor/editor";
import type { CompletionSource } from "../editor/complete";
import { frontmatterRange, propertiesDOM, shownProps, type PreviewHost } from "../editor/livepreview";
import { t } from "../i18n";
import { basename, h } from "./dom";
import { notice } from "./modal";
import { enhanceReading, runQueries } from "./reading";
import { localDate, toggleTaskLine, wantsDoneDate } from "./tql";
import type { ViewHost } from "./views";
import { queryHost, refreshQueries } from "../editor/querypreview";
import { minimalChange } from "./periodic";
import { vimActions } from "../editor/vimload";
import { findSubLine } from "./hover";
import { slashCommands, type SlashCommand } from "../editor/slash";

/** Longest time typed text may stay only in memory while typing goes on. */
const MAX_UNSAVED_MS = 1000;
/** Resolves just after the next frame is drawn, or after 50 ms when no frame
 * comes (a hidden window draws none). */
function afterPaint(): Promise<void> {
  return new Promise((resolve) => {
    let done = false;
    const go = (): void => {
      if (!done) {
        done = true;
        resolve();
      }
    };
    if (typeof requestAnimationFrame === "function") requestAnimationFrame(() => setTimeout(go, 0));
    setTimeout(go, 50);
  });
}

/** A failed save is tried again after 2 s, then twice as long each time, 30 s at most. */
const RETRY_FIRST_MS = 2000;
const RETRY_MAX_MS = 30000;

export type ViewMode = Mode | "reading";

export interface NoteHost extends PreviewHost, CompletionSource {
  editorSettings(): { autosaveMs: number; lineNumbers: boolean; spellcheck: boolean; vim: boolean };
  /** Closes the tab that shows this note (Vim's :q). */
  closeNote(view: NoteView): void;
  /** App commands offered after "/" in the editor. */
  slashCommands?(): SlashCommand[];
  changed(view: NoteView): void;
  saved(view: NoteView, outcome: SaveOutcome): void;
  /** A save failed. `first` is true for the first failure of a run of them;
   * `kept` tells whether the text is kept outside the vault meanwhile. */
  failed(view: NoteView, error: unknown, first: boolean, kept: boolean): void;
  /** A save worked again after failing. */
  resumed?(view: NoteView): void;
  openHref(href: string, newTab: boolean): void;
  /** Opens a note at a 0-based line. */
  openPath(path: string, line: number | null, newTab: boolean): void;
  /** Ticks or unticks a task in another note (saving it first if open). */
  toggleTaskIn(path: string, line: number, text: string, doneDate: string | null): Promise<void>;
  /** Changes a property of a note from a view (saving the note first if open). */
  setPropertyIn(path: string, key: string, value: PropValue | null): Promise<void>;
  /** Address of a picture of the vault, or null. */
  imageFor(target: string, from: string): Promise<string | null>;
  weekStartsSunday(): boolean;
  /** Saves a pasted or dropped file for the note at `path`; gives the link to insert. */
  attach(path: string, name: string, bytes: Uint8Array): Promise<string>;
}

export class NoteView {
  readonly el: HTMLElement;
  editor: Editor;
  private reading: HTMLElement;
  private editorHost: HTMLElement;
  /** The text on disk as far as this view knows: what it was opened with or
   * last saved (a CodeMirror document, so keeping it copies nothing). */
  private baseDoc: Text;
  private baseString: string | null;
  /** BLAKE3 of `baseDoc` as the Rust side computed it, when known. */
  private baseHash: string | null;
  /** The edits made since `baseDoc`, or null when there are none. */
  private pending: ChangeSet | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  /** When the oldest edit not yet on disk was made. */
  private dirtySince: number | null = null;
  private saving: Promise<void> | null = null;
  /** Saves that failed in a row; the next real try waits until `retryAt`. */
  private failures = 0;
  private retryAt = 0;
  /** The text is kept outside the vault (a save failed or the file vanished). */
  private kept = false;
  private renderSeq = 0;
  dirty = false;
  mode: ViewMode;
  readonly utf8: boolean;
  readonly queries: ViewHost;

  constructor(
    public path: string,
    text: string,
    utf8: boolean,
    mode: ViewMode,
    private host: NoteHost,
    hash: string | null = null,
  ) {
    this.baseString = text;
    this.baseHash = hash;
    this.utf8 = utf8;
    this.mode = mode;
    this.editorHost = h("div", { class: "editor-host" });
    this.reading = h("article", { class: "reading markdown", tabindex: "0", "aria-label": t("note.reading", { name: basename(path) }) });
    this.el = h("div", { class: "note-view" }, this.editorHost, this.reading);
    if (!utf8) this.el.prepend(h("div", { class: "banner", role: "note" }, t("note.notUtf8")));
    this.queries = {
      origin: () => this.path,
      openPath: (p, line, newTab) => host.openPath(p, line, newTab),
      toggleTask: async (row) => {
        const date = wantsDoneDate(row.text) ? localDate() : null;
        if (row.path === this.path) {
          this.toggleTaskLine(row.line, row.text, date);
          await this.save();
          this.refreshQueries();
        } else await host.toggleTaskIn(row.path, row.line, row.text, date);
      },
      setProperty: (p, key, value) => host.setPropertyIn(p, key, value),
      imageUrl: (target, from) => host.imageFor(target, from),
      weekStartsSunday: () => host.weekStartsSunday(),
    };
    const s = host.editorSettings();
    this.editor = createEditor(
      this.editorHost,
      text,
      { mode: mode === "source" ? "source" : "live", lineNumbers: s.lineNumbers, spellcheck: s.spellcheck, vim: s.vim, readOnly: !utf8, label: t("note.editing", { name: basename(path) }) },
      host,
      host,
      (tr) => {
        if (tr.annotation(remoteChange)) return;
        this.pending = this.pending ? this.pending.compose(tr.changes) : tr.changes;
        this.dirty = true;
        this.schedule();
        host.changed(this);
      },
      [
        queryHost.of(this.queries),
        slashCommands.of(() => host.slashCommands?.() ?? []),
        vimActions.of({ save: () => this.save(), close: () => host.closeNote(this) }),
        blockHost.of({
          render: (src) => api.render(this.path, src),
          enhance: (el) => enhanceReading(el, this.queries),
          openHref: (href, newTab) => host.openHref(href, newTab),
        }),
        fileDrops(
          (name, bytes) => host.attach(this.path, name, bytes),
          () => ({ image: t("attach.image"), file: t("attach.file") }),
          (name, e) => notice(t("attach.failed", { name, error: e instanceof Error ? e.message : String(e) }), "error", 8000),
        ),
      ],
    );
    this.baseDoc = this.editor.view.state.doc;
    this.reading.addEventListener("click", (e) => this.onReadingClick(e));
    this.reading.addEventListener("auxclick", (e) => this.onReadingClick(e));
    this.applyMode();
  }

  text(): string {
    return this.editor.text();
  }

  setMode(mode: ViewMode): void {
    this.mode = mode;
    if (mode !== "reading") this.editor.setMode(mode);
    this.applyMode();
  }

  private applyMode(): void {
    const reading = this.mode === "reading";
    this.editorHost.hidden = reading;
    this.reading.hidden = !reading;
    if (reading) void this.renderReading();
  }

  focus(): void {
    if (this.mode === "reading") this.reading.focus();
    else this.editor.focus();
  }

  async renderReading(): Promise<void> {
    const seq = ++this.renderSeq;
    const text = this.text();
    const html = await api.render(this.path, text);
    if (seq !== this.renderSeq) return;
    this.reading.innerHTML = html;
    // The properties stand where live preview draws them, so that switching
    // modes moves nothing (DESIGN.md §2); here they are only shown.
    const fm = frontmatterRange(text.slice(0, 20000));
    if (fm) {
      const props = propertiesDOM(shownProps(text.slice(0, fm.to).split(/\r?\n/).slice(1, -1)).slice(0, 20));
      props.classList.add("reading-properties");
      this.reading.prepend(props);
    }
    await enhanceReading(this.reading, this.queries);
  }

  scrollToLine(line: number): void {
    if (this.mode === "reading") {
      const blocks = [...this.reading.querySelectorAll<HTMLElement>("[data-line]")];
      let best: HTMLElement | null = null;
      for (const b of blocks) if (Number(b.dataset.line) <= line) best = b;
      (best ?? blocks[0])?.scrollIntoView({ block: "start" });
    } else {
      this.editor.scrollToLine(line);
    }
  }

  /** Scrolls to a heading (#Heading) or block (#^id) given as a link subpath. */
  scrollToSub(sub: string): void {
    const i = findSubLine(this.text().split("\n"), sub);
    if (i >= 0) this.scrollToLine(i);
  }

  /** Saves after a pause in typing, and at least once a second while typing
   * goes on, so that a crash or a power cut loses one second at most. */
  private schedule(): void {
    const now = Date.now();
    if (this.dirtySince === null) this.dirtySince = now;
    // After a failed save the text is still kept within a second (outside the
    // vault), but the vault itself is tried again only at `retryAt`.
    const wait = Math.max(0, Math.min(this.host.editorSettings().autosaveMs, this.dirtySince + MAX_UNSAVED_MS - now));
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.autosave(), wait);
  }

  /** A save that typing asked for. It starts right after a frame is drawn:
   * its own work (joining a long note into one string and sending it) then
   * falls in the gap between two keys, not between a key and the frame that
   * shows it. */
  private async autosave(): Promise<void> {
    this.timer = null;
    await afterPaint();
    await this.save();
  }

  /** The text this view last read from or wrote to the note. */
  private base(): string {
    return (this.baseString ??= this.baseDoc.toString());
  }

  private setBase(doc: Text, hash: string | null, text: string | null = null): void {
    this.baseDoc = doc;
    this.baseString = text;
    this.baseHash = hash;
  }

  /** Saves now if there are unsaved edits; resolves when written. */
  async save(): Promise<void> {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    while (this.saving) await this.saving;
    if (!this.dirty || !this.utf8) return;
    if (this.failures > 0 && Date.now() < this.retryAt) {
      // Waiting to try the vault again: keep the newest text, and come back.
      this.dirtySince = null;
      await this.keep();
      this.retryLater();
      return;
    }
    const doc = this.editor.view.state.doc;
    const sent = this.pending;
    this.pending = null;
    this.dirty = false;
    this.dirtySince = null;
    this.saving = (async () => {
      try {
        let out: (SaveOutcome & { hash: string }) | null = null;
        if (sent && this.baseHash) {
          const changes: [number, number, string][] = [];
          sent.iterChanges((fromA, toA, _fromB, _toB, inserted) => void changes.push([fromA, toA, inserted.toString()]));
          const hash = await api.saveChanges(this.path, this.baseHash, changes);
          if (hash) out = { status: "saved", hash };
        }
        // No base known, or the file changed meanwhile: the whole text, merged.
        out ??= await api.save(this.path, doc.toString(), this.base());
        const after = this.failures > 0;
        this.failures = 0;
        if (this.kept && !this.dirty) {
          this.kept = false;
          await api.forgetUnsaved(this.path).catch(() => undefined);
        }
        if (after) this.host.resumed?.(this);
        if (out.status === "merged") {
          if (this.editor.view.state.doc === doc) {
            this.editor.setText(out.text);
            this.setBase(this.editor.view.state.doc, out.hash, out.text);
            this.pending = null;
          } else {
            // Typed while saving: keep what was sent as the base (the file
            // holds the merge of it), so that the next save merges again.
            this.setBase(doc, null);
            this.dirty = true;
            this.schedule();
          }
        } else {
          this.setBase(doc, out.hash);
        }
        this.host.saved(this, out);
      } catch (e) {
        // The edits sent are still to be saved, before those made since.
        if (sent) this.pending = this.pending ? sent.compose(this.pending) : sent;
        this.dirty = true;
        this.failures++;
        this.retryAt = Date.now() + Math.min(RETRY_MAX_MS, RETRY_FIRST_MS * 2 ** (this.failures - 1));
        const kept = await this.keep();
        this.host.failed(this, e, this.failures === 1, kept);
        this.retryLater();
      } finally {
        this.saving = null;
      }
    })();
    await this.saving;
    if (this.mode === "reading") void this.renderReading();
  }

  /** Keeps `text` outside the vault, so that it survives a crash while it
   * cannot be saved. Resolves to whether that worked. */
  async keep(text = this.text()): Promise<boolean> {
    try {
      await api.keepUnsaved(this.path, text, this.base());
      this.kept = true;
      return true;
    } catch {
      return false;
    }
  }

  /** The file is gone from disk (deleted or moved by another program). */
  async lost(): Promise<boolean> {
    this.dirty = true;
    return this.keep();
  }

  private retryLater(): void {
    if (this.timer) clearTimeout(this.timer);
    const wait = Math.max(0, Math.min(MAX_UNSAVED_MS, this.retryAt - Date.now()));
    this.timer = setTimeout(() => void this.autosave(), wait);
  }

  /** The file changed on disk. Unsaved edits are merged by the next save. */
  async reload(): Promise<void> {
    const data = await api.read(this.path);
    if (data.text === this.base()) {
      this.baseHash = data.hash;
      return;
    }
    if (this.dirty) {
      // The changes no longer apply to the file: the next save merges.
      this.baseHash = null;
      await this.save();
      return;
    }
    this.editor.setText(data.text);
    this.setBase(this.editor.view.state.doc, data.hash, data.text);
    this.pending = null;
    if (this.mode === "reading") void this.renderReading();
  }

  /** The note was renamed or moved. */
  moved(path: string): void {
    this.path = path;
    this.editor.setOptions({ label: t("note.editing", { name: basename(path) }) });
    this.reading.setAttribute("aria-label", t("note.reading", { name: basename(path) }));
  }

  private onReadingClick(e: MouseEvent): void {
    const target = e.target as HTMLElement;
    const box = target.closest<HTMLInputElement>("input.task-box");
    if (box && e.type === "click") {
      e.preventDefault();
      const li = box.closest<HTMLElement>("li[data-line]");
      const line = Number(box.dataset.task ?? li?.dataset.line ?? NaN);
      if (!Number.isNaN(line)) {
        this.toggleTaskLine(line, null, null);
        void this.renderReading();
      }
      return;
    }
    const a = target.closest<HTMLAnchorElement>("a[href]");
    if (!a) return;
    e.preventDefault();
    if (e.type === "auxclick" && e.button !== 1) return;
    if (a.classList.contains("tag")) {
      this.host.openHref(`tag:${a.dataset.tag ?? a.textContent ?? ""}`, false);
      return;
    }
    this.host.openHref(a.getAttribute("href") ?? "", e.ctrlKey || e.metaKey || e.button === 1);
  }

  /** Toggles the task on a 0-based line of this note; with `expect`, only if its text still matches. */
  private toggleTaskLine(line: number, expect: string | null, doneDate: string | null): void {
    const doc = this.editor.view.state.doc;
    if (line + 1 > doc.lines) return;
    const l = doc.line(line + 1);
    const next = toggleTaskLine(l.text, expect, doneDate);
    if (next === null || next === l.text) return;
    this.editor.view.dispatch({ changes: { from: l.from, to: l.to, insert: next } });
  }

  /** Cursor position in the text (UTF-16). */
  cursor(): number {
    return this.editor.view.state.selection.main.head;
  }

  /** Puts the cursor at a position (UTF-16) and focuses the editor. */
  setCursor(pos: number): void {
    const at = Math.max(0, Math.min(pos, this.editor.view.state.doc.length));
    this.editor.view.dispatch({ selection: { anchor: at }, scrollIntoView: true });
    if (this.mode !== "reading") this.editor.focus();
  }

  /** Replaces the text with the smallest edit (one undo step) and places the cursor. */
  applyText(next: string, cursor: number): void {
    const change = minimalChange(this.editor.view.state.doc.toString(), next);
    this.editor.view.dispatch({ changes: change, selection: { anchor: Math.min(cursor, next.length) }, scrollIntoView: true });
    if (this.mode === "reading") void this.renderReading();
    else this.editor.focus();
  }

  /** Re-runs the query blocks (the vault changed). */
  refreshQueries(): void {
    if (this.mode === "reading") void Promise.all(runQueries(this.reading, this.queries));
    else this.editor.view.dispatch({ effects: refreshQueries.of(null) });
  }

  destroy(): void {
    if (this.timer) clearTimeout(this.timer);
    this.editor.destroy();
    this.el.remove();
  }
}
