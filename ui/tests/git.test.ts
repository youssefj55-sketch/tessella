import { describe, expect, it } from "vitest";
import { setInvoker, type GitState, type SyncOutcome } from "../src/api";
import { GitPanel } from "../src/ui/git";
import type { NoteView } from "../src/ui/note";

function panel(state: GitState, sync: SyncOutcome = { status: "done", pulled: 1, pushed: 2, merged: [], copies: [] }) {
  const calls: { cmd: string; args: Record<string, unknown> }[] = [];
  const opened: string[] = [];
  let saves = 0;
  setInvoker(async (cmd, args = {}) => {
    calls.push({ cmd, args });
    switch (cmd) {
      case "git_state":
        return state;
      case "git_log":
        return [{ hash: "abcdef1234", time: 1_700_000_000, author: "Ada", subject: "first" }];
      case "git_commit":
        return "1234567890";
      case "git_sync":
        return sync;
      case "git_init":
        return null;
    }
    throw new Error(`unexpected ${cmd}`);
  });
  const p = new GitPanel(
    { open: async (path) => void opened.push(path), current: () => null as NoteView | null, linkText: (x) => x },
    async () => void saves++,
  );
  document.body.append(p.el);
  return { p, calls, opened, saves: () => saves };
}

const repo = {
  branch: "main",
  upstream: "origin/main",
  ahead: 1,
  behind: 0,
  empty: false,
  changes: [
    { path: "a.md", kind: "modified" as const, from: null },
    { path: "c.md", kind: "renamed" as const, from: "b.md" },
    { path: "gone.md", kind: "deleted" as const, from: null },
  ],
};

describe("git panel", () => {
  it("explains when git is missing or the vault is not a repository", async () => {
    const a = panel({ available: false, repo: null });
    await a.p.refresh();
    expect(a.p.el.textContent).toContain("git package");
    const b = panel({ available: true, repo: null });
    await b.p.refresh();
    expect(b.p.el.querySelector("button")!.textContent).toBe("Create a Git repository");
  });

  it("lists changes, opens a changed note and shows recent commits", async () => {
    const { p, opened } = panel({ available: true, repo });
    await p.refresh();
    expect(p.el.querySelector(".git-branch")!.textContent).toBe("Branch main, follows origin/main · 1 to send, 0 to receive");
    const lines = [...p.el.querySelectorAll<HTMLButtonElement>(".result-line")];
    expect(lines.map((b) => b.textContent)).toEqual(["M a.md", "R b.md → c.md", "D gone.md"]);
    expect(lines[2]!.disabled).toBe(true);
    expect(lines[0]!.querySelector(".git-kind")!.getAttribute("aria-label")).toBe("Modified");
    lines[1]!.click();
    expect(opened).toEqual(["c.md"]);
    expect(p.el.querySelector(".git-log")!.textContent).toContain("first");
  });

  it("saves open notes before committing and sends the typed message", async () => {
    const { p, calls, saves } = panel({ available: true, repo });
    await p.refresh();
    const msg = p.el.querySelector("textarea")!;
    msg.value = "notes du jour";
    msg.dispatchEvent(new Event("input"));
    await p.commit();
    expect(saves()).toBe(1);
    expect(calls.find((c) => c.cmd === "git_commit")!.args).toEqual({ message: "notes du jour" });
    // The message is cleared after a commit.
    expect(p.el.querySelector("textarea")!.value).toBe("");
  });

  it("disables commit when clean and sync without a remote", async () => {
    const { p } = panel({ available: true, repo: { ...repo, upstream: null, changes: [] } });
    await p.refresh();
    const [commit, sync] = [...p.el.querySelectorAll<HTMLButtonElement>(".git-actions button")];
    expect(commit!.disabled).toBe(true);
    expect(sync!.disabled).toBe(true);
    expect(p.el.textContent).toContain("No changes since the last commit.");
  });

  it("names the conflict copies after a sync", async () => {
    const { p, calls } = panel({ available: true, repo }, { status: "done", pulled: 1, pushed: 1, merged: [], copies: ["dir/n (conflict x remote).md"] });
    await p.refresh();
    await p.sync();
    expect(calls.some((c) => c.cmd === "git_sync")).toBe(true);
    expect(document.querySelector(".notices")!.textContent).toContain("n (conflict x remote).md");
  });
});
