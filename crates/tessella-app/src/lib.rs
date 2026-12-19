//! Tessella desktop application (Tauri 2). The commands below are thin
//! wrappers over [`service::Workspace`]; the web interface lives in `ui/`.

pub mod notify;
pub mod pdf;
pub mod plugins;
pub mod publish_cli;
pub mod service;
pub mod settings;
pub mod snippets;
pub mod sync;
pub mod sync_cli;
pub mod titlebar;
pub mod uri;
mod site_assets {
    include!(concat!(env!("OUT_DIR"), "/site_assets.rs"));
}

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::Serialize;
use service::{Attached, Calendar, Clock, Created, PeriodicNote};
use service::{
    Listing, NoteData, NoteMeta, OpenInfo, OutLink, PlanView, PropertyInfo, SaveOutcome, Sort,
    SwitchItem, Workspace,
};
use settings::{Settings, VaultSettings};
use std::collections::HashMap;
use tauri::{AppHandle, Emitter, Manager, State};
use tessella_core::git::{self, Commit, RepoInfo, SyncOutcome};
use tessella_core::history::{DiffHunk, Version};
use tessella_core::index::{BacklinkHit, MentionHit, TagCount};
use tessella_core::periodic::Period;
use tessella_core::props::PropValue;
use tessella_core::query::SearchResult;
use tessella_core::template::Prompt;
use tessella_core::tql::TqlResult;
use tessella_core::watch::{FsChange, VaultWatcher};

/// URL prefix of Tauri's asset protocol on Linux (see `convertFileSrc`).
pub const ASSET_BASE: &str = "asset://localhost/";

#[derive(Default)]
pub struct AppState {
    ws: Arc<Mutex<Option<Workspace>>>,
    /// Bumped on every vault change so an old watcher thread stops.
    generation: Arc<AtomicU64>,
    settings: Mutex<Settings>,
    /// File given on the command line or by a second launch, not yet opened.
    pending_open: Mutex<Option<PathBuf>>,
    /// A `tessella://` link given on the command line, not yet handled.
    pending_uri: Mutex<Option<String>>,
    sync: Arc<sync::Shared>,
    /// Bumped by each save; see `settle_soon`.
    settle_gen: Arc<AtomicU64>,
    /// The vault the page is about to ask for, opened while WebKit starts.
    prefetch: Mutex<Option<Prefetch>>,
}

/// A vault opened ahead of the page's request: its root and the thread that
/// opens it.
type Prefetch = (
    PathBuf,
    std::thread::JoinHandle<Result<(Workspace, OpenInfo), String>>,
);

type Res<T> = Result<T, String>;

// Commands that only read or write the vault are declared
// `#[tauri::command(async)]`: they run on Tauri's worker threads. A plain
// command runs on the GTK main thread, which also takes the keyboard and
// draws the window, so saving a long note (about 100 ms for 700 KB) or
// computing its backlinks held up the keys typed meanwhile. They share the
// vault through `AppState::ws`, a mutex, so they still run one at a time.

fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}

fn with_ws<T>(
    state: &AppState,
    f: impl FnOnce(&mut Workspace) -> Result<T, tessella_core::Error>,
) -> Res<T> {
    let mut guard = state.ws.lock().map_err(err)?;
    let ws = guard
        .as_mut()
        .ok_or_else(|| "no vault is open".to_string())?;
    ws.settle();
    f(ws).map_err(err)
}

/// After a save while typing: once no save has come for 1.5 s, index the
/// note and keep its version (`Workspace::settle`), away from the keys.
fn settle_soon(state: &AppState) {
    let gen = state.settle_gen.fetch_add(1, Ordering::SeqCst) + 1;
    let (ws, settle_gen) = (state.ws.clone(), state.settle_gen.clone());
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(1500));
        if settle_gen.load(Ordering::SeqCst) != gen {
            return;
        }
        if let Ok(mut g) = ws.lock() {
            if let Some(w) = g.as_mut() {
                w.settle();
            }
        }
    });
}

/// The vault a file belongs to: the nearest folder above it that holds a
/// `.tessella` or `.obsidian` folder or that is a vault opened before
/// (`known`, the recent vaults), else the file's own folder. Without the
/// known vaults, a note opened from the file manager deep inside a vault
/// with no marker would open its folder alone.
pub fn locate_vault(file: &Path, known: &[String]) -> (PathBuf, Option<String>) {
    // A folder given on purpose is the vault itself.
    if file.is_dir() {
        return (file.to_path_buf(), None);
    }
    let start = file.parent().map(Path::to_path_buf).unwrap_or_default();
    let mut dir = Some(start.as_path());
    while let Some(d) = dir {
        if d.join(".tessella").is_dir()
            || d.join(".obsidian").is_dir()
            || known.iter().any(|k| Path::new(k) == d)
        {
            break;
        }
        dir = d.parent();
    }
    let root = dir.map(Path::to_path_buf).unwrap_or(start);
    let rel = file
        .strip_prefix(&root)
        .ok()
        .map(|r| r.to_string_lossy().replace('\\', "/"));
    (root, rel)
}

#[derive(Serialize, Clone)]
struct ChangedEvent {
    paths: Vec<String>,
}

fn start_watcher(app: AppHandle, state: &AppState) {
    let gen = state.generation.fetch_add(1, Ordering::SeqCst) + 1;
    let generation = state.generation.clone();
    let ws = state.ws.clone();
    let sync = state.sync.clone();
    let watcher = {
        let guard = match ws.lock() {
            Ok(g) => g,
            Err(_) => return,
        };
        let Some(w) = guard.as_ref() else { return };
        match VaultWatcher::start(&w.index.vault) {
            Ok(mut watcher) => {
                watcher.own = w.own.clone();
                watcher
            }
            Err(e) => {
                let _ = app.emit("vault:watch-error", e.to_string());
                return;
            }
        }
    };
    std::thread::spawn(move || loop {
        let changes = watcher.poll(Duration::from_millis(400), Duration::from_millis(120));
        if generation.load(Ordering::SeqCst) != gen {
            return;
        }
        if changes.is_empty() {
            continue;
        }
        let paths = match ws.lock() {
            Ok(mut g) => match g.as_mut() {
                Some(w) => w.apply_fs_changes(&changes).unwrap_or_default(),
                None => return,
            },
            Err(_) => return,
        };
        if !paths.is_empty() {
            sync.note_change();
            let _ = app.emit("vault:changed", ChangedEvent { paths });
        }
    });
}

/// Start the sync thread of the open vault, if sync is set up for it.
fn start_sync(app: AppHandle, state: &AppState) {
    let gen = state.generation.load(Ordering::SeqCst);
    let Ok(root) = vault_root(state) else { return };
    let service = sync::device_dir(&root)
        .map(|d| sync::SyncService::open(&d))
        .transpose();
    let service = match service {
        Ok(s) => s.flatten(),
        Err(e) => {
            let _ = app.emit("sync:error", e.to_string());
            None
        }
    };
    let configured = service.is_some();
    if let Ok(mut g) = state.sync.service.lock() {
        if let Some(old) = g.as_mut() {
            old.stop_lan();
        }
        *g = service;
    }
    let status = state.sync.refresh_status(false);
    let _ = app.emit("sync:status", &status);
    if !configured {
        return;
    }
    let (shared, ws, generation) = (
        state.sync.clone(),
        state.ws.clone(),
        state.generation.clone(),
    );
    std::thread::spawn(move || {
        sync::run_loop(shared, ws, root, gen, generation, |status, paths| {
            let _ = app.emit("sync:status", &status);
            if !paths.is_empty() {
                let _ = app.emit("vault:changed", ChangedEvent { paths });
            }
        })
    });
}

/// Starts opening the vault the page will ask for (the file given on the
/// command line, or else the last vault), so that reading its index overlaps
/// WebKit's start. Runs in `setup`, once this process is known to be the only
/// instance. Nothing is started for a `tessella://` link, which may name
/// another vault.
fn prefetch_vault(state: &AppState) {
    if state
        .pending_uri
        .lock()
        .map(|u| u.is_some())
        .unwrap_or(true)
    {
        return;
    }
    let Ok(known) = recent_paths(state) else {
        return;
    };
    let root = match state.pending_open.lock().ok().and_then(|p| p.clone()) {
        Some(p) => locate_vault(&p, &known).0,
        None => match known.first() {
            Some(r) => PathBuf::from(r),
            None => return,
        },
    };
    if !root.is_dir() {
        return;
    }
    let r = root.clone();
    let job = std::thread::spawn(move || Workspace::open(&r, None, None, ASSET_BASE).map_err(err));
    if let Ok(mut g) = state.prefetch.lock() {
        *g = Some((root, job));
    }
}

