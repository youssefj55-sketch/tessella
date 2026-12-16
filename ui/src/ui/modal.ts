// Dialogs: a filterable list (quick switcher, command palette, pickers), a
// text prompt, a confirmation, and short notices read out by screen readers.

import { t } from "../i18n";
import { icon } from "./icons";
import { clear, h } from "./dom";

let open: { close: () => void } | null = null;

export function closeModal(): void {
  open?.close();
}

export function isModalOpen(): boolean {
  return open !== null;
}

function shell(label: string, onClose: () => void): { root: HTMLElement; box: HTMLElement; close: () => void } {
  closeModal();
  const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const box = h("div", { class: "modal", role: "dialog", "aria-modal": "true", "aria-label": label });
  const root = h("div", { class: "modal-backdrop" }, box);
  root.addEventListener("mousedown", (e) => {
    if (e.target === root) close();
  });
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    document.removeEventListener("keydown", lost);
    root.remove();
    open = null;
    onClose();
    previous?.focus();
  };
  // Keep Tab inside the dialog.
  box.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      close();
    } else if (e.key === "Tab") {
      const items = [...box.querySelectorAll<HTMLElement>("input, button, select, textarea, [tabindex='0']")].filter((x) => !x.hasAttribute("disabled"));
      if (items.length === 0) return;
      const first = items[0]!;
      const last = items[items.length - 1]!;
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    }
  });
  // When the focused control was removed, the focus falls back to the body
  // and the dialog no longer sees Escape: catch it there.
  const lost = (e: KeyboardEvent) => {
    if (e.key === "Escape" && !closed && (document.activeElement === document.body || document.activeElement === null)) {
      e.preventDefault();
      close();
    }
  };
  document.addEventListener("keydown", lost);
  document.body.append(root);
  open = { close };
  return { root, box, close };
}

export interface PickOptions<T> {
  label: string;
  placeholder: string;
  items: (query: string) => Promise<T[]> | T[];
  render: (item: T) => Node;
  hint?: (item: T) => string | null;
  /** Called with the chosen item, or null with the query when nothing matched. */
  choose: (item: T | null, query: string, mod: boolean) => void;
  empty?: (query: string) => string;
  initial?: string;
  /** The heading of the item's group: a heading line is drawn where the group changes. */
  group?: (item: T) => string;
  /** Extra class for the dialog (its look). */
  kind?: string;
  /** The words under the list; the default says which keys move and choose. */
  footer?: Node;
}

export function pick<T>(o: PickOptions<T>): Promise<void> {
  return new Promise((resolve) => {
    const { root, box, close } = shell(o.label, resolve);
    const listId = `pick-${Math.random().toString(36).slice(2)}`;
    const input = h("input", {
      class: "modal-input",
      type: "text",
      placeholder: o.placeholder,
      role: "combobox",
      "aria-expanded": "true",
      "aria-controls": listId,
      "aria-autocomplete": "list",
      spellcheck: "false",
    });
    input.value = o.initial ?? "";
    const list = h("ul", { class: "modal-list", id: listId, role: "listbox", "aria-label": o.label });
    const footer = h("div", { class: "modal-footer" }, o.footer ?? t("modal.footerChoose"));
    box.classList.add("pick");
    if (o.kind) box.classList.add(o.kind);
    box.append(input, list, footer);
    let items: T[] = [];
    let options: HTMLElement[] = [];
    let selected = 0;
    let seq = 0;
    // The list being worked out: Enter waits for it, so that a fast typist gets what they typed.
    let pending: Promise<void> = Promise.resolve();
    const select = (i: number) => {
      selected = Math.max(0, Math.min(items.length - 1, i));
      options.forEach((li, j) => li.setAttribute("aria-selected", String(j === selected)));
      const li = options[selected];
      if (li) {
        input.setAttribute("aria-activedescendant", li.id);
        // At the first item, its group's heading comes back into view too.
        if (selected === 0) list.scrollTop = 0;
        else li.scrollIntoView({ block: "nearest" });
      } else input.removeAttribute("aria-activedescendant");
    };
    const refresh = async () => {
      const mine = ++seq;
      const got = await o.items(input.value);
      if (mine !== seq) return;
      items = got;
      options = [];
      clear(list);
      if (items.length === 0) {
        list.append(h("li", { class: "modal-empty", role: "presentation" }, o.empty?.(input.value) ?? t("modal.nothing")));
      }
      let group: string | null = null;
      items.forEach((item, i) => {
        const g = o.group?.(item) ?? null;
        if (g !== null && g !== group) list.append(h("li", { class: "modal-group", role: "presentation" }, g));
        group = g;
        const hint = o.hint?.(item);
        const li = h("li", { id: `${listId}-${i}`, role: "option", "aria-selected": "false" }, o.render(item), hint ? h("span", { class: "modal-hint" }, hint) : null);
        li.addEventListener("mousemove", () => {
          if (selected !== i) select(i);
        });
        li.addEventListener("mousedown", (e) => {
          e.preventDefault();
          close();
          o.choose(item, input.value, e.ctrlKey || e.metaKey);
        });
        list.append(li);
        options.push(li);
      });
      select(0);
    };
    input.addEventListener("input", () => {
      pending = refresh();
    });
    input.addEventListener("keydown", (e) => {
      if (e.key === "ArrowDown" || (e.ctrlKey && e.key === "n")) {
        e.preventDefault();
        select(selected + 1);
      } else if (e.key === "ArrowUp" || (e.ctrlKey && e.key === "p")) {
        e.preventDefault();
        select(selected - 1);
      } else if (e.key === "PageDown") {
        e.preventDefault();
        select(selected + 10);
      } else if (e.key === "PageUp") {
        e.preventDefault();
        select(selected - 10);
      } else if (e.key === "Enter") {
        e.preventDefault();
        const { shiftKey, ctrlKey, metaKey } = e;
        const q = input.value;
        void pending.then(() => {
          if (!root.isConnected) return;
          const item = items[selected] ?? null;
          close();
          o.choose(shiftKey ? null : item, q, ctrlKey || metaKey);
        });
      }
    });
    pending = refresh();
    input.focus();
    input.select();
  });
}

