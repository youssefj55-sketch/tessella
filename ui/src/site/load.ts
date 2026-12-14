// Loads one of the site's own scripts (data or a library) once. Classic
// scripts, not modules or fetch, so the site also works opened straight from
// a folder (file://), where browsers refuse modules and fetch.

const pending = new Map<string, Promise<void>>();

export function siteRoot(): string {
  return document.body.dataset.root ?? "./";
}

export function loadScript(name: string): Promise<void> {
  const src = `${siteRoot()}_site/${name}`;
  let p = pending.get(src);
  if (!p) {
    p = new Promise<void>((resolve, reject) => {
      const s = document.createElement("script");
      s.src = src;
      s.async = true;
      s.onload = () => resolve();
      s.onerror = () => {
        pending.delete(src);
        reject(new Error(`cannot load ${name}`));
      };
      document.head.append(s);
    });
    pending.set(src, p);
  }
  return p;
}

/** Adds one of the site's style sheets to the page, once. */
export function loadStyle(name: string): void {
  const href = `${siteRoot()}_site/${name}`;
  if ([...document.querySelectorAll<HTMLLinkElement>("link[rel=stylesheet]")].some((l) => l.getAttribute("href") === href)) return;
  const l = document.createElement("link");
  l.rel = "stylesheet";
  l.href = href;
  document.head.append(l);
}

declare global {
  interface Window {
    TESSELLA_NAV?: [string, string][];
    TESSELLA_SEARCH?: [string, string, string, string][];
    TESSELLA_SEARCH_WORDS?: boolean;
    TESSELLA_WORDS?: Record<string, Record<string, string>>;
    TESSELLA_GRAPH?: { n: [string, string][]; e: number[] };
    TessellaKatex?: (els: HTMLElement[]) => void;
    TessellaMermaid?: (els: HTMLElement[], dark: boolean) => Promise<void>;
    TessellaHighlight?: (els: HTMLElement[]) => Promise<void>;
  }
}