#[tauri::command]
fn vault_open(app: AppHandle, state: State<AppState>, path: String) -> Res<OpenInfo> {
    let root = PathBuf::from(&path);
    if !root.is_dir() {
        return Err(format!("not a folder: {path}"));
    }
    // Save the previous vault's index before switching.
    if let Ok(g) = state.ws.lock() {
        if let Some(w) = g.as_ref() {
            let _ = w.save_cache();
        }
    }
    let ahead = match state.prefetch.lock().map_err(err)?.take() {
        Some((r, job)) if r == root => job.join().ok().and_then(Result::ok),
        _ => None,
    };
    let (ws, info) = match ahead {
        Some((mut ws, info)) => {
            // Opened while WebKit was starting: catch up with what changed on
            // the disk since then, as no watcher was running yet.
            ws.apply_fs_changes(&[FsChange::Rescan]).map_err(err)?;
            (ws, info)
        }
        None => Workspace::open(&root, None, None, ASSET_BASE).map_err(err)?,
    };
    if bench_on() {
        print_mark("vault-index", now_ms());
    }
    let _ = app.asset_protocol_scope().allow_directory(ws.root(), true);
    *state.ws.lock().map_err(err)? = Some(ws);
    {
        let mut s = state.settings.lock().map_err(err)?;
        s.remember_vault(&info.root, tessella_core::history::now_ms());
        if let Some(f) = Settings::default_file() {
            let _ = s.save(&f);
        }
    }
    if bench_on() {
        print_mark("vault-scope", now_ms());
    }
    start_watcher(app.clone(), &state);
    if bench_on() {
        print_mark("vault-watch", now_ms());
    }
    start_sync(app.clone(), &state);
    save_cache_soon(app, info.root.clone());
    give_back_memory();
    Ok(info)
}

/// Building an index reads and parses every note on several threads; the
/// memory they freed stays with the allocator unless it is handed back to the
/// system. At 100 000 notes that is about 160 MiB kept for nothing.
fn give_back_memory() {
    #[cfg(all(target_os = "linux", target_env = "gnu"))]
    {
        extern "C" {
            fn malloc_trim(pad: usize) -> i32;
        }
        // SAFETY: glibc's malloc_trim only releases free memory at the top of
        // each heap and in free pages; it touches no live allocation.
        unsafe {
            malloc_trim(0);
        }
    }
}

/// A few seconds after a vault opens, once the first note is on screen,
/// write its index to disk if the copy there was missing or behind.
fn save_cache_soon(app: AppHandle, root: String) {
    use tauri::Manager;
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_secs(3));
        let state = app.state::<AppState>();
        let Ok(mut g) = state.ws.lock() else { return };
        if let Some(w) = g.as_mut() {
            // The vault may have changed in the meantime.
            if w.root().to_string_lossy() == root {
                let _ = w.save_cache_if_stale();
            }
            drop(g);
            give_back_memory();
        }
    });
}

#[tauri::command(async)]
fn vault_close(state: State<'_, AppState>) -> Res<()> {
    state.generation.fetch_add(1, Ordering::SeqCst);
    state.sync.wake();
    if let Some(mut w) = state.ws.lock().map_err(err)?.take() {
        w.settle();
        w.save_cache().map_err(err)?;
    }
    Ok(())
}

#[tauri::command(async)]
fn vault_save_cache(state: State<'_, AppState>) -> Res<()> {
    with_ws(&state, |w| w.save_cache())
}

/// A file passed on the command line (or by a second launch) waiting to be opened:
/// returns (vault root, file inside it).
#[tauri::command(async)]
fn take_pending_open(state: State<'_, AppState>) -> Res<Option<(String, Option<String>)>> {
    let p = state.pending_open.lock().map_err(err)?.take();
    let known = recent_paths(&state)?;
    Ok(p.map(|p| {
        let (root, rel) = locate_vault(&p, &known);
        (root.to_string_lossy().to_string(), rel)
    }))
}

/// For the benchmarks: with `TESSELLA_BENCH=1`, prints
/// `tessella-bench <label> <unix ms>` on standard output (nothing otherwise).
/// Only a fixed set of labels is accepted.
#[tauri::command]
fn bench_mark(label: String, at: Option<f64>) {
    if !bench_on() || !bench_label(&label) {
        return;
    }
    // A time from the page (ms since the epoch), or now.
    let ms = at
        .filter(|t| t.is_finite() && *t > 0.0)
        .map(|t| t as u64)
        .unwrap_or_else(now_ms);
    print_mark(&label, ms);
}

/// A start-up phase's name: a few lowercase letters and dashes.
fn bench_label(label: &str) -> bool {
    !label.is_empty()
        && label.len() <= 24
        && label.bytes().all(|b| b.is_ascii_lowercase() || b == b'-')
}

/// One line on standard output for the benchmark scripts (TESSELLA_BENCH=1).
fn print_mark(label: &str, ms: u64) {
    use std::io::Write;
    let mut out = std::io::stdout().lock();
    let _ = writeln!(out, "tessella-bench {label} {ms}");
    let _ = out.flush();
}

fn bench_on() -> bool {
    std::env::var_os("TESSELLA_BENCH").as_deref() == Some(std::ffi::OsStr::new("1"))
}

/// For scripts/bench/user-machine.sh: with `TESSELLA_BENCH=1` and
/// `TESSELLA_BENCH_RUN=user`, the page runs its own measurements (typing in
/// the open note, the graph) and hands them to `bench_report`. Nothing
/// otherwise.
#[tauri::command]
fn bench_run() -> Option<String> {
    if !bench_on() {
        return None;
    }
    match std::env::var("TESSELLA_BENCH_RUN").as_deref() {
        Ok("user") => Some("user".into()),
        _ => None,
    }
}

/// Prints the page's measurements as one line `tessella-bench-report <json>`
/// on standard output (with `TESSELLA_BENCH=1` only). The text must be a JSON
/// object; anything else is dropped.
#[tauri::command]
fn bench_report(json: String) {
    if !bench_on() || json.len() > 1_000_000 {
        return;
    }
    let Ok(v) = serde_json::from_str::<serde_json::Value>(&json) else {
        return;
    };
    if !v.is_object() {
        return;
    }
    use std::io::Write;
    let mut out = std::io::stdout().lock();
    let _ = writeln!(out, "tessella-bench-report {v}");
    let _ = out.flush();
}

/// Gives the window frame the light or dark variant of the app's theme.
#[tauri::command]
fn window_theme(window: tauri::WebviewWindow, mode: String) {
    titlebar::apply(&window, mode == "dark");
}

/// The `tessella://` link this launch was started with, read against the recent vaults.
#[tauri::command(async)]
fn take_pending_uri(state: State<'_, AppState>) -> Res<Option<uri::Outcome>> {
    let link = state.pending_uri.lock().map_err(err)?.take();
    let recent = recent_paths(&state)?;
    Ok(link.map(|l| uri::outcome(&l, &recent)))
}

fn recent_paths(state: &AppState) -> Res<Vec<String>> {
    Ok(state
        .settings
        .lock()
        .map_err(err)?
        .recent_vaults
        .iter()
        .map(|r| r.path.clone())
        .collect())
}

/// A second launch hands its arguments to this one: a link, a file, or nothing
/// (then the main window comes to the front).
fn second_launch(app: &tauri::AppHandle, args: Vec<String>, cwd: String) {
    use tauri::{Emitter, Manager};
    let state = app.state::<AppState>();
    if let Some(link) = uri::find_link(&args) {
        let recent = recent_paths(&state).unwrap_or_default();
        let _ = app.emit_to("main", "tessella:uri", uri::outcome(link, &recent));
    } else if let Some(p) = file_arg(&args, Path::new(&cwd)) {
        let known = recent_paths(&state).unwrap_or_default();
        let (root, rel) = locate_vault(&p, &known);
        let _ = app.emit_to(
            "main",
            "tessella:open-file",
            (root.to_string_lossy().to_string(), rel),
        );
    }
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.unminimize();
        let _ = w.set_focus();
    }
}

