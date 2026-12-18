//! End-to-end encrypted sync inside the app: setting a vault up, joining it
//! from another device, and running sync cycles against a server and the
//! devices found on the local network. The protocol lives in `tessella-sync`
//! (ADR 0017); this module only connects it to the open workspace.
//!
//! What a device keeps (keys, its copy of the encrypted log, its cursors) is
//! in `$XDG_DATA_HOME/tessella/vaults/<vault id>/sync/`, never in the vault.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tessella_core::history::Reason;
use tessella_core::vault::FileKind;
use tessella_core::watch::FsChange;
use tessella_sync::client::{create_vault, fetch_info, health, normalize_url, HttpRemote, Remote};
use tessella_sync::device::{Device, Hooks, Report};
use tessella_sync::join::JoinCode;
use tessella_sync::keys::{generate_passphrase, join_vault, new_vault, KdfParams};
use tessella_sync::lan::Lan;
use tessella_sync::server::{serve, Hub, Running};
use tessella_sync::Error;

use crate::service::Workspace;

/// How often the sync log is compacted.
const COMPACT_EVERY_MS: u64 = 24 * 3600 * 1000;

/// Per-device settings of the sync, next to its keys.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(default, rename_all = "camelCase")]
pub struct SyncConfig {
    /// Base URL of the server, if the vault uses one.
    pub server: Option<String>,
    /// Find and sync with this vault's other devices on the local network.
    pub lan: bool,
    /// Seconds between automatic cycles; changes in the vault also start one.
    pub interval_secs: u64,
    /// Off pauses every automatic cycle; "Sync now" still works.
    pub enabled: bool,
    /// Days that replaced versions stay in the sync log. The newest version
    /// of every file always stays; 0 keeps everything.
    pub keep_days: u32,
}

impl Default for SyncConfig {
    fn default() -> Self {
        SyncConfig {
            server: None,
            lan: true,
            interval_secs: 60,
            enabled: true,
            keep_days: 90,
        }
    }
}

/// The outcome of the last cycle, for the interface.
#[derive(Debug, Clone, Serialize, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LastRun {
    pub time: u64,
    pub ok: bool,
    /// Error code from `tessella_sync::Error::code` when the cycle failed.
    pub error_code: Option<String>,
    pub error: Option<String>,
    pub pulled: usize,
    pub pushed: usize,
    pub written: usize,
    pub deleted: usize,
    /// Files moved here as another device moved them (renamed or put in
    /// another folder).
    #[serde(default)]
    pub moved: usize,
    pub merged: Vec<String>,
    /// (note, copy holding the other version)
    pub conflicts: Vec<(String, String)>,
    /// Remotes that failed this time (name, reason).
    pub remote_errors: Vec<(String, String)>,
}

#[derive(Debug, Clone, Serialize, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SyncStatus {
    pub configured: bool,
    pub running: bool,
    pub vault_id: String,
    pub join_code: String,
    pub device_name: String,
    pub config: Option<SyncConfig>,
    /// Devices of this vault seen on the local network.
    pub peers: usize,
    pub entries: u64,
    pub last: Option<LastRun>,
}

pub fn device_dir(vault_root: &Path) -> Option<PathBuf> {
    tessella_core::dirs::data_root().map(|d| {
        d.join("vaults")
            .join(tessella_core::dirs::vault_id(vault_root))
            .join("sync")
    })
}

/// A good passphrase to offer when setting sync up.
pub fn suggest_passphrase() -> String {
    generate_passphrase()
}

pub struct SyncService {
    device: Device,
    pub config: SyncConfig,
    lan: Option<(Running, Lan)>,
    pub last: Option<LastRun>,
}

fn config_file(dir: &Path) -> PathBuf {
    dir.join("config.json")
}

fn write_config(dir: &Path, c: &SyncConfig) -> Result<(), Error> {
    let b = serde_json::to_vec_pretty(c).map_err(|e| Error::Protocol(e.to_string()))?;
    tessella_core::vault::atomic_write(&config_file(dir), &b)
        .map_err(|e| Error::Io(std::io::Error::other(e.to_string())))
}

impl SyncService {
    /// Sync set up before on this device, if any.
    pub fn open(dir: &Path) -> Result<Option<SyncService>, Error> {
        if !dir.join("vault.json").exists() {
            return Ok(None);
        }
        let device = Device::open(dir)?;
        let config = std::fs::read(config_file(dir))
            .ok()
            .and_then(|b| serde_json::from_slice(&b).ok())
            .unwrap_or_default();
        Ok(Some(SyncService {
            device,
            config,
            lan: None,
            last: None,
        }))
    }

