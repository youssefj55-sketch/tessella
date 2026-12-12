//! Watching a vault for changes made by other programs (inotify on Linux).
//!
//! Raw events are coalesced: `poll` waits for activity, lets it settle, then
//! reports each touched path once, judged by what is on disk *now* (a file
//! that was created and deleted in between is reported as removed). Writes
//! made by Tessella itself are recognised by content hash and skipped.

use std::collections::{BTreeSet, HashMap};
use std::path::{Path, PathBuf};
use std::sync::mpsc::{channel, Receiver, RecvTimeoutError};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use notify::{RecursiveMode, Watcher};

use crate::index::Index;
use crate::vault::Vault;
use crate::Error;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum FsChange {
    /// A file exists (new or modified).
    Upsert(String),
    /// Nothing exists at this path any more (file or whole folder).
    Remove(String),
    /// Events were lost; the vault must be rescanned.
    Rescan,
}

/// Contents Tessella wrote itself, so the echo from the watcher is ignored.
#[derive(Clone, Default)]
pub struct OwnWrites(Arc<Mutex<HashMap<String, blake3::Hash>>>);

impl OwnWrites {
    pub fn note(&self, path: &str, content: &[u8]) {
        if let Ok(mut m) = self.0.lock() {
            m.insert(path.to_string(), blake3::hash(content));
        }
    }

    /// True (once) if the file currently holds the content we wrote.
    fn is_echo(&self, path: &str, current: &[u8]) -> bool {
        let Ok(mut m) = self.0.lock() else {
            return false;
        };
        match m.get(path) {
            Some(h) if *h == blake3::hash(current) => {
                m.remove(path);
                true
            }
            _ => false,
        }
    }
}

pub struct VaultWatcher {
    _watcher: notify::RecommendedWatcher,
    rx: Receiver<notify::Result<notify::Event>>,
    vault: Vault,
    pub own: OwnWrites,
}

/// True for vault-relative paths Tessella ignores (hidden files and folders,
/// our temporary files, node_modules).
pub fn ignored(rel: &str) -> bool {
    rel.split('/')
        .any(|seg| seg.starts_with('.') || seg == "node_modules")
}

impl VaultWatcher {
    pub fn start(vault: &Vault) -> Result<VaultWatcher, Error> {
        let (tx, rx) = channel();
        let mut w = notify::recommended_watcher(move |e| {
            let _ = tx.send(e);
        })
        .map_err(|e| Error::Other(format!("cannot watch the vault: {e}")))?;
        w.watch(vault.root(), RecursiveMode::Recursive)
            .map_err(|e| Error::Other(format!("cannot watch the vault: {e}")))?;
        Ok(VaultWatcher {
            _watcher: w,
            rx,
            vault: vault.clone(),
            own: OwnWrites::default(),
        })
    }

    fn rel(&self, p: &Path) -> Option<String> {
        let r = p.strip_prefix(self.vault.root()).ok()?;
        let s = r.to_str()?.replace('\\', "/");
        (!s.is_empty()).then_some(s)
    }

    /// Wait up to `wait` for changes, then let them settle for `settle`.
    pub fn poll(&self, wait: Duration, settle: Duration) -> Vec<FsChange> {
        let mut touched: BTreeSet<String> = BTreeSet::new();
        let mut rescan = false;
        let mut handle =
            |ev: notify::Result<notify::Event>, touched: &mut BTreeSet<String>| match ev {
                Ok(e) => {
                    if e.need_rescan() {
                        rescan = true;
                    }
                    if matches!(e.kind, notify::EventKind::Access(_)) {
                        return;
                    }
                    for p in &e.paths {
                        if let Some(r) = self.rel(p) {
                            if !ignored(&r) {
                                touched.insert(r);
                            }
                        }
                    }
                }
                Err(_) => rescan = true,
            };
        match self.rx.recv_timeout(wait) {
            Ok(e) => handle(e, &mut touched),
            Err(RecvTimeoutError::Timeout) => return Vec::new(),
            Err(RecvTimeoutError::Disconnected) => return vec![FsChange::Rescan],
        }
        let mut quiet_since = Instant::now();
        let hard_stop = Instant::now() + settle * 20;
        while quiet_since.elapsed() < settle && Instant::now() < hard_stop {
            match self.rx.recv_timeout(settle) {
                Ok(e) => {
                    handle(e, &mut touched);
                    quiet_since = Instant::now();
                }
                Err(RecvTimeoutError::Timeout) => break,
                Err(RecvTimeoutError::Disconnected) => break,
            }
        }
        if rescan {
            return vec![FsChange::Rescan];
        }
        let mut out = Vec::new();
        for r in touched {
            let abs: PathBuf = self.vault.root().join(&r);
            match std::fs::symlink_metadata(&abs) {
                Ok(md) if md.is_file() => {
                    let echo = std::fs::read(&abs)
                        .map(|c| self.own.is_echo(&r, &c))
                        .unwrap_or(false);
                    if !echo {
                        out.push(FsChange::Upsert(r));
                    }
                }
                Ok(md) if md.is_dir() => {
                    // A folder appeared (created, moved in): report its files.
                    for f in walkdir::WalkDir::new(&abs)
                        .follow_links(false)
                        .into_iter()
                        .flatten()
                    {
                        if f.file_type().is_file() {
                            if let Some(fr) = self.rel(f.path()) {
                                if !ignored(&fr) {
                                    out.push(FsChange::Upsert(fr));
                                }
                            }
                        }
                    }
                }
                Ok(_) => {}
                Err(_) => out.push(FsChange::Remove(r)),
            }
        }
        out.dedup();
        out
    }
}

