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
    if (c.keys?.includes(name)) {
      e.preventDefault();
      e.stopPropagation();
      void c.run();
      return true;
    }
  }
  return false;
}

export function clearAll(): void {
  commands.clear();
}

/** Removes every command whose id starts with `prefix` (a plugin's, when it stops). */
export function unregister(prefix: string): void {
  for (const id of [...commands.keys()]) if (id.startsWith(prefix)) commands.delete(id);
}
