import "katex/dist/katex.min.css";
import { api, onWrite, type SyncStatus, type UriOutcome } from "./api";
import { App, type Platform } from "./app";

const platform: Platform = {
  async pickFolder(title) {
    const { open } = await import("@tauri-apps/plugin-dialog");
    const dir = await open({ directory: true, multiple: false, title });
    return typeof dir === "string" ? dir : null;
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
  onSyncStatus(cb) {
    void import("@tauri-apps/api/event").then(({ listen }) => listen<SyncStatus>("sync:status", (e) => cb(e.payload)));
  },
};

let label = "main";
function windowLabel(): string {
  return label;
}

async function boot(): Promise<void> {
  label = await import("@tauri-apps/api/window").then(({ getCurrentWindow }) => getCurrentWindow().label).catch(() => "main");
  // Tell the other windows what this one changed, so they show it too.
  onWrite((paths) => platform.broadcast?.("tessella:wrote", { paths }));
  const root = document.getElementById("app")!;
  const settings = await api.settingsGet();
  const app = new App(root, settings, platform);
  await app.start();
}

boot().catch((e: unknown) => {
  console.error(e);
  document.body.textContent = `Tessella could not start: ${String(e)}`;
});
