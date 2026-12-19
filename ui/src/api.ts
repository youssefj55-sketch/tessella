// Typed access to the Rust side. Every call goes through `call`, which tests
// replace with an in-memory fake (see tests/fake.ts).

import { exactMatch } from "./fuzzy";

export interface OpenInfo { root: string; name: string; notes: number; files: number; from_cache: boolean; ms: number }
export type FileKind = "note" | "canvas" | "base" | "image" | "audio" | "video" | "pdf" | "file";
export interface FileInfo { path: string; kind: FileKind; size: number; mtime: number }
export interface Listing { files: FileInfo[]; folders: string[] }
export interface NoteData { path: string; text: string; utf8: boolean; mtime: number; hash: string }
export type SaveOutcome =
  | { status: "saved" }
  | { status: "unchanged" }
  | { status: "merged"; text: string }
  | { status: "conflict-copy"; copy: string };
/** Text kept from an earlier session that could not be saved then, and what
 * became of it when it was written back. */
export interface Restored { path: string; outcome: SaveOutcome | null; error: string | null }
/** Why a write failed, from the `[code]` that starts the error of `save`. */
export type WriteCode = "no-space" | "read-only" | "denied" | "other";
export function writeError(e: unknown): { code: WriteCode; message: string } {
  const s = e instanceof Error ? e.message : String(e);
  const m = /^\[(no-space|read-only|denied|other)\] ?([\s\S]*)$/.exec(s);
  return m ? { code: m[1] as WriteCode, message: m[2] ?? "" } : { code: "other", message: s };
}
export interface Skipped { path: string; line: number; reason: string }
export interface ReplaceSample { line: number; before: string; after: string }
export interface PlanFile { path: string; new_path: string; changes: number; samples?: ReplaceSample[] }
export interface PlanView { id: number; moves: [string, string][]; files: PlanFile[]; links_updated: number; skipped: Skipped[] }
export interface SwitchItem { path: string; label: string; is_alias: boolean; positions: number[]; score: number }
export interface OutLink { target: string; subpath: string | null; resolved: string | null; line: number; embed: boolean }
export interface HeadingItem { level: number; text: string; line: number }
export type PropValue =
  | { t: "Null" }
  | { t: "Bool"; v: boolean }
  | { t: "Number"; v: number }
  | { t: "Text"; v: string }
  | { t: "List"; v: PropValue[] }
  | { t: "Map"; v: [string, PropValue][] };
export type PropKind = "Null" | "Checkbox" | "Number" | "Text" | "Date" | "DateTime" | "List" | "Map";
export interface NoteMeta { props: [string, PropValue, PropKind][]; tags: string[]; aliases: string[]; frontmatter_error: string | null; words: number }
export interface PropertyInfo { name: string; count: number; kind: PropKind }
export interface MatchSpan { line: number; text: string; spans: [number, number][] }
export interface SearchHit { path: string; matches: MatchSpan[] }
export interface SearchResult { total: number; hits: SearchHit[] }
export type TqlValue =
  | { t: "Null" }
  | { t: "Bool"; v: boolean }
  | { t: "Number" | "Text" | "Date" | "Duration"; v: string }
  | { t: "List"; v: TqlValue[] }
  | { t: "Link"; v: [string, string] };
