// Git panel: the vault's repository at a glance, commit and synchronise.
// Synchronising merges remote changes line by line; when the same lines
// changed on both sides the remote version is saved next to the note, so
// nothing is lost (see crates/tessella-core/src/git.rs).

import { api, type GitChange, type GitState, type SyncOutcome } from "../api";
import { formatTime, t } from "../i18n";
import { clear, h } from "./dom";
import { confirm, notice } from "./modal";
import type { Panel, PanelHost } from "./panels";

export class GitPanel implements Panel {
  readonly id = "git";
  readonly el = h("div", { class: "panel git-panel" });
  private seq = 0;
  private busy = false;
  /** Message typed but not yet committed survives a refresh. */
  private message = "";
  constructor(
    private host: PanelHost,
    private changed: () => Promise<void>,
  ) {}
  title(): string {
    return t("git.title");
  }

  async refresh(): Promise<void> {
    const mine = ++this.seq;
    let state: GitState;
    try {
      state = await api.gitState();
    } catch (e) {
      if (mine !== this.seq) return;
      clear(this.el);
      this.el.append(h("p", { class: "error" }, String(e)));
      return;
    }
    if (mine !== this.seq) return;
    clear(this.el);
    if (!state.available) {
      this.el.append(h("p", { class: "muted" }, t("git.missing")));
      return;
    }
    const repo = state.repo;
    if (!repo) {
      const init = h("button", { type: "button", class: "primary" }, t("git.init"));
      init.addEventListener("click", () => void this.init());
      this.el.append(h("p", { class: "muted" }, t("git.none")), init);
      return;
    }
    const where = repo.upstream
      ? t("git.tracking", { branch: repo.branch ?? t("git.detached"), upstream: repo.upstream })
      : t("git.localOnly", { branch: repo.branch ?? t("git.detached") });
    const counts = repo.upstream && (repo.ahead || repo.behind) ? ` · ${t("git.aheadBehind", { ahead: repo.ahead, behind: repo.behind })}` : "";
    this.el.append(h("p", { class: "git-branch" }, where + counts));

    const msg = h("textarea", { rows: "2", placeholder: t("git.messagePlaceholder"), "aria-label": t("git.message") });
    msg.value = this.message;
    msg.addEventListener("input", () => (this.message = msg.value));
    const commit = h("button", { type: "button", class: "primary", disabled: repo.changes.length === 0 || this.busy }, t("git.commit"));
    commit.addEventListener("click", () => void this.commit());
    const sync = h("button", { type: "button", disabled: !repo.upstream || this.busy, title: repo.upstream ? "" : t("git.noRemote") }, t("git.sync"));
    sync.addEventListener("click", () => void this.sync());
    msg.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        void this.commit();
      }
    });
    this.el.append(msg, h("div", { class: "inline git-actions" }, commit, sync));

    const list = h("ul", { class: "plain-list" });
    for (const c of repo.changes) list.append(h("li", {}, this.changeLine(c)));
    this.el.append(
      h(
        "section",
        { class: "panel-section" },
        h("h3", {}, t("git.changes"), h("span", { class: "count" }, ` ${repo.changes.length}`)),
        repo.changes.length ? list : h("p", { class: "muted small" }, t("git.clean")),
      ),
    );

    if (!repo.empty) {
      const log = await api.gitLog(null, 20).catch(() => []);
      if (mine !== this.seq) return;
      const ul = h("ul", { class: "plain-list git-log" });
      for (const c of log) {
        ul.append(h("li", { title: c.hash }, h("span", {}, c.subject), h("span", { class: "muted small" }, ` · ${formatTime(c.time * 1000)} · ${c.author}`)));
      }
      this.el.append(h("section", { class: "panel-section" }, h("h3", {}, t("git.recent")), ul));
    }
  }

  private changeLine(c: GitChange): HTMLElement {
    const label = c.from ? `${c.from} → ${c.path}` : c.path;
    const b = h("button", { type: "button", class: "result-line", disabled: c.kind === "deleted" }, h("span", { class: `git-kind git-${c.kind}`, "aria-label": t(`git.kind.${c.kind}`), title: t(`git.kind.${c.kind}`) }, KIND_MARK[c.kind]), ` ${label}`);
    b.addEventListener("click", () => void this.host.open(c.path));
    return b;
  }

  private async run<T>(f: () => Promise<T>): Promise<T | undefined> {
    if (this.busy) return undefined;
    this.busy = true;
    void this.refresh();
    try {
      return await f();
    } catch (e) {
      notice(t("git.failed", { error: String(e) }), "error", 10000);
      return undefined;
    } finally {
      this.busy = false;
      await this.refresh();
    }
  }

  private async init(): Promise<void> {
    if (!(await confirm(t("git.init"), t("git.initBody"), t("git.init")))) return;
    await this.run(() => api.gitInit());
  }

  async commit(): Promise<void> {
    await this.run(async () => {
      await this.changed();
      const hash = await api.gitCommit(this.message);
      if (hash) {
        this.message = "";
        notice(t("git.committed", { hash: hash.slice(0, 7) }));
      } else notice(t("git.nothing"));
    });
  }

  async sync(): Promise<void> {
    const out = await this.run(async () => {
      await this.changed();
      return api.gitSync();
    });
    if (out) reportSync(out);
  }
}

export function reportSync(out: SyncOutcome): void {
  if (out.status === "no-remote") {
    notice(t("git.noRemote"), "error");
    return;
  }
  if (out.copies.length) {
    notice(t("git.copies", { n: out.copies.length, names: out.copies.map((c) => c.slice(c.lastIndexOf("/") + 1)).join(", ") }), "error", 12000);
  } else notice(t("git.synced", { pulled: out.pulled, pushed: out.pushed }));
}

const KIND_MARK: Record<GitChange["kind"], string> = {
  modified: "M",
  added: "A",
  deleted: "D",
  renamed: "R",
  untracked: "U",
  conflicted: "!",
};
