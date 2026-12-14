// Runs the plugins that are on in the open vault, each in its own Web Worker,
// and answers their messages. A worker cannot reach the network, the disk or
// the Tauri commands by itself: everything it does goes through `handle`,
// which checks the permissions the user accepted for it. A plugin that stops
// answering is stopped.

import { api, type PluginInfo, type PluginManifest } from "../api";
import * as commands from "../commands";
import { t } from "../i18n";
import { removePluginBlocks, setPluginBlock } from "./blocks";
import { workerSource, type PluginMeta } from "./sandbox";

/** What the host needs from the application. */
export interface PluginApp {
  /** The open note's path and editor, if a note is open. */
  activeEditor(): { path: string; getText(): string; getSelection(): string; replaceSelection(text: string): void } | null;
  /** The text of a note open in a tab, with its unsaved changes. */
  openText(path: string): string | null;
  /** Paths and kinds of the vault's files. */
  files(): { path: string; kind: string; size: number; mtime: number }[];
  writeNote(path: string, text: string): Promise<void>;
  deleteFile(path: string): Promise<void>;
  statusChanged(): void;
  blocksChanged(): void;
  notice(text: string, kind: "info" | "error"): void;
}

export interface WorkerLike {
  postMessage(m: unknown): void;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onerror: ((ev: { message?: string; preventDefault?: () => void }) => void) | null;
  terminate(): void;
}

export type Spawn = (source: string) => WorkerLike;

/** A real Web Worker made from the script's text. */
export const blobWorker: Spawn = (source) => {
  const url = URL.createObjectURL(new Blob([source], { type: "text/javascript" }));
  const w = new Worker(url, { name: "tessella-plugin" });
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
  return w as unknown as WorkerLike;
};

export interface HostOptions {
  /** How often a running plugin is asked to answer; two missed answers stop it. */
  pingMs: number;
  /** How long a code block may take to render. */
  renderMs: number;
}

/** Text files a plugin may read and write. */
export const TEXT_EXTENSIONS = new Set(["md", "canvas", "base", "tql", "txt", "csv", "json"]);
const MAX_TEXT = 4 * 1024 * 1024;
const MAX_CALLS = 64;

/** A vault path a plugin may touch: relative, no "..", nothing hidden (such as .git). */
export function pluginPath(p: unknown, textOnly = true): string {
  if (typeof p !== "string" || !p || p.length > 1024 || /[\\\0]/.test(p) || p.startsWith("/")) throw new Error(t("plugins.badPath", { path: String(p) }));
  for (const seg of p.split("/")) if (!seg || seg === "." || seg === ".." || seg.startsWith(".")) throw new Error(t("plugins.badPath", { path: p }));
  const dot = p.lastIndexOf(".");
  if (textOnly && (dot < 0 || !TEXT_EXTENSIONS.has(p.slice(dot + 1).toLowerCase()))) throw new Error(t("plugins.notText", { path: p }));
  return p;
}

/** Does one of the permissions let the plugin reach `host`? Mirrors the Rust check. */
export function allowsHost(permissions: string[], host: string): boolean {
  host = host.toLowerCase();
  return permissions.some((p) => {
    if (!p.startsWith("network:")) return false;
    const rule = p.slice(8).toLowerCase();
    return rule.startsWith("*.") ? host.endsWith(rule.slice(1)) : host === rule;
  });
}

