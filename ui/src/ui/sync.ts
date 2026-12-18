// Sync panel: set up end-to-end encrypted sync for the vault, join it from
// another device, and see how the last sync went. The work happens in Rust
// (crates/tessella-app/src/sync.rs, ADR 0017); this panel only shows it.

import { api, isSyncFailure, type SyncConfig, type SyncIntro, type SyncLastRun, type SyncStatus } from "../api";
import { formatTime, t } from "../i18n";
import { basename, clear, h } from "./dom";
import { announce, confirm, notice } from "./modal";
import { icon } from "./icons";
import type { Panel, PanelHost } from "./panels";

type Mode = "status" | "create" | "join";

/** A sync failure in the user's language. */
export function syncError(e: unknown): string {
  if (isSyncFailure(e)) {
    const key = `sync.err.${e.code}`;
    const text = t(key, { message: e.message });
    return text === key ? t("sync.err.other", { message: e.message }) : text;
  }
  return t("sync.err.other", { message: String(e) });
}

function lastRunError(r: SyncLastRun): string | null {
  if (r.errorCode) return syncError({ code: r.errorCode, message: r.error ?? "" });
  if (r.remoteErrors.length) return r.remoteErrors.map(([name, reason]) => t("sync.remoteFailed", { name: name.startsWith("lan:") ? t("sync.lan") : name, reason })).join("\n");
  return null;
}

/**
 * What to tell the desktop when a sync has just ended badly (F113): a
 * failure or notes edited on two devices. `since` (ms) skips a run that
 * ended before the window opened.
 */
export function syncNotice(before: SyncStatus | null, after: SyncStatus, since: number): { summary: string; body: string } | null {
  const run = after.last;
  if (!run || run.time < since || run.time === before?.last?.time) return null;
  const error = lastRunError(run);
  if (!run.ok || error) return { summary: t("notify.syncFailed"), body: error ?? "" };
  if (run.conflicts.length) {
    const names = run.conflicts.slice(0, 3).map(([note]) => basename(note));
    if (run.conflicts.length > 3) names.push("…");
    return { summary: t("notify.syncConflicts", { n: run.conflicts.length }), body: names.join(", ") };
  }
  return null;
}

/** The short line of the status bar. */
export function statusLine(s: SyncStatus): string {
  if (!s.configured) return "";
  if (s.running) return t("sync.running");
  if (!s.last) return t("sync.never");
  return t(s.last.ok ? "sync.lastOk" : "sync.lastFailed", { time: formatTime(s.last.time) });
}

export class SyncPanel implements Panel {
  readonly id = "sync";
  readonly el = h("div", { class: "panel sync-panel" });
  private mode: Mode = "status";
  private intro: SyncIntro | null = null;
  private busy = false;
  private seq = 0;
  /** Statuses pushed by the sync thread so far. */
  private pushes = 0;
  constructor(
    private host: PanelHost,
    private beforeSync: () => Promise<void>,
  ) {}

  title(): string {
    return t("sync.title");
  }

  /** A status pushed by the sync thread. */
  update(status: SyncStatus): void {
    this.pushes++;
    if (this.intro) this.intro.status = status;
    if (this.mode === "status" && this.el.isConnected) this.render();
  }

  async refresh(): Promise<void> {
    const mine = ++this.seq;
    try {
      const intro = await api.syncStatus();
      if (mine !== this.seq) return;
      this.intro = intro;
    } catch (e) {
      if (mine !== this.seq) return;
      clear(this.el);
      this.el.append(h("p", { class: "error" }, syncError(e)));
      return;
    }
    if (this.intro.status.configured) this.mode = "status";
    this.render();
  }

  private render(): void {
    clear(this.el);
    const intro = this.intro;
    if (!intro) return;
    if (!intro.status.configured) {
      if (this.mode === "create") this.el.append(this.createForm(intro));
      else if (this.mode === "join") this.el.append(this.joinForm(intro));
      else this.el.append(this.welcome());
      return;
    }
    this.el.append(...this.statusView(intro.status));
  }

  private welcome(): HTMLElement {
    const create = h("button", { type: "button", class: "primary" }, t("sync.setUp"));
    create.addEventListener("click", () => this.go("create"));
    const join = h("button", { type: "button" }, t("sync.join"));
    join.addEventListener("click", () => this.go("join"));
    return h("div", { class: "sync-welcome" }, h("p", { class: "muted" }, t("sync.intro")), h("div", { class: "stack" }, create, join));
  }

  private go(mode: Mode): void {
    this.mode = mode;
    this.render();
    this.el.querySelector<HTMLElement>("input, textarea")?.focus();
  }

  private field(label: string, control: HTMLInputElement | HTMLTextAreaElement, help?: string): HTMLElement {
    const id = `sync-${Math.random().toString(36).slice(2)}`;
    control.id = id;
    const helpId = help ? `${id}-help` : null;
    if (helpId) control.setAttribute("aria-describedby", helpId);
    return h("div", { class: "field" }, h("label", { for: id }, label), control, help ? h("p", { class: "muted small", id: helpId }, help) : null);
  }

