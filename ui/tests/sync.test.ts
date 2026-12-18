import { afterEach, describe, expect, it } from "vitest";
import { setInvoker, type SyncLastRun, type SyncStatus } from "../src/api";
import { setLanguage } from "../src/i18n";
import { closeModal } from "../src/ui/modal";
import type { NoteView } from "../src/ui/note";
import { statusLine, syncError, syncNotice, SyncPanel } from "../src/ui/sync";

const off: SyncStatus = { configured: false, running: false, vaultId: "", joinCode: "", deviceName: "", config: null, peers: 0, entries: 0, last: null };

const run = (over: Partial<SyncLastRun> = {}): SyncLastRun => ({
  time: Date.UTC(2026, 11, 14, 18, 30),
  ok: true,
  errorCode: null,
  error: null,
  pulled: 3,
  pushed: 1,
  written: 3,
  deleted: 0,
  moved: 0,
  merged: [],
  conflicts: [],
  remoteErrors: [],
  ...over,
});

const on = (last: SyncLastRun | null): SyncStatus => ({
  configured: true,
  running: false,
  vaultId: "00112233445566778899aabbccddeeff",
  joinCode: "TSL1-abc",
  deviceName: "laptop",
  config: { server: "https://notes.example.org", lan: true, intervalSecs: 60, enabled: true, keepDays: 90 },
  peers: 2,
  entries: 10,
  last,
});

type Call = { cmd: string; args: Record<string, unknown> };

function panel(status: SyncStatus, answer: (cmd: string, args: Record<string, unknown>) => unknown = () => null) {
  const calls: Call[] = [];
  const opened: string[] = [];
  let saves = 0;
  setInvoker(async (cmd, args = {}) => {
    calls.push({ cmd, args });
    if (cmd === "sync_status") return { status, deviceName: "my-pc", passphrase: "abcd-efgh-ijkl-mnop-qrst-uvwx" };
    const a = answer(cmd, args);
    if (a instanceof Error) throw a;
    if (a && typeof a === "object" && "code" in a) throw a;
    return a;
  });
  const p = new SyncPanel({ open: async (path) => void opened.push(path), current: () => null as NoteView | null, linkText: (x) => x }, async () => void saves++);
  document.body.append(p.el);
  return { p, calls, opened, saves: () => saves };
}

const tick = () => new Promise((r) => setTimeout(r, 0));
const button = (root: ParentNode, text: string) => [...root.querySelectorAll("button")].find((b) => b.textContent === text) as HTMLButtonElement;

afterEach(() => {
  closeModal();
  document.body.innerHTML = "";
  setLanguage("en");
});