#[tauri::command(async)]
fn settings_get(state: State<'_, AppState>) -> Res<Settings> {
    Ok(state.settings.lock().map_err(err)?.clone())
}

#[tauri::command(async)]
fn settings_set(state: State<'_, AppState>, settings: Settings) -> Res<Settings> {
    let mut s = state.settings.lock().map_err(err)?;
    let mut new = settings.sanitized();
    new.recent_vaults = s.recent_vaults.clone();
    if let Some(f) = Settings::default_file() {
        new.save(&f).map_err(err)?;
    }
    *s = new.clone();
    Ok(new)
}

/// The open vault's folder, taken without holding the lock during Git work.
fn vault_root(state: &AppState) -> Res<PathBuf> {
    with_ws(state, |w| Ok(w.root().to_path_buf()))
}

/// Runs slow Git work off the main thread.
async fn blocking<T: Send + 'static>(f: impl FnOnce() -> Res<T> + Send + 'static) -> Res<T> {
    tauri::async_runtime::spawn_blocking(f).await.map_err(err)?
}

fn repo_of(root: &Path) -> Res<git::Repo> {
    git::Repo::open(root).ok_or_else(|| "this vault is not in a Git repository".to_string())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct GitState {
    /// A `git` program was found.
    available: bool,
    /// None when the vault is not inside a repository.
    repo: Option<RepoInfo>,
}

#[tauri::command]
async fn git_state(state: State<'_, AppState>) -> Res<GitState> {
    let root = vault_root(&state)?;
    blocking(move || {
        if !git::available() {
            return Ok(GitState {
                available: false,
                repo: None,
            });
        }
        let repo = match git::Repo::open(&root) {
            Some(r) => Some(r.info().map_err(err)?),
            None => None,
        };
        Ok(GitState {
            available: true,
            repo,
        })
    })
    .await
}

#[tauri::command]
async fn git_init(state: State<'_, AppState>) -> Res<()> {
    let root = vault_root(&state)?;
    blocking(move || git::Repo::init(&root).map(|_| ()).map_err(err)).await
}

#[tauri::command]
async fn git_commit(state: State<'_, AppState>, message: String) -> Res<Option<String>> {
    let root = vault_root(&state)?;
    let message = if message.trim().is_empty() {
        format!("Tessella: {}", stamp())
    } else {
        message
    };
    blocking(move || repo_of(&root)?.commit_all(&message).map_err(err)).await
}

#[tauri::command]
async fn git_sync(state: State<'_, AppState>) -> Res<SyncOutcome> {
    let root = vault_root(&state)?;
    blocking(move || {
        let repo = repo_of(&root)?;
        repo.commit_all(&format!("Tessella: {}", stamp()))
            .map_err(err)?;
        repo.sync(&stamp()).map_err(err)
    })
    .await
}

#[tauri::command]
async fn git_log(
    state: State<'_, AppState>,
    path: Option<String>,
    limit: Option<usize>,
) -> Res<Vec<Commit>> {
    let root = vault_root(&state)?;
    blocking(move || {
        repo_of(&root)?
            .log(path.as_deref(), limit.unwrap_or(100).min(1000))
            .map_err(err)
    })
    .await
}

#[tauri::command]
async fn git_show(state: State<'_, AppState>, rev: String, path: String) -> Res<String> {
    let root = vault_root(&state)?;
    blocking(move || {
        let repo = repo_of(&root)?;
        let then = repo.path_at(&rev, &path).map_err(err)?;
        let bytes = repo.show(&rev, &then).map_err(err)?;
        Ok(String::from_utf8_lossy(&bytes).into_owned())
    })
    .await
}

/// UTC date and time for commit messages and conflict copies.
fn stamp() -> String {
    service::conflict_stamp(tessella_core::history::now_ms())
}

#[tauri::command(async)]
fn list(state: State<'_, AppState>) -> Res<Listing> {
    with_ws(&state, |w| w.list())
}

#[tauri::command(async)]
fn read(state: State<'_, AppState>, path: String) -> Res<NoteData> {
    with_ws(&state, |w| w.read(&path))
}

#[tauri::command(async)]
fn save(
    state: State<'_, AppState>,
    path: String,
    text: String,
    base: Option<String>,
) -> Res<Saved> {
    // The error starts with why it failed, `[no-space]`, `[read-only]`,
    // `[denied]` or `[other]`, so the editor can say it plainly.
    let mut guard = state.ws.lock().map_err(err)?;
    let ws = guard
        .as_mut()
        .ok_or_else(|| "[other] no vault is open".to_string())?;
    let out = ws
        .save(&path, &text, base.as_deref())
        .map_err(|e| format!("[{}] {e}", e.write_code()))?;
    drop(guard);
    settle_soon(&state);
    let hash = match &out {
        SaveOutcome::Merged { text } => blake3::hash(text.as_bytes()),
        _ => blake3::hash(text.as_bytes()),
    }
    .to_hex()
    .to_string();
    Ok(Saved { outcome: out, hash })
}

/// What `save` did, and the BLAKE3 of the text now in the note.
#[derive(Serialize)]
struct Saved {
    #[serde(flatten)]
    outcome: SaveOutcome,
    hash: String,
}

#[tauri::command(async)]
fn save_changes(
    state: State<'_, AppState>,
    path: String,
    base_hash: String,
    changes: Vec<service::Change>,
) -> Res<Option<String>> {
    let mut guard = state.ws.lock().map_err(err)?;
    let ws = guard
        .as_mut()
        .ok_or_else(|| "[other] no vault is open".to_string())?;
    let out = ws
        .save_changes(&path, &base_hash, &changes)
        .map_err(|e| format!("[{}] {e}", e.write_code()))?;
    drop(guard);
    settle_soon(&state);
    Ok(out)
}

#[tauri::command(async)]
fn keep_unsaved(
    state: State<'_, AppState>,
    path: String,
    text: String,
    base: Option<String>,
) -> Res<String> {
    with_ws(&state, |w| w.keep_unsaved(&path, &text, base.as_deref()))
}

#[tauri::command(async)]
fn forget_unsaved(state: State<'_, AppState>, path: String) -> Res<()> {
    with_ws(&state, |w| {
        w.recovery.clear(&path);
        Ok(())
    })
}

#[tauri::command(async)]
fn restore_unsaved(state: State<'_, AppState>) -> Res<Vec<service::Restored>> {
    with_ws(&state, |w| Ok(w.restore_unsaved()))
}

#[tauri::command(async)]
fn unique_path(state: State<'_, AppState>, dir: String, stem: String, ext: String) -> Res<String> {
    with_ws(&state, |w| Ok(w.unique_path(&dir, &stem, &ext)))
}

#[tauri::command(async)]
fn create_note(state: State<'_, AppState>, path: String, text: String) -> Res<()> {
    with_ws(&state, |w| w.create_note(&path, &text))
}

#[tauri::command(async)]
fn create_folder(state: State<'_, AppState>, path: String) -> Res<()> {
    with_ws(&state, |w| w.create_folder(&path))
}

#[tauri::command(async)]
fn delete(state: State<'_, AppState>, path: String) -> Res<()> {
    with_ws(&state, |w| w.delete(&path))
}

#[tauri::command(async)]
fn plan_rename(state: State<'_, AppState>, from: String, to: String) -> Res<PlanView> {
    with_ws(&state, |w| w.plan_rename(&from, &to))
}

#[tauri::command(async)]
fn plan_rename_heading(
    state: State<'_, AppState>,
    path: String,
    line: usize,
    text: String,
) -> Res<PlanView> {
    with_ws(&state, |w| w.plan_rename_heading(&path, line, &text))
}

#[tauri::command(async)]
fn plan_rename_block(
    state: State<'_, AppState>,
    path: String,
    old: String,
    new: String,
) -> Res<PlanView> {
    with_ws(&state, |w| w.plan_rename_block(&path, &old, &new))
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
fn plan_replace(
    state: State<AppState>,
    find: String,
    replacement: String,
    regex: bool,
    case_sensitive: bool,
    folder: String,
) -> Res<PlanView> {
    let q = tessella_core::refactor::ReplaceQuery {
        find,
        replacement,
        regex,
        case_sensitive,
        folder,
    };
    with_ws(&state, |w| w.plan_replace(&q))
}

#[tauri::command(async)]
fn undo_replace(state: State<'_, AppState>) -> Res<service::UndoReport> {
    with_ws(&state, |w| w.undo_replace())
}

#[tauri::command(async)]
fn plan_merge(state: State<'_, AppState>, from: String, into: String) -> Res<PlanView> {
    with_ws(&state, |w| w.plan_merge(&from, &into))
}

#[tauri::command(async)]
fn plan_rename_property(state: State<'_, AppState>, old: String, new: String) -> Res<PlanView> {
    with_ws(&state, |w| w.plan_rename_property(&old, &new))
}

#[tauri::command(async)]
fn apply_plan(state: State<'_, AppState>, id: u64) -> Res<Vec<String>> {
    with_ws(&state, |w| w.apply_plan(id))
}

#[tauri::command(async)]
fn set_property(
    state: State<'_, AppState>,
    path: String,
    key: String,
    value: Option<PropValue>,
) -> Res<()> {
    with_ws(&state, |w| w.set_property(&path, &key, value))
}

#[tauri::command(async)]
fn rename_property_key(
    state: State<'_, AppState>,
    path: String,
    old: String,
    new: String,
) -> Res<()> {
    with_ws(&state, |w| w.rename_property_key(&path, &old, &new))
}

#[tauri::command(async)]
fn search(
    state: State<'_, AppState>,
    query: String,
    sort: Option<Sort>,
    limit: Option<usize>,
) -> Res<SearchResult> {
    with_ws(&state, |w| {
        w.search(&query, sort.unwrap_or_default(), limit.unwrap_or(200))
    })
}

/// A search query in words (F80); needs no vault.
#[tauri::command]
fn explain_query(query: String, fr: bool) -> Res<String> {
    tessella_core::query::parse(&query)
        .map(|q| tessella_core::query::explain(&q, fr))
        .map_err(err)
}

/// Shows a desktop notification (F113). Sent from a worker thread so a
/// slow or missing notification service never holds up the window.
#[tauri::command]
fn notify(summary: String, body: String) {
    std::thread::spawn(move || {
        if let Err(e) = notify::send(&summary, &body) {
            eprintln!("tessella: notification not shown: {e}");
        }
    });
}

#[tauri::command(async)]
fn tql(
    state: State<'_, AppState>,
    query: String,
    origin: String,
    utc_offset_min: i32,
) -> Res<TqlResult> {
    with_ws(&state, |w| w.tql(&query, &origin, utc_offset_min))
}

/// The graph of the vault (or of one note) for the graph view. Built off the
/// main thread: a 100 000-note vault takes tens of milliseconds.
#[tauri::command]
async fn graph(
    state: State<'_, AppState>,
    options: tessella_core::graph::GraphOptions,
) -> Res<tessella_core::graph::GraphData> {
    let ws = state.ws.clone();
    blocking(move || {
        let guard = ws.lock().map_err(err)?;
        let w = guard
            .as_ref()
            .ok_or_else(|| "no vault is open".to_string())?;
        w.graph(&options).map_err(err)
    })
    .await
}

/// The notes an export would publish, shown before it runs.
#[tauri::command]
async fn publish_plan(
    state: State<'_, AppState>,
    options: tessella_core::publish::PublishOptions,
) -> Res<tessella_core::publish::Plan> {
    let ws = state.ws.clone();
    blocking(move || {
        let guard = ws.lock().map_err(err)?;
        let w = guard
            .as_ref()
            .ok_or_else(|| "no vault is open".to_string())?;
        tessella_core::publish::plan(&w.index, &options).map_err(err)
    })
    .await
}

/// Exports the chosen notes as a static site into `out_dir`.
#[tauri::command]
async fn publish_site(
    state: State<'_, AppState>,
    options: tessella_core::publish::PublishOptions,
    out_dir: String,
    utc_offset_min: i32,
) -> Res<tessella_core::publish::Report> {
    if site_assets::SITE_ASSETS.is_empty() {
        return Err("this build of Tessella has no site scripts".into());
    }
    let ws = state.ws.clone();
    blocking(move || {
        let guard = ws.lock().map_err(err)?;
        let w = guard
            .as_ref()
            .ok_or_else(|| "no vault is open".to_string())?;
        tessella_core::publish::export(
            &w.index,
            &options,
            &publish_cli::assets(site_assets::SITE_ASSETS),
            Path::new(&out_dir),
            tessella_core::history::now_ms() as i64,
            utc_offset_min.clamp(-16 * 60, 16 * 60),
        )
        .map_err(err)
    })
    .await
}

/// Opens the home page of a site that Tessella exported, in the default
/// browser. Only a folder holding the export marker is opened, so the page
/// cannot be used to launch arbitrary files.
#[tauri::command]
async fn publish_open(app: tauri::AppHandle, out_dir: String) -> Res<()> {
    let index = site_index(Path::new(&out_dir))?;
    use tauri_plugin_opener::OpenerExt;
    app.opener()
        .open_path(index.to_string_lossy(), None::<&str>)
        .map_err(err)
}

/// The `index.html` of an exported site, refused when `dir` is not one.
fn site_index(dir: &Path) -> Result<std::path::PathBuf, String> {
    let marker = dir.join(tessella_core::publish::MARKER);
    let index = dir.join("index.html");
    if !dir.is_absolute() || !marker.is_file() || !index.is_file() {
        return Err("this folder does not hold a site exported by Tessella".into());
    }
    Ok(index)
}

/// Decodes `%XX` escapes (as written by `encodeURIComponent`).
fn percent_decode(s: &str) -> Result<String, String> {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' {
            let hex = s
                .get(i + 1..i + 3)
                .and_then(|h| u8::from_str_radix(h, 16).ok())
                .ok_or_else(|| "bad escape in a header".to_string())?;
            out.push(hex);
            i += 3;
        } else {
            out.push(b[i]);
            i += 1;
        }
    }
    String::from_utf8(out).map_err(|_| "a header is not UTF-8".to_string())
}

