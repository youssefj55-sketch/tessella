// Find and replace in every note (F81): a preview of each change first, then
// one step to apply, which the "Undo the last vault replace" command reverses.

import { api, type PlanView } from "../api";
import { t } from "../i18n";
import { clear, h } from "./dom";
import { closeModal, notice, show } from "./modal";

export interface ReplaceHost {
  folders(): string[];
  saveAll(): Promise<void>;
  /** Called with the notes that changed, to reload those that are open. */
  applied(paths: string[]): Promise<void>;
}

export function openReplaceDialog(host: ReplaceHost, initial = ""): void {
  const find = h("input", { type: "text", class: "modal-input", value: initial, spellcheck: "false", "aria-label": t("replace.find") });
  const repl = h("input", { type: "text", class: "modal-input", spellcheck: "false", "aria-label": t("replace.with") });
  const regex = h("input", { type: "checkbox" });
  const cased = h("input", { type: "checkbox" });
  const folder = h("select", { "aria-label": t("replace.folder") }, h("option", { value: "" }, t("replace.wholeVault")), ...host.folders().map((f) => h("option", { value: f }, `${f}/`)));
  const preview = h("button", { type: "submit", class: "primary" }, t("replace.preview"));
  const go = h("button", { type: "button", class: "danger" }, t("replace.go", { n: 0 }));
  go.hidden = true;
  const results = h("div", { class: "replace-results", role: "region", "aria-live": "polite", "aria-label": t("replace.results") });
  let plan: PlanView | null = null;
  const stale = () => {
    plan = null;
    go.hidden = true;
  };
  for (const el of [find, repl, regex, cased, folder]) el.addEventListener("input", stale);

  const form = h(
    "form",
    { class: "replace-form" },
    h("label", {}, t("replace.find"), find),
    h("label", {}, t("replace.with"), repl),
    h("div", { class: "replace-options" }, h("label", {}, regex, ` ${t("replace.regex")}`), h("label", {}, cased, ` ${t("replace.case")}`), h("label", {}, `${t("replace.folder")} `, folder)),
    h("p", { class: "muted small" }, t("replace.help")),
    h("div", { class: "modal-actions" }, preview, go),
    results,
  );
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    void run();
  });

  async function run(): Promise<void> {
    clear(results);
    stale();
    try {
      await host.saveAll();
      plan = await api.planReplace({ find: find.value, replacement: repl.value, regex: regex.checked, caseSensitive: cased.checked, folder: folder.value });
    } catch (e) {
      results.append(h("p", { class: "error" }, String(e)));
      return;
    }
    const n = plan.links_updated;
    if (plan.files.length === 0) {
      results.append(h("p", {}, t("replace.none")));
      return;
    }
    results.append(h("p", { class: "replace-summary" }, t("replace.summary", { n, files: plan.files.length })));
    const list = h("ul", { class: "replace-files" });
    for (const f of plan.files) {
      const samples = (f.samples ?? []).map((s) =>
        h("li", { class: "replace-sample" }, h("span", { class: "replace-line" }, String(s.line + 1)), h("del", {}, s.before), h("ins", {}, s.after)),
      );
      list.append(h("li", {}, h("strong", {}, f.path), h("span", { class: "muted" }, ` · ${t("replace.count", { n: f.changes })}`), h("ul", { class: "plain-list" }, ...samples)));
    }
    results.append(list);
    if (plan.skipped.length) results.append(h("p", { class: "muted" }, t("replace.skipped", { files: plan.skipped.map((s) => s.path).join(", ") })));
    go.textContent = t("replace.go", { n: plan.files.length });
    go.hidden = false;
  }

  go.addEventListener("click", async () => {
    if (!plan) return;
    const done = plan;
    go.disabled = true;
    try {
      const changed = await api.applyPlan(done.id);
      closeModal();
      await host.applied(changed);
      notice(t("replace.done", { n: done.links_updated, files: done.files.length }), "info", 8000);
    } catch (e) {
      notice(String(e), "error", 8000);
      go.disabled = false;
      stale();
    }
  });

  show(t("replace.title"), form, true);
  find.focus();
  find.select();
}

/** Undoes the last replace and says what was put back. */
export async function undoReplace(applied: (paths: string[]) => Promise<void>): Promise<void> {
  try {
    const r = await api.undoReplace();
    await applied(r.restored);
    notice(r.kept.length ? t("replace.undoneKept", { n: r.restored.length, kept: r.kept.join(", ") }) : t("replace.undone", { n: r.restored.length }), "info", 8000);
  } catch (e) {
    notice(String(e), "error");
  }
}
