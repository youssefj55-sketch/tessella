// Context menus (ARIA menu pattern): arrows move, Enter runs, Escape closes.

import { h } from "./dom";

export interface MenuItem {
  label: string;
  run: () => void;
  danger?: boolean;
  disabled?: boolean;
}

let current: HTMLElement | null = null;

export function closeMenu(): void {
  current?.remove();
  current = null;
}

export function openMenu(items: (MenuItem | "-")[], x: number, y: number): void {
  closeMenu();
  const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const menu = h("ul", { class: "menu", role: "menu" });
  const buttons: HTMLElement[] = [];
  for (const item of items) {
    if (item === "-") {
      menu.append(h("li", { class: "menu-sep", role: "separator" }));
      continue;
    }
    const li = h("li", { role: "menuitem", tabindex: "-1", class: item.danger ? "danger" : "", "aria-disabled": item.disabled ? "true" : null }, item.label);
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
  buttons[0]?.focus();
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
