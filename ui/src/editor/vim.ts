// Vim key bindings (F48), from @replit/codemirror-vim (MIT). The ex commands
// :w, :q, :wq and :x act on the note through the editor's VimActions.

import { Facet, type Extension } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { Vim, vim } from "@replit/codemirror-vim";

export interface VimActions {
  save(): Promise<void>;
  close(): void;
}

export const vimActions = Facet.define<VimActions, VimActions | null>({ combine: (v) => v[0] ?? null });

let defined = false;

function defineEx(): void {
  if (defined) return;
  defined = true;
  const act = (cm: { cm6: EditorView }): VimActions | null => cm.cm6.state.facet(vimActions);
  Vim.defineEx("write", "w", (cm) => void act(cm)?.save());
  Vim.defineEx("quit", "q", (cm) => act(cm)?.close());
  const saveAndClose = (cm: { cm6: EditorView }): void => {
    const a = act(cm);
    if (a) void a.save().then(() => a.close());
  };
  Vim.defineEx("wq", "wq", saveAndClose);
  Vim.defineEx("xit", "x", saveAndClose);
}

/** The Vim extension, or nothing. Put it before the other key maps. */
export function vimMode(on: boolean): Extension {
  if (!on) return [];
  defineEx();
  return vim({ status: true });
}
