// The code that runs first in a plugin's Web Worker, before the plugin's own
// script. It takes away every way out of the worker (network, storage, other
// workers) and gives the plugin the `tessella` object, whose every method is
// a message to the host. The host checks each message against the
// permissions the user accepted; nothing here is trusted by the host.
//
// `bootstrap` is turned into text with `toString()` and put at the top of the
// worker's script, so it must not use anything from this module's scope.

export interface PluginMeta {
  id: string;
  name: string;
  version: string;
  permissions: string[];
}

/** Globals a plugin must not reach: the host does its I/O for it. */
export const REMOVED = [
  "fetch",
  "XMLHttpRequest",
  "WebSocket",
  "WebSocketStream",
  "WebTransport",
  "EventSource",
  "importScripts",
  "indexedDB",
  "caches",
  "Worker",
  "SharedWorker",
  "BroadcastChannel",
  "RTCPeerConnection",
  "RTCDataChannel",
  "requestFileSystem",
  "webkitRequestFileSystem",
];

/* eslint-disable @typescript-eslint/no-explicit-any */
/* eslint-disable @typescript-eslint/no-dynamic-delete -- the names to take away are a list */
export function bootstrap(scope: any, meta: PluginMeta, removed: string[]): unknown {
  "use strict";
  // Take the network and storage away, on the global and up its prototypes.
  for (let o = scope; o && o !== Object.prototype; o = Object.getPrototypeOf(o)) {
    for (const n of removed) {
      try {
        if (Object.prototype.hasOwnProperty.call(o, n)) delete o[n];
      } catch {
        // A property that cannot be deleted is hidden instead.
        try {
          Object.defineProperty(o, n, { value: undefined, configurable: false, writable: false });
        } catch {
          /* nothing more can be done; the page's security policy still applies */
        }
      }
    }
  }
  for (const n of ["storage", "locks", "serviceWorker"]) {
    for (let o = scope.navigator; o && o !== Object.prototype; o = Object.getPrototypeOf(o)) {
      try {
        if (Object.prototype.hasOwnProperty.call(o, n)) delete o[n];
      } catch {
        /* see above */
      }
    }
  }

  const post: (m: unknown) => void = scope.postMessage.bind(scope);
  const text = (v: unknown, max: number): string => {
    const s = String(v ?? "");
    return s.length > max ? s.slice(0, max) : s;
  };
  const errText = (e: unknown): string => text(e instanceof Error ? e.message : e, 2000);
  let nextId = 1;
  const pending = new Map<number, { ok: (v: unknown) => void; fail: (e: Error) => void }>();
  const call = (m: string, ...a: unknown[]): Promise<any> =>
    new Promise((ok, fail) => {
      const id = nextId++;
      pending.set(id, { ok, fail });
      post({ t: "call", id, m, a });
    });
  const commands = new Map<string, () => unknown>();
  const blocks = new Map<string, (src: string, ctx: { path: string }) => unknown>();
  const listeners = new Map<string, Set<(data: unknown) => unknown>>();
  const unloads: (() => unknown)[] = [];
  const answer = async (id: number, f: () => Promise<unknown>) => {
    try {
      post({ t: "reply", id, ok: true, v: await f() });
    } catch (e) {
      post({ t: "reply", id, ok: false, e: errText(e) });
    }
  };
  const report = (e: unknown) => post({ t: "error", e: errText(e) });
  scope.addEventListener("unhandledrejection", (ev: any) => {
    ev.preventDefault?.();
    report(ev.reason);
  });

  scope.onmessage = (ev: { data: any }) => {
    const msg = ev.data;
    if (!msg || typeof msg !== "object") return;
    switch (msg.t) {
      case "reply": {
        const p = pending.get(msg.id);
        if (!p) return;
        pending.delete(msg.id);
        if (msg.ok) p.ok(msg.v);
        else p.fail(new Error(String(msg.e)));
        return;
      }
      case "ping":
        post({ t: "pong", n: msg.n });
        return;
      case "run":
        void answer(msg.id, async () => {
          const run = commands.get(msg.cmd);
          if (!run) throw new Error(`no command ${String(msg.cmd)}`);
          await run();
          return null;
        });
        return;
      case "render":
        void answer(msg.id, async () => {
          const render = blocks.get(msg.lang);
          if (!render) throw new Error(`no renderer for ${String(msg.lang)}`);
          const out = await render(String(msg.src), Object.freeze({ path: String(msg.path) }));
          if (typeof out !== "string") throw new Error("a code block renderer must return Markdown text");
          return out;
        });
        return;
      case "event":
        for (const f of listeners.get(msg.name) ?? []) {
          try {
            const r = f(msg.data) as any;
            if (r && typeof r.then === "function") r.then(undefined, report);
          } catch (e) {
            report(e);
          }
        }
        return;
      case "unload":
        void (async () => {
          for (const f of unloads.splice(0)) {
            try {
              await f();
            } catch (e) {
              report(e);
            }
          }
          post({ t: "unloaded" });
        })();
        return;
    }
  };

  const fn = (f: unknown, what: string) => {
    if (typeof f !== "function") throw new TypeError(`${what} must be a function`);
    return f as (...a: any[]) => any;
  };
  const api = {
    apiVersion: 1,
    plugin: Object.freeze({ id: meta.id, name: meta.name, version: meta.version, permissions: Object.freeze([...meta.permissions]) }),
    notice(message: string): void {
      post({ t: "notice", text: text(message, 300) });
    },
    commands: Object.freeze({
      add(command: { id: string; name: string; run: () => unknown }): void {
        const id = text(command?.id, 64);
        if (!/^[a-z0-9][a-z0-9-]*$/.test(id)) throw new TypeError("a command id is made of a-z, 0-9 and -");
        commands.set(id, fn(command.run, "run"));
        post({ t: "command", id, name: text(command.name, 80) });
      },
    }),
    statusBar: Object.freeze({
      set(value: string): void {
        post({ t: "status", text: text(value, 80) });
      },
    }),
    codeBlocks: Object.freeze({
      register(lang: string, render: (src: string, ctx: { path: string }) => string | Promise<string>): void {
        const l = text(lang, 32).toLowerCase();
        blocks.set(l, fn(render, "render"));
        post({ t: "block", lang: l });
      },
    }),
    vault: Object.freeze({
      list: () => call("vault.list"),
      read: (path: string) => call("vault.read", path),
      search: (query: string, limit?: number) => call("vault.search", query, limit ?? 50),
      write: (path: string, content: string) => call("vault.write", path, content),
      delete: (path: string) => call("vault.delete", path),
    }),
    editor: Object.freeze({
      activePath: () => call("editor.activePath"),
      getText: () => call("editor.getText"),
      getSelection: () => call("editor.getSelection"),
      replaceSelection: (value: string) => call("editor.replaceSelection", value),
    }),
    events: Object.freeze({
      on(name: string, listener: (data: any) => unknown): Promise<() => void> {
        const f = fn(listener, "listener");
        return call("events.on", name).then(() => {
          let set = listeners.get(name);
          if (!set) listeners.set(name, (set = new Set()));
          set.add(f);
          return () => void set.delete(f);
        });
      },
    }),
    data: Object.freeze({
      get: () => call("data.get"),
      set: (value: unknown) => call("data.set", value),
    }),
    net: Object.freeze({
      fetch: (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string }) => call("net.fetch", url, init ?? {}),
    }),
    onUnload(f: () => unknown): void {
      unloads.push(fn(f, "onUnload"));
    },
  };
  // The plugin's script has run when this fires; the host times the start from it.
  setTimeout(() => post({ t: "ready" }), 0);
  return Object.freeze(api);
}
/* eslint-enable @typescript-eslint/no-explicit-any, @typescript-eslint/no-dynamic-delete */

/**
 * The whole script of a plugin's worker: the bootstrap, then the plugin's own
 * code with `tessella` in scope. The plugin's code is not evaluated here; the
 * worker runs it as a normal script under the page's security policy.
 */
export function workerSource(meta: PluginMeta, script: string): string {
  return (
    `"use strict";\nconst __tessella = (${bootstrap.toString()})(self, ${JSON.stringify(meta)}, ${JSON.stringify(REMOVED)});\n` +
    `(function (tessella) {\n"use strict";\n${script}\n})(__tessella);\n`
  );
}