export interface TqlRow { path: string; line: number | null; status: string | null; text: string | null; cells: TqlValue[] }
export interface TqlGroup { key: TqlValue | null; rows: TqlRow[] }
export interface TqlResult { kind: "table" | "list" | "task"; headers: string[]; id_column: boolean; props: (string | null)[]; group_prop: string | null; groups: TqlGroup[]; total: number; truncated: boolean }
export type ViewKind = "table" | "cards" | "list" | "kanban" | "calendar";
export interface ViewSpec { name: string; kind: ViewKind | null; query: string; columns: string[]; date: string | null; cover: string | null; warnings: string[]; error: string | null }
export type Sort = "name-asc" | "name-desc" | "modified-desc" | "modified-asc";
export interface BacklinkHit { source: string; line: number; context: string; subpath: string | null; embed: boolean }
export interface UnresolvedLink { target: string; sources: string[] }
export interface MentionHit { source: string; line: number; context: string; start: number; end: number }
export interface TagCount { tag: string; count: number }
export type Reason = "edit" | "external" | "before-delete" | "rename" | "before-restore" | "restore" | "merge" | "before-refactor" | "sync" | "before-sync";
export interface Version { path: string; hash: string; size: number; time: number; reason: Reason; from?: string }
export type DiffLine = { kind: "context" | "delete" | "insert"; text: string };
export interface DiffHunk { old_start: number; old_len: number; new_start: number; new_len: number; lines: DiffLine[] }
export type GitChangeKind = "modified" | "added" | "deleted" | "renamed" | "untracked" | "conflicted";
export interface GitChange { path: string; kind: GitChangeKind; from: string | null }
export interface RepoInfo { branch: string | null; upstream: string | null; ahead: number; behind: number; empty: boolean; changes: GitChange[] }
export interface GitState { available: boolean; repo: RepoInfo | null }
export interface Commit { hash: string; time: number; author: string; subject: string }
export type SyncOutcome =
  | { status: "no-remote" }
  | { status: "done"; pulled: number; pushed: number; merged: string[]; copies: string[] };
export interface RecentVault { path: string; openedAt: number }
/** A tessella:// link as the app read it (see docs/URI.md). */
export type UriRequest =
  | { action: "open"; vault: string; file: string | null }
  | { action: "new"; vault: string; name: string; content: string }
  | { action: "search"; vault: string; query: string };
export type UriOutcome = { kind: "ok"; request: UriRequest } | { kind: "error"; code?: string; arg?: string; message: string };

export interface Settings {
  language: "auto" | "fr" | "en";
  theme: "system" | "light" | "dark";
  fontSize: number;
  readableWidth: boolean;
  spellcheck: boolean;
  vim: boolean;
  lineNumbers: boolean;
  remoteMedia: boolean;
  autosaveMs: number;
  gitAutoCommitMinutes: number;
  gitAutoSync: boolean;
  recentVaults: RecentVault[];
  /** Whole-word matching instead of fuzzy matching in pickers. */
  exactMatch: boolean;
  /** Desktop notification when background sync fails or conflicts. */
  systemNotifications: boolean;
  /** Key bindings chosen by the user, by command id. */
  keys?: Record<string, string[]>;
  /** Fade the panels, tabs and status bar while typing. */
  focusMode: boolean;
  /** Design version the settings were saved under (kept as read). */
  design?: number;
}

export type Period = "day" | "week" | "month" | "quarter" | "year";

export interface PeriodSettings {
  enabled: boolean;
  folder: string;
  format: string;
  template: string;
}

export interface VaultSettings {
  periodic: Record<Period, PeriodSettings> & { weekStart: "monday" | "sunday"; openOnStart: boolean };
  templates: { folder: string; dateFormat: string; timeFormat: string };
  attachments: { folder: string; linkStyle: "wiki" | "markdown" };
  graph: GraphPrefs;
  publish?: Partial<PublishOptions>;
  publishDir?: string;
  bookmarks?: Bookmark[];
  snippets?: string[];
  /** Folder of new notes; empty: the folder of the open note. */
  newNotesFolder?: string;
}

export interface SnippetInfo { name: string; size: number; modified: number }

export interface Bookmark {
  kind: "note" | "heading" | "search" | "folder";
  path: string;
  sub: string;
  query: string;
  title: string;
}

export interface PublishOptions {
  selection: "flagged" | "all";
  filter: string;
  title: string;
  home: string;
  lang: string;
  baseUrl: string;
  properties: boolean;
  backlinks: boolean;
  graph: boolean;
  search: boolean;
}

export interface PublishPlan {
  notes: string[];
  leftOut: number;
}

export interface PublishReport {
  notes: number;
  attachments: number;
  files: number;
  bytes: number;
  privateLinks: number;
  unresolvedLinks: number;
  queryBlocks: number;
  queryErrors: number;
  searchCut: number;
  outDir: string;
}

export interface GroupRule {
  query: string;
  color: string;
}