/// Saves a file pasted or dropped into a note. The bytes come as the raw
/// request body; the note and the file name as percent-encoded headers.
#[tauri::command(async)]
fn attach(state: State<'_, AppState>, request: tauri::ipc::Request<'_>) -> Res<Attached> {
    let tauri::ipc::InvokeBody::Raw(data) = request.body() else {
        return Err("the file's bytes are missing".into());
    };
    let header = |k: &str| -> Res<String> {
        let v = request
            .headers()
            .get(k)
            .and_then(|v| v.to_str().ok())
            .ok_or_else(|| format!("the header {k} is missing"))?;
        percent_decode(v)
    };
    let note = header("x-tessella-note")?;
    let name = header("x-tessella-name")?;
    with_ws(&state, |w| w.attach(&note, &name, data))
}

/// The views of a `.tql` or `.base` file, from its text (unsaved edits included).
#[tauri::command]
fn views_of(path: String, text: String) -> Vec<tessella_core::views::View> {
    let name = path.rsplit('/').next().unwrap_or(&path);
    let stem = name.rsplit_once('.').map_or(name, |(s, _)| s);
    if path.to_lowercase().ends_with(".base") {
        tessella_core::bases::read_base(&text, stem)
    } else {
        tessella_core::views::parse_views(&text, stem)
    }
}

#[derive(Serialize)]
struct SnippetList {
    dir: String,
    items: Vec<snippets::SnippetInfo>,
}

fn snippets_dir() -> Res<std::path::PathBuf> {
    snippets::default_dir().ok_or_else(|| "no configuration folder (HOME is not set)".to_string())
}

#[tauri::command(async)]
fn snippets_list() -> Res<SnippetList> {
    let dir = snippets_dir()?;
    Ok(SnippetList {
        dir: dir.to_string_lossy().into_owned(),
        items: snippets::list(&dir),
    })
}

#[tauri::command(async)]
fn snippets_read(name: String) -> Res<snippets::SnippetCss> {
    snippets::read(&snippets_dir()?, &name)
}

/// Creates the snippets folder if needed and shows it in the file manager.
#[tauri::command]
async fn snippets_open_folder(app: tauri::AppHandle) -> Res<()> {
    let dir = snippets_dir()?;
    std::fs::create_dir_all(&dir).map_err(err)?;
    use tauri_plugin_opener::OpenerExt;
    app.opener()
        .open_path(dir.to_string_lossy(), None::<&str>)
        .map_err(err)
}

