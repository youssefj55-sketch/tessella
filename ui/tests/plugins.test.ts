import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { setInvoker, type PluginInfo } from "../src/api";
import * as commands from "../src/commands";
import { setLanguage } from "../src/i18n";
import { isPluginLang, pluginBlock, removePluginBlocks, setPluginBlock } from "../src/plugins/blocks";
import { allowsHost, httpsHost, PluginHost, pluginPath, type PluginApp, type WorkerLike } from "../src/plugins/host";
import { bootstrap, REMOVED, workerSource } from "../src/plugins/sandbox";
import dts from "../../examples/plugins/tessella.d.ts?raw";

const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));

/** Runs a worker's script in this process, against a scope that looks like a worker's global. */
function fakeWorker(source: string): WorkerLike & { scope: Record<string, unknown> } {
  let dead = false;
  const proto: Record<string, unknown> = {};
  for (const n of REMOVED) proto[n] = () => "reached";
  const scope = Object.create(proto) as Record<string, unknown>;
  scope.navigator = { storage: {}, locks: {} };
  const w = {
    scope,
    onmessage: null as WorkerLike["onmessage"],
    onerror: null as WorkerLike["onerror"],
    postMessage(m: unknown) {
      if (dead) return;
      const data = structuredClone(m);
      setTimeout(() => !dead && (scope.onmessage as ((ev: { data: unknown }) => void) | undefined)?.({ data }), 0);
    },
    terminate() {
      dead = true;
    },
  };
  scope.postMessage = (m: unknown) => {
    if (dead) return;
    const data = structuredClone(m);
    setTimeout(() => !dead && w.onmessage?.({ data }), 0);
  };
  scope.addEventListener = () => undefined;
  try {
    new Function("self", source)(scope);
  } catch (e) {
    setTimeout(() => w.onerror?.({ message: String(e) }), 0);
  }
  return w;
}

interface Setup {
  host: PluginHost;
  notices: string[];
  calls: { cmd: string; args: Record<string, unknown> }[];
  files: Record<string, string>;
  status: () => string[];
  editor: { text: string; path: string };
}

function setup(plugins: { id: string; permissions: string[]; script: string }[], opts = {}): Setup {
  const notices: string[] = [];
  const calls: { cmd: string; args: Record<string, unknown> }[] = [];
  const files: Record<string, string> = { "a.md": "alpha", "dir/b.md": "beta" };
  const data: Record<string, unknown> = {};
  setInvoker(async (cmd, args = {}) => {
    calls.push({ cmd, args });
    switch (cmd) {
      case "plugins_list":
        return plugins.map(
          (p): PluginInfo => ({
            manifest: { id: p.id, name: `P ${p.id}`, version: "1.0.0", description: "", author: "", api: 1, main: "main.js", permissions: p.permissions },
            enabled: true,
            newPermissions: [],
          }),
        );
      case "plugin_script":
        return plugins.find((p) => p.id === args.id)!.script;
      case "read":
        if (!(String(args.path) in files)) throw new Error("not found");
        return { path: args.path, text: files[String(args.path)], utf8: true, mtime: 0 };
      case "search":
        return { total: 1, hits: [{ path: "a.md", matches: [] }] };
      case "render":
        return `<p>${String(args.text)}</p>`;
      case "plugin_data_get":
        return data[String(args.id)] ?? null;
      case "plugin_data_set":
        data[String(args.id)] = args.value;
        return null;
      case "plugin_fetch":
        return { status: 200, headers: [["content-type", "text/plain"]], body: "pong" };
      default:
        throw new Error(`unexpected ${cmd}`);
    }
  });
  const editor = { text: "hello world", path: "a.md", sel: [6, 11] as [number, number] };
  let statusCount = 0;
  const app: PluginApp = {
    activeEditor: () => ({
      path: editor.path,
      getText: () => editor.text,
      getSelection: () => editor.text.slice(...editor.sel),
      replaceSelection: (t) => {
        editor.text = editor.text.slice(0, editor.sel[0]) + t + editor.text.slice(editor.sel[1]);
      },
    }),
    openText: () => null,
    files: () => Object.keys(files).map((path) => ({ path, kind: "note", size: 1, mtime: 0 })).concat([{ path: ".git/config", kind: "file", size: 1, mtime: 0 }]),
    writeNote: async (p, text) => {
      files[p] = text;
    },
    deleteFile: async (p) => {
      Reflect.deleteProperty(files, p);
    },
    statusChanged: () => statusCount++,
    blocksChanged: () => undefined,
    notice: (text) => notices.push(text),
  };
  const host = new PluginHost(app, fakeWorker, { pingMs: 1_000_000, renderMs: 200, ...opts });
  return { host, notices, calls, files, status: () => host.statusItems().map((s) => s.text), editor };
}

async function until<T>(f: () => T | undefined | false | null, ms = 2000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = f();
    if (v) return v;
    if (Date.now() > end) throw new Error("timed out");
    await tick(5);
  }
}