    /// Make this vault a new synced vault.
    pub fn create(
        dir: &Path,
        passphrase: &str,
        device_name: &str,
        server: Option<&str>,
        invite: Option<&str>,
        lan: bool,
        kdf: KdfParams,
    ) -> Result<SyncService, Error> {
        if dir.join("vault.json").exists() {
            return Err(Error::Protocol(
                "sync is already set up for this vault".into(),
            ));
        }
        let server = server.map(normalize_url).transpose()?;
        let (info, keys) = new_vault(passphrase, kdf)?;
        if let Some(url) = &server {
            health(url)?;
            create_vault(url, &info, &keys, invite)?;
        }
        let device = Device::create(dir, info, keys, device_name)?;
        let config = SyncConfig {
            server,
            lan,
            ..SyncConfig::default()
        };
        write_config(dir, &config)?;
        Ok(SyncService {
            device,
            config,
            lan: None,
            last: None,
        })
    }

    /// Join a vault set up on another device.
    pub fn join(
        dir: &Path,
        code: &str,
        passphrase: &str,
        device_name: &str,
        lan: bool,
    ) -> Result<SyncService, Error> {
        if dir.join("vault.json").exists() {
            return Err(Error::Protocol(
                "sync is already set up for this vault".into(),
            ));
        }
        let code = JoinCode::decode(code)?;
        if let Some(url) = &code.server {
            // The server must hold the same vault the code describes.
            let remote = fetch_info(url, &code.info.id)?;
            if remote != code.info {
                return Err(Error::Protocol(
                    "the server holds a different vault than this join code".into(),
                ));
            }
        }
        let keys = join_vault(passphrase, &code.info)?;
        let device = Device::create(dir, code.info, keys, device_name)?;
        let config = SyncConfig {
            server: code.server,
            lan,
            ..SyncConfig::default()
        };
        write_config(dir, &config)?;
        Ok(SyncService {
            device,
            config,
            lan: None,
            last: None,
        })
    }

    pub fn set_config(&mut self, config: SyncConfig) -> Result<(), Error> {
        let mut config = config;
        config.server = config.server.as_deref().map(normalize_url).transpose()?;
        config.interval_secs = config.interval_secs.clamp(10, 86_400);
        if config.server != self.config.server {
            self.device.forget_remote("server")?;
        }
        write_config(self.device.dir(), &config)?;
        if !config.lan {
            self.stop_lan();
        }
        self.config = config;
        Ok(())
    }

    pub fn join_code(&self) -> String {
        JoinCode {
            info: self.device.info.clone(),
            server: self.config.server.clone(),
        }
        .encode()
        .unwrap_or_default()
    }

    pub fn status(&self, running: bool) -> SyncStatus {
        SyncStatus {
            configured: true,
            running,
            vault_id: self.device.info.id.clone(),
            join_code: self.join_code(),
            device_name: self.device.device_name().to_string(),
            config: Some(self.config.clone()),
            peers: self.lan.as_ref().map(|(_, l)| l.peers().len()).unwrap_or(0),
            entries: self.device.entry_count(),
            last: self.last.clone(),
        }
    }

    /// Serve this device's log to the local network and look for peers.
    pub fn start_lan(&mut self) -> Result<(), Error> {
        if self.lan.is_some() || !self.config.lan {
            return Ok(());
        }
        let server = serve(Arc::new(Hub::Peer(self.device.store())), "0.0.0.0:0", 2)?;
        let lan = Lan::start(
            &self.device.keys().lan_tag(),
            self.device.device_id(),
            server.addr.port(),
        )?;
        self.lan = Some((server, lan));
        Ok(())
    }

    pub fn stop_lan(&mut self) {
        if let Some((server, lan)) = self.lan.take() {
            lan.stop();
            server.stop();
        }
    }