/** The host of an https address, or null. */
export function httpsHost(url: string): string | null {
  const m = /^https:\/\/([^/?#]+)/i.exec(url);
  if (!m || m[1]!.includes("@")) return null;
  return m[1]!.replace(/:\d+$/, "").toLowerCase();
}

/** Which permission each call needs; null: none. */
const NEEDS: Record<string, string | null> = {
  "vault.list": "vault:read",
  "vault.read": "vault:read",
  "vault.search": "vault:read",
  "vault.write": "vault:write",
  "vault.delete": "vault:write",
  "editor.activePath": "editor",
  "editor.getText": "editor",
  "editor.getSelection": "editor",
  "editor.replaceSelection": "editor",
  "events.on": "vault:read",
  "data.get": null,
  "data.set": null,
  "net.fetch": "network",
};

export const EVENTS = new Set(["note-open", "note-save", "vault-change"]);

interface Running {
  meta: PluginMeta;
  worker: WorkerLike;
  started: number;
  readyMs: number | null;
  commands: Map<string, string>;
  langs: Set<string>;
  status: string;
  listens: Set<string>;
  calls: number;
  waiting: Map<number, { ok: (v: unknown) => void; fail: (e: Error) => void; timer?: ReturnType<typeof setTimeout> }>;
  nextId: number;
  pingSent: number | null;
  missed: number;
  notices: number[];
  errors: number[];
}

export interface PluginState {
  info: PluginInfo;
  running: boolean;
  readyMs: number | null;
  error: string | null;
}

export class PluginHost {
  private running = new Map<string, Running>();
  private errors = new Map<string, string>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private opts: HostOptions;
  private listeners = new Set<() => void>();

  constructor(
    private app: PluginApp,
    private spawn: Spawn = blobWorker,
    opts: Partial<HostOptions> = {},
  ) {
    this.opts = { pingMs: 5000, renderMs: 5000, ...opts };
  }

  /** Starts every plugin that is on in the open vault. */
  async start(): Promise<void> {
    let list: PluginInfo[];
    try {
      list = await api.pluginsList();
    } catch {
      return;
    }
    await Promise.all(list.filter((p) => p.enabled && !p.newPermissions.length).map((p) => this.load(p.manifest)));
  }

  /** Every installed plugin with what the host knows of it. */
  async states(): Promise<PluginState[]> {
    const list = await api.pluginsList();
    return list.map((info) => {
      const r = this.running.get(info.manifest.id);
      return { info, running: !!r, readyMs: r?.readyMs ?? null, error: this.errors.get(info.manifest.id) ?? null };
    });
  }

  /** Calls `f` when a plugin starts, stops or fails; returns a function that stops calling it. */
  onChange(f: () => void): () => void {
    this.listeners.add(f);
    return () => void this.listeners.delete(f);
  }

  private changed(): void {
    for (const f of [...this.listeners]) f();
  }

  isRunning(id: string): boolean {
    return this.running.has(id);
  }

  async load(m: PluginManifest): Promise<void> {
    if (this.running.has(m.id)) return;
    this.errors.delete(m.id);
    let script: string;
    try {
      script = await api.pluginScript(m.id);
    } catch (e) {
      this.errors.set(m.id, e instanceof Error ? e.message : String(e));
      this.changed();
      return;
    }
    const meta: PluginMeta = { id: m.id, name: m.name, version: m.version, permissions: [...m.permissions] };
    const r: Running = {
      meta,
      worker: null as unknown as WorkerLike,
      started: performance.now(),
      readyMs: null,
      commands: new Map(),
      langs: new Set(),
      status: "",
      listens: new Set(),
      calls: 0,
      waiting: new Map(),
      nextId: 1,
      pingSent: null,
      missed: 0,
      notices: [],
      errors: [],
    };
    this.running.set(m.id, r);
    try {
      r.worker = this.spawn(workerSource(meta, script));
    } catch (e) {
      this.running.delete(m.id);
      this.errors.set(m.id, e instanceof Error ? e.message : String(e));
      this.changed();
      return;
    }
    r.worker.onmessage = (ev) => void this.onMessage(r, ev.data);
    r.worker.onerror = (ev) => {
      ev.preventDefault?.();
      this.failed(r, ev.message ?? "error");
    };
    this.watch();
  }

  /** Stops a plugin: it gets a moment to clean up, then its worker ends. */
  async stop(id: string, why: "off" | "unresponsive" = "off"): Promise<void> {
    const r = this.running.get(id);
    if (!r) return;
    this.running.delete(id);
    if (why === "off") {
      await new Promise<void>((done) => {
        const end = setTimeout(done, 1000);
        r.worker.onmessage = (ev) => {
          if ((ev.data as { t?: string } | null)?.t === "unloaded") {
            clearTimeout(end);
            done();
          }
        };
        try {
          r.worker.postMessage({ t: "unload" });
        } catch {
          clearTimeout(end);
          done();
        }
      });
    }
    r.worker.terminate();
    for (const w of r.waiting.values()) {
      if (w.timer) clearTimeout(w.timer);
      w.fail(new Error(t("plugins.stopped", { name: r.meta.name })));
    }
    commands.unregister(`plugin:${id}:`);
    removePluginBlocks(id);
    if (r.langs.size) this.app.blocksChanged();
    if (r.status) this.app.statusChanged();
    if (why === "unresponsive") {
      this.errors.set(id, t("plugins.unresponsive", { name: r.meta.name }));
      this.app.notice(t("plugins.unresponsive", { name: r.meta.name }), "error");
    }
    if (!this.running.size && this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.changed();
  }

  async stopAll(): Promise<void> {
    await Promise.all([...this.running.keys()].map((id) => this.stop(id)));
  }

  /** The plugins' status bar texts. */
  statusItems(): { plugin: string; text: string }[] {
    return [...this.running.values()].filter((r) => r.status).map((r) => ({ plugin: r.meta.name, text: r.status }));
  }

  /** Sends an event to the plugins that listen to it. */
  emit(name: string, data: unknown): void {
    for (const r of this.running.values()) if (r.listens.has(name)) r.worker.postMessage({ t: "event", name, data });
  }

  // ---------- the plugin calls ----------

  private ask(r: Running, msg: Record<string, unknown>, ms: number | null): Promise<unknown> {
    return new Promise((ok, fail) => {
      const id = r.nextId++;
      const entry: { ok: (v: unknown) => void; fail: (e: Error) => void; timer?: ReturnType<typeof setTimeout> } = { ok, fail };
      if (ms !== null)
        entry.timer = setTimeout(() => {
          r.waiting.delete(id);
          fail(new Error(t("plugins.tooSlow", { name: r.meta.name })));
        }, ms);
      r.waiting.set(id, entry);
      r.worker.postMessage({ ...msg, id });
    });
  }

  private async onMessage(r: Running, msg: unknown): Promise<void> {
    if (!this.running.has(r.meta.id) || !msg || typeof msg !== "object") return;
    const m = msg as Record<string, unknown>;
    switch (m.t) {
      case "ready":
        if (r.readyMs === null) r.readyMs = Math.round((performance.now() - r.started) * 10) / 10;
        this.changed();
        return;
      case "pong":
        r.pingSent = null;
        r.missed = 0;
        return;
      case "reply": {
        const w = r.waiting.get(m.id as number);
        if (!w) return;
        r.waiting.delete(m.id as number);
        if (w.timer) clearTimeout(w.timer);
        if (m.ok) w.ok(m.v);
        else w.fail(new Error(String(m.e ?? "error")));
        return;
      }
      case "notice": {
        const now = Date.now();
        r.notices = r.notices.filter((x) => now - x < 10_000);
        if (r.notices.length >= 3) return;
        r.notices.push(now);
        this.app.notice(t("plugins.says", { name: r.meta.name, text: String(m.text ?? "").slice(0, 300) }), "info");
        return;
      }
      case "status":
        r.status = String(m.text ?? "").slice(0, 80);
        this.app.statusChanged();
        return;
      case "error":
        this.failed(r, String(m.e ?? "error"));
        return;
      case "command": {
        const id = String(m.id ?? "");
        if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(id) || (r.commands.size >= 100 && !r.commands.has(id))) return;
        const name = String(m.name ?? id).slice(0, 80) || id;
        r.commands.set(id, name);
        commands.register({
          id: `plugin:${r.meta.id}:${id}`,
          name: () => `${r.meta.name}: ${name}`,
          run: () => this.runCommand(r.meta.id, id),
        });
        return;
      }
      case "block": {
        const lang = String(m.lang ?? "");
        if (r.langs.size >= 20 && !r.langs.has(lang)) return;
        if (!setPluginBlock(lang, r.meta.id, (src, path) => this.render(r.meta.id, lang, src, path))) {
          this.app.notice(t("plugins.langTaken", { name: r.meta.name, lang }), "error");
          return;
        }
        r.langs.add(lang);
        this.app.blocksChanged();
        return;
      }
      case "call":
        await this.call(r, m.id, String(m.m ?? ""), Array.isArray(m.a) ? (m.a as unknown[]) : []);
        return;
    }
  }

  private async call(r: Running, id: unknown, method: string, args: unknown[]): Promise<void> {
    if (typeof id !== "number") return;
    const reply = (ok: boolean, v: unknown) => {
      if (this.running.get(r.meta.id) === r) r.worker.postMessage(ok ? { t: "reply", id, ok, v } : { t: "reply", id, ok, e: v });
    };
    if (r.calls >= MAX_CALLS) return reply(false, t("plugins.tooManyCalls"));
    r.calls++;
    try {
      reply(true, await this.handle(r, method, args));
    } catch (e) {
      reply(false, e instanceof Error ? e.message : String(e));
    } finally {
      r.calls--;
    }
  }

  /** One call from a plugin, after its permission is checked. */
  private async handle(r: Running, method: string, a: unknown[]): Promise<unknown> {
    if (!(method in NEEDS)) throw new Error(t("plugins.noMethod", { method }));
    const need = NEEDS[method]!;
    const perms = r.meta.permissions;
    if (need && need !== "network" && !perms.includes(need)) throw new Error(t("plugins.denied", { name: r.meta.name, permission: need }));
    const str = (v: unknown, max: number, what: string): string => {
      if (typeof v !== "string") throw new Error(t("plugins.badArg", { what }));
      if (v.length > max) throw new Error(t("plugins.tooLarge", { what }));
      return v;
    };
    switch (method) {
      case "vault.list":
        return this.app
          .files()
          .filter((f) => !f.path.split("/").some((s) => s.startsWith(".")))
          .map((f) => ({ path: f.path, kind: f.kind, size: f.size, mtime: f.mtime }));
      case "vault.read": {
        const path = pluginPath(a[0]);
        const open = this.app.openText(path);
        if (open !== null) return open;
        const note = await api.read(path);
        if (!note.utf8) throw new Error(t("plugins.notUtf8", { path }));
        return note.text;
      }
      case "vault.search": {
        const q = str(a[0], 1000, "query");
        const limit = Math.max(1, Math.min(200, Number(a[1]) || 50));
        const res = await api.search(q, "name-asc", limit);
        return { total: res.total, paths: res.hits.map((h) => h.path).filter((p) => !p.split("/").some((s) => s.startsWith("."))) };
      }
      case "vault.write": {
        const path = pluginPath(a[0]);
        await this.app.writeNote(path, str(a[1], MAX_TEXT, "content"));
        return null;
      }
      case "vault.delete": {
        const path = pluginPath(a[0], false);
        if (!this.app.files().some((f) => f.path === path)) throw new Error(t("plugins.noFile", { path }));
        await this.app.deleteFile(path);
        return null;
      }
      case "editor.activePath":
        return this.app.activeEditor()?.path ?? null;
      case "editor.getText":
        return this.app.activeEditor()?.getText() ?? null;
      case "editor.getSelection":
        return this.app.activeEditor()?.getSelection() ?? null;
      case "editor.replaceSelection": {
        const text = str(a[0], 1024 * 1024, "text");
        const ed = this.app.activeEditor();
        if (!ed) throw new Error(t("plugins.noNote"));
        ed.replaceSelection(text);
        return null;
      }
      case "events.on": {
        const name = str(a[0], 40, "event");
        if (!EVENTS.has(name)) throw new Error(t("plugins.noEvent", { name }));
        r.listens.add(name);
        return null;
      }
      case "data.get":
        return (await api.pluginDataGet(r.meta.id)) ?? null;
      case "data.set":
        await api.pluginDataSet(r.meta.id, a[0] ?? null);
        return null;
      case "net.fetch": {
        const url = str(a[0], 8192, "url");
        const host = httpsHost(url);
        if (!host || !allowsHost(perms, host)) throw new Error(t("plugins.denied", { name: r.meta.name, permission: `network:${host ?? url}` }));
        const init = (a[1] && typeof a[1] === "object" ? a[1] : {}) as Record<string, unknown>;
        const headers: [string, string][] = [];
        if (init.headers && typeof init.headers === "object")
          for (const [k, v] of Object.entries(init.headers as Record<string, unknown>)) headers.push([String(k), String(v)]);
        const body = init.body === undefined || init.body === null ? null : str(init.body, 2 * 1024 * 1024, "body");
        const res = await api.pluginFetch(r.meta.id, { url, method: typeof init.method === "string" ? init.method.toUpperCase() : "GET", headers, body });
        return { status: res.status, headers: Object.fromEntries(res.headers), body: res.body };
      }
    }
    throw new Error(t("plugins.noMethod", { method }));
  }

  // ---------- commands and code blocks ----------

  async runCommand(plugin: string, cmd: string): Promise<void> {
    const r = this.running.get(plugin);
    if (!r) return;
    try {
      await this.ask(r, { t: "run", cmd }, null);
    } catch (e) {
      this.failed(r, e instanceof Error ? e.message : String(e));
    }
  }

  /** Renders a code block: the plugin gives Markdown, which Tessella renders and sanitizes. */
  async render(plugin: string, lang: string, src: string, path: string): Promise<string> {
    const r = this.running.get(plugin);
    if (!r) throw new Error(t("plugins.notRunning"));
    const md = await this.ask(r, { t: "render", lang, src, path }, this.opts.renderMs);
    if (typeof md !== "string" || md.length > 1024 * 1024) throw new Error(t("plugins.badRender", { name: r.meta.name }));
    // Never fetched from the web: an image address could carry note text out.
    return api.render(path, md, false);
  }

  // ---------- health ----------

  private failed(r: Running, message: string): void {
    console.warn(`plugin ${r.meta.id}: ${message}`);
    const now = Date.now();
    r.errors = r.errors.filter((x) => now - x < 10_000);
    if (r.errors.length >= 1) return;
    r.errors.push(now);
    this.app.notice(t("plugins.failed", { name: r.meta.name, error: message.slice(0, 300) }), "error");
  }

  private watch(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      for (const r of [...this.running.values()]) {
        if (r.pingSent !== null) {
          if (++r.missed >= 2) {
            void this.stop(r.meta.id, "unresponsive");
            continue;
          }
        }
        r.pingSent = Date.now();
        r.worker.postMessage({ t: "ping", n: r.pingSent });
      }
    }, this.opts.pingMs);
  }
}