beforeEach(() => setLanguage("en"));
afterEach(() => {
  commands.unregister("plugin:");
  removePluginBlocks("a");
  removePluginBlocks("b");
});

describe("rules the host applies", () => {
  it("lets plugins use only plain relative text paths", () => {
    expect(pluginPath("a.md")).toBe("a.md");
    expect(pluginPath("Dossier/Note é.md")).toBe("Dossier/Note é.md");
    for (const bad of ["", "/etc/passwd", "../x.md", "a/../b.md", ".git/config", "a/.hidden/x.md", ".obsidian/app.json", "a\\b.md", "a//b.md", "./a.md", 3])
      expect(() => pluginPath(bad), String(bad)).toThrow();
    expect(() => pluginPath("img.png")).toThrow(/text files/);
    expect(pluginPath("img.png", false)).toBe("img.png");
    expect(() => pluginPath(".git/hooks/post-commit", false)).toThrow();
  });

  it("matches network hosts like the Rust side", () => {
    expect(httpsHost("https://api.example.org/x?y")).toBe("api.example.org");
    expect(httpsHost("https://Example.org:8443/")).toBe("example.org");
    expect(httpsHost("http://example.org/")).toBeNull();
    expect(httpsHost("https://user@example.org/")).toBeNull();
    expect(allowsHost(["network:example.org"], "example.org")).toBe(true);
    expect(allowsHost(["network:example.org"], "api.example.org")).toBe(false);
    expect(allowsHost(["network:*.example.org"], "api.example.org")).toBe(true);
    expect(allowsHost(["network:*.example.org"], "badexample.org")).toBe(false);
    expect(allowsHost(["vault:read"], "example.org")).toBe(false);
  });

  it("keeps the built-in block languages and the first plugin's claim", () => {
    const r = async () => "";
    expect(setPluginBlock("tql", "a", r)).toBe(false);
    expect(setPluginBlock("Bad Lang", "a", r)).toBe(false);
    expect(setPluginBlock("chart", "a", r)).toBe(true);
    expect(setPluginBlock("chart", "b", r)).toBe(false);
    expect(isPluginLang("chart")).toBe(true);
    removePluginBlocks("a");
    expect(pluginBlock("chart")).toBeUndefined();
  });
});