    /// One sync cycle of the vault at `root`.
    pub fn cycle(
        &mut self,
        root: &Path,
        hooks: &mut dyn Hooks,
        allow_mass_delete: bool,
    ) -> LastRun {
        let mut remotes: Vec<(String, HttpRemote)> = Vec::new();
        let mut setup_errors = Vec::new();
        let keys = self.device.keys().clone();
        let vault_id = self.device.info.id.clone();
        if let Some(url) = &self.config.server {
            match HttpRemote::new(url, &vault_id, &keys) {
                Ok(r) => remotes.push(("server".into(), r)),
                Err(e) => setup_errors.push(("server".to_string(), e.to_string())),
            }
        }
        if let Some((_, lan)) = &self.lan {
            for p in lan.peers() {
                if let Some(url) = p.urls().into_iter().next() {
                    if let Ok(r) = HttpRemote::new_lan(&url, &vault_id, &keys) {
                        remotes.push((format!("lan:{}", p.id), r));
                    }
                }
            }
        }
        let list: Vec<(String, &dyn Remote)> = remotes
            .iter()
            .map(|(k, r)| (k.clone(), r as &dyn Remote))
            .collect();
        self.device.allow_mass_delete = allow_mass_delete;
        let result = self.device.sync(root, &list, hooks);
        self.device.allow_mass_delete = false;
        // Once a day, replaced versions older than the setting leave the log.
        if result.is_ok() && self.config.keep_days > 0 {
            let now = tessella_sync::now_ms();
            if now.saturating_sub(self.device.compacted_at()) > COMPACT_EVERY_MS {
                let keep = u64::from(self.config.keep_days) * 24 * 3600 * 1000;
                if let Err(e) = self.device.compact(keep) {
                    eprintln!("tessella: sync log compaction failed: {e}");
                }
            }
        }
        let run = match result {
            Ok(r) => last_run(r, setup_errors),
            Err(e) => LastRun {
                time: tessella_sync::now_ms(),
                ok: false,
                error_code: Some(e.code().into()),
                error: Some(e.to_string()),
                remote_errors: setup_errors,
                ..LastRun::default()
            },
        };
        self.last = Some(run.clone());
        run
    }

    /// Stop syncing this vault on this device: its keys and its copy of the
    /// log are removed. The vault's files stay as they are.
    pub fn leave(mut self) -> Result<(), Error> {
        self.stop_lan();
        let dir = self.device.dir().to_path_buf();
        drop(self);
        std::fs::remove_dir_all(dir)?;
        Ok(())
    }
}

fn last_run(r: Report, mut remote_errors: Vec<(String, String)>) -> LastRun {
    remote_errors.extend(r.errors);
    LastRun {
        time: tessella_sync::now_ms(),
        ok: remote_errors.is_empty(),
        error_code: None,
        error: None,
        pulled: r.pulled,
        pushed: r.pushed,
        written: r.written.len(),
        deleted: r.deleted.len(),
        moved: r.moved.len(),
        merged: r.merged,
        conflicts: r.conflicts,
        remote_errors,
    }
}

/// Connects a cycle to the open workspace: what sync overwrites or deletes is
/// kept in history first, its writes are marked as Tessella's own so the
/// watcher ignores them, and the index learns about them.
pub struct WorkspaceHooks {
    ws: Arc<Mutex<Option<Workspace>>>,
    pub changes: Vec<FsChange>,
}

impl WorkspaceHooks {
    pub fn new(ws: Arc<Mutex<Option<Workspace>>>) -> WorkspaceHooks {
        WorkspaceHooks {
            ws,
            changes: Vec::new(),
        }
    }

    /// Update the index for what the cycle changed; returns the paths.
    pub fn apply(&mut self) -> Vec<String> {
        let changes = std::mem::take(&mut self.changes);
        if changes.is_empty() {
            return Vec::new();
        }
        let Ok(mut g) = self.ws.lock() else {
            return Vec::new();
        };
        match g.as_mut() {
            Some(w) => w.apply_fs_changes(&changes).unwrap_or_default(),
            None => Vec::new(),
        }
    }
}

fn kept(path: &str) -> bool {
    matches!(
        FileKind::from_path(path),
        FileKind::Note | FileKind::Canvas | FileKind::Base
    )
}

impl Hooks for WorkspaceHooks {
    fn before_change(&mut self, path: &str, old: Option<&[u8]>, new: Option<&[u8]>) {
        let Ok(mut g) = self.ws.lock() else { return };
        let Some(w) = g.as_mut() else { return };
        w.settle();
        if let Some(n) = new {
            w.own.note(path, n);
        }
        if let Some(o) = old {
            if kept(path) {
                w.history.record(path, o, Reason::BeforeSync).ok();
            }
        }
    }