  private checkbox(label: string, value: boolean): [HTMLElement, HTMLInputElement] {
    const box = h("input", { type: "checkbox" });
    box.checked = value;
    return [h("label", { class: "check" }, box, ` ${label}`), box];
  }

  private form(title: string, fields: HTMLElement[], submit: string, run: () => Promise<SyncStatus>): HTMLElement {
    const error = h("p", { class: "error", role: "alert", hidden: true });
    const ok = h("button", { type: "submit", class: "primary" }, submit);
    const back = h("button", { type: "button" }, t("sync.back"));
    back.addEventListener("click", () => this.go("status"));
    const form = h("form", { class: "sync-form", "aria-label": title }, h("h3", {}, title), ...fields, error, h("div", { class: "inline" }, ok, back));
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      if (this.busy) return;
      this.busy = true;
      ok.disabled = true;
      ok.textContent = t("sync.working");
      error.hidden = true;
      const pushes = this.pushes;
      void run()
        .then((status) => {
          this.mode = "status";
          // The first cycle starts while the set-up call returns: a status
          // pushed meanwhile is newer than the one this call answers with.
          if (this.intro && (pushes === this.pushes || !this.intro.status.configured)) this.intro.status = status;
          this.render();
        })
        .catch((err: unknown) => {
          error.textContent = syncError(err);
          error.hidden = false;
          ok.disabled = false;
          ok.textContent = submit;
        })
        .finally(() => (this.busy = false));
    });
    return form;
  }

  private createForm(intro: SyncIntro): HTMLElement {
    const name = h("input", { type: "text", required: true, autocomplete: "off" });
    name.value = intro.deviceName;
    const pass = h("input", { type: "text", required: true, minlength: "12", autocomplete: "off", spellcheck: "false", class: "mono" });
    pass.value = intro.passphrase;
    const server = h("input", { type: "url", placeholder: "https://notes.example.org", autocomplete: "off" });
    const invite = h("input", { type: "text", autocomplete: "off" });
    const [lanRow, lan] = this.checkbox(t("sync.lan"), true);
    return this.form(
      t("sync.setUp"),
      [
        this.field(t("sync.deviceName"), name),
        this.field(t("sync.passphrase"), pass, t("sync.passphraseHelp")),
        this.field(t("sync.server"), server, t("sync.serverHelp")),
        this.field(t("sync.invite"), invite),
        lanRow,
      ],
      t("sync.turnOn"),
      () => api.syncCreate(pass.value, name.value, server.value.trim() || null, invite.value.trim() || null, lan.checked),
    );
  }

  private joinForm(intro: SyncIntro): HTMLElement {
    const code = h("textarea", { rows: "3", required: true, spellcheck: "false", class: "mono" });
    const pass = h("input", { type: "password", required: true, autocomplete: "off" });
    const name = h("input", { type: "text", required: true, autocomplete: "off" });
    name.value = intro.deviceName;
    const [lanRow, lan] = this.checkbox(t("sync.lan"), true);
    return this.form(
      t("sync.join"),
      [this.field(t("sync.joinCode"), code, t("sync.joinCodeHelp")), this.field(t("sync.passphrase"), pass), this.field(t("sync.deviceName"), name), lanRow],
      t("sync.joinButton"),
      () => api.syncJoin(code.value, pass.value, name.value, lan.checked),
    );
  }

  private statusView(s: SyncStatus): HTMLElement[] {
    const out: HTMLElement[] = [];
    const cfg = s.config!;
    const last = s.last;
    const line = h("p", { class: `sync-state${last && !last.ok && !s.running ? " error" : ""}`, role: "status" }, statusLine(s));
    if (last?.ok && !s.running && (last.pulled || last.pushed)) line.append(h("span", { class: "muted small" }, ` · ${t("sync.counts", { pulled: last.pulled, pushed: last.pushed })}`));
    out.push(line);
    const problem = last && !s.running ? lastRunError(last) : null;
    if (problem) out.push(h("p", { class: "error small" }, problem));
    if (last?.errorCode === "mass_delete" && !s.running) {
      const review = h("button", { type: "button", class: "danger" }, t("sync.massButton"));
      review.addEventListener("click", () => void this.massDelete(last.error ?? ""));
      out.push(review);
    }
    const now = h("button", { type: "button", class: "primary", disabled: s.running }, t("sync.now"));
    now.addEventListener("click", () => void this.syncNow());
    out.push(h("div", { class: "inline" }, now));

    out.push(
      h(
        "ul",
        { class: "plain-list sync-facts small" },
        h("li", {}, cfg.server ? t("sync.serverLine", { url: cfg.server }) : t("sync.noServer")),
        cfg.lan ? h("li", {}, s.peers ? t("sync.peers", { n: s.peers }) : t("sync.noPeers")) : null,
      ),
    );

    if (last && last.conflicts.length) {
      const ul = h("ul", { class: "plain-list" });
      for (const [note, copy] of last.conflicts) {
        const a = h("button", { type: "button", class: "result-line" }, note);
        a.addEventListener("click", () => void this.host.open(note));
        const b = h("button", { type: "button", class: "result-line muted sync-copy" }, icon("note", 14), basename(copy));
        b.addEventListener("click", () => void this.host.open(copy));
        ul.append(h("li", {}, a), h("li", {}, b));
      }
      out.push(h("section", { class: "panel-section" }, h("h3", {}, t("sync.conflicts"), h("span", { class: "count" }, ` ${last.conflicts.length}`)), h("p", { class: "muted small" }, t("sync.conflictsHelp")), ul));
    }
    if (last && last.merged.length) out.push(h("p", { class: "muted small" }, t("sync.merged", { n: last.merged.length })));

    out.push(this.settingsSection(cfg));

    const code = h("textarea", { rows: "3", readonly: true, spellcheck: "false", class: "mono", "aria-label": t("sync.joinCode") });
    code.value = s.joinCode;
    const copy = h("button", { type: "button" }, t("sync.copy"));
    copy.addEventListener("click", () => {
      void navigator.clipboard?.writeText(s.joinCode).then(
        () => announce(t("sync.copied")),
        () => code.select(),
      );
    });
    out.push(h("section", { class: "panel-section" }, h("h3", {}, t("sync.joinCode")), h("p", { class: "muted small" }, t("sync.codeHelp")), code, copy));

    const leave = h("button", { type: "button", class: "danger" }, t("sync.leave"));
    leave.addEventListener("click", () => void this.leave());
    out.push(h("div", { class: "panel-section" }, leave));
    return out;
  }

  private settingsSection(cfg: SyncConfig): HTMLElement {
    const [autoRow, auto] = this.checkbox(t("sync.auto"), cfg.enabled);
    const [lanRow, lan] = this.checkbox(t("sync.lan"), cfg.lan);
    const every = h("select", {}, ...[1, 5, 15, 60].map((m) => h("option", { value: String(m * 60), selected: cfg.intervalSecs === m * 60 }, t("sync.minutes", { n: m }))));
    if (![60, 300, 900, 3600].includes(cfg.intervalSecs)) every.prepend(h("option", { value: String(cfg.intervalSecs), selected: true }, `${Math.round(cfg.intervalSecs / 60)} min`));
    const everyId = `sync-every-${Math.random().toString(36).slice(2)}`;
    every.id = everyId;
    const keep = h("select", {}, ...[0, 30, 90, 365].map((d) => h("option", { value: String(d), selected: cfg.keepDays === d }, d === 0 ? t("sync.keepAll") : t("sync.days", { n: d }))));
    if (![0, 30, 90, 365].includes(cfg.keepDays)) keep.prepend(h("option", { value: String(cfg.keepDays), selected: true }, t("sync.days", { n: cfg.keepDays })));
    const keepId = `sync-keep-${Math.random().toString(36).slice(2)}`;
    keep.id = keepId;
    const server = h("input", { type: "url", placeholder: "https://notes.example.org", autocomplete: "off" });
    server.value = cfg.server ?? "";
    const save = h("button", { type: "button" }, t("sync.save"));
    save.addEventListener("click", () => {
      const next: SyncConfig = { enabled: auto.checked, lan: lan.checked, intervalSecs: Number(every.value), keepDays: Number(keep.value), server: server.value.trim() || null };
      void api.syncSetConfig(next).then(
        (st) => {
          announce(t("sync.saved"));
          this.update(st);
        },
        (e: unknown) => notice(syncError(e), "error", 10000),
      );
    });
    return h(
      "section",
      { class: "panel-section sync-settings" },
      autoRow,
      h("div", { class: "inline" }, h("label", { for: everyId }, t("sync.interval")), every),
      lanRow,
      h("div", { class: "inline" }, h("label", { for: keepId }, t("sync.keep")), keep),
      h("p", { class: "muted small" }, t("sync.keepHelp")),
      this.field(t("sync.server"), server),
      save,
    );
  }

  async syncNow(allowMassDelete = false): Promise<void> {
    await this.beforeSync();
    try {
      await api.syncNow(allowMassDelete);
    } catch (e) {
      notice(syncError(e), "error", 10000);
    }
  }

  private async massDelete(message: string): Promise<void> {
    if (!(await confirm(t("sync.title"), t("sync.massBody", { message }), t("sync.massConfirm"), true))) return;
    await this.syncNow(true);
  }

  private async leave(): Promise<void> {
    if (!(await confirm(t("sync.leave"), t("sync.leaveBody"), t("sync.leave"), true))) return;
    try {
      const st = await api.syncLeave();
      this.mode = "status";
      await this.refresh();
      if (!st.configured) announce(t("sync.left"));
    } catch (e) {
      notice(syncError(e), "error", 10000);
    }
  }
}