/// Looks at the snippets folder every second and tells the window when a
/// snippet was added, removed or edited, so the change shows without a reload.
fn watch_snippets(app: AppHandle) {
    let Some(dir) = snippets::default_dir() else {
        return;
    };
    std::thread::spawn(move || {
        let mut last = snippets::fingerprint(&dir);
        loop {
            std::thread::sleep(Duration::from_secs(1));
            let now = snippets::fingerprint(&dir);
            if now != last {
                last = now;
                let _ = app.emit("snippets:changed", ());
            }
        }
    });
}

/// The vault that is open, for a window that joins it.
#[tauri::command(async)]
fn vault_info(state: State<'_, AppState>) -> Res<Option<OpenInfo>> {
    let g = state.ws.lock().map_err(err)?;
    Ok(g.as_ref().map(|w| w.info()))
}

/// Opens another window on the open vault, showing `path` if given.
#[tauri::command]
async fn window_new(app: AppHandle, path: Option<String>) -> Res<String> {
    static NEXT: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(1);
    let n = NEXT.fetch_add(1, Ordering::SeqCst);
    let label = format!("w{n}");
    // The new window learns it joins the open vault before its page runs.
    let attach = serde_json::json!({ "open": path });
    let window =
        tauri::WebviewWindowBuilder::new(&app, &label, tauri::WebviewUrl::App("index.html".into()))
            .initialization_script(format!("window.__tessellaAttach = {attach};"))
            .title("Tessella")
            .inner_size(1000.0, 760.0)
            .min_inner_size(420.0, 320.0)
            .decorations(false)
            .build()
            .map_err(err)?;
    allow_recording(&window);
    Ok(label)
}

/// When the microphone may next be granted (ms since the epoch), set by
/// Prints the calling window's page (the note, laid out for print) to a PDF
/// file at `path`, with no print dialog.
#[tauri::command]
async fn export_pdf(window: tauri::WebviewWindow, path: String) -> Result<(), String> {
    pdf::export(window, path).await
}

/// `audio_arm` just before the recorder asks. Zero: no request is expected.
static RECORD_UNTIL: AtomicU64 = AtomicU64::new(0);

fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// Lets the next microphone request through, within 10 seconds. The webview
/// otherwise turns every camera, microphone or screen request down.
#[tauri::command]
fn audio_arm(on: bool) {
    RECORD_UNTIL.store(if on { now_ms() + 10_000 } else { 0 }, Ordering::SeqCst);
}

/// Whether a microphone request arriving now was asked for by the recorder.
/// Used once: the flag clears either way.
fn take_audio_grant(audio: bool, video: bool) -> bool {
    let until = RECORD_UNTIL.swap(0, Ordering::SeqCst);
    audio && !video && now_ms() < until
}

/// Turns on WebKit's media streams in a window and answers its permission
/// requests: audio-only, and only right after `audio_arm`.
#[cfg(target_os = "linux")]
fn allow_recording<R: tauri::Runtime>(w: &tauri::WebviewWindow<R>) {
    let _ = w.with_webview(|wv| {
        use webkit2gtk::glib::object::Cast;
        use webkit2gtk::{
            PermissionRequestExt, SettingsExt, UserMediaPermissionRequest,
            UserMediaPermissionRequestExt, WebViewExt,
        };
        let view = wv.inner();
        // Tessella shows local documents, not web pages: the smallest cache model
        // keeps the web process from holding decoded pages and resources it never
        // reuses. TESSELLA_WEB_CACHE=browser restores WebKit's default, to measure.
        if let Some(ctx) = WebViewExt::context(&view) {
            use webkit2gtk::{CacheModel, WebContextExt};
            let model = match std::env::var("TESSELLA_WEB_CACHE").as_deref() {
                Ok("browser") => CacheModel::WebBrowser,
                _ => CacheModel::DocumentViewer,
            };
            ctx.set_cache_model(model);
        }
        if let Some(settings) = WebViewExt::settings(&view) {
            settings.set_enable_media_stream(true);
            // For the end-to-end tests, which run without a sound card: WebKit's
            // built-in test microphone (a tone) stands in for a real one.
            if std::env::var_os("TESSELLA_MOCK_MEDIA").is_some() {
                settings.set_enable_mock_capture_devices(true);
            }
        }
        view.connect_permission_request(|_, request| {
            match request.downcast_ref::<UserMediaPermissionRequest>() {
                Some(media) => {
                    if take_audio_grant(media.is_for_audio_device(), media.is_for_video_device()) {
                        request.allow();
                    } else {
                        request.deny();
                    }
                    true
                }
                None => false,
            }
        });
    });
}

#[cfg(not(target_os = "linux"))]
fn allow_recording<R: tauri::Runtime>(_: &tauri::WebviewWindow<R>) {}

#[tauri::command(async)]
fn vault_settings_get(state: State<'_, AppState>) -> Res<VaultSettings> {
    with_ws(&state, |w| Ok(w.vault_settings.clone()))
}

#[tauri::command(async)]
fn vault_settings_set(state: State<'_, AppState>, settings: VaultSettings) -> Res<VaultSettings> {
    with_ws(&state, |w| w.set_vault_settings(settings))
}

#[tauri::command(async)]
fn periodic_info(
    state: State<'_, AppState>,
    period: Period,
    date: String,
    clock: Clock,
) -> Res<PeriodicNote> {
    with_ws(&state, |w| w.periodic_info(period, &date, &clock))
}

#[tauri::command(async)]
fn periodic_open(
    state: State<'_, AppState>,
    period: Period,
    date: String,
    answers: HashMap<String, String>,
    clock: Clock,
) -> Res<Created> {
    with_ws(&state, |w| w.periodic_open(period, &date, &answers, &clock))
}

#[tauri::command(async)]
fn periodic_adjacent(
    state: State<'_, AppState>,
    path: String,
    date: String,
    dir: i32,
    clock: Clock,
) -> Res<Option<String>> {
    with_ws(&state, |w| w.periodic_adjacent(&path, &date, dir, &clock))
}

#[tauri::command(async)]
fn periodic_classify(
    state: State<'_, AppState>,
    path: String,
    clock: Clock,
) -> Res<Option<(Period, String)>> {
    with_ws(&state, |w| Ok(w.periodic_classify(&path, &clock)))
}

#[tauri::command(async)]
fn calendar(state: State<'_, AppState>, from: String, to: String, clock: Clock) -> Res<Calendar> {
    with_ws(&state, |w| w.calendar(&from, &to, &clock))
}

#[tauri::command(async)]
fn format_preview(state: State<'_, AppState>, format: String, clock: Clock) -> Res<String> {
    with_ws(&state, |w| w.format_preview(&format, &clock))
}

#[tauri::command(async)]
fn templates_list(state: State<'_, AppState>) -> Res<Vec<String>> {
    with_ws(&state, |w| Ok(w.templates()))
}

