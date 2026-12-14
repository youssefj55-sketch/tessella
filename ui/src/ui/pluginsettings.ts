// The Extensions part of the settings: install a plugin from a folder, turn it
// on for this vault after reading what it may do, turn it off, remove it.

import { api, type PluginManifest } from "../api";
import { t } from "../i18n";
import type { PluginHost, PluginState } from "../plugins/host";
import { clear, h } from "./dom";
import { notice } from "./modal";

export interface PluginsPart {
  host: PluginHost;
  pickFolder: () => Promise<string | null>;
}

/** One line of plain words for a permission. */
export function permissionText(p: string): string {
  if (p === "vault:read") return t("plugins.permRead");
  if (p === "vault:write") return t("plugins.permWrite");
  if (p === "editor") return t("plugins.permEditor");
  if (p.startsWith("network:")) {
    const host = p.slice(8);
    return host.startsWith("*.") ? t("plugins.permNetworkAll", { host: host.slice(2) }) : t("plugins.permNetwork", { host });
  }
  return p;
}

/** What the plugin may do, shown before it is turned on. */
export function consentBody(m: PluginManifest, added: string[] = []): HTMLElement {
  const list = m.permissions.length
    ? h("ul", { class: "plugin-permissions" }, ...m.permissions.map((p) => h("li", { class: added.includes(p) ? "added" : "" }, permissionText(p), added.includes(p) ? h("span", { class: "badge" }, t("plugins.new")) : null)))
    : h("p", {}, t("plugins.noPermissions"));
  return h(
    "div",
    {},
    h("h4", {}, t("plugins.enableTitle", { name: m.name })),
    h("p", {}, h("strong", {}, `${m.name} ${m.version}`), m.author ? ` · ${m.author}` : ""),
    m.description ? h("p", { class: "muted" }, m.description) : null,
    h("p", {}, m.permissions.length ? t("plugins.asks") : ""),
    list,
    h("p", { class: "muted small" }, t("plugins.sandboxNote")),
  );
}

