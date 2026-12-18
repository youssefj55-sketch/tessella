// Tooltips in the app's own colours, in place of the system's: shown after a
// short pause under the pointer, at once on keyboard focus, hidden on Escape,
// click, scroll or when the pointer leaves.
//
// An element asks for one with data-tip (and data-tip-keys for a shortcut).
// A plain title attribute is taken over the first time the element is
// pointed at or focused: its text moves to data-tip, and stays the element's
// accessible name or description, so nothing is lost for screen readers.

const DELAY = 450;

let tip: HTMLElement | null = null;
/** The element whose tooltip is shown or about to be. */
let owner: HTMLElement | null = null;
let timer: ReturnType<typeof setTimeout> | null = null;

/** Moves a native title into data-tip, keeping it in the accessibility tree. */
export function adoptTitle(el: HTMLElement): void {
  const title = el.getAttribute("title");
  if (title === null) return;
  el.removeAttribute("title");
  if (!title.trim()) return;
  el.dataset.tip = title;
  if (el.hasAttribute("aria-label") || el.hasAttribute("aria-labelledby")) {
    if (el.getAttribute("aria-label") !== title && !el.hasAttribute("aria-description")) el.setAttribute("aria-description", title);
  } else if ((el.textContent ?? "").trim()) {
    if (!el.hasAttribute("aria-description")) el.setAttribute("aria-description", title);
  } else {
    el.setAttribute("aria-label", title);
  }
}

function target(e: Event): HTMLElement | null {
  const t = e.target;
  if (!(t instanceof Element)) return null;
  const el = t.closest<HTMLElement>("[data-tip], [title]");
  if (!el) return null;
  adoptTitle(el);
  return el.dataset.tip ? el : null;
}

export function hideTip(): void {
  if (timer) clearTimeout(timer);
  timer = null;
  owner = null;
  if (tip) tip.hidden = true;
}

function tipEl(): HTMLElement {
  if (!tip) {
    tip = document.createElement("div");
    tip.className = "tooltip";
    // The text is already the element's name or description.
    tip.setAttribute("aria-hidden", "true");
    document.body.append(tip);
  }
  return tip;
}

/** Shows a tooltip just under a point of the window, for what is drawn on a canvas. */
export function tipAt(text: string, x: number, y: number): void {
  if (timer) clearTimeout(timer);
  timer = null;
  owner = null;
  const el = tipEl();
  el.textContent = text;
  el.hidden = false;
  const w = el.offsetWidth;
  const hgt = el.offsetHeight;
  const top = y + 6 + hgt > window.innerHeight - 4 ? y - hgt - 6 : y + 6;
  el.style.left = `${Math.round(Math.max(4, Math.min(x - w / 2, window.innerWidth - w - 4)))}px`;
  el.style.top = `${Math.round(Math.max(4, top))}px`;
}

function show(el: HTMLElement): void {
  if (!el.isConnected || !el.dataset.tip) return;
  tip = tipEl();
  tip.textContent = el.dataset.tip;
  if (el.dataset.tipKeys) {
    const k = document.createElement("span");
    k.className = "tooltip-keys";
    k.textContent = el.dataset.tipKeys;
    tip.append(k);
  }
  tip.hidden = false;
  owner = el;
  const r = el.getBoundingClientRect();
  const w = tip.offsetWidth;
  const hgt = tip.offsetHeight;
  // An element can ask for the other side (a link whose preview card is below it).
  let top = el.dataset.tipSide === "above" && r.top - hgt - 6 >= 4 ? r.top - hgt - 6 : r.bottom + 6;
  if (top + hgt > window.innerHeight - 4 || (el.dataset.tipSide === "below" && top < r.bottom)) top = el.dataset.tipSide === "below" ? r.bottom + 6 : r.top - hgt - 6;
  const left = Math.max(4, Math.min(r.left + r.width / 2 - w / 2, window.innerWidth - w - 4));
  tip.style.left = `${Math.round(left)}px`;
  tip.style.top = `${Math.round(Math.max(4, top))}px`;
}

/** Places the shown tooltip again (its element asked for another side). */
export function placeTip(): void {
  if (owner && tip && !tip.hidden) show(owner);
}

let installed = false;

export function installTooltips(doc: Document = document): void {
  if (installed) return;
  installed = true;
  doc.addEventListener("mouseover", (e) => {
    const el = target(e);
    if (el && el === owner) return;
    hideTip();
    if (!el) return;
    owner = el;
    timer = setTimeout(() => show(el), DELAY);
  });
  doc.addEventListener("mouseout", (e) => {
    const to = e.relatedTarget;
    if (owner && !(to instanceof Node && owner.contains(to))) hideTip();
  });
  doc.addEventListener("focusin", (e) => {
    const el = target(e);
    hideTip();
    // Only for keyboard focus: a click already shows what it did.
    if (el && el.matches(":focus-visible")) show(el);
  });
  doc.addEventListener("focusout", () => hideTip());
  doc.addEventListener("mousedown", () => hideTip(), true);
  doc.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && tip && !tip.hidden) hideTip();
  });
  doc.addEventListener("scroll", () => hideTip(), true);
  window.addEventListener("blur", () => hideTip());
}