#[tauri::command(async)]
fn template_prompts(state: State<'_, AppState>, path: String) -> Res<Vec<Prompt>> {
    with_ws(&state, |w| w.template_prompts(&path))
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
fn template_insert(
    state: State<AppState>,
    template: String,
    path: String,
    text: String,
    at: usize,
    answers: HashMap<String, String>,
    clock: Clock,
) -> Res<(String, usize)> {
    with_ws(&state, |w| {
        w.template_insert(&template, &path, &text, at, &answers, &clock)
    })
}

#[tauri::command(async)]
fn create_from_template(
    state: State<'_, AppState>,
    template: Option<String>,
    path: String,
    answers: HashMap<String, String>,
    clock: Clock,
) -> Res<Created> {
    with_ws(&state, |w| {
        w.create_from_template(template.as_deref(), &path, &answers, &clock)
    })
}

#[tauri::command(async)]
fn toggle_task(
    state: State<'_, AppState>,
    path: String,
    line: usize,
    text: String,
    done_date: Option<String>,
) -> Res<char> {
    with_ws(&state, |w| {
        w.toggle_task(&path, line, &text, done_date.as_deref())
    })
}

#[tauri::command(async)]
fn switcher(
    state: State<'_, AppState>,
    query: String,
    limit: Option<usize>,
    exact: Option<bool>,
) -> Res<Vec<SwitchItem>> {
    with_ws(&state, |w| {
        Ok(w.switcher(&query, limit.unwrap_or(50), exact.unwrap_or(false)))
    })
}

#[tauri::command(async)]
fn backlinks(state: State<'_, AppState>, path: String) -> Res<Vec<BacklinkHit>> {
    with_ws(&state, |w| Ok(w.backlinks(&path)))
}

#[tauri::command(async)]
fn outgoing(state: State<'_, AppState>, path: String) -> Res<Vec<OutLink>> {
    with_ws(&state, |w| Ok(w.outgoing(&path)))
}

#[tauri::command(async)]
fn unused_attachments(state: State<'_, AppState>) -> Res<Vec<service::FileInfo>> {
    with_ws(&state, |w| Ok(w.unused_attachments()))
}

#[tauri::command(async)]
fn unresolved_links(state: State<'_, AppState>) -> Res<Vec<service::UnresolvedLink>> {
    with_ws(&state, |w| Ok(w.unresolved_links()))
}

#[tauri::command(async)]
fn unlinked(state: State<'_, AppState>, path: String) -> Res<Vec<MentionHit>> {
    with_ws(&state, |w| Ok(w.unlinked(&path)))
}

#[tauri::command(async)]
fn tags(state: State<'_, AppState>) -> Res<Vec<TagCount>> {
    with_ws(&state, |w| Ok(w.tags()))
}

#[tauri::command(async)]
fn aliases(state: State<'_, AppState>) -> Res<Vec<(String, String)>> {
    with_ws(&state, |w| Ok(w.aliases()))
}

#[tauri::command(async)]
fn properties(state: State<'_, AppState>) -> Res<Vec<PropertyInfo>> {
    with_ws(&state, |w| Ok(w.properties()))
}

#[tauri::command]
fn meta(text: String) -> NoteMeta {
    Workspace::meta(&text)
}

#[tauri::command]
fn outline(text: String) -> Vec<service::HeadingItem> {
    Workspace::outline(&text)
}

/// Renders Markdown to sanitized HTML. Media from web servers are loaded only
/// when the settings allow it and the caller does not refuse them (plugins do).
#[tauri::command(async)]
fn render(
    state: State<'_, AppState>,
    path: String,
    text: String,
    remote: Option<bool>,
) -> Res<String> {
    let allowed = state.settings.lock().map_err(err)?.remote_media && remote.unwrap_or(true);
    with_ws(&state, |w| Ok(w.render(&path, &text, allowed)))
}

#[tauri::command(async)]
fn resolve(
    state: State<'_, AppState>,
    target: String,
    from: String,
    markdown: Option<bool>,
) -> Res<Option<String>> {
    with_ws(&state, |w| {
        Ok(w.resolve(&target, &from, markdown.unwrap_or(false)))
    })
}

#[tauri::command(async)]
fn file_url(state: State<'_, AppState>, path: String) -> Res<String> {
    with_ws(&state, |w| Ok(w.file_url(&path)))
}

#[tauri::command(async)]
fn versions(state: State<'_, AppState>, path: String) -> Res<Vec<Version>> {
    with_ws(&state, |w| Ok(w.versions(&path)))
}

#[tauri::command(async)]
fn version_text(state: State<'_, AppState>, path: String, hash: String) -> Res<String> {
    with_ws(&state, |w| w.version_text(&path, &hash))
}

#[tauri::command(async)]
fn restore(state: State<'_, AppState>, path: String, hash: String) -> Res<()> {
    with_ws(&state, |w| w.restore(&path, &hash))
}

#[tauri::command]
fn diff(old: String, new: String) -> Vec<DiffHunk> {
    Workspace::diff(&old, &new)
}

/// A sync failure the interface can explain: `code` is stable.
#[derive(Serialize, Debug)]
struct SyncFailure {
    code: String,
    message: String,
}

impl From<tessella_sync::Error> for SyncFailure {
    fn from(e: tessella_sync::Error) -> Self {
        SyncFailure {
            code: e.code().into(),
            message: e.to_string(),
        }
    }
}

fn failure(code: &str, message: impl std::fmt::Display) -> SyncFailure {
    SyncFailure {
        code: code.into(),
        message: message.to_string(),
    }
}

fn sync_dir(state: &AppState) -> Result<PathBuf, SyncFailure> {
    let root = vault_root(state).map_err(|e| failure("no_vault", e))?;
    sync::device_dir(&root).ok_or_else(|| failure("io", "no data directory"))
}

fn this_device_name() -> String {
    std::fs::read_to_string("/proc/sys/kernel/hostname")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "Tessella".into())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct SyncIntro {
    status: sync::SyncStatus,
    device_name: String,
    passphrase: String,
}

/// Sync's state, with what the set-up form proposes when it is off.
#[tauri::command(async)]
fn sync_status(state: State<'_, AppState>) -> Result<SyncIntro, SyncFailure> {
    let status = state
        .sync
        .status
        .lock()
        .map_err(|e| failure("io", e))?
        .clone();
    Ok(SyncIntro {
        passphrase: if status.configured {
            String::new()
        } else {
            sync::suggest_passphrase()
        },
        status,
        device_name: this_device_name(),
    })
}

fn after_setup(app: AppHandle, state: &AppState, service: sync::SyncService) -> sync::SyncStatus {
    // A fresh thread opens the device again from disk and runs its first cycle.
    drop(service);
    start_sync(app, state);
    state.sync.refresh_status(false)
}

#[tauri::command(async)]
fn sync_create(
    app: AppHandle,
    state: State<'_, AppState>,
    passphrase: String,
    device_name: String,
    server: Option<String>,
    invite: Option<String>,
    lan: bool,
) -> Result<sync::SyncStatus, SyncFailure> {
    let dir = sync_dir(&state)?;
    let server = server.filter(|s| !s.trim().is_empty());
    let invite = invite.filter(|s| !s.trim().is_empty());
    let svc = sync::SyncService::create(
        &dir,
        &passphrase,
        device_name.trim(),
        server.as_deref(),
        invite.as_deref(),
        lan,
        tessella_sync::keys::KdfParams::default(),
    )?;
    Ok(after_setup(app, &state, svc))
}

#[tauri::command(async)]
fn sync_join(
    app: AppHandle,
    state: State<'_, AppState>,
    code: String,
    passphrase: String,
    device_name: String,
    lan: bool,
) -> Result<sync::SyncStatus, SyncFailure> {
    let dir = sync_dir(&state)?;
    let svc = sync::SyncService::join(&dir, &code, &passphrase, device_name.trim(), lan)?;
    Ok(after_setup(app, &state, svc))
}

#[tauri::command(async)]
fn sync_set_config(
    state: State<'_, AppState>,
    config: sync::SyncConfig,
) -> Result<sync::SyncStatus, SyncFailure> {
    {
        let mut g = state.sync.service.lock().map_err(|e| failure("io", e))?;
        let s = g
            .as_mut()
            .ok_or_else(|| failure("not_set_up", "sync is not set up"))?;
        s.set_config(config)?;
    }
    state.sync.wake();
    Ok(state.sync.refresh_status(false))
}

#[tauri::command(async)]
fn sync_now(
    state: State<'_, AppState>,
    allow_mass_delete: Option<bool>,
) -> Result<(), SyncFailure> {
    state.sync.sync_now(allow_mass_delete.unwrap_or(false));
    Ok(())
}

/// Measurement aid: with TESSELLA_MAIN_PROBE=<file>, every stall of the GTK
/// main thread longer than 12 ms is appended to <file> as "<unix ms> <ms>".
/// Keys reach the page through this thread, so a stall delays typing.
fn main_loop_probe() {
    let Some(file) = std::env::var_os("TESSELLA_MAIN_PROBE") else {
        return;
    };
    let mut last = std::time::Instant::now();
    gtk::glib::timeout_add_local(Duration::from_millis(4), move || {
        let now = std::time::Instant::now();
        let gap = now.duration_since(last).as_millis();
        last = now;
        if gap > 12 {
            use std::io::Write;
            let at = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_millis())
                .unwrap_or(0);
            if let Ok(mut f) = std::fs::OpenOptions::new()
                .create(true)
                .append(true)
                .open(&file)
            {
                let _ = writeln!(f, "{} {gap}", at - gap);
            }
        }
        gtk::glib::ControlFlow::Continue
    });
}

fn plugins(state: &AppState) -> Res<plugins::Plugins> {
    let root = vault_root(state)?;
    let data = tessella_core::dirs::data_root().ok_or("no data directory")?;
    Ok(plugins::Plugins::new(&data, &root))
}

#[tauri::command(async)]
fn plugins_list(state: State<'_, AppState>) -> Res<Vec<plugins::PluginInfo>> {
    Ok(plugins(&state)?.list())
}

#[tauri::command(async)]
fn plugin_install(state: State<'_, AppState>, path: String) -> Res<plugins::Manifest> {
    plugins(&state)?.install(Path::new(&path)).map_err(err)
}