describe("the worker's bootstrap", () => {
  it("takes the network and storage away and gives a frozen API", () => {
    const w = fakeWorker(workerSource({ id: "a", name: "A", version: "1", permissions: [] }, "self.seen = typeof tessella;"));
    for (const n of REMOVED) expect(w.scope[n], n).toBeUndefined();
    expect((w.scope.navigator as Record<string, unknown>).storage).toBeUndefined();
    expect(w.scope.seen).toBe("object");
  });

  it("matches the published type declarations", () => {
    const api = bootstrap({ postMessage: () => undefined, addEventListener: () => undefined, navigator: {} }, { id: "a", name: "A", version: "1", permissions: [] }, []) as Record<string, unknown>;
    expect(Object.isFrozen(api)).toBe(true);
    const body = dts.slice(dts.indexOf("interface Api {"));
    for (const [k, v] of Object.entries(api)) {
      expect(body, k).toMatch(new RegExp(`\\b${k}\\b`));
      if (v && typeof v === "object" && k !== "plugin") for (const m of Object.keys(v)) expect(body, `${k}.${m}`).toMatch(new RegExp(`\\b${m}[(<]`));
    }
    for (const m of body.matchAll(/^ {4}(?:readonly )?(\w+)[(:]/gm)) expect(api, m[1]).toHaveProperty(m[1]!);
  });
});

describe("the plugin host", () => {
  it("runs commands, status text and code blocks, and refuses what was not granted", async () => {
    const s = setup([
      {
        id: "a",
        permissions: ["vault:read"],
        script: `
          tessella.commands.add({ id: "count", name: "Count", run: async () => {
            const t = await tessella.vault.read("a.md");
            tessella.statusBar.set(t.length + " letters");
          }});
          tessella.commands.add({ id: "write", name: "Write", run: async () => {
            try { await tessella.vault.write("a.md", "x"); } catch (e) { tessella.notice("write: " + e.message); }
            try { await tessella.vault.read(".git/config"); } catch (e) { tessella.notice("hidden: " + e.message); }
            try { await tessella.net.fetch("https://example.org/"); } catch (e) { tessella.notice("net: " + e.message); }
          }});
          tessella.codeBlocks.register("shout", (src, ctx) => "**" + src.toUpperCase() + "** in " + ctx.path);
        `,
      },
    ]);
    await s.host.start();
    await until(() => commands.get("plugin:a:count"));
    expect(commands.get("plugin:a:count")!.name()).toBe("P a: Count");
    await commands.run("plugin:a:count");
    await until(() => s.status()[0]);
    expect(s.status()).toEqual(["5 letters"]);

    await commands.run("plugin:a:write");
    await until(() => s.notices.length >= 3);
    expect(s.notices[0]).toMatch(/write: P a has no permission vault:write/);
    expect(s.notices[1]).toMatch(/hidden: Not a path/);
    expect(s.notices[2]).toMatch(/net: P a has no permission network:example.org/);
    expect(s.files["a.md"]).toBe("alpha");
    expect(s.calls.some((c) => c.cmd === "plugin_fetch")).toBe(false);

    await until(() => isPluginLang("shout"));
    const html = await pluginBlock("shout")!("hey", "n.md");
    expect(html).toBe("<p>**HEY** in n.md</p>");
    expect(s.calls.find((c) => c.cmd === "render")!.args.remote).toBe(false);
    expect((await s.host.states())[0]!.readyMs).not.toBeNull();
    await s.host.stopAll();
    expect(commands.get("plugin:a:count")).toBeUndefined();
    expect(isPluginLang("shout")).toBe(false);
    expect(s.status()).toEqual([]);
  });

  it("gives granted plugins the vault, the editor, events, data and the network", async () => {
    const s = setup([
      {
        id: "a",
        permissions: ["vault:read", "vault:write", "editor", "network:*.example.org"],
        script: `
          tessella.events.on("note-save", async (d) => { await tessella.data.set({ saved: d.path }); });
          tessella.commands.add({ id: "go", name: "Go", run: async () => {
            const files = await tessella.vault.list();
            const found = await tessella.vault.search("alpha");
            await tessella.vault.write("out.md", files.map((f) => f.path).join(",") + "|" + found.paths.join(","));
            const sel = await tessella.editor.getSelection();
            await tessella.editor.replaceSelection(sel.toUpperCase());
            const r = await tessella.net.fetch("https://api.example.org/ping", { method: "post", headers: { a: "1" }, body: "hi" });
            tessella.statusBar.set(r.status + " " + r.body + " " + (await tessella.editor.activePath()));
          }});
        `,
      },
    ]);
    await s.host.start();
    await until(() => commands.get("plugin:a:go"));
    await commands.run("plugin:a:go");
    await until(() => s.status()[0]);
    expect(s.status()).toEqual(["200 pong a.md"]);
    expect(s.files["out.md"]).toBe("a.md,dir/b.md|a.md");
    expect(s.editor.text).toBe("hello WORLD");
    const fetch = s.calls.find((c) => c.cmd === "plugin_fetch")!;
    expect(fetch.args).toEqual({ id: "a", request: { url: "https://api.example.org/ping", method: "POST", headers: [["a", "1"]], body: "hi" } });
    await tick(20);
    s.host.emit("note-save", { path: "a.md" });
    await until(() => s.calls.some((c) => c.cmd === "plugin_data_set"));
    expect(s.calls.find((c) => c.cmd === "plugin_data_set")!.args).toEqual({ id: "a", value: { saved: "a.md" } });
    await s.host.stopAll();
  });

  it("stops a plugin that stops answering, and lets others clean up", async () => {
    const s = setup(
      [
        { id: "a", permissions: [], script: `tessella.commands.add({ id: "x", name: "X", run() {} }); self.onmessage = () => {};` },
        { id: "b", permissions: [], script: `tessella.statusBar.set("on"); tessella.onUnload(() => tessella.statusBar.set(""));` },
      ],
      { pingMs: 20 },
    );
    await s.host.start();
    await until(() => commands.get("plugin:a:x"));
    await until(() => !s.host.isRunning("a"), 1000);
    expect(commands.get("plugin:a:x")).toBeUndefined();
    expect(s.notices.join("\n")).toMatch(/P a stopped answering/);
    expect(s.host.isRunning("b")).toBe(true);
    expect(s.status()).toEqual(["on"]);
    await s.host.stop("b");
    expect(s.host.isRunning("b")).toBe(false);
    expect((await s.host.states()).find((p) => p.info.manifest.id === "a")!.error).toMatch(/stopped answering/);
  });

  it("gives up on a slow code block and reports script errors", async () => {
    const s = setup([{ id: "a", permissions: [], script: `tessella.codeBlocks.register("slow", () => new Promise(() => {})); tessella.events.on("note-open", () => {}).catch((e) => tessella.notice(e.message));` }]);
    await s.host.start();
    await until(() => isPluginLang("slow"));
    await expect(pluginBlock("slow")!("x", "a.md")).rejects.toThrow(/too long/);
    await until(() => s.notices.length);
    expect(s.notices[0]).toMatch(/no permission vault:read/);
    await s.host.stopAll();

    const bad = setup([{ id: "b", permissions: [], script: `this is not javascript` }]);
    await bad.host.start();
    await until(() => bad.notices.length);
    expect(bad.notices[0]).toMatch(/Extension P b:/);
    await bad.host.stopAll();
  });
});
