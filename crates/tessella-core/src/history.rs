//! Built-in version history (file recovery), stored outside the vault in
//! `$XDG_DATA_HOME/tessella/vaults/<id>/history`:
//!
//! - `objects/ab/cdef…` — file contents, zstd-compressed, addressed by their
//!   BLAKE3 hash (identical contents are stored once);
//! - `log.jsonl` — one JSON line per version (append-only; a torn last line
//!   after a crash is ignored).
//!
//! `prune` thins old versions (all of the last hour, one per 10 minutes for a
//! day, one per day after that) and drops versions past the retention period,
//! always keeping the newest versions of every file.

use std::collections::{HashMap, HashSet};
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

use crate::vault::{self, Vault};
use crate::Error;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Reason {
    /// Saved from the editor.
    Edit,
    /// Changed by another program.
    External,
    /// Content just before Tessella deleted the file.
    BeforeDelete,
    /// The file was renamed or moved (no new content).
    Rename,
    /// Content just before a restore or a merge overwrote it.
    BeforeRestore,
    /// Content written by a restore.
    Restore,
    /// Content produced by a three-way merge.
    Merge,
    /// Content just before a refactoring (link update) rewrote it.
    BeforeRefactor,
    /// Content written by sync, from another device.
    Sync,
    /// Content just before sync overwrote or deleted it.
    BeforeSync,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Version {
    pub path: String,
    /// BLAKE3 hash (hex) of the content.
    pub hash: String,
    pub size: u64,
    /// Milliseconds since the Unix epoch.
    pub time: u64,
    pub reason: Reason,
    /// Previous path, for renames.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub from: Option<String>,
}

#[derive(Debug, Clone, Copy)]
pub struct Retention {
    /// Versions older than this are deleted (except the newest `keep_min`).
    pub keep_days: u64,
    /// Always keep at least this many versions of every file.
    pub keep_min: usize,
}

impl Default for Retention {
    fn default() -> Self {
        Retention {
            keep_days: 90,
            keep_min: 5,
        }
    }
}

#[derive(Debug, Default, Clone, PartialEq, Eq, Serialize)]
pub struct PruneStats {
    pub versions_removed: usize,
    pub objects_removed: usize,
    pub bytes_freed: u64,
}

pub struct History {
    dir: PathBuf,
    log: Vec<Version>,
}

pub fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn is_hex_hash(s: &str) -> bool {
    s.len() == 64
        && s.bytes()
            .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
}

impl History {
    /// Default history directory of a vault.
    pub fn default_dir(vault_root: &Path) -> Option<PathBuf> {
        crate::dirs::data_root().map(|d| {
            d.join("vaults")
                .join(crate::dirs::vault_id(vault_root))
                .join("history")
        })
    }

    /// Open (or create) a history directory.
    pub fn open(dir: impl AsRef<Path>) -> Result<History, Error> {
        let dir = dir.as_ref().to_path_buf();
        fs::create_dir_all(dir.join("objects"))?;
        let mut log = Vec::new();
        match fs::read_to_string(dir.join("log.jsonl")) {
            Ok(text) => {
                for line in text.lines() {
                    // Unreadable lines (torn write after a crash) are skipped.
                    if let Ok(v) = serde_json::from_str::<Version>(line) {
                        if is_hex_hash(&v.hash) && vault::normalize_rel(&v.path).is_ok() {
                            log.push(v);
                        }
                    }
                }
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => return Err(e.into()),
        }
        Ok(History { dir, log })
    }

    fn object_path(&self, hash: &str) -> PathBuf {
        self.dir.join("objects").join(&hash[..2]).join(&hash[2..])
    }

    fn append(&mut self, v: Version) -> Result<(), Error> {
        let mut line = serde_json::to_string(&v).map_err(|e| Error::Other(e.to_string()))?;
        line.push('\n');
        let mut f = OpenOptions::new()
            .create(true)
            .append(true)
            .open(self.dir.join("log.jsonl"))?;
        f.write_all(line.as_bytes())?;
        f.sync_data()?;
        self.log.push(v);
        Ok(())
    }

    fn store(&self, content: &[u8]) -> Result<String, Error> {
        let hash = blake3::hash(content).to_hex().to_string();
        let p = self.object_path(&hash);
        if !p.exists() {
            fs::create_dir_all(p.parent().expect("object dir"))?;
            let z = zstd::bulk::compress(content, 9).map_err(Error::Io)?;
            vault::atomic_write(&p, &z)?;
        }
        Ok(hash)
    }

    /// Newest version recorded under `path` (exact path, no rename following).
    pub fn latest(&self, path: &str) -> Option<&Version> {
        self.log.iter().rev().find(|v| v.path == path)
    }

    /// Record a version of `path`. Nothing is recorded when the content equals
    /// the newest version of that path. Returns the new version, if any.
    pub fn record(
        &mut self,
        path: &str,
        content: &[u8],
        reason: Reason,
    ) -> Result<Option<Version>, Error> {
        self.record_at(path, content, reason, now_ms())
    }

    pub fn record_at(
        &mut self,
        path: &str,
        content: &[u8],
        reason: Reason,
        time: u64,
    ) -> Result<Option<Version>, Error> {
        vault::normalize_rel(path)?;
        let hash = blake3::hash(content).to_hex().to_string();
        if self
            .latest(path)
            .map(|l| l.hash == hash && l.reason != Reason::Rename)
            .unwrap_or(false)
        {
            return Ok(None);
        }
        self.store(content)?;
        let v = Version {
            path: path.to_string(),
            hash,
            size: content.len() as u64,
            time,
            reason,
            from: None,
        };
        self.append(v.clone())?;
        Ok(Some(v))
    }

    /// Record that `from` was renamed to `to` (history follows the file).
    pub fn record_rename(&mut self, from: &str, to: &str) -> Result<(), Error> {
        vault::normalize_rel(to)?;
        let Some(last) = self.latest(from).cloned() else {
            return Ok(());
        };
        self.append(Version {
            path: to.to_string(),
            hash: last.hash,
            size: last.size,
            time: now_ms(),
            reason: Reason::Rename,
            from: Some(from.to_string()),
        })
    }

    /// Versions of a file, newest first, following renames back in time.
    pub fn versions(&self, path: &str) -> Vec<&Version> {
        let mut out = Vec::new();
        let mut current = path.to_string();
        let mut seen: HashSet<String> = HashSet::new();
        let mut i = self.log.len();
        while i > 0 {
            i -= 1;
            let v = &self.log[i];
            if v.path != current {
                continue;
            }
            if v.reason == Reason::Rename {
                if let Some(f) = &v.from {
                    if !seen.insert(f.clone()) {
                        break; // a → b → a loops
                    }
                    current = f.clone();
                }
                continue;
            }
            out.push(v);
        }
        out
    }

    /// Content of a version (verified against its hash).
    pub fn read(&self, v: &Version) -> Result<Vec<u8>, Error> {
        if !is_hex_hash(&v.hash) {
            return Err(Error::Other("invalid version".into()));
        }
        let z = fs::read(self.object_path(&v.hash))?;
        let data = zstd::bulk::decompress(&z, (v.size as usize).max(1))
            .map_err(|_| Error::Other("history object is damaged".into()))?;
        if blake3::hash(&data).to_hex().as_str() != v.hash {
            return Err(Error::Other("history object is damaged".into()));
        }
        Ok(data)
    }

    /// Restore a version into the vault. The current content is recorded first,
    /// so a restore can itself be undone.
    pub fn restore(&mut self, vault: &Vault, v: &Version, to_path: &str) -> Result<(), Error> {
        let data = self.read(v)?;
        if vault.exists(to_path) {
            let current = vault.read(to_path)?;
            self.record(to_path, &current, Reason::BeforeRestore)?;
        }
        vault.write_atomic(to_path, &data)?;
        self.record(to_path, &data, Reason::Restore)?;
        Ok(())
    }

    /// Paths that have at least one version, sorted (for "recover deleted files").
    pub fn paths(&self) -> Vec<&str> {
        let mut v: Vec<&str> = self.log.iter().map(|x| x.path.as_str()).collect();
        v.sort_unstable();
        v.dedup();
        v
    }

    pub fn len(&self) -> usize {
        self.log.len()
    }

    pub fn is_empty(&self) -> bool {
        self.log.is_empty()
    }

    /// Thin out and expire old versions, then delete unreferenced objects.
    pub fn prune(&mut self, policy: Retention, now: u64) -> Result<PruneStats, Error> {
        const HOUR: u64 = 3_600_000;
        const DAY: u64 = 24 * HOUR;
        let mut keep = vec![false; self.log.len()];
        let mut by_path: HashMap<&str, Vec<usize>> = HashMap::new();
        for (i, v) in self.log.iter().enumerate() {
            by_path.entry(v.path.as_str()).or_default().push(i);
        }
        for idxs in by_path.values() {
            let mut buckets: HashSet<(u8, u64)> = HashSet::new();
            let mut kept_content = 0usize;
            for &i in idxs.iter().rev() {
                let v = &self.log[i];
                let age = now.saturating_sub(v.time);
                // Rename records are tiny and needed to follow history.
                let k = if v.reason == Reason::Rename || kept_content < policy.keep_min {
                    true
                } else if age > policy.keep_days * DAY {
                    false
                } else if age <= HOUR {
                    true
                } else if age <= DAY {
                    buckets.insert((1, v.time / (10 * 60_000)))
                } else {
                    buckets.insert((2, v.time / DAY))
                };
                if k {
                    keep[i] = true;
                    if v.reason != Reason::Rename {
                        kept_content += 1;
                    }
                }
            }
        }
        let mut stats = PruneStats::default();
        let old = std::mem::take(&mut self.log);
        let mut removed_hashes: HashSet<String> = HashSet::new();
        for (v, k) in old.into_iter().zip(keep) {
            if k {
                self.log.push(v);
            } else {
                stats.versions_removed += 1;
                removed_hashes.insert(v.hash);
            }
        }
        if stats.versions_removed > 0 {
            let mut text = String::new();
            for v in &self.log {
                text.push_str(&serde_json::to_string(v).map_err(|e| Error::Other(e.to_string()))?);
                text.push('\n');
            }
            vault::atomic_write(&self.dir.join("log.jsonl"), text.as_bytes())?;
        }
        let live: HashSet<&str> = self.log.iter().map(|v| v.hash.as_str()).collect();
        for h in removed_hashes {
            if !live.contains(h.as_str()) {
                let p = self.object_path(&h);
                if let Ok(md) = fs::metadata(&p) {
                    if fs::remove_file(&p).is_ok() {
                        stats.objects_removed += 1;
                        stats.bytes_freed += md.len();
                    }
                }
            }
        }
        Ok(stats)
    }
}

/// One hunk of a line diff.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct DiffHunk {
    /// 1-based first line in the old text, and number of lines.
    pub old_start: usize,
    pub old_len: usize,
    pub new_start: usize,
    pub new_len: usize,
    pub lines: Vec<DiffLine>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", content = "text", rename_all = "lowercase")]
pub enum DiffLine {
    Context(String),
    Delete(String),
    Insert(String),
}

/// Line diff between two versions (3 lines of context).
pub fn diff(old: &str, new: &str) -> Vec<DiffHunk> {
    let patch = diffy::create_patch(old, new);
    patch
        .hunks()
        .iter()
        .map(|h| DiffHunk {
            old_start: h.old_range().start(),
            old_len: h.old_range().len(),
            new_start: h.new_range().start(),
            new_len: h.new_range().len(),
            lines: h
                .lines()
                .iter()
                .map(|l| match l {
                    diffy::Line::Context(s) => DiffLine::Context(s.to_string()),
                    diffy::Line::Delete(s) => DiffLine::Delete(s.to_string()),
                    diffy::Line::Insert(s) => DiffLine::Insert(s.to_string()),
                })
                .collect(),
        })
        .collect()
}

/// Unified diff text (for export or the command line).
pub fn unified_diff(old: &str, new: &str) -> String {
    diffy::create_patch(old, new).to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn record_dedupe_read_restore() {
        let h = tempfile::tempdir().unwrap();
        let v = tempfile::tempdir().unwrap();
        let vault = Vault::open(v.path()).unwrap();
        let mut hist = History::open(h.path()).unwrap();
        assert!(hist.is_empty());
        let a = hist.record("n.md", b"one", Reason::Edit).unwrap().unwrap();
        assert!(hist.record("n.md", b"one", Reason::Edit).unwrap().is_none());
        hist.record("n.md", b"two", Reason::External)
            .unwrap()
            .unwrap();
        assert_eq!(hist.versions("n.md").len(), 2);
        assert_eq!(hist.read(&a).unwrap(), b"one");
        vault.write_atomic("n.md", b"three").unwrap();
        hist.restore(&vault, &a, "n.md").unwrap();
        assert_eq!(vault.read("n.md").unwrap(), b"one");
        let vs: Vec<(Reason, Vec<u8>)> = hist
            .versions("n.md")
            .iter()
            .map(|x| (x.reason, hist.read(x).unwrap()))
            .collect();
        assert_eq!(vs[0], (Reason::Restore, b"one".to_vec()));
        assert_eq!(vs[1], (Reason::BeforeRestore, b"three".to_vec()));
        // reopening reads the log back; a torn last line is ignored
        let mut f = OpenOptions::new()
            .append(true)
            .open(h.path().join("log.jsonl"))
            .unwrap();
        f.write_all(b"{\"path\":\"n.md\",\"ha").unwrap();
        let hist2 = History::open(h.path()).unwrap();
        assert_eq!(hist2.versions("n.md").len(), 4);
        assert_eq!(hist2.paths(), vec!["n.md"]);
        assert!(hist.record("../x.md", b"x", Reason::Edit).is_err());
    }

    #[test]
    fn renames_are_followed_and_damage_detected() {
        let h = tempfile::tempdir().unwrap();
        let mut hist = History::open(h.path()).unwrap();
        hist.record("a.md", b"v1", Reason::Edit).unwrap();
        hist.record_rename("a.md", "b.md").unwrap();
        hist.record("b.md", b"v2", Reason::Edit).unwrap();
        hist.record_rename("b.md", "a.md").unwrap();
        let vs: Vec<&str> = hist
            .versions("a.md")
            .iter()
            .map(|v| v.path.as_str())
            .collect();
        assert_eq!(vs, vec!["b.md", "a.md"]);
        assert_eq!(hist.latest("a.md").unwrap().reason, Reason::Rename);
        // the same content after a rename is still recorded under the new name
        assert!(hist.record("a.md", b"v2", Reason::Edit).unwrap().is_some());
        let v = hist.versions("a.md")[0].clone();
        let p = hist.object_path(&v.hash);
        fs::write(&p, b"garbage").unwrap();
        assert!(hist.read(&v).is_err());
        hist.record_rename("nothing.md", "x.md").unwrap();
        assert!(hist.versions("x.md").is_empty());
    }

    #[test]
    fn prune_policy() {
        let h = tempfile::tempdir().unwrap();
        let mut hist = History::open(h.path()).unwrap();
        let day = 86_400_000u64;
        let now = 1_000 * day;
        // one version every 5 minutes for 3 days, and a very old one
        hist.record_at("n.md", b"ancient", Reason::Edit, now - 200 * day)
            .unwrap();
        let mut t = now - 3 * day;
        let mut i = 0;
        while t <= now {
            hist.record_at("n.md", format!("v{i}").as_bytes(), Reason::Edit, t)
                .unwrap();
            t += 5 * 60_000;
            i += 1;
        }
        hist.record_at(
            "other.md",
            b"old but only one",
            Reason::Edit,
            now - 300 * day,
        )
        .unwrap();
        let before = hist.len();
        let st = hist
            .prune(
                Retention {
                    keep_days: 90,
                    keep_min: 5,
                },
                now,
            )
            .unwrap();
        assert!(st.versions_removed > 0 && st.objects_removed == st.versions_removed);
        let n = hist.versions("n.md");
        // last hour: 13 versions (every 5 min, inclusive); the day: ~1 per 10 min; older days: 1 per day
        let last_hour = n.iter().filter(|v| now - v.time <= 3_600_000).count();
        assert_eq!(last_hour, 13);
        assert!(n.iter().all(|v| now - v.time <= 90 * day));
        assert!(n.len() < before / 2);
        assert_eq!(
            hist.versions("other.md").len(),
            1,
            "keep_min protects the only version"
        );
        let reopened = History::open(h.path()).unwrap();
        assert_eq!(reopened.len(), hist.len());
        for v in hist.versions("n.md") {
            assert!(hist.read(v).is_ok());
        }
        assert_eq!(
            hist.prune(Retention::default(), now)
                .unwrap()
                .versions_removed,
            0
        );
    }

    #[test]
    fn diffs() {
        let hunks = diff("a\nb\nc\n", "a\nB\nc\nd\n");
        assert_eq!(hunks.len(), 1);
        assert_eq!(hunks[0].old_start, 1);
        assert!(hunks[0].lines.contains(&DiffLine::Delete("b\n".into())));
        assert!(hunks[0].lines.contains(&DiffLine::Insert("B\n".into())));
        assert!(unified_diff("a\n", "b\n").contains("-a\n+b\n"));
        assert!(diff("same", "same").is_empty());
        assert!(History::default_dir(Path::new("/v"))
            .map(|p| p.ends_with("history"))
            .unwrap_or(true));
    }
}