#[tauri::command(async)]
fn plugin_enable(state: State<'_, AppState>, id: String, permissions: Vec<String>) -> Res<()> {
    plugins(&state)?.enable(&id, &permissions).map_err(err)
}

#[tauri::command(async)]
fn plugin_disable(state: State<'_, AppState>, id: String) -> Res<()> {
    plugins(&state)?.disable(&id).map_err(err)
}

#[tauri::command(async)]
fn plugin_uninstall(state: State<'_, AppState>, id: String) -> Res<()> {
    plugins(&state)?.uninstall(&id).map_err(err)
}

#[tauri::command(async)]
fn plugin_script(state: State<'_, AppState>, id: String) -> Res<String> {
    plugins(&state)?.script(&id).map_err(err)
}

#[tauri::command(async)]
fn plugin_data_get(state: State<'_, AppState>, id: String) -> Res<Option<serde_json::Value>> {
    plugins(&state)?.data_get(&id).map_err(err)
}

#[tauri::command(async)]
fn plugin_data_set(state: State<'_, AppState>, id: String, value: serde_json::Value) -> Res<()> {
    plugins(&state)?.data_set(&id, &value).map_err(err)
}

/// A plugin's network request. The permission is checked here, not only in
/// the web view, and the request is made off the main thread.
#[tauri::command]
async fn plugin_fetch(
    state: State<'_, AppState>,
    id: String,
    request: plugins::FetchRequest,
) -> Res<plugins::FetchResponse> {
    plugins(&state)?.check_url(&id, &request.url).map_err(err)?;
    blocking(move || plugins::fetch(&request).map_err(err)).await
}

#[tauri::command(async)]
fn sync_leave(state: State<'_, AppState>) -> Result<sync::SyncStatus, SyncFailure> {
    let svc = state
        .sync
        .service
        .lock()
        .map_err(|e| failure("io", e))?
        .take();
    if let Some(s) = svc {
        s.leave()?;
    }
    state.sync.wake();
    Ok(state.sync.refresh_status(false))
}

/// Tessella's version and the licences of what it is built from.
#[tauri::command]
fn about() -> (String, &'static str) {
    (
        env!("CARGO_PKG_VERSION").to_string(),
        include_str!("../../../THIRD_PARTY.md"),
    )
}

fn file_arg(args: &[String], cwd: &Path) -> Option<PathBuf> {
    let mut after_dashes = false;
    args.iter()
        .skip(1)
        .filter(|a| {
            if !after_dashes && a.as_str() == "--" {
                after_dashes = true;
                return false;
            }
            after_dashes || !a.starts_with('-')
        })
        .filter(|a| !a.starts_with("tessella:"))
        .map(|a| {
            // A desktop launcher passes file:// URLs, with spaces and accents percent-encoded.
            let p = match a.strip_prefix("file://") {
                Some(u) => PathBuf::from(
                    percent_encoding::percent_decode_str(u)
                        .decode_utf8_lossy()
                        .into_owned(),
                ),
                None => PathBuf::from(a),
            };
            if p.is_absolute() {
                p
            } else {
                cwd.join(p)
            }
        })
        .find(|p| p.exists())
}

/// What the command line asks for before any window opens.
#[derive(Debug, PartialEq, Eq)]
enum Cli {
    Publish(Vec<String>),
    Sync(Vec<String>),
    Help,
    Version,
    Unknown(String),
    Gui,
}

fn parse_cli(args: &[String]) -> Cli {
    if args.get(1).map(String::as_str) == Some("publish") {
        return Cli::Publish(args[2..].to_vec());
    }
    if args.get(1).map(String::as_str) == Some("sync") {
        return Cli::Sync(args[2..].to_vec());
    }
    for a in args.iter().skip(1) {
        match a.as_str() {
            "-h" | "--help" => return Cli::Help,
            "-V" | "--version" => return Cli::Version,
            // GTK/X11 options are passed on by some launchers; leave them alone.
            "--" => break,
            o if o.starts_with("--gtk-") || o.starts_with("--g-fatal") || o == "--display" => {}
            o if o.starts_with('-') => return Cli::Unknown(o.to_string()),
            _ => {}
        }
    }
    Cli::Gui
}

const HELP: &str = "Usage: tessella [OPTION]... [FILE|FOLDER|LINK]
       tessella publish [OPTION]... VAULT OUT
       tessella sync COMMAND VAULT [OPTION]...

