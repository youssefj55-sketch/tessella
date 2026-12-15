import * as commands from "../commands";
import { icon } from "./icons";
import { h } from "./dom";
import { t } from "../i18n";
import { announce, notice, show } from "./modal";

/** Saves the user's bindings (by command id) wherever they are kept. */
export type SaveKeys = (keys: Record<string, string[]>) => Promise<void>;

/**
 * The shortcut editor: every command with its keys, a way to add a key by
 * pressing it, remove one, reset to the default, and move the whole set
 * between machines as a small JSON file.
 */
export function openShortcutEditor(save: SaveKeys): void {
  let filter = "";
  /** A key waiting for the user's word because another command has it. */
  let pending: { id: string; key: string; others: commands.Command[] } | null = null;
  const list = h("div", { class: "keys-list" });
  const bar = h("div", { class: "keys-conflict", role: "alert", hidden: true });
  const io = h("textarea", { class: "keys-io", rows: 6, spellcheck: "false", "aria-label": t("keys.file"), hidden: true }) as HTMLTextAreaElement;
  const ioApply = h("button", { type: "button", hidden: true, onclick: () => void importText() }, t("keys.importApply"));

  const persist = async () => {
    await save(commands.getOverrides());
    draw();
  };
  const setKeys = (id: string, keys: string[]) => {
    const c = commands.get(id);
    const same = c && JSON.stringify(c.keys ?? []) === JSON.stringify(keys);
    commands.setKeysFor(id, same ? null : keys);
  };
  const add = (id: string, key: string) => {
    const c = commands.get(id);
    if (!c) return;
    const others = commands.boundTo(key, id);
    if (others.length) {
      pending = { id, key, others };
      draw();
      return;
    }
    if (!commands.keysOf(c).includes(key)) setKeys(id, [...commands.keysOf(c), key].slice(-4));
    void persist();
  };
  const takeOver = () => {
    if (!pending) return;
    for (const o of pending.others) setKeys(o.id, commands.keysOf(o).filter((k) => k !== pending!.key));
    const c = commands.get(pending.id);
    if (c) setKeys(c.id, [...commands.keysOf(c), pending.key].slice(-4));
    pending = null;
    void persist();
  };
  const capture = (id: string, btn: HTMLButtonElement) => {
    btn.textContent = t("keys.press");
    btn.classList.add("capturing");
    const onKey = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === "Escape") return stop();
      const name = commands.keyName(e);
      if (["Control", "Meta", "Alt", "Shift"].includes(e.key)) return;
      if (!commands.bindable(name)) {
        notice(t("keys.needModifier"));
        return;
      }
      stop();
      add(id, name);
    };
    const stop = () => {
      btn.removeEventListener("keydown", onKey, true);
      btn.removeEventListener("blur", stop);
      btn.classList.remove("capturing");
      btn.textContent = t("keys.add");
    };
    btn.addEventListener("keydown", onKey, true);
    btn.addEventListener("blur", stop);
  };
  async function importText(): Promise<void> {
    try {
      const keys = commands.parseKeys(io.value);
      commands.setOverrides(keys);
      io.hidden = true;
      ioApply.hidden = true;
      await persist();
      notice(t("keys.imported", { n: Object.keys(keys).length }));
    } catch {
      notice(t("keys.importBad"), "error");
    }
  }

  function draw(): void {
    bar.hidden = !pending;
    bar.replaceChildren();
    if (pending) {
      bar.append(
        h("span", {}, t("keys.conflict", { key: commands.keyLabel(pending.key), names: pending.others.map((c) => c.name()).join(", ") })),
        h("button", { type: "button", class: "danger", onclick: takeOver }, t("keys.takeOver")),
        h("button", { type: "button", onclick: () => ((pending = null), draw()) }, t("common.cancel")),
      );
    }
    const q = filter.trim().toLowerCase();
    const clashes = commands.conflicts();
    const overrides = commands.getOverrides();
    const rows = commands
      .all()
      .filter((c) => !q || c.name().toLowerCase().includes(q) || commands.keysOf(c).some((k) => commands.keyLabel(k).toLowerCase().includes(q)))
      .sort((a, b) => a.name().localeCompare(b.name()))
      .map((c) => {
        const addBtn = h("button", { type: "button", class: "keys-add", "aria-label": t("keys.addFor", { name: c.name() }) }, t("keys.add")) as HTMLButtonElement;
        addBtn.addEventListener("click", () => capture(c.id, addBtn));
        const chips = commands.keysOf(c).map((k) =>
          h(
            "span",
            { class: clashes.has(k) ? "keys-chip clash" : "keys-chip" },
            h("kbd", {}, commands.keyLabel(k)),
            h(
              "button",
              {
                type: "button",
                class: "icon",
                "aria-label": t("keys.remove", { key: commands.keyLabel(k), name: c.name() }),
                onclick: () => {
                  setKeys(c.id, commands.keysOf(c).filter((x) => x !== k));
                  void persist();
                },
              },
              icon("close"),
            ),
          ),
        );
        const reset =
          c.id in overrides
            ? h(
                "button",
                {
                  type: "button",
                  class: "keys-reset",
                  onclick: () => {
                    commands.setKeysFor(c.id, null);
                    void persist();
                  },
                },
                t("keys.reset"),
              )
            : null;
        return h("div", { class: "keys-row", role: "group", "aria-label": c.name() }, h("span", { class: "keys-name" }, c.name()), h("span", { class: "keys-chips" }, ...chips, addBtn, reset));
      });
    // Redrawing removes the focused button: keep the focus on the same row,
    // so Escape and Tab still work inside the dialog.
    const active = document.activeElement;
    const row = active && list.contains(active) ? active.closest(".keys-row")?.getAttribute("aria-label") : null;
    list.replaceChildren(...(rows.length ? rows : [h("p", { class: "muted" }, t("keys.none"))]));
    if (row != null) {
      const again = [...list.querySelectorAll<HTMLElement>(".keys-row")].find((r) => r.getAttribute("aria-label") === row);
      (again?.querySelector<HTMLElement>(".keys-add") ?? search).focus();
    }
  }

  const search = h("input", { type: "search", placeholder: t("keys.filter"), "aria-label": t("keys.filter") }) as HTMLInputElement;
  search.addEventListener("input", () => {
    filter = search.value;
    draw();
  });
  const tools = h(
    "div",
    { class: "keys-tools" },
    h(
      "button",
      {
        type: "button",
        onclick: () => {
          io.value = commands.exportKeys();
          io.hidden = false;
          ioApply.hidden = true;
          io.select();
          void navigator.clipboard?.writeText(io.value).then(
            () => announce(t("keys.copied")),
            () => undefined,
          );
        },
      },
      t("keys.export"),
    ),
    h(
      "button",
      {
        type: "button",
        onclick: () => {
          io.value = "";
          io.hidden = false;
          ioApply.hidden = false;
          io.focus();
        },
      },
      t("keys.import"),
    ),
    h(
      "button",
      {
        type: "button",
        class: "danger",
        onclick: () => {
          commands.setOverrides({});
          pending = null;
          void persist();
        },
      },
      t("keys.resetAll"),
    ),
  );
  draw();
  show(t("keys.title"), h("div", { class: "keys-editor" }, search, bar, list, tools, io, ioApply), true);
  search.focus();
}