/** How the graph view is set up for a vault (saved with the vault settings). */
export interface GraphPrefs {
  filter: string;
  attachments: boolean;
  unresolved: boolean;
  orphans: boolean;
  tags: boolean;
  groups: GroupRule[];
  repel: number;
  linkDistance: number;
  gravity: number;
  nodeSize: number;
  labelZoom: number;
  localDepth: number;
  localIncoming: boolean;
  localOutgoing: boolean;
  localTags: boolean;
}

export const DEFAULT_GRAPH: GraphPrefs = {
  filter: "",
  attachments: false,
  unresolved: false,
  orphans: true,
  tags: false,
  groups: [],
  repel: 1,
  linkDistance: 1,
  gravity: 1,
  nodeSize: 1,
  labelZoom: 1.2,
  localDepth: 1,
  localIncoming: true,
  localOutgoing: true,
  localTags: false,
};

export interface GraphOptions {
  filter: string;
  attachments: boolean;
  unresolved: boolean;
  orphans: boolean;
  tags: boolean;
  groups: GroupRule[];
  local: { path: string; depth: number; incoming: boolean; outgoing: boolean } | null;
}

/** Node kinds as numbers: 0 note, 1 attachment, 2 unresolved link, 3 tag. */
export interface GraphData {
  ids: string[];
  kinds: number[];
  groups: number[];
  hops: number[];
  edges: number[];
  group_errors: [number, string][];
}

/** A pasted or dropped file saved in the vault, and the text to insert. */
export interface Attached {
  path: string;
  link: string;
}

/** Local date and time, and the interface language. */
export interface Clock {
  now: string;
  lang: string;
}

export interface TemplatePrompt {
  label: string;
  default: string;
  choices: string[];
}

export interface PeriodicNote {
  path: string;
  exists: boolean;
  date: string;
  prompts: TemplatePrompt[];
}

export interface Created {
  path: string;
  cursor: number | null;
  missingTemplate: string | null;
}

export interface CalendarNote {
  period: Period;
  date: string;
  path: string;
  words: number;
  openTasks: number;
}

/**
 * Sends a command. Arguments `{ body: Uint8Array, headers }` under the key
 * RAW go as the raw request body (no JSON encoding of large files).
 */
export type Invoker = (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;

export const RAW = "__raw";

let call: Invoker = async (cmd, args) => {
  const { invoke } = await import("@tauri-apps/api/core");
  const raw = args?.[RAW] as { body: Uint8Array; headers: Record<string, string> } | undefined;
  return raw ? invoke(cmd, raw.body, { headers: raw.headers }) : invoke(cmd, args);
};

/** Replace the transport (tests use an in-memory vault). */
export function setInvoker(f: Invoker): void {
  call = f;
}

/** Commands that change files in the vault, and the path argument they carry, if any. */
const WRITES: Record<string, string | null> = {
  save: "path",
  save_changes: "path",
  create_note: "path",
  create_folder: "path",
  delete: "path",
  toggle_task: "path",
  set_property: "path",
  attach: null,
  apply_plan: null,
  undo_replace: null,
  rename_property_key: null,
  periodic_open: null,
  create_from_template: null,
  template_insert: null,
  restore: "path",
  git_sync: null,
  sync_now: null,
  sync_join: null,
};

let wrote: ((paths: string[] | null) => void) | null = null;

/** Called after every command that changed the vault (other windows refresh from it). */
export function onWrite(f: (paths: string[] | null) => void): void {
  wrote = f;
}

/** Measurement scripts set `window.__tessellaTrace = []` to see which
 * commands run and how long each takes; nothing is recorded otherwise. */
type Trace = [string, number, number, number][];
async function c<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const trace = (globalThis as { __tessellaTrace?: Trace }).__tessellaTrace;
  const t0 = trace ? performance.now() : 0;
  const out = (await call(cmd, args)) as T;
  if (trace) trace.push([cmd, t0, performance.now(), typeof args?.text === "string" ? args.text.length : 0]);
  if (wrote && cmd in WRITES) {
    const key = WRITES[cmd];
    const p = key ? args?.[key] : undefined;
    wrote(typeof p === "string" ? [p] : null);
  }
  return out;
}