Open a vault of Markdown notes. With a FILE, open the vault that contains it
(the nearest folder holding .tessella or .obsidian, otherwise the file's folder)
and show that note. With a FOLDER, open it as a vault. A LINK is a
tessella:// link (open, new or search) to a vault you have already opened.
If Tessella is running, the file or link goes to the open window.

  -h, --help       show this help and exit
  -V, --version    show the version and exit

'tessella publish' exports notes as a static web site without opening a
window; see 'tessella publish --help'. 'tessella sync' syncs a vault without
a window; see 'tessella sync --help'.

Tessella has no account and no telemetry. It uses the network only for sync,
once you set it up, and keeps its cache, the note history and the sync state
outside the vault, in $XDG_CACHE_HOME and $XDG_DATA_HOME.
Report bugs and read the manual: man tessella
";

pub fn run() {
    if bench_on() {
        print_mark("main", now_ms());
    }
    let args: Vec<String> = std::env::args().collect();
    match parse_cli(&args) {
        Cli::Help => {
            print!("{HELP}");
            return;
        }
        Cli::Version => {
            println!("tessella {}", env!("CARGO_PKG_VERSION"));
            return;
        }
        Cli::Unknown(o) => {
            eprintln!("tessella: unknown option '{o}'\nTry 'tessella --help'.");
            std::process::exit(2);
        }
        Cli::Sync(words) => match sync_cli::parse(&words) {
            sync_cli::Parsed::Help => {
                print!("{}", sync_cli::HELP);
                return;
            }
            sync_cli::Parsed::Error(e) => {
                eprintln!("tessella sync: {e}\nTry 'tessella sync --help'.");
                std::process::exit(2);
            }
            sync_cli::Parsed::Run(c) => match sync_cli::run(c) {
                Ok(out) => {
                    println!("{out}");
                    return;
                }
                Err(e) => {
                    eprintln!("tessella sync: {e}");
                    std::process::exit(1);
                }
            },
        },
        Cli::Publish(words) => match publish_cli::parse(&words) {
            publish_cli::Parsed::Help => {
                print!("{}", publish_cli::HELP);
                return;
            }
            publish_cli::Parsed::Error(e) => {
                eprintln!("tessella publish: {e}\nTry 'tessella publish --help'.");
                std::process::exit(2);
            }
            publish_cli::Parsed::Run(a) => match publish_cli::run(&a, site_assets::SITE_ASSETS) {
                Ok(r) => {
                    println!("{}", publish_cli::describe(&r));
                    return;
                }
                Err(e) => {
                    eprintln!("tessella publish: {e}");
                    std::process::exit(1);
                }
            },
        },
        Cli::Gui => {}
    }
    let settings = Settings::default_file()
        .map(|f| Settings::load(&f).sanitized())
        .unwrap_or_default();
    let cwd = std::env::current_dir().unwrap_or_default();
    let state = AppState {
        settings: Mutex::new(settings),
        pending_open: Mutex::new(file_arg(&args, &cwd)),
        pending_uri: Mutex::new(uri::find_link(&args).map(str::to_string)),
        ..Default::default()
    };
    let result = tauri::Builder::default()
        // Must come first: a second launch forwards its arguments and exits.
        .plugin(tauri_plugin_single_instance::init(|app, args, cwd| {
            second_launch(app, args, cwd)
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .manage(state)
        .setup(|app| {
            use tauri::Manager;
            if let Some(main) = app.get_webview_window("main") {
                allow_recording(&main);
            }
            watch_snippets(app.handle().clone());
            main_loop_probe();
            prefetch_vault(&app.state::<AppState>());
            if bench_on() {
                print_mark("setup", now_ms());
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            save_changes,
            keep_unsaved,
            forget_unsaved,
            restore_unsaved,
            vault_open,
            tql,
            toggle_task,
            vault_settings_get,
            vault_info,
            window_new,
            snippets_list,
            snippets_read,
            snippets_open_folder,
            vault_settings_set,
            periodic_info,
            periodic_open,
            periodic_adjacent,
            periodic_classify,
            calendar,
            templates_list,
            format_preview,
            template_prompts,
            template_insert,
            create_from_template,
            vault_close,
            vault_save_cache,
            take_pending_open,
            take_pending_uri,
            window_theme,
            bench_mark,
            bench_run,
            bench_report,
            audio_arm,
            export_pdf,
            settings_get,
            settings_set,
            list,
            read,
            save,
            unique_path,
            create_note,
            create_folder,
            delete,
            plan_rename,
            plan_rename_heading,
            plan_rename_block,
            plan_merge,
            plan_replace,
            undo_replace,
            plan_rename_property,
            apply_plan,
            set_property,
            views_of,
            graph,
            publish_plan,
            publish_site,
            publish_open,
            attach,
            rename_property_key,
            search,
            explain_query,
            notify,
            switcher,
            backlinks,
            outgoing,
            unlinked,
            unresolved_links,
            unused_attachments,
            tags,
            aliases,
            properties,
            meta,
            outline,
            render,
            resolve,
            file_url,
            versions,
            version_text,
            restore,
            diff,
            about,
            git_state,
            git_init,
            git_commit,
            git_sync,
            git_log,
            git_show,
            sync_status,
            sync_create,
            sync_join,
            sync_set_config,
            sync_now,
            sync_leave,
            plugins_list,
            plugin_install,
            plugin_enable,
            plugin_disable,
            plugin_uninstall,
            plugin_script,
            plugin_data_get,
            plugin_data_set,
            plugin_fetch
        ])
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { .. } = event {
                // The last window closes: give up the single-instance name now,
                // before the slow work below. Otherwise a launch in the next
                // seconds hands its file to this closing app and nothing opens
                // (or the new process stops on the unanswered D-Bus call).
                if window.app_handle().webview_windows().len() <= 1 {
                    tauri_plugin_single_instance::destroy(window.app_handle());
                }
                let state = window.state::<AppState>();
                if let Ok(mut g) = state.ws.lock() {
                    if let Some(w) = g.as_mut() {
                        w.settle();
                        let _ = w.save_cache();
                    }
                };
            }
        })
        .run(tauri::generate_context!());
    match result {
        Ok(()) => {}
        Err(tauri::Error::PluginInitialization(plugin, msg)) if plugin == "single-instance" => {
            // Another Tessella held the name but quit before taking our files
            // (it was closing, or was killed). Nobody will open them: wait for
            // the name to be free and start again as the only instance.
            if wait_single_instance_free(std::time::Duration::from_secs(10)) {
                use std::os::unix::process::CommandExt;
                let mut argv = std::env::args_os();
                let exe = std::env::current_exe().ok();
                let _ = argv.next();
                if let Some(exe) = exe {
                    let err = std::process::Command::new(exe).args(argv).exec();
                    eprintln!("tessella: cannot restart: {err}");
                }
            } else {
                eprintln!("tessella: another Tessella is running but does not answer: {msg}");
            }
            std::process::exit(1);
        }
        Err(e) => panic!("error while running Tessella: {e:?}"),
    }
}

/// The D-Bus name the single-instance plugin owns (identifier + suffix).
const SINGLE_INSTANCE_NAME: &str = "org.tessella.Tessella.SingleInstance";

/// True once no process owns the single-instance name, within `limit`.
fn wait_single_instance_free(limit: std::time::Duration) -> bool {
    let Ok(conn) = zbus::blocking::Connection::session() else {
        return true;
    };
    let Ok(bus) = zbus::blocking::fdo::DBusProxy::new(&conn) else {
        return true;
    };
    let Ok(name) = zbus::names::BusName::try_from(SINGLE_INSTANCE_NAME) else {
        return true;
    };
    let end = std::time::Instant::now() + limit;
    loop {
        match bus.name_has_owner(name.clone()) {
            Ok(false) | Err(_) => return true,
            Ok(true) if std::time::Instant::now() >= end => return false,
            Ok(true) => std::thread::sleep(std::time::Duration::from_millis(50)),
        }
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn single_instance_name_follows_the_identifier() {
        let conf: serde_json::Value =
            serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        let id = conf["identifier"].as_str().unwrap();
        assert_eq!(super::SINGLE_INSTANCE_NAME, format!("{id}.SingleInstance"));
    }

    #[test]
    fn microphone_is_granted_once_and_only_when_armed() {
        audio_arm(false);
        assert!(!take_audio_grant(true, false));
        audio_arm(true);
        assert!(!take_audio_grant(true, true), "audio with video is refused");
        assert!(
            !take_audio_grant(true, false),
            "the grant is used up by the refused request"
        );
        audio_arm(true);
        assert!(take_audio_grant(true, false));
        assert!(!take_audio_grant(true, false), "a grant serves one request");
        audio_arm(true);
        audio_arm(false);
        assert!(!take_audio_grant(true, false));
    }

    use super::*;

    #[test]
    fn only_exported_sites_are_opened() {
        let dir = tempfile::tempdir().unwrap();
        let d = dir.path();
        assert!(site_index(d).is_err());
        std::fs::write(d.join("index.html"), "<p>x</p>").unwrap();
        assert!(site_index(d).is_err(), "no marker");
        std::fs::write(d.join(tessella_core::publish::MARKER), "").unwrap();
        assert_eq!(site_index(d).unwrap(), d.join("index.html"));
        assert!(site_index(Path::new("relative")).is_err());
    }

    #[test]
    fn command_line() {
        let a = |v: &[&str]| v.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        assert_eq!(parse_cli(&a(&["tessella"])), Cli::Gui);
        assert_eq!(
            parse_cli(&a(&["tessella", "publish", "--all", "v", "o"])),
            Cli::Publish(a(&["--all", "v", "o"]))
        );
        assert_eq!(parse_cli(&a(&["tessella", "notes/a.md"])), Cli::Gui);
        assert_eq!(parse_cli(&a(&["tessella", "--help"])), Cli::Help);
        assert_eq!(
            parse_cli(&a(&["tessella", "sync", "now", "v"])),
            Cli::Sync(a(&["now", "v"]))
        );
        assert_eq!(parse_cli(&a(&["tessella", "x", "-V"])), Cli::Version);
        assert_eq!(
            parse_cli(&a(&["tessella", "--gtk-debug=all", "a.md"])),
            Cli::Gui
        );
        assert_eq!(parse_cli(&a(&["tessella", "--", "-odd name.md"])), Cli::Gui);
        assert_eq!(
            parse_cli(&a(&["tessella", "--frobnicate"])),
            Cli::Unknown("--frobnicate".into())
        );
    }

    #[test]
    fn vault_location() {
        let d = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(d.path().join("v/.obsidian")).unwrap();
        std::fs::create_dir_all(d.path().join("v/sub")).unwrap();
        std::fs::write(d.path().join("v/sub/n.md"), "x").unwrap();
        std::fs::write(d.path().join("loose.md"), "x").unwrap();
        let (root, rel) = locate_vault(&d.path().join("v/sub/n.md"), &[]);
        assert_eq!(root, d.path().join("v"));
        assert_eq!(rel.as_deref(), Some("sub/n.md"));
        let (root, rel) = locate_vault(&d.path().join("loose.md"), &[]);
        assert_eq!(root, d.path());
        assert_eq!(rel.as_deref(), Some("loose.md"));
        assert_eq!(locate_vault(&d.path().join("v"), &[]).1, None);
        // A vault opened before needs no marker.
        std::fs::create_dir_all(d.path().join("w/a/b")).unwrap();
        std::fs::write(d.path().join("w/a/b/deep.md"), "x").unwrap();
        let w = d.path().join("w").to_string_lossy().to_string();
        let (root, rel) = locate_vault(&d.path().join("w/a/b/deep.md"), &[]);
        assert_eq!(root, d.path().join("w/a/b"));
        assert_eq!(rel.as_deref(), Some("deep.md"));
        let (root, rel) = locate_vault(&d.path().join("w/a/b/deep.md"), &[w]);
        assert_eq!(root, d.path().join("w"));
        assert_eq!(rel.as_deref(), Some("a/b/deep.md"));
        let args = vec!["tessella".to_string(), "--flag".into(), "v/sub/n.md".into()];
        assert_eq!(file_arg(&args, d.path()), Some(d.path().join("v/sub/n.md")));
        assert_eq!(file_arg(&["t".into(), "nope.md".into()], d.path()), None);
    }
}