export function prompt(label: string, value: string, okLabel = t("common.ok")): Promise<string | null> {
  return new Promise((resolve) => {
    let result: string | null = null;
    const { box, close } = shell(label, () => resolve(result));
    const input = h("input", { class: "modal-input", type: "text", "aria-label": label, spellcheck: "false" });
    input.value = value;
    const submit = () => {
      result = input.value;
      close();
    };
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        submit();
      }
    });
    box.append(
      h("h2", { class: "modal-title" }, label),
      input,
      h("div", { class: "modal-buttons" }, h("button", { type: "button", onclick: close }, t("common.cancel")), h("button", { type: "button", class: "primary", onclick: submit }, okLabel)),
    );
    input.focus();
    const dot = value.lastIndexOf(".");
    input.setSelectionRange(0, dot > 0 ? dot : value.length);
  });
}

export function confirm(label: string, body: Node | string, okLabel: string, danger = false): Promise<boolean> {
  return new Promise((resolve) => {
    let result = false;
    const { box, close } = shell(label, () => resolve(result));
    const ok = h("button", { type: "button", class: danger ? "danger" : "primary" }, okLabel);
    ok.addEventListener("click", () => {
      result = true;
      close();
    });
    box.append(
      h("h2", { class: "modal-title" }, label),
      h("div", { class: "modal-body" }, body),
      h("div", { class: "modal-buttons" }, h("button", { type: "button", onclick: close }, t("common.cancel")), ok),
    );
    ok.focus();
  });
}

/** Shows any content in a dialog until closed. */
export function show(label: string, content: Node, wide = false, onClose: () => void = () => undefined): () => void {
  const { box, close } = shell(label, onClose);
  box.classList.toggle("wide", wide);
  box.append(h("div", { class: "modal-header" }, h("h2", { class: "modal-title" }, label), h("button", { type: "button", class: "icon", "aria-label": t("common.close"), onclick: () => close() }, icon("close"))), content);
  (box.querySelector<HTMLElement>("button, input, [tabindex='0']") ?? box).focus();
  return close;
}

let region: HTMLElement | null = null;

let quiet: HTMLElement | null = null;

/**
 * Says something to screen readers only. For results the screen already shows
 * (a bookmark added, a card moved): a toast is kept for errors and long operations.
 */
export function announce(text: string): void {
  if (!quiet || !quiet.isConnected) {
    quiet = h("div", { class: "sr-only", role: "status", "aria-live": "polite" });
    document.body.append(quiet);
  }
  // A new node each time, so the same words said twice are read twice.
  quiet.replaceChildren(h("span", {}, text));
}

/** A toast: for errors, warnings and the end of long operations. */
/** The core's errors ("already exists: a.md") in the user's language; other text as it is. */
export function errorText(text: string): string {
  const m = /^(?:Error: )?(already exists|not found|invalid path|I\/O error): ([\s\S]*)$/.exec(text);
  if (!m) return text;
  const key = { "already exists": "error.exists", "not found": "error.notFound", "invalid path": "error.invalidPath", "I/O error": "error.io" }[m[1]!]!;
  return t(key, { detail: m[2]! });
}

export function notice(text: string, kind: "info" | "error" = "info", ms = 4000): void {
  if (kind === "error") text = errorText(text);
  if (!region || !region.isConnected) {
    region = h("div", { class: "notices", role: "status", "aria-live": "polite" });
    document.body.append(region);
  }
  const n = h("div", { class: `notice ${kind}` }, text);
  region.append(n);
  setTimeout(() => n.remove(), ms);
}
