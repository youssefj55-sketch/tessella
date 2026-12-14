// Named workspaces: saved arrangements of tabs, the side pane and the sidebars,
// kept per vault in the app's local storage (never inside the vault).

export interface Layout {
  /** Open tabs, in order. */
  tabs: string[];
  /** The tab in front. */
  active: string | null;
  /** The second pane, if one was open. */
  side: { path: string; dir: "right" | "below"; share: number } | null;
  left: { shown: boolean; panel: string };
  right: { shown: boolean; panel: string };
}

export const MAX_LAYOUTS = 50;
const MAX_TABS = 40;

function key(root: string): string {
  return `tessella.layouts:${root}`;
}

function str(v: unknown, max = 4096): string | null {
  return typeof v === "string" && v.length > 0 && v.length <= max ? v : null;
}

/** Brings a stored layout back to a known shape; null when nothing usable is left. */
export function cleanLayout(raw: unknown): Layout | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const tabs = Array.isArray(r.tabs) ? [...new Set(r.tabs.map((p) => str(p)).filter((p): p is string => p !== null))].slice(0, MAX_TABS) : [];
  const active = str(r.active);
  const s = r.side as Record<string, unknown> | null | undefined;
  const sidePath = s && typeof s === "object" ? str(s.path) : null;
  const share = s && typeof s.share === "number" && Number.isFinite(s.share) ? Math.min(85, Math.max(15, s.share)) : 50;
  const bar = (v: unknown, fallback: string) => {
    const b = (v && typeof v === "object" ? v : {}) as Record<string, unknown>;
    return { shown: b.shown !== false, panel: str(b.panel, 100) ?? fallback };
  };
  return {
    tabs,
    active: active && tabs.includes(active) ? active : (tabs.at(-1) ?? null),
    side: sidePath ? { path: sidePath, dir: s!.dir === "below" ? "below" : "right", share } : null,
    left: bar(r.left, "files"),
    right: bar(r.right, "links"),
  };
}

/** Every saved layout of a vault, by name, sorted. */
export function readLayouts(store: Storage, root: string): Map<string, Layout> {
  const out = new Map<string, Layout>();
  try {
    const raw = JSON.parse(store.getItem(key(root)) ?? "{}") as unknown;
    if (raw && typeof raw === "object") {
      for (const [name, v] of Object.entries(raw as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b))) {
        const l = cleanLayout(v);
        if (l && name.trim()) out.set(name, l);
      }
    }
  } catch {
    /* an unreadable entry is treated as no layouts */
  }
  return out;
}

function writeAll(store: Storage, root: string, all: Map<string, Layout>): void {
  store.setItem(key(root), JSON.stringify(Object.fromEntries(all)));
}

/** Saves (or replaces) a layout. Throws when the vault already has MAX_LAYOUTS other layouts. */
export function saveLayout(store: Storage, root: string, name: string, layout: Layout): void {
  const all = readLayouts(store, root);
  const n = name.trim().slice(0, 100);
  if (!n) throw new Error("empty name");
  if (!all.has(n) && all.size >= MAX_LAYOUTS) throw new Error("too many layouts");
  all.set(n, layout);
  writeAll(store, root, all);
}

export function deleteLayout(store: Storage, root: string, name: string): boolean {
  const all = readLayouts(store, root);
  const had = all.delete(name);
  if (had) writeAll(store, root, all);
  return had;
}

/** Drops paths that no longer exist, so a layout opens what is still there. */
export function existing(layout: Layout, exists: (path: string) => boolean): Layout {
  const tabs = layout.tabs.filter(exists);
  return {
    ...layout,
    tabs,
    active: layout.active && tabs.includes(layout.active) ? layout.active : (tabs.at(-1) ?? null),
    side: layout.side && exists(layout.side.path) ? layout.side : null,
  };
}