    fn changed(&mut self, path: &str, new: Option<&[u8]>) {
        match new {
            Some(n) => {
                if kept(path) {
                    if let Ok(mut g) = self.ws.lock() {
                        if let Some(w) = g.as_mut() {
                            w.history.record(path, n, Reason::Sync).ok();
                        }
                    }
                }
                self.changes.push(FsChange::Upsert(path.to_string()));
            }
            None => self.changes.push(FsChange::Remove(path.to_string())),
        }
    }

    fn moves(&mut self) -> Vec<(String, String)> {
        match self.ws.lock() {
            Ok(mut g) => g.as_mut().map(|w| w.take_moves()).unwrap_or_default(),
            Err(_) => Vec::new(),
        }
    }
}

/// Wait this long after the last change in the vault before syncing it, so a
/// burst of saves makes one cycle.
pub const CHANGE_DELAY: Duration = Duration::from_secs(3);

#[derive(Default)]
struct Kick {
    now: bool,
    allow_mass_delete: bool,
    changed_at: Option<Instant>,
}

/// What the app shares between its commands and the sync thread.
#[derive(Default)]
pub struct Shared {
    pub service: Mutex<Option<SyncService>>,
    /// Read by the interface without waiting for a running cycle.
    pub status: Mutex<SyncStatus>,
    kick: Mutex<Kick>,
    cv: Condvar,
    /// Moves on when a new sync thread starts, so an older one stops.
    epoch: AtomicU64,
}

impl Shared {
    /// Run a cycle as soon as possible.
    pub fn sync_now(&self, allow_mass_delete: bool) {
        if let Ok(mut k) = self.kick.lock() {
            k.now = true;
            k.allow_mass_delete |= allow_mass_delete;
        }
        self.cv.notify_all();
    }

    /// The vault changed on this device.
    pub fn note_change(&self) {
        if let Ok(mut k) = self.kick.lock() {
            k.changed_at = Some(Instant::now());
        }
        self.cv.notify_all();
    }

    pub fn wake(&self) {
        self.cv.notify_all();
    }

    pub fn refresh_status(&self, running: bool) -> SyncStatus {
        let st = match self.service.lock() {
            Ok(g) => g.as_ref().map(|s| s.status(running)).unwrap_or_default(),
            Err(_) => SyncStatus::default(),
        };
        if let Ok(mut s) = self.status.lock() {
            *s = st.clone();
        }
        st
    }

    fn set_running(&self, running: bool) -> SyncStatus {
        let mut s = self.status.lock().map(|s| s.clone()).unwrap_or_default();
        s.running = running;
        if let Ok(mut g) = self.status.lock() {
            *g = s.clone();
        }
        s
    }

    /// Block until a cycle is due; false when the vault was closed.
    fn wait(&self, next: Instant, gen: u64, generation: &AtomicU64, epoch: u64) -> Option<bool> {
        let mut k = self.kick.lock().ok()?;
        loop {
            if generation.load(Ordering::SeqCst) != gen
                || self.epoch.load(Ordering::SeqCst) != epoch
            {
                return None;
            }
            let enabled = self
                .status
                .lock()
                .ok()
                .and_then(|s| s.config.as_ref().map(|c| c.enabled))
                .unwrap_or(false);
            let now = Instant::now();
            let changed_due = k.changed_at.map(|t| t + CHANGE_DELAY);
            let due = k.now
                || (enabled && now >= next)
                || (enabled && changed_due.is_some_and(|d| now >= d));
            if due {
                let mass = k.allow_mass_delete;
                *k = Kick::default();
                return Some(mass);
            }
            let mut until = if enabled {
                next
            } else {
                now + Duration::from_secs(1)
            };
            if let Some(d) = changed_due.filter(|_| enabled) {
                until = until.min(d);
            }
            let wait = until
                .saturating_duration_since(now)
                .min(Duration::from_secs(1))
                .max(Duration::from_millis(10));
            k = self.cv.wait_timeout(k, wait).ok()?.0;
        }
    }
}

