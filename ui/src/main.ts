import "@fontsource-variable/inter/opsz.css";
import "@fontsource-variable/inter/opsz-italic.css";
import "katex/dist/katex.min.css";
import { api, onWrite, type SyncStatus, type UriOutcome } from "./api";
import { App, type Platform } from "./app";
import { installTooltips } from "./ui/tooltip";

const scriptStart = performance.now();

const platform: Platform = {
  async pickFolder(title, defaultPath) {
    const { open } = await import("@tauri-apps/plugin-dialog");
    const dir = await open({ directory: true, multiple: false, title, ...(defaultPath ? { defaultPath } : {}) });
    return typeof dir === "string" ? dir : null;
  },
  async pickSaveFile(title, name, ext) {
    const { save } = await import("@tauri-apps/plugin-dialog");
    const path = await save({ title, defaultPath: name, filters: [{ name: ext.toUpperCase(), extensions: [ext] }] });
    if (typeof path !== "string" || !path) return null;
    return path.toLowerCase().endsWith(`.${ext}`) ? path : `${path}.${ext}`;
  },
  async openUrl(url) {
    const { openUrl } = await import("@tauri-apps/plugin-opener");
    await openUrl(url);
  },
  setTitle(title) {
    document.title = title;
    void import("@tauri-apps/api/window").then(({ getCurrentWindow }) => getCurrentWindow().setTitle(title)).catch(() => undefined);
  },
  onVaultChanged(cb) {
    void import("@tauri-apps/api/event").then(({ listen }) => listen<{ paths: string[] }>("vault:changed", (e) => cb(e.payload.paths)));
  },
  onLaunch(cb) {
    // Second launches (a file or a link) are sent to the main window only.
    if (windowLabel() !== "main") return;
    void import("@tauri-apps/api/event").then(({ listen }) => {
      void listen<UriOutcome>("tessella:uri", (e) => cb({ uri: e.payload }));
      void listen<[string, string | null]>("tessella:open-file", (e) => cb({ file: e.payload }));
    });
  },
  onSnippetsChanged(cb) {
    void import("@tauri-apps/api/event").then(({ listen }) => listen("snippets:changed", () => cb()));
  },
  openWindow: async (path) => {
    await api.windowNew(path);
  },
  attached: () => (window as { __tessellaAttach?: { open: string | null } }).__tessellaAttach ?? null,
  broadcast(event, payload) {
    void import("@tauri-apps/api/event").then(({ emit }) => emit(event, { ...payload, from: windowLabel() }));
  },
  onPeer(event, cb) {
    void import("@tauri-apps/api/event").then(({ listen }) =>
      listen<{ from: string } & Record<string, unknown>>(event, (e) => {
        if (e.payload.from !== windowLabel()) cb(e.payload);
      }),
    );
  },
  closeWindow() {
    void import("@tauri-apps/api/window").then(({ getCurrentWindow }) => getCurrentWindow().close());
  },
  frame: {
    minimize: () => void import("@tauri-apps/api/window").then(({ getCurrentWindow }) => getCurrentWindow().minimize()),
    toggleMaximize: () => void import("@tauri-apps/api/window").then(({ getCurrentWindow }) => getCurrentWindow().toggleMaximize()),
    close: () => platform.closeWindow?.(),
  },
  onSyncStatus(cb) {
    void import("@tauri-apps/api/event").then(({ listen }) => listen<SyncStatus>("sync:status", (e) => cb(e.payload)));
  },
};

let label = "main";
function windowLabel(): string {
  return label;
}

/** Start-up phases for the benchmarks: ignored unless TESSELLA_BENCH=1. */
export function phase(label: string, at?: number): void {
  void api.benchMark(label, at).catch(() => undefined);
}

async function boot(): Promise<void> {
  // When the page began loading, then when this script began to run.
  phase("page", performance.timeOrigin);
  phase("script", performance.timeOrigin + scriptStart);
  label = await import("@tauri-apps/api/window").then(({ getCurrentWindow }) => getCurrentWindow().label).catch(() => "main");
  // Tell the other windows what this one changed, so they show it too.
  onWrite((paths) => platform.broadcast?.("tessella:wrote", { paths }));
  const root = document.getElementById("app")!;
  installTooltips();
  const settings = await api.settingsGet();
  const app = new App(root, settings, platform, phase);
  await app.start();
  void markEditable().then(async () => (await import("./benchrun")).benchRun());
}

/**
 * For the benchmarks (TESSELLA_BENCH=1 only, otherwise the call does
 * nothing): reports the moment the first note is on screen and editable,
 * i.e. two frames after its editor exists.
 */
async function markEditable(): Promise<void> {
  const frame = () => new Promise<number>((r) => requestAnimationFrame(r));
  const end = performance.now() + 60_000;
  while (!document.querySelector(".note-view:not([hidden]) .cm-content[contenteditable=true]")) {
    if (performance.now() > end) return;
    await frame();
  }
  await frame();
  await frame();
  await api.benchMark("editable").catch(() => undefined);
}

boot().catch((e: unknown) => {
  console.error(e);
  document.body.textContent = `Tessella could not start: ${String(e)}`;
});
