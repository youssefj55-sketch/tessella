import "katex/dist/katex.min.css";
import { api, type SyncStatus } from "./api";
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
  onSyncStatus(cb) {
    void import("@tauri-apps/api/event").then(({ listen }) => listen<SyncStatus>("sync:status", (e) => cb(e.payload)));
  },
};

async function boot(): Promise<void> {
  const root = document.getElementById("app")!;
  const settings = await api.settingsGet();
  const app = new App(root, settings, platform);
  await app.start();
}

boot().catch((e: unknown) => {
  console.error(e);
  document.body.textContent = `Tessella could not start: ${String(e)}`;
});