/// The sync thread of one open vault: runs a cycle at start, every
/// `interval_secs`, shortly after local changes and on demand, until the
/// vault is closed (`generation` moves past `gen`). `done` gets the status
/// and the vault paths each cycle changed.
pub fn run_loop(
    shared: Arc<Shared>,
    ws: Arc<Mutex<Option<Workspace>>>,
    root: PathBuf,
    gen: u64,
    generation: Arc<AtomicU64>,
    done: impl Fn(SyncStatus, Vec<String>),
) {
    let epoch = shared.epoch.fetch_add(1, Ordering::SeqCst) + 1;
    shared.wake();
    let mut next = Instant::now();
    while let Some(mass) = shared.wait(next, gen, &generation, epoch) {
        done(shared.set_running(true), Vec::new());
        let mut hooks = WorkspaceHooks::new(ws.clone());
        let interval = {
            let Ok(mut g) = shared.service.lock() else {
                return;
            };
            let Some(s) = g.as_mut() else {
                drop(g);
                done(shared.refresh_status(false), Vec::new());
                return;
            };
            if s.config.lan {
                if let Err(e) = s.start_lan() {
                    s.last = Some(LastRun {
                        time: tessella_sync::now_ms(),
                        error_code: Some(e.code().into()),
                        error: Some(e.to_string()),
                        ..LastRun::default()
                    });
                }
            }
            s.cycle(&root, &mut hooks, mass);
            s.config.interval_secs
        };
        let paths = hooks.apply();
        done(shared.refresh_status(false), paths);
        next = Instant::now() + Duration::from_secs(interval.max(10));
    }
    if shared.epoch.load(Ordering::SeqCst) == epoch {
        if let Ok(mut g) = shared.service.lock() {
            if let Some(s) = g.as_mut() {
                s.stop_lan();
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use tessella_sync::server::Hub;

    fn cheap() -> KdfParams {
        KdfParams {
            m: 19 * 1024,
            t: 2,
            p: 1,
        }
    }

    struct Side {
        _dirs: (tempfile::TempDir, tempfile::TempDir),
        root: PathBuf,
        ws: Arc<Mutex<Option<Workspace>>>,
        state: PathBuf,
    }

    fn side(files: &[(&str, &str)]) -> Side {
        let vault = tempfile::tempdir().unwrap();
        let data = tempfile::tempdir().unwrap();
        for (p, t) in files {
            let f = vault.path().join(p);
            fs::create_dir_all(f.parent().unwrap()).unwrap();
            fs::write(f, t).unwrap();
        }
        let (w, _) = Workspace::open(
            vault.path(),
            Some(data.path().join("cache.bin")),
            Some(data.path().join("history")),
            "asset://localhost/",
        )
        .unwrap();
        Side {
            root: vault.path().to_path_buf(),
            state: data.path().join("sync"),
            ws: Arc::new(Mutex::new(Some(w))),
            _dirs: (vault, data),
        }
    }

    fn run(s: &mut SyncService, side: &Side) -> (LastRun, Vec<String>) {
        let mut hooks = WorkspaceHooks::new(side.ws.clone());
        let r = s.cycle(&side.root, &mut hooks, false);
        (r, hooks.apply())
    }

    #[test]
    fn two_vaults_sync_through_a_server_with_history_and_index() {
        let srv_dir = tempfile::tempdir().unwrap();
        let hub = Arc::new(Hub::disk(srv_dir.path().to_path_buf(), Some("inv".into())).unwrap());
        let server = serve(hub, "127.0.0.1:0", 2).unwrap();
        let url = format!("http://{}", server.addr);

        let a = side(&[("Ideas.md", "# Ideas\n\nlinks to [[Plan]]\n")]);
        let b = side(&[("Plan.md", "# Plan\n")]);
        let pass = "seven words of a good passphrase";
        assert!(matches!(
            SyncService::create(&a.state, pass, "laptop", Some(&url), None, false, cheap()),
            Err(Error::Forbidden)
        ));
        let mut sa = SyncService::create(
            &a.state,
            pass,
            "laptop",
            Some(&url),
            Some("inv"),
            false,
            cheap(),
        )
        .unwrap();
        let code = sa.join_code();
        assert!(matches!(
            SyncService::join(
                &b.state,
                &code,
                "not the passphrase at all",
                "desktop",
                false
            ),
            Err(Error::WrongPassphrase)
        ));
        let mut sb = SyncService::join(&b.state, &code, pass, "desktop", false).unwrap();
        assert_eq!(sb.config.server.as_deref(), Some(url.as_str()));

        let (r, _) = run(&mut sa, &a);
        assert!(r.ok, "{r:?}");
        let (r, paths) = run(&mut sb, &b);
        assert!(r.ok, "{r:?}");
        assert_eq!(paths, vec!["Ideas.md".to_string()]);
        let (r, _) = run(&mut sa, &a);
        assert!(r.ok && r.written == 1, "{r:?}");
        assert_eq!(
            fs::read_to_string(a.root.join("Plan.md")).unwrap(),
            "# Plan\n"
        );

        // The index of B knows the new note and its link.
        {
            let g = b.ws.lock().unwrap();
            let w = g.as_ref().unwrap();
            assert!(w
                .backlinks("Plan.md")
                .iter()
                .any(|h| h.source == "Ideas.md"));
            let v = w.versions("Ideas.md");
            assert!(v.iter().any(|v| v.reason == Reason::Sync), "{v:?}");
        }

        // A change made on B replaces A's copy; A's old text stays in history.
        fs::write(b.root.join("Ideas.md"), "# Ideas\n\nrewritten on B\n").unwrap();
        run(&mut sb, &b);
        run(&mut sa, &a);
        assert_eq!(
            fs::read_to_string(a.root.join("Ideas.md")).unwrap(),
            "# Ideas\n\nrewritten on B\n"
        );
        {
            let g = a.ws.lock().unwrap();
            let w = g.as_ref().unwrap();
            let v = w.versions("Ideas.md");
            assert!(v.iter().any(|v| v.reason == Reason::BeforeSync), "{v:?}");
        }

        // Settings survive a restart; leaving removes only the device's data.
        let mut c = sa.config.clone();
        c.interval_secs = 1;
        sa.set_config(c).unwrap();
        drop(sa);
        let sa = SyncService::open(&a.state).unwrap().unwrap();
        assert_eq!(sa.config.interval_secs, 10);
        assert_eq!(sa.status(false).join_code, code);
        sa.leave().unwrap();
        assert!(SyncService::open(&a.state).unwrap().is_none());
        assert!(a.root.join("Ideas.md").exists());
    }

    #[test]
    fn the_loop_syncs_at_start_on_change_and_on_demand_then_stops() {
        let a = side(&[("One.md", "one\n")]);
        let s = SyncService::create(
            &a.state,
            "a passphrase that is long enough",
            "laptop",
            None,
            None,
            false,
            cheap(),
        )
        .unwrap();
        let shared = Arc::new(Shared::default());
        *shared.service.lock().unwrap() = Some(s);
        shared.refresh_status(false);
        let generation = Arc::new(AtomicU64::new(1));
        let runs = Arc::new(Mutex::new(Vec::<LastRun>::new()));
        let t = {
            let (shared, ws, root, generation, runs) = (
                shared.clone(),
                a.ws.clone(),
                a.root.clone(),
                generation.clone(),
                runs.clone(),
            );
            std::thread::spawn(move || {
                run_loop(shared, ws, root, 1, generation, |st, _| {
                    if !st.running {
                        runs.lock()
                            .unwrap()
                            .push(st.last.clone().unwrap_or_default());
                    }
                })
            })
        };
        let wait_for = |n: usize| {
            let end = Instant::now() + Duration::from_secs(20);
            while runs.lock().unwrap().len() < n && Instant::now() < end {
                std::thread::sleep(Duration::from_millis(50));
            }
            runs.lock().unwrap().len()
        };
        assert_eq!(wait_for(1), 1);
        fs::write(a.root.join("Two.md"), "two\n").unwrap();
        let before = Instant::now();
        shared.note_change();
        assert_eq!(wait_for(2), 2);
        assert!(before.elapsed() >= CHANGE_DELAY);
        assert_eq!(shared.status.lock().unwrap().entries, 2);
        shared.sync_now(false);
        assert_eq!(wait_for(3), 3);
        generation.store(2, Ordering::SeqCst);
        shared.wake();
        t.join().unwrap();
        assert!(runs.lock().unwrap().iter().all(|r| r.ok));
    }

    #[test]
    fn a_failed_cycle_is_reported_not_raised() {
        let a = side(&[]);
        let mut s = SyncService::create(
            &a.state,
            "a passphrase that is long enough",
            "laptop",
            None,
            None,
            false,
            cheap(),
        )
        .unwrap();
        s.config.server = Some("http://127.0.0.1:9".into());
        let (r, _) = run(&mut s, &a);
        assert!(!r.ok);
        assert_eq!(r.remote_errors.len(), 1, "{r:?}");
        assert_eq!(s.status(false).last, Some(r));
    }
}
