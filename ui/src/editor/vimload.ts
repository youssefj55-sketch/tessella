// Vim key bindings are loaded only for those who turn them on: the library is
// a large part of the editor's code, and the start-up does not wait for it.

import { Facet, type Extension } from "@codemirror/state";

export interface VimActions {
  save(): Promise<void>;
  close(): void;
}

/** What the ex commands :w, :q, :wq and :x do in this editor. */
export const vimActions = Facet.define<VimActions, VimActions | null>({ combine: (v) => v[0] ?? null });

let loaded: ((on: boolean) => Extension) | null = null;
let loading: Promise<void> | null = null;

/** Loads the Vim bindings; resolves at once when they are in. */
export function loadVim(): Promise<void> {
  loading ??= import("./vim").then((m) => {
    loaded = m.vimMode;
  });
  return loading;
}

/** The Vim extension if loaded (call loadVim first), or nothing. */
export function vimMode(on: boolean): Extension {
  return on && loaded ? loaded(true) : [];
}

export function vimLoaded(): boolean {
  return loaded !== null;
}