describe("sync panel", () => {
  it("sets sync up with the proposed passphrase and this device's name", async () => {
    const { p, calls } = panel(off, (cmd) => (cmd === "sync_create" ? on(null) : null));
    await p.refresh();
    expect(p.el.textContent).toContain("encrypted on this device");
    button(p.el, "Set up sync for this vault").click();
    const form = p.el.querySelector("form")!;
    const inputs = [...form.querySelectorAll("input")];
    expect(inputs[0]!.value).toBe("my-pc");
    expect(inputs[1]!.value).toBe("abcd-efgh-ijkl-mnop-qrst-uvwx");
    // Every field has a label.
    for (const i of inputs.filter((i) => i.type !== "checkbox")) expect(form.querySelector(`label[for="${i.id}"]`)).not.toBeNull();
    inputs[2]!.value = "  https://notes.example.org ";
    form.dispatchEvent(new Event("submit", { cancelable: true }));
    await tick();
    expect(calls.find((c) => c.cmd === "sync_create")!.args).toEqual({
      passphrase: "abcd-efgh-ijkl-mnop-qrst-uvwx",
      deviceName: "my-pc",
      server: "https://notes.example.org",
      invite: null,
      lan: true,
    });
    expect(p.el.textContent).toContain("Not synced yet");
    expect(p.el.querySelector("textarea")!.value).toBe("TSL1-abc");
  });

  it("keeps a status pushed while the set-up call was answering", async () => {
    let p: SyncPanel | null = null;
    const done = on(run());
    ({ p } = panel(off, (cmd) => {
      if (cmd !== "sync_create") return null;
      // The first cycle finishes before the set-up call's answer arrives.
      p!.update(done);
      return on(null);
    }));
    await p.refresh();
    button(p.el, "Set up sync for this vault").click();
    p.el.querySelector("form")!.dispatchEvent(new Event("submit", { cancelable: true }));
    await tick();
    expect(p.el.textContent).not.toContain("Not synced yet");
    expect(p.el.textContent).toContain("Synced");
  });

  it("explains a failed join in the user's language and keeps the form", async () => {
    const { p, calls } = panel(off, (cmd) => (cmd === "sync_join" ? { code: "wrong_passphrase", message: "wrong passphrase" } : null));
    setLanguage("fr");
    await p.refresh();
    button(p.el, "Rejoindre un coffre depuis un autre appareil").click();
    const form = p.el.querySelector("form")!;
    form.querySelector("textarea")!.value = "TSL1-xyz";
    form.querySelector<HTMLInputElement>("input[type=password]")!.value = "pas la bonne";
    form.querySelector<HTMLInputElement>("input[type=checkbox]")!.checked = false;
    form.dispatchEvent(new Event("submit", { cancelable: true }));
    await tick();
    expect(calls.find((c) => c.cmd === "sync_join")!.args).toEqual({ code: "TSL1-xyz", passphrase: "pas la bonne", deviceName: "my-pc", lan: false });
    const err = form.querySelector(".error")!;
    expect(err.hasAttribute("hidden")).toBe(false);
    expect(err.textContent).toBe("Cette phrase secrète n'ouvre pas le coffre.");
    button(form, "Retour").click();
    expect(p.el.querySelector("form")).toBeNull();
  });

  it("shows the last run, the peers, the conflicts, and syncs on demand", async () => {
    const last = run({ conflicts: [["Plan.md", "Plan (conflict laptop a1b2c3).md"]], merged: ["Ideas.md"] });
    const { p, calls, opened, saves } = panel(on(last));
    await p.refresh();
    expect(p.el.querySelector(".sync-state")!.textContent).toContain("Synced");
    expect(p.el.textContent).toContain("3 received, 1 sent");
    expect(p.el.textContent).toContain("Server: https://notes.example.org");
    expect(p.el.textContent).toContain("2 device(s) found on the local network");
    expect(p.el.textContent).toContain("1 note(s) merged line by line");
    button(p.el, "Plan (conflict laptop a1b2c3)").click();
    expect(opened).toEqual(["Plan (conflict laptop a1b2c3).md"]);
    button(p.el, "Sync now").click();
    await tick();
    expect(saves()).toBe(1);
    expect(calls.find((c) => c.cmd === "sync_now")!.args).toEqual({ allowMassDelete: false });
    // A status pushed by the sync thread replaces the view.
    p.update({ ...on(last), running: true });
    expect(p.el.querySelector(".sync-state")!.textContent).toBe("Syncing…");
    expect(button(p.el, "Sync now").disabled).toBe(true);
  });

  it("asks before deleting many files everywhere", async () => {
    const msg = "30 of 30 files are missing from the vault; sync stopped so that nothing is deleted by mistake";
    const { p, calls } = panel(on(run({ ok: false, errorCode: "mass_delete", error: msg })));
    await p.refresh();
    expect(p.el.querySelector(".sync-state")!.classList.contains("error")).toBe(true);
    button(p.el, "Review the missing files").click();
    await tick();
    const dialog = document.querySelector(".modal")!;
    expect(dialog.textContent).toContain("30 of 30 files");
    button(dialog, "Delete them everywhere").click();
    await tick();
    await tick();
    expect(calls.find((c) => c.cmd === "sync_now")!.args).toEqual({ allowMassDelete: true });
  });

  it("saves settings and turns sync off after confirmation", async () => {
    const { p, calls } = panel(on(run()), (cmd, args) => (cmd === "sync_set_config" ? { ...on(run()), config: args.config } : cmd === "sync_leave" ? off : null));
    await p.refresh();
    const settings = p.el.querySelector(".sync-settings")!;
    const [auto] = [...settings.querySelectorAll<HTMLInputElement>("input[type=checkbox]")];
    auto!.checked = false;
    const [every, keep] = [...settings.querySelectorAll("select")];
    every!.value = "900";
    keep!.value = "0";
    settings.querySelector<HTMLInputElement>("input[type=url]")!.value = "";
    button(settings as HTMLElement, "Save").click();
    await tick();
    expect(calls.find((c) => c.cmd === "sync_set_config")!.args).toEqual({ config: { enabled: false, lan: true, intervalSecs: 900, keepDays: 0, server: null } });
    button(p.el, "Turn off sync on this device").click();
    await tick();
    button(document.querySelector(".modal")!, "Turn off sync on this device").click();
    await tick();
    await tick();
    expect(calls.some((c) => c.cmd === "sync_leave")).toBe(true);
  });

  it("words errors and the status line", () => {
    expect(syncError({ code: "clock_skew", message: "" })).toContain("clock");
    expect(syncError({ code: "something_new", message: "boom" })).toBe("Sync failed: boom");
    expect(syncError(new Error("x"))).toBe("Sync failed: Error: x");
    expect(statusLine(off)).toBe("");
    expect(statusLine(on(null))).toBe("Not synced yet");
    expect(statusLine({ ...on(run({ ok: false })), running: false })).toContain("Last sync failed");
  });
});

describe("desktop notice after a sync (F113)", () => {
  const since = Date.UTC(2026, 11, 14, 18, 0);
  it("tells of a failure or conflicts once, and never of an older run", () => {
    setLanguage("en");
    const failed = on(run({ ok: false, errorCode: "network", error: "unreachable" }));
    const notice = syncNotice(on(null), failed, since);
    expect(notice?.summary).toBe("Tessella could not sync this vault");
    expect(notice?.body).toBeTruthy();
    expect(syncNotice(failed, failed, since)).toBeNull();
    expect(syncNotice(null, failed, Date.UTC(2026, 11, 15))).toBeNull();
    const conflicts = on(run({ conflicts: [["a/One.md", "a/One (laptop).md"], ["Two.md", "Two (laptop).md"]] }));
    expect(syncNotice(null, conflicts, since)).toEqual({ summary: "2 note(s) were edited on two devices", body: "One, Two" });
    expect(syncNotice(null, on(run()), since)).toBeNull();
  });
});