export interface SyncConfig { server: string | null; lan: boolean; intervalSecs: number; enabled: boolean; keepDays: number }
export interface SyncLastRun {
  time: number;
  ok: boolean;
  errorCode: string | null;
  error: string | null;
  pulled: number;
  pushed: number;
  written: number;
  deleted: number;
  /** Files moved here as another device moved them. */
  moved: number;
  merged: string[];
  conflicts: [string, string][];
  remoteErrors: [string, string][];
}
export interface SyncStatus {
  configured: boolean;
  running: boolean;
  vaultId: string;
  joinCode: string;
  deviceName: string;
  config: SyncConfig | null;
  peers: number;
  entries: number;
  last: SyncLastRun | null;
}
export interface SyncIntro { status: SyncStatus; deviceName: string; passphrase: string }
/** How sync commands fail: `code` is stable (see tessella_sync::Error::code). */
export interface SyncFailure { code: string; message: string }
export function isSyncFailure(e: unknown): e is SyncFailure {
  return typeof e === "object" && e !== null && typeof (e as SyncFailure).code === "string";
}

export interface PluginManifest {
  id: string;
  name: string;
  version: string;
  description: string;
  author: string;
  api: number;
  main: string;
  permissions: string[];
}
export interface PluginInfo { manifest: PluginManifest; enabled: boolean; newPermissions: string[] }
export interface PluginFetchRequest { url: string; method: string; headers: [string, string][]; body: string | null }
export interface PluginFetchResponse { status: number; headers: [string, string][]; body: string }