impl Index {
    /// Apply watcher changes. Returns the paths whose index entry changed.
    pub fn apply_changes(&mut self, changes: &[FsChange]) -> Result<Vec<String>, Error> {
        let mut out = Vec::new();
        for c in changes {
            match c {
                FsChange::Upsert(p) => {
                    if self.upsert_file(p).is_ok() {
                        out.push(p.clone());
                    }
                }
                FsChange::Remove(p) => {
                    if self.file(p).is_some() {
                        self.remove_file(p);
                        out.push(p.clone());
                    }
                    let before = self.file_count();
                    self.remove_prefix(p);
                    if self.file_count() != before {
                        out.push(p.clone());
                    }
                }
                FsChange::Rescan => {
                    let disk = self.vault.list_files()?;
                    let on_disk: std::collections::HashSet<&str> =
                        disk.iter().map(|f| f.path.as_str()).collect();
                    let gone: Vec<String> = self
                        .files()
                        .filter(|f| !on_disk.contains(f.path.as_str()))
                        .map(|f| f.path.clone())
                        .collect();
                    for g in gone {
                        self.remove_file(&g);
                        out.push(g);
                    }
                    for f in &disk {
                        let stale = self
                            .file(&f.path)
                            .map(|o| o.size != f.size || o.mtime != f.mtime)
                            .unwrap_or(true);
                        if stale && self.upsert_file(&f.path).is_ok() {
                            out.push(f.path.clone());
                        }
                    }
                }
            }
        }
        Ok(out)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn wait_for(w: &VaultWatcher, pred: impl Fn(&[FsChange]) -> bool) -> Vec<FsChange> {
        let mut all = Vec::new();
        let t = Instant::now();
        while t.elapsed() < Duration::from_secs(10) {
            all.extend(w.poll(Duration::from_millis(500), Duration::from_millis(100)));
            if pred(&all) {
                break;
            }
        }
        all
    }

    #[test]
    fn sees_external_changes_but_not_own_writes() {
        let d = tempfile::tempdir().unwrap();
        fs::write(d.path().join("a.md"), "alpha [[b]]").unwrap();
        let vault = Vault::open(d.path()).unwrap();
        let mut idx = Index::build(vault.clone()).unwrap();
        let w = VaultWatcher::start(&vault).unwrap();

        fs::write(d.path().join("b.md"), "beta").unwrap();
        let ch = wait_for(&w, |c| c.contains(&FsChange::Upsert("b.md".into())));
        assert!(ch.contains(&FsChange::Upsert("b.md".into())), "{ch:?}");
        idx.apply_changes(&ch).unwrap();
        assert_eq!(idx.backlink_count("b.md"), 1);

        // our own atomic write is not reported (temp file is hidden, content is known)
        w.own.note("a.md", b"alpha edited");
        vault.write_atomic("a.md", b"alpha edited").unwrap();
        fs::create_dir_all(d.path().join("f/g")).unwrap();
        fs::write(d.path().join("f/g/c.md"), "gamma").unwrap();
        let ch = wait_for(&w, |c| c.contains(&FsChange::Upsert("f/g/c.md".into())));
        assert!(
            !ch.iter()
                .any(|c| matches!(c, FsChange::Upsert(p) if p == "a.md")),
            "{ch:?}"
        );
        assert!(!ch
            .iter()
            .any(|c| matches!(c, FsChange::Upsert(p) if p.contains(".tessella-tmp"))));
        idx.apply_changes(&ch).unwrap();
        assert!(idx.file("f/g/c.md").is_some());

        // removing a whole folder removes its files from the index
        fs::remove_dir_all(d.path().join("f")).unwrap();
        let ch = wait_for(&w, |c| c.iter().any(|x| matches!(x, FsChange::Remove(_))));
        idx.apply_changes(&ch).unwrap();
        assert!(idx.file("f/g/c.md").is_none(), "{ch:?}");

        // rescan reconciles everything
        fs::write(d.path().join("z.md"), "zeta").unwrap();
        idx.apply_changes(&[FsChange::Rescan]).unwrap();
        assert!(idx.file("z.md").is_some());
    }

    #[test]
    fn ignore_rules() {
        assert!(ignored(".git/config"));
        assert!(ignored("a/.hidden.md"));
        assert!(ignored("x/node_modules/y.md"));
        assert!(ignored(".a.md.tessella-tmp-1-2"));
        assert!(!ignored("a/b.md"));
        let own = OwnWrites::default();
        own.note("a.md", b"x");
        assert!(!own.is_echo("a.md", b"y"));
        assert!(own.is_echo("a.md", b"x"));
        assert!(!own.is_echo("a.md", b"x"));
    }
}
