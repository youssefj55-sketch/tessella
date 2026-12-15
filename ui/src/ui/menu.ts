// Context menus (ARIA menu pattern): arrows move, Enter runs, Escape closes.

import { h } from "./dom";
import { icon, type IconName } from "./icons";

export interface MenuItem {
  label: string;
  run: () => void;
  danger?: boolean;
  disabled?: boolean;
  icon?: IconName;
  /** Set for a choice among several (the panel shown): marks the current one. */
  checked?: boolean;
  /** A stable name for the item, as `data-id` (for tests and styles). */
  id?: string;
}

let current: HTMLElement | null = null;
let closed: (() => void) | null = null;

export function closeMenu(): void {
  current?.remove();
  current = null;
  const cb = closed;
  closed = null;
  cb?.();
}

export function openMenu(items: (MenuItem | "-")[], x: number, y: number, label?: string, onClose?: () => void): void {
  closeMenu();
  const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const menu = h("ul", { class: "menu", role: "menu", "aria-label": label ?? null });
  const buttons: HTMLElement[] = [];
  for (const item of items) {
    if (item === "-") {
      menu.append(h("li", { class: "menu-sep", role: "separator" }));
      continue;
    }
    const li = h(
      "li",
      {
        role: item.checked === undefined ? "menuitem" : "menuitemradio",
        "aria-checked": item.checked === undefined ? null : String(item.checked),
        tabindex: "-1",
        class: item.danger ? "danger" : "",
        "aria-disabled": item.disabled ? "true" : null,
        "data-id": item.id ?? null,
      },
      item.icon ? icon(item.icon) : null,
      h("span", { class: "menu-label" }, item.label),
    );
    li.addEventListener("click", () => {
      if (item.disabled) return;
      closeMenu();
      previous?.focus();
      item.run();
    });
    buttons.push(li);
    menu.append(li);
  }
  const close = () => {
    closeMenu();
    previous?.focus();
  };
  menu.addEventListener("keydown", (e) => {
    const i = buttons.indexOf(document.activeElement as HTMLElement);
    if (e.key === "ArrowDown") buttons[(i + 1) % buttons.length]?.focus();
    else if (e.key === "ArrowUp") buttons[(i - 1 + buttons.length) % buttons.length]?.focus();
    else if (e.key === "Home") buttons[0]?.focus();
    else if (e.key === "End") buttons[buttons.length - 1]?.focus();
    else if (e.key === "Enter" || e.key === " ") (document.activeElement as HTMLElement | null)?.click();
    else if (e.key === "Escape" || e.key === "Tab") close();
    else return;
    e.preventDefault();
    e.stopPropagation();
  });
  document.body.append(menu);
  const r = menu.getBoundingClientRect();
  menu.style.left = `${Math.max(0, Math.min(x, window.innerWidth - r.width - 4))}px`;
  menu.style.top = `${Math.max(0, Math.min(y, window.innerHeight - r.height - 4))}px`;
  current = menu;
  closed = onClose ?? null;
  (buttons.find((b) => b.getAttribute("aria-checked") === "true") ?? buttons[0])?.focus();
  setTimeout(() => {
    const away = (e: MouseEvent) => {
      if (!menu.contains(e.target as Node)) {
        closeMenu();
        document.removeEventListener("mousedown", away, true);
      }
    };
    document.addEventListener("mousedown", away, true);
  });
}