export function pluginsSection(part: PluginsPart): HTMLElement {
  const box = h("div", { class: "settings-plugins" });
  const list = h("div", { class: "plugin-list", "aria-live": "polite" });
  const pathId = `plugin-path-${Math.random().toString(36).slice(2)}`;
  const path = h("input", { type: "text", id: pathId, spellcheck: "false", placeholder: t("plugins.folderPlaceholder") });
  const browse = h("button", { type: "button", class: "small" }, t("plugins.browse"));
  const install = h("button", { type: "button", class: "small primary" }, t("plugins.install"));
  // Questions are asked inside the section, so the settings stay open.
  const question = h("div", { class: "plugin-question", hidden: true });
  let answer: ((ok: boolean) => void) | null = null;
  const ask = (body: Node, okLabel: string, cls: string, danger = false): Promise<boolean> => {
    answer?.(false);
    return new Promise((resolve) => {
      const done = (ok: boolean) => {
        answer = null;
        question.hidden = true;
        clear(question);
        // Keep the focus in the dialog (Escape and Tab work from there).
        path.focus();
        resolve(ok);
      };
      answer = done;
      const ok = h("button", { type: "button", class: danger ? "danger" : "primary" }, okLabel);
      ok.addEventListener("click", () => done(true));
      const cancel = h("button", { type: "button" }, t("common.cancel"));
      cancel.addEventListener("click", () => done(false));
      clear(question);
      question.className = `plugin-question ${cls}`;
      question.append(body, h("div", { class: "modal-buttons" }, cancel, ok));
      question.hidden = false;
      question.scrollIntoView({ block: "nearest" });
      ok.focus();
    });
  };

  const turnOn = async (m: PluginManifest, added: string[] = []) => {
    if (!(await ask(consentBody(m, added), t("plugins.enable"), "plugin-consent"))) return;
    try {
      await api.pluginEnable(m.id, m.permissions);
      await part.host.load(m);
    } catch (e) {
      notice(String(e instanceof Error ? e.message : e), "error", 8000);
    }
    await refresh();
  };

  const row = (s: PluginState) => {
    const m = s.info.manifest;
    const needs = s.info.enabled && s.info.newPermissions.length > 0;
    const on = s.info.enabled && !needs;
    const state = needs ? t("plugins.needsApproval") : s.error ? s.error : on ? (s.readyMs !== null ? t("plugins.runningIn", { ms: s.readyMs }) : t("plugins.on")) : t("plugins.off");
    const toggle = h("button", { type: "button", class: "small" }, needs ? t("plugins.approve") : on ? t("plugins.disable") : t("plugins.enable"));
    toggle.setAttribute("aria-label", `${toggle.textContent}: ${m.name}`);
    toggle.addEventListener("click", async () => {
      if (on) {
        await part.host.stop(m.id);
        await api.pluginDisable(m.id).catch((e) => notice(String(e), "error"));
        await refresh();
      } else await turnOn(m, needs ? s.info.newPermissions : []);
    });
    const remove = h("button", { type: "button", class: "small danger" }, t("plugins.uninstall"));
    remove.setAttribute("aria-label", `${t("plugins.uninstall")}: ${m.name}`);
    remove.addEventListener("click", async () => {
      const body = h("div", {}, h("h4", {}, t("plugins.uninstallTitle", { name: m.name })), h("p", {}, t("plugins.uninstallBody")));
      if (!(await ask(body, t("plugins.uninstall"), "plugin-remove", true))) return;
      await part.host.stop(m.id);
      await api.pluginUninstall(m.id).catch((e) => notice(String(e), "error"));
      await refresh();
    });
    return h(
      "div",
      { class: "plugin-row", "data-plugin": m.id },
      h(
        "div",
        { class: "plugin-info" },
        h("strong", {}, m.name),
        ` ${m.version}`,
        h("div", { class: "muted small" }, m.description),
        h("div", { class: "small" }, m.permissions.length ? m.permissions.map(permissionText).join(" · ") : t("plugins.noPermissions")),
        h("div", { class: `small plugin-state${s.error || needs ? " error" : ""}` }, state),
      ),
      h("div", { class: "plugin-actions" }, toggle, remove),
    );
  };

  const refresh = async () => {
    let states: PluginState[];
    try {
      states = await part.host.states();
    } catch (e) {
      clear(list);
      list.append(h("p", { class: "error" }, String(e)));
      return;
    }
    clear(list);
    if (!states.length) list.append(h("p", { class: "muted" }, t("plugins.none")));
    for (const s of states.sort((a, b) => a.info.manifest.name.localeCompare(b.info.manifest.name))) list.append(row(s));
  };

  browse.addEventListener("click", async () => {
    const dir = await part.pickFolder();
    if (dir) path.value = dir;
  });
  install.addEventListener("click", async () => {
    const dir = path.value.trim();
    if (!dir) return;
    try {
      const m = await api.pluginInstall(dir);
      path.value = "";
      notice(t("plugins.installed", { name: m.name }));
      await refresh();
      await part.host.stop(m.id);
      await turnOn(m);
    } catch (e) {
      notice(t("plugins.installFailed", { error: e instanceof Error ? e.message : String(e) }), "error", 8000);
    }
  });

  box.append(
    h("h3", {}, t("plugins.title")),
    h("p", { class: "muted small" }, t("plugins.intro")),
    list,
    question,
    h("div", { class: "setting" }, h("label", { for: pathId }, t("plugins.installLabel")), h("span", { class: "inline" }, path, browse, install)),
  );
  // Follow the plugins while the dialog is open.
  let pending = false;
  const stop = part.host.onChange(() => {
    if (!box.isConnected) return stop();
    if (pending) return;
    pending = true;
    setTimeout(() => {
      pending = false;
      if (box.isConnected) void refresh();
    }, 50);
  });
  void refresh();
  return box;
}