export const api = {
  vaultOpen: (path: string) => c<OpenInfo>("vault_open", { path }),
  vaultClose: () => c<null>("vault_close"),
  saveCache: () => c<null>("vault_save_cache"),
  exportPdf: (path: string) => c<null>("export_pdf", { path }).then(() => undefined),
  audioArm: (on: boolean) => c<null>("audio_arm", { on }).then(() => undefined),
  windowTheme: (mode: "light" | "dark") => c<null>("window_theme", { mode }).then(() => undefined),
  takePendingUri: () => c<UriOutcome | null>("take_pending_uri"),
  /** A start-up phase for the benchmarks (only with TESSELLA_BENCH=1); `at` in ms since the epoch. */
  benchMark: (label: string, at?: number) => c<null>("bench_mark", { label, at: at ?? null }),
  benchRun: () => c<string | null>("bench_run"),
  benchReport: (json: string) => c<null>("bench_report", { json }),
  takePendingOpen: () => c<[string, string | null] | null>("take_pending_open"),
  settingsGet: () => c<Settings>("settings_get"),
  settingsSet: (settings: Settings) => c<Settings>("settings_set", { settings }),
  list: () => c<Listing>("list"),
  read: (path: string) => c<NoteData>("read", { path }),
  /** Saves the whole text; `hash` is the BLAKE3 of what the note now holds. */
  save: (path: string, text: string, base: string | null) => c<SaveOutcome & { hash: string }>("save", { path, text, base }),
  /** Saves the changes made since the text whose BLAKE3 is `baseHash`
   * (positions in UTF-16 units of that text); null when the note no longer
   * holds that text, and nothing was written. */
  saveChanges: (path: string, baseHash: string, changes: [number, number, string][]) => c<string | null>("save_changes", { path, baseHash, changes }),
  keepUnsaved: (path: string, text: string, base: string | null) => c<string>("keep_unsaved", { path, text, base }),
  forgetUnsaved: (path: string) => c<null>("forget_unsaved", { path }),
  restoreUnsaved: () => c<Restored[]>("restore_unsaved"),
  uniquePath: (dir: string, stem: string, ext: string) => c<string>("unique_path", { dir, stem, ext }),
  createNote: (path: string, text: string) => c<null>("create_note", { path, text }),
  createFolder: (path: string) => c<null>("create_folder", { path }),
  delete: (path: string) => c<null>("delete", { path }),
  planRename: (from: string, to: string) => c<PlanView>("plan_rename", { from, to }),
  planRenameHeading: (path: string, line: number, text: string) => c<PlanView>("plan_rename_heading", { path, line, text }),
  planRenameBlock: (path: string, old: string, newId: string) => c<PlanView>("plan_rename_block", { path, old, new: newId }),
  planReplace: (q: { find: string; replacement: string; regex: boolean; caseSensitive: boolean; folder: string }) => c<PlanView>("plan_replace", q),
  undoReplace: () => c<{ restored: string[]; kept: string[] }>("undo_replace"),
  planMerge: (from: string, into: string) => c<PlanView>("plan_merge", { from, into }),
  planRenameProperty: (old: string, newName: string) => c<PlanView>("plan_rename_property", { old, new: newName }),
  applyPlan: (id: number) => c<string[]>("apply_plan", { id }),
  setProperty: (path: string, key: string, value: PropValue | null) => c<null>("set_property", { path, key, value }),
  renamePropertyKey: (path: string, old: string, newName: string) => c<null>("rename_property_key", { path, old, new: newName }),
  search: (query: string, sort: Sort = "name-asc", limit = 200) => c<SearchResult>("search", { query, sort, limit }),
  notify: (summary: string, body: string) => c<null>("notify", { summary, body }),
  explainQuery: (query: string, fr: boolean) => c<string>("explain_query", { query, fr }),
  tql: (query: string, origin: string) => c<TqlResult>("tql", { query, origin, utcOffsetMin: -new Date().getTimezoneOffset() }),
  viewsOf: (path: string, text: string) => c<ViewSpec[]>("views_of", { path, text }),
  graph: (options: GraphOptions) => c<GraphData>("graph", { options }),
  publishPlan: (options: PublishOptions) => c<PublishPlan>("publish_plan", { options }),
  publishSite: (options: PublishOptions, outDir: string, utcOffsetMin: number) => c<PublishReport>("publish_site", { options, outDir, utcOffsetMin }),
  publishOpen: (outDir: string) => c<null>("publish_open", { outDir }),
  /** Saves a pasted or dropped file for `note`; the bytes go as the raw body. */
  attach: (note: string, name: string, bytes: Uint8Array) =>
    c<Attached>("attach", { [RAW]: { body: bytes, headers: { "x-tessella-note": encodeURIComponent(note), "x-tessella-name": encodeURIComponent(name) } } }),
  vaultSettingsGet: () => c<VaultSettings>("vault_settings_get"),
  vaultInfo: () => c<OpenInfo | null>("vault_info"),
  windowNew: (path: string | null) => c<string>("window_new", { path }),
  snippetsList: () => c<{ dir: string; items: SnippetInfo[] }>("snippets_list"),
  snippetsRead: (name: string) => c<{ css: string; removed: number }>("snippets_read", { name }),
  snippetsOpenFolder: () => c<null>("snippets_open_folder"),
  vaultSettingsSet: (settings: VaultSettings) => c<VaultSettings>("vault_settings_set", { settings }),
  periodicInfo: (period: Period, date: string, clock: Clock) => c<PeriodicNote>("periodic_info", { period, date, clock }),
  periodicOpen: (period: Period, date: string, answers: Record<string, string>, clock: Clock) => c<Created>("periodic_open", { period, date, answers, clock }),
  periodicAdjacent: (path: string, date: string, dir: number, clock: Clock) => c<string | null>("periodic_adjacent", { path, date, dir, clock }),
  periodicClassify: (path: string, clock: Clock) => c<[Period, string] | null>("periodic_classify", { path, clock }),
  calendar: (from: string, to: string, clock: Clock) => c<{ notes: CalendarNote[] }>("calendar", { from, to, clock }),
  templatesList: () => c<string[]>("templates_list"),
  formatPreview: (format: string, clock: Clock) => c<string>("format_preview", { format, clock }),
  templatePrompts: (path: string) => c<TemplatePrompt[]>("template_prompts", { path }),
  templateInsert: (template: string, path: string, text: string, at: number, answers: Record<string, string>, clock: Clock) =>
    c<[string, number]>("template_insert", { template, path, text, at, answers, clock }),
  createFromTemplate: (template: string | null, path: string, answers: Record<string, string>, clock: Clock) => c<Created>("create_from_template", { template, path, answers, clock }),
  toggleTask: (path: string, line: number, text: string, doneDate: string | null) => c<string>("toggle_task", { path, line, text, doneDate }),
  switcher: (query: string, limit = 50) => c<SwitchItem[]>("switcher", { query, limit, exact: exactMatch() }),
  backlinks: (path: string) => c<BacklinkHit[]>("backlinks", { path }),
  outgoing: (path: string) => c<OutLink[]>("outgoing", { path }),
  unlinked: (path: string) => c<MentionHit[]>("unlinked", { path }),
  unresolvedLinks: () => c<UnresolvedLink[]>("unresolved_links"),
  unusedAttachments: () => c<FileInfo[]>("unused_attachments"),
  tags: () => c<TagCount[]>("tags"),
  /** Every alias in the vault, as [alias, note path]. */
  aliases: () => c<[string, string][]>("aliases"),
  properties: () => c<PropertyInfo[]>("properties"),
  meta: (text: string) => c<NoteMeta>("meta", { text }),
  outline: (text: string) => c<HeadingItem[]>("outline", { text }),
  /** `remote: false` keeps media from web servers out, whatever the settings say. */
  render: (path: string, text: string, remote = true) => c<string>("render", { path, text, remote }),
  resolve: (target: string, from: string, markdown = false) => c<string | null>("resolve", { target, from, markdown }),
  fileUrl: (path: string) => c<string>("file_url", { path }),
  versions: (path: string) => c<Version[]>("versions", { path }),
  versionText: (path: string, hash: string) => c<string>("version_text", { path, hash }),
  restore: (path: string, hash: string) => c<null>("restore", { path, hash }),
  diff: (old: string, newText: string) => c<DiffHunk[]>("diff", { old, new: newText }),
  about: () => c<[string, string]>("about"),
  gitState: () => c<GitState>("git_state"),
  gitInit: () => c<null>("git_init"),
  gitCommit: (message: string) => c<string | null>("git_commit", { message }),
  gitSync: () => c<SyncOutcome>("git_sync"),
  gitLog: (path: string | null, limit = 100) => c<Commit[]>("git_log", { path, limit }),
  gitShow: (rev: string, path: string) => c<string>("git_show", { rev, path }),
  syncStatus: () => c<SyncIntro>("sync_status"),
  syncCreate: (passphrase: string, deviceName: string, server: string | null, invite: string | null, lan: boolean) =>
    c<SyncStatus>("sync_create", { passphrase, deviceName, server, invite, lan }),
  syncJoin: (code: string, passphrase: string, deviceName: string, lan: boolean) => c<SyncStatus>("sync_join", { code, passphrase, deviceName, lan }),
  syncSetConfig: (config: SyncConfig) => c<SyncStatus>("sync_set_config", { config }),
  syncNow: (allowMassDelete = false) => c<null>("sync_now", { allowMassDelete }),
  syncLeave: () => c<SyncStatus>("sync_leave"),
  pluginsList: () => c<PluginInfo[]>("plugins_list"),
  pluginInstall: (path: string) => c<PluginManifest>("plugin_install", { path }),
  pluginEnable: (id: string, permissions: string[]) => c<null>("plugin_enable", { id, permissions }),
  pluginDisable: (id: string) => c<null>("plugin_disable", { id }),
  pluginUninstall: (id: string) => c<null>("plugin_uninstall", { id }),
  pluginScript: (id: string) => c<string>("plugin_script", { id }),
  pluginDataGet: (id: string) => c<unknown>("plugin_data_get", { id }),
  pluginDataSet: (id: string, value: unknown) => c<null>("plugin_data_set", { id, value }),
  pluginFetch: (id: string, request: PluginFetchRequest) => c<PluginFetchResponse>("plugin_fetch", { id, request }),
};

export type Api = typeof api;

/** Text of a property value as shown in the properties panel. */
export function propText(v: PropValue): string {
  switch (v.t) {
    case "Null":
      return "";
    case "Bool":
      return v.v ? "true" : "false";
    case "Number":
      return String(v.v);
    case "Text":
      return v.v;
    case "List":
      return v.v.map(propText).join(", ");
    case "Map":
      return v.v.map(([k, x]) => `${k}: ${propText(x)}`).join("; ");
  }
}
