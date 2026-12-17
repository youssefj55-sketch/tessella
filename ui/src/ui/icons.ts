// Tessella's icons: one set, drawn for this app on a 16 px grid with a 1.5 px
// stroke and round ends. They take the colour of the text around them.

const SVG = "http://www.w3.org/2000/svg";

/** Each icon is stroked paths, plus optional filled ones (small dots). */
const ICONS = {
  files: { d: "M1.75 4.25a1 1 0 0 1 1-1h3.1l1.5 1.5h5.9a1 1 0 0 1 1 1v6.5a1 1 0 0 1-1 1H2.75a1 1 0 0 1-1-1z" },
  search: { d: "M11.75 7a4.75 4.75 0 1 1-9.5 0 4.75 4.75 0 0 1 9.5 0M10.4 10.4l3.35 3.35" },
  bookmark: { d: "M4.25 2.75a1 1 0 0 1 1-1h5.5a1 1 0 0 1 1 1v11L8 11.25 4.25 13.75z" },
  tag: { d: "M2.25 3.25v3.6a1 1 0 0 0 .3.7l6.1 6.1a1 1 0 0 0 1.4 0l3.6-3.6a1 1 0 0 0 0-1.4l-6.1-6.1a1 1 0 0 0-.7-.3h-3.6a1 1 0 0 0-1 1", fill: "M6.25 5.25a1 1 0 1 1-2 0 1 1 0 0 1 2 0" },
  more: { d: "", fill: "M4.5 8a1.1 1.1 0 1 1-2.2 0 1.1 1.1 0 0 1 2.2 0M9.1 8a1.1 1.1 0 1 1-2.2 0 1.1 1.1 0 0 1 2.2 0M13.7 8a1.1 1.1 0 1 1-2.2 0 1.1 1.1 0 0 1 2.2 0" },
  unlinked: { d: "M6.5 4.5l1-1a2.5 2.5 0 0 1 3.5 3.5l-1 1M9.5 11.5l-1 1A2.5 2.5 0 0 1 5 9l1-1M2.75 2.75l1.5 1.5M11.75 11.75l1.5 1.5" },
  git: { d: "M6 3.75a1.5 1.5 0 1 1-3 0 1.5 1.5 0 0 1 3 0M6 12.25a1.5 1.5 0 1 1-3 0 1.5 1.5 0 0 1 3 0M13 5.25a1.5 1.5 0 1 1-3 0 1.5 1.5 0 0 1 3 0M4.5 5.25v5.5M11.5 6.75c0 2.75-7 1.5-7 4" },
  sync: { d: "M13.25 7A5.25 5.25 0 0 0 3.4 4.75M2.75 2.25v2.75H5.5M2.75 9a5.25 5.25 0 0 0 9.85 2.25M13.25 13.75V11H10.5" },
  plus: { d: "M8 3v10M3 8h10" },
  folderPlus: { d: "M13.25 8V5.75a1 1 0 0 0-1-1h-5.9l-1.5-1.5h-2.1a1 1 0 0 0-1 1v7.5a1 1 0 0 0 1 1H8M12 10v4M10 12h4" },
  sort: { d: "M5 2.75v10.5M2.75 5 5 2.75 7.25 5M11 13.25V2.75M8.75 11 11 13.25 13.25 11" },
  collapse: { d: "M4.5 2.75 8 6.25l3.5-3.5M4.5 13.25 8 9.75l3.5 3.5" },
  sidebarLeft: { d: "M3.25 2.75h9.5a1.5 1.5 0 0 1 1.5 1.5v7.5a1.5 1.5 0 0 1-1.5 1.5h-9.5a1.5 1.5 0 0 1-1.5-1.5v-7.5a1.5 1.5 0 0 1 1.5-1.5M6.25 2.75v10.5" },
  sidebarRight: { d: "M3.25 2.75h9.5a1.5 1.5 0 0 1 1.5 1.5v7.5a1.5 1.5 0 0 1-1.5 1.5h-9.5a1.5 1.5 0 0 1-1.5-1.5v-7.5a1.5 1.5 0 0 1 1.5-1.5M9.75 2.75v10.5" },
  links: { d: "M6.75 9.25l2.5-2.5M7.5 4.5l1-1a2.5 2.5 0 0 1 3.5 3.5l-1 1M8.5 11.5l-1 1A2.5 2.5 0 0 1 4 9l1-1" },
  outline: { d: "M2.25 3.75h11.5M5.25 8h8.5M5.25 12.25h8.5" },
  properties: { d: "M2.25 5h1.75M7 5h6.75M2.25 11h6.75M12 11h1.75M7 5a1.5 1.5 0 1 1-3 0 1.5 1.5 0 0 1 3 0M12 11a1.5 1.5 0 1 1-3 0 1.5 1.5 0 0 1 3 0" },
  history: { d: "M2.75 8a5.25 5.25 0 1 0 1.55-3.7M2.25 2.25v2.5h2.5M8 5.25V8l2 1.25" },
  calendar: { d: "M3.25 3.25h9.5a1 1 0 0 1 1 1v8.5a1 1 0 0 1-1 1h-9.5a1 1 0 0 1-1-1v-8.5a1 1 0 0 1 1-1M2.25 6.5h11.5M5.5 1.75v3M10.5 1.75v3" },
  graph: { d: "M5.75 4.5a1.75 1.75 0 1 1-3.5 0 1.75 1.75 0 0 1 3.5 0M13.75 6a1.75 1.75 0 1 1-3.5 0 1.75 1.75 0 0 1 3.5 0M8.25 12a1.75 1.75 0 1 1-3.5 0 1.75 1.75 0 0 1 3.5 0M5.7 4.85l4.55.8M4.45 6.2l1.4 4.1M10.7 7.35l-2.95 3.4" },
  close: { d: "M4.25 4.25l7.5 7.5M11.75 4.25l-7.5 7.5" },
  chevron: { d: "M6 3.75 10.25 8 6 12.25" },
  chevronLeft: { d: "M10 3.75 5.75 8 10 12.25" },
  up: { d: "M8 13V3M3.75 7.25 8 3l4.25 4.25" },
  down: { d: "M8 3v10M3.75 8.75 8 13l4.25-4.25" },
  star: { d: "M8 2.25l1.75 3.6 3.95.55-2.85 2.8.7 3.9L8 11.25 4.45 13.1l.7-3.9-2.85-2.8 3.95-.55z" },
  replace: { d: "M2.75 5.25h9.5M10 3l2.25 2.25L10 7.5M13.25 10.75h-9.5M6 8.5l-2.25 2.25L6 13" },
  pencil: { d: "M10.25 2.75l3 3-7.5 7.5H2.75v-3zM8.75 4.25l3 3" },
  back: { d: "M13.25 3v3.5a2.5 2.5 0 0 1-2.5 2.5H3M6 5.75 2.75 9 6 12.25" },
  toMain: { d: "M2.75 2.75v10.5M13.25 8H5.75M9 4.75 5.75 8 9 11.25" },
  image: { d: "M3.25 2.75h9.5a1 1 0 0 1 1 1v8.5a1 1 0 0 1-1 1h-9.5a1 1 0 0 1-1-1v-8.5a1 1 0 0 1 1-1M2.25 11l3.25-3.25 2.75 2.75 1.75-1.75 3.75 3.75", fill: "M11.5 6a1.1 1.1 0 1 1-2.2 0 1.1 1.1 0 0 1 2.2 0" },
  document: { d: "M4.25 1.75h4.9l2.6 2.6v9.4a.5.5 0 0 1-.5.5h-7a.5.5 0 0 1-.5-.5V2.25a.5.5 0 0 1 .5-.5M9 1.75v2.75h2.75M5.75 7.75h4.5M5.75 9.75h4.5M5.75 11.75h2.5" },
  note: { d: "M4.25 1.75h4.9l2.6 2.6v9.4a.5.5 0 0 1-.5.5h-7a.5.5 0 0 1-.5-.5V2.25a.5.5 0 0 1 .5-.5M9 1.75v2.75h2.75M5.75 8.25h4.5M5.75 10.75h3" },
  command: { d: "M3.75 4.75 7 8l-3.25 3.25M8.75 11.25h3.5" },
  wcClose: { d: "M6 6l4 4M10 6l-4 4" },
  wcMinimize: { d: "M5.75 8h4.5" },
  wcMaximize: { d: "M6.25 9.75 9.75 6.25M7 6.25h2.75V9" },
  today: { d: "M10.25 8a2.25 2.25 0 1 1-4.5 0 2.25 2.25 0 0 1 4.5 0" },
  reading: { d: "M8 4.25C6.5 3.25 4.5 2.75 2.25 2.75v9.5c2.25 0 4.25.5 5.75 1.5 1.5-1 3.5-1.5 5.75-1.5v-9.5c-2.25 0-4.25.5-5.75 1.5M8 4.25v9.5" },
  source: { d: "M5.5 4.75 2.25 8l3.25 3.25M10.5 4.75 13.75 8l-3.25 3.25" },
  textCard: { d: "M3.25 2.75h9.5a1 1 0 0 1 1 1v8.5a1 1 0 0 1-1 1h-9.5a1 1 0 0 1-1-1v-8.5a1 1 0 0 1 1-1M5 6h6M5 8.5h6M5 11h3.5" },
  group: { d: "M3.25 2.75h9.5a1 1 0 0 1 1 1v8.5a1 1 0 0 1-1 1h-9.5a1 1 0 0 1-1-1v-8.5a1 1 0 0 1 1-1M2.25 5.75h11.5" },
  zoomIn: { d: "M11.75 7a4.75 4.75 0 1 1-9.5 0 4.75 4.75 0 0 1 9.5 0M10.4 10.4l3.35 3.35M7 4.75v4.5M4.75 7h4.5" },
  zoomOut: { d: "M11.75 7a4.75 4.75 0 1 1-9.5 0 4.75 4.75 0 0 1 9.5 0M10.4 10.4l3.35 3.35M4.75 7h4.5" },
  fit: { d: "M2.25 5.5V3.25a1 1 0 0 1 1-1H5.5M10.5 2.25h2.25a1 1 0 0 1 1 1V5.5M13.75 10.5v2.25a1 1 0 0 1-1 1H10.5M5.5 13.75H3.25a1 1 0 0 1-1-1V10.5" },
  undo: { d: "M5.5 3.75 2.75 6.5 5.5 9.25M2.75 6.5h6.5a3.25 3.25 0 0 1 0 6.5H6.5" },
  redo: { d: "M10.5 3.75l2.75 2.75-2.75 2.75M13.25 6.5h-6.5a3.25 3.25 0 0 0 0 6.5H9.5" },
} satisfies Record<string, { d: string; fill?: string }>;

