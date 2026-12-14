import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as commands from "../src/commands";
import { closeModal } from "../src/ui/modal";
import { openShortcutEditor } from "../src/ui/shortcuts";

const ran: string[] = [];

function key(k: string, mods: { ctrl?: boolean; shift?: boolean; alt?: boolean } = {}): KeyboardEvent {
  return new KeyboardEvent("keydown", { key: k, ctrlKey: !!mods.ctrl, shiftKey: !!mods.shift, altKey: !!mods.alt, bubbles: true, cancelable: true });
}

beforeEach(() => {
  commands.clearAll();
  commands.setOverrides({});
  ran.length = 0;
  commands.register(
    { id: "a:one", name: () => "Alpha", keys: ["Mod+K"], run: () => void ran.push("a") },
    { id: "b:two", name: () => "Beta", keys: ["Mod+J"], run: () => void ran.push("b") },
    { id: "c:three", name: () => "Gamma", run: () => void ran.push("c") },
  );
});

afterEach(() => {
  closeModal();
  commands.setOverrides({});
});

describe("key overrides", () => {
  it("replace the default keys of a command", () => {
    commands.setOverrides({ "a:one": ["Mod+Shift+K"] });
    expect(commands.handleKey(key("k", { ctrl: true }))).toBe(false);
    expect(commands.handleKey(key("K", { ctrl: true, shift: true }))).toBe(true);
    expect(ran).toEqual(["a"]);
    expect(commands.keysOf(commands.get("b:two")!)).toEqual(["Mod+J"]);
  });

  it("an empty list unbinds a command", () => {
    commands.setOverrides({ "a:one": [] });
    expect(commands.handleKey(key("k", { ctrl: true }))).toBe(false);
  });

  it("finds conflicts and commands bound to a key", () => {
    commands.setOverrides({ "c:three": ["Mod+K"] });
    expect([...commands.conflicts().keys()]).toEqual(["Mod+K"]);
    expect(commands.boundTo("Mod+K", "a:one").map((c) => c.id)).toEqual(["c:three"]);
  });

  it("accepts only keys with a modifier, or function keys", () => {
    expect(commands.bindable("Mod+K")).toBe(true);
    expect(commands.bindable("Alt+Shift+ArrowUp")).toBe(true);
    expect(commands.bindable("F6")).toBe(true);
    expect(commands.bindable("Shift+F2")).toBe(true);
    expect(commands.bindable("K")).toBe(false);
    expect(commands.bindable("Shift+K")).toBe(false);
    expect(commands.bindable("Mod+Shift")).toBe(false);
  });

  it("round-trips through export and import, and rejects other text", () => {
    commands.setOverrides({ "a:one": ["Alt+1"], "b:two": [] });
    expect(commands.parseKeys(commands.exportKeys())).toEqual({ "a:one": ["Alt+1"], "b:two": [] });
    expect(() => commands.parseKeys("{}")).toThrow();
    expect(() => commands.parseKeys("not json")).toThrow();
    expect(commands.parseKeys('{"tessellaKeys":1,"keys":{"a:one":["K"],"b:two":["Mod+B"]}}')).toEqual({ "b:two": ["Mod+B"] });
  });
});

describe("shortcut editor", () => {
  const rowOf = (name: string) => [...document.querySelectorAll<HTMLElement>(".keys-row")].find((r) => r.querySelector(".keys-name")?.textContent === name)!;
  const flush = () => new Promise((r) => setTimeout(r, 0));

  it("captures a new key and saves it", async () => {
    const save = vi.fn(async () => {});
    openShortcutEditor(save);
    const add = rowOf("Gamma").querySelector<HTMLButtonElement>(".keys-add")!;
    add.click();
    add.dispatchEvent(key("g")); // no modifier: refused
    expect(save).not.toHaveBeenCalled();
    add.dispatchEvent(key("g", { alt: true }));
    await flush();
    expect(save).toHaveBeenLastCalledWith({ "c:three": ["Alt+G"] });
    expect(rowOf("Gamma").querySelector("kbd")?.textContent).toBe("Alt+G");
  });

  it("asks before taking a key from another command", async () => {
    const save = vi.fn(async () => {});
    openShortcutEditor(save);
    const add = rowOf("Gamma").querySelector<HTMLButtonElement>(".keys-add")!;
    add.click();
    add.dispatchEvent(key("j", { ctrl: true }));
    const bar = document.querySelector<HTMLElement>(".keys-conflict")!;
    expect(bar.hidden).toBe(false);
    expect(bar.textContent).toContain("Beta");
    expect(save).not.toHaveBeenCalled();
    bar.querySelector<HTMLButtonElement>("button.danger")!.click();
    await flush();
    expect(save).toHaveBeenLastCalledWith({ "b:two": [], "c:three": ["Mod+J"] });
  });

  it("removes a key and resets a command to its default", async () => {
    const save = vi.fn(async () => {});
    openShortcutEditor(save);
    rowOf("Alpha").querySelector<HTMLButtonElement>(".keys-chip button")!.click();
    await flush();
    expect(save).toHaveBeenLastCalledWith({ "a:one": [] });
    rowOf("Alpha").querySelector<HTMLButtonElement>(".keys-reset")!.click();
    await flush();
    expect(save).toHaveBeenLastCalledWith({});
    expect(commands.keysOf(commands.get("a:one")!)).toEqual(["Mod+K"]);
  });

  it("imports pasted shortcuts", async () => {
    const save = vi.fn(async () => {});
    openShortcutEditor(save);
    const [, importBtn] = [...document.querySelectorAll<HTMLButtonElement>(".keys-tools button")];
    importBtn!.click();
    const io = document.querySelector<HTMLTextAreaElement>(".keys-io")!;
    io.value = JSON.stringify({ tessellaKeys: 1, keys: { "c:three": ["F7"] } });
    [...document.querySelectorAll<HTMLButtonElement>(".keys-editor > button")].find((b) => !b.hidden)!.click();
    await flush();
    expect(save).toHaveBeenLastCalledWith({ "c:three": ["F7"] });
  });
});
