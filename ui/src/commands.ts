// Command registry. Every action of the interface is a command, so it can be
// run from the palette (Ctrl+P), from a key binding, or from a menu.

export interface Command {
  id: string;
  /** Translated name shown in the palette. */
  name: () => string;
  keys?: string[];
  /** False hides the command from the palette and ignores its keys. */
  when?: () => boolean;
  run: () => void | Promise<void>;
}

const commands = new Map<string, Command>();
/** Key bindings chosen by the user, by command id; they replace the defaults. */
let overrides: Record<string, string[]> = {};

export function setOverrides(o: Record<string, string[]> | undefined): void {
  overrides = { ...(o ?? {}) };
}

/** Sets one command's keys; null goes back to its default keys. */
export function setKeysFor(id: string, keys: string[] | null): void {
  const rest = Object.fromEntries(Object.entries(overrides).filter(([k]) => k !== id));
  overrides = keys === null ? rest : { ...rest, [id]: keys };
}

export function getOverrides(): Record<string, string[]> {
  return { ...overrides };
}

/** The keys that run a command now. */
export function keysOf(c: Command): string[] {
  return overrides[c.id] ?? c.keys ?? [];
}

/** Every command bound to `key`, other than `except`. */
export function boundTo(key: string, except?: string): Command[] {
  return [...commands.values()].filter((c) => c.id !== except && keysOf(c).includes(key));
}

/** Keys bound to more than one command, with those commands. */
export function conflicts(): Map<string, Command[]> {
  const by = new Map<string, Command[]>();
  for (const c of commands.values()) for (const k of keysOf(c)) by.set(k, [...(by.get(k) ?? []), c]);
  return new Map([...by].filter(([, list]) => list.length > 1));
}

/** Whether a key name can be a shortcut: a modifier with any key, or a function key. */
export function bindable(name: string): boolean {
  const parts = name.split("+");
  const key = parts.at(-1) ?? "";
  if (!key || ["Control", "Meta", "Alt", "Shift"].includes(key)) return false;
  return parts.length > 1 ? parts.some((p) => p === "Mod" || p === "Alt") || /^F\d{1,2}$/.test(key) : /^F\d{1,2}$/.test(key);
}

/** The user's bindings as a file to keep or share. */
export function exportKeys(): string {
  return JSON.stringify({ tessellaKeys: 1, keys: overrides }, null, 2);
}

/** Reads a file made by exportKeys; throws a readable error when it is not one. */
export function parseKeys(text: string): Record<string, string[]> {
  const raw = JSON.parse(text) as unknown;
  const keys = (raw as { keys?: unknown }).keys;
  if (!raw || typeof raw !== "object" || (raw as { tessellaKeys?: unknown }).tessellaKeys !== 1 || !keys || typeof keys !== "object") {
    throw new Error("not a Tessella shortcuts file");
  }
  const out: Record<string, string[]> = {};
  for (const [id, list] of Object.entries(keys as Record<string, unknown>)) {
    if (Array.isArray(list) && list.every((k) => typeof k === "string" && (k === "" || bindable(k)))) out[id] = (list as string[]).filter(Boolean).slice(0, 4);
  }
  return out;
}

export function register(...list: Command[]): void {
  for (const c of list) commands.set(c.id, c);
}

export function all(): Command[] {
  return [...commands.values()].filter((c) => !c.when || c.when());
}

export function get(id: string): Command | undefined {
  return commands.get(id);
}

export async function run(id: string): Promise<boolean> {
  const c = commands.get(id);
  if (!c || (c.when && !c.when())) return false;
  await c.run();
  return true;
}

/** Normalised key name of an event: "Mod+Shift+F", "Alt+ArrowLeft"… (Mod = Ctrl). */
export function keyName(e: KeyboardEvent): string {
  const parts: string[] = [];
  if (e.ctrlKey || e.metaKey) parts.push("Mod");
  if (e.altKey) parts.push("Alt");
  if (e.shiftKey) parts.push("Shift");
  let k = e.key;
  if (k.length === 1) k = k.toUpperCase();
  if (k === " ") k = "Space";
  if (!["Control", "Meta", "Alt", "Shift"].includes(k)) parts.push(k);
  return parts.join("+");
}

/** Label of a key binding for display: "Ctrl+Shift+F". */
export function keyLabel(keys: string): string {
  return keys.replace(/Mod/g, "Ctrl").replace(/Arrow(Left|Right|Up|Down)/g, (_, d: string) => ({ Left: "←", Right: "→", Up: "↑", Down: "↓" })[d] ?? d);
}

/** Runs the command bound to the event, if any. Returns true when one ran. */
export function handleKey(e: KeyboardEvent): boolean {
  const name = keyName(e);
  for (const c of all()) {
    if (keysOf(c).includes(name)) {
      e.preventDefault();
      e.stopPropagation();
      void c.run();
      return true;
    }
  }
  return false;
}

/** Ctrl chords that Vim itself needs: moving, scrolling, redo, visual block,
 * counters, window keys and Escape. The app's other shortcuts come first. */
const VIM_OWN = new Set(["[", "R", "V", "O", "I", "D", "U", "F", "B", "E", "Y", "A", "X", "W", "C"].map((k) => `Mod+${k}`));

/** A shortcut pressed in a Vim editor: the app's own shortcuts win over Vim's
 * insert-mode chords (Ctrl+P, Ctrl+K…), except the ones Vim cannot do without. */
export function handleKeyInVim(e: KeyboardEvent): boolean {
  if (!(e.ctrlKey || e.metaKey)) return false;
  if (VIM_OWN.has(keyName(e))) return false;
  return handleKey(e);
}

export function clearAll(): void {
  commands.clear();
}

/** Removes every command whose id starts with `prefix` (a plugin's, when it stops). */
export function unregister(prefix: string): void {
  for (const id of [...commands.keys()]) if (id.startsWith(prefix)) commands.delete(id);
}
