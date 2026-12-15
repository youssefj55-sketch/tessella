// Attachments that no note, canvas or base uses (P29), listed with their
// sizes so the user can tick the ones to send to the system trash. Files
// come back from the trash with the desktop's usual Restore.

import { api, type FileInfo } from "../api";
import { currentLanguage, t } from "../i18n";
import { clear, h } from "./dom";
import { confirm, notice, show } from "./modal";

export interface UnusedHost {
  open(path: string): Promise<void>;
  /** Called after files were moved to the trash. */
  trashed(paths: string[]): Promise<void>;
}

/** A size in the user's language: 820 o, 1,4 Mo… */
export function formatSize(bytes: number, lang: "fr" | "en" = currentLanguage()): string {
  const units = lang === "fr" ? ["o", "ko", "Mo", "Go"] : ["B", "KB", "MB", "GB"];
  let n = bytes;
  let u = 0;
  while (n >= 1000 && u < units.length - 1) {
    n /= 1000;
    u++;
  }
  const digits = u === 0 || n >= 100 ? 0 : 1;
  return `${new Intl.NumberFormat(lang, { maximumFractionDigits: digits }).format(n)} ${units[u]}`;
}

export async function openUnusedAttachments(host: UnusedHost): Promise<void> {
  const files = await api.unusedAttachments();
  const body = h("div", { class: "unused-attachments" });
  let close: () => void = () => undefined;
  const ticked = new Set(files.map((f) => f.path));
  const render = (): void => {
    clear(body);
    if (files.length === 0) {
      body.append(h("p", {}, t("unused.none")));
      return;
    }
    const total = files.filter((f) => ticked.has(f.path)).reduce((s, f) => s + f.size, 0);
    body.append(h("p", { class: "muted small" }, t("unused.help")));
    const list = h("ul", { class: "unused-list" });
    for (const f of files) list.append(row(f));
    const go = h("button", { type: "button", class: "danger" }, t("unused.trash", { n: ticked.size, size: formatSize(total) }));
    go.disabled = ticked.size === 0;
    go.addEventListener("click", () => void trash());
    body.append(list, h("div", { class: "modal-buttons" }, go));
  };
  const row = (f: FileInfo): HTMLElement => {
    const box = h("input", { type: "checkbox" }) as HTMLInputElement;
    box.checked = ticked.has(f.path);
    box.addEventListener("change", () => {
      if (box.checked) ticked.add(f.path);
      else ticked.delete(f.path);
      render();
    });
    const name = h("button", { type: "button", class: "link-button", title: t("unused.open") }, f.path);
    name.addEventListener("click", () => {
      close();
      void host.open(f.path);
    });
    return h("li", {}, h("label", {}, box, h("span", { class: "sr-only" }, f.path)), name, h("span", { class: "muted small" }, ` ${formatSize(f.size)}`));
  };
  const trash = async (): Promise<void> => {
    const paths = files.filter((f) => ticked.has(f.path)).map((f) => f.path);
    const ok = await confirm(t("unused.confirmTitle"), t("unused.confirmBody", { n: paths.length }), t("unused.confirmYes"), true);
    // The question took the dialog's place: bring the list back.
    if (!body.isConnected) close = show(t("unused.title"), body);
    if (!ok) return;
    const done: string[] = [];
    for (const p of paths) {
      try {
        await api.delete(p);
        done.push(p);
      } catch (e) {
        notice(String(e), "error", 8000);
      }
    }
    for (const p of done) {
      ticked.delete(p);
      files.splice(files.findIndex((f) => f.path === p), 1);
    }
    if (done.length) notice(t("unused.done", { n: done.length }));
    await host.trashed(done);
    render();
  };
  render();
  close = show(t("unused.title"), body);
}