export type IconName = keyof typeof ICONS;

export function icon(name: IconName, size = 16): SVGSVGElement {
  const def: { d: string; fill?: string } = ICONS[name];
  const svg = document.createElementNS(SVG, "svg");
  svg.setAttribute("class", `icon-svg icon-${name}`);
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("width", String(size));
  svg.setAttribute("height", String(size));
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("focusable", "false");
  if (def.d) {
    const p = document.createElementNS(SVG, "path");
    p.setAttribute("d", def.d);
    p.setAttribute("fill", "none");
    p.setAttribute("stroke", "currentColor");
    p.setAttribute("stroke-width", "1.5");
    p.setAttribute("stroke-linecap", "round");
    p.setAttribute("stroke-linejoin", "round");
    svg.append(p);
  }
  if (def.fill) {
    const p = document.createElementNS(SVG, "path");
    p.setAttribute("d", def.fill);
    p.setAttribute("fill", "currentColor");
    svg.append(p);
  }
  return svg;
}

/**
 * A button that shows only an icon: its label is its accessible name and its tooltip.
 * `keys` (a shortcut, already formatted) is added to the tooltip.
 */
export function iconButton(name: IconName, label: string, onClick?: (e: MouseEvent) => void, keys?: string): HTMLButtonElement {
  const b = document.createElement("button");
  b.type = "button";
  b.className = "icon";
  b.setAttribute("aria-label", label);
  b.dataset.tip = label;
  if (keys) {
    b.dataset.tipKeys = keys;
    b.setAttribute("aria-keyshortcuts", keys);
  }
  b.append(icon(name));
  if (onClick) b.addEventListener("click", onClick);
  return b;
}
