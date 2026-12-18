//! One device's side of a synced vault: its own log of entries, the version
//! of each file it last wrote or read, and the cycle that turns disk changes
//! into entries and entries into files.
//!
//! A cycle:
//! 1. read entries that reached the local log since the last cycle (pushed
//!    by a peer), and pull from each remote;
//! 2. scan the vault: each file that differs from the version last applied
//!    becomes a new entry whose parent is that version;
//! 3. for each path with more than one head, make the merge entry;
//! 4. write each file whose head is not the version on disk, unless the file
//!    changed meanwhile (the next cycle merges that change);
//! 5. push to each remote.

use std::collections::{BTreeSet, HashMap, HashSet, VecDeque};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use serde::{Deserialize, Serialize};
use tessella_core::merge::{conflict_copy_name, merge3, MergeResult};
use tessella_core::vault::{atomic_write, is_ignored_name, mtime_ms, normalize_rel};

use crate::client::{Remote, PUSH_BYTES};
use crate::entry::{id_hex, Entry, EntryId};
use crate::keys::{Keys, VaultInfo};
use crate::log::Log;
use crate::server::{VaultStore, PULL_BYTES};
use crate::{now_ms, Error};

/// What the cycle learns about each entry, without its content.
#[derive(Debug, Clone)]
struct Meta {
    parents: Vec<EntryId>,
    gen: u64,
    deleted: bool,
    hash: String,
    seq: u64,
    device: String,
    time: u64,
    /// For a deletion made by a rename, where the file went.
    moved: Option<String>,
}

/// The version of a file this device last wrote or read, and what the file
/// looked like then.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
struct Applied {
    id: String,
    hash: String,
    mtime: u64,
    size: u64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
struct Cursor {
    /// Last sequence number pulled from the remote.
    pulled: u64,
    /// Local entries up to this sequence number were pushed.
    pushed: u64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
struct State {
    device: String,
    /// Random, stable id of this device; names it on the local network.
    #[serde(default)]
    id: String,
    applied: HashMap<String, Applied>,
    remotes: HashMap<String, Cursor>,
    /// When the log was last compacted (ms since the epoch), 0 if never.
    #[serde(default)]
    compacted_at: u64,
    /// Version of the entry format this state was written with.
    #[serde(default)]
    format: u32,
}

/// 2: renames travel as one entry. A device of format 1 refused those
/// entries as unreadable and moved its cursors past them, so it reads every
/// remote again once.
const STATE_FORMAT: u32 = 2;

/// Called around every change the sync makes to the vault, so that the app
/// can keep history and tell its watcher that the write is its own.
pub trait Hooks {
    /// Before `path` is written or deleted: `old` is what is on disk now
    /// (`None` for a new file), `new` what will be there (`None` to delete).
    fn before_change(&mut self, _path: &str, _old: Option<&[u8]>, _new: Option<&[u8]>) {}
    /// After `path` was written (`Some`) or deleted (`None`).
    fn changed(&mut self, _path: &str, _new: Option<&[u8]>) {}
    /// Files and folders the app moved since the last cycle (from, to), so
    /// that a file moved and then edited before the cycle is still seen as
    /// moved. Moves made outside the app are found by their content.
    fn moves(&mut self) -> Vec<(String, String)> {
        Vec::new()
    }
}

/// Plaintext held before new entries are sealed and stored.
const SCAN_BATCH_BYTES: usize = 8 * 1024 * 1024;

pub struct NoHooks;
impl Hooks for NoHooks {}

/// What a cycle did.
#[derive(Debug, Default, Clone, Serialize, PartialEq, Eq)]
pub struct Report {
    /// New versions made from changes on this device.
    pub local_changes: usize,
    pub pulled: usize,
    pub pushed: usize,
    /// Files written or deleted in the vault.
    pub written: Vec<String>,
    pub deleted: Vec<String>,
    /// Files moved in the vault (renamed or put in another folder): from, to.
    pub moved: Vec<(String, String)>,
    /// Paths whose concurrent versions merged cleanly.
    pub merged: Vec<String>,
    /// Paths with concurrent versions that could not merge, and the copy that
    /// holds the other version.
    pub conflicts: Vec<(String, String)>,
    /// Files left for the next cycle because they changed during this one.
    pub deferred: Vec<String>,
    /// Entries a remote sent that these keys cannot open; they are ignored.
    pub bad_entries: usize,
    /// Remotes that failed, with the reason.
    pub errors: Vec<(String, String)>,
}

/// What a compaction removed.
#[derive(Debug, Default, Clone, Serialize, PartialEq, Eq)]
pub struct Compaction {
    /// Entries removed from this device's log.
    pub removed: usize,
    pub bytes_before: u64,
    pub bytes_after: u64,
}

/// The remote that is asked to forget what this device compacted away. Peers
/// on the local network compact their own logs.
const FORGET_REMOTE: &str = "server";
/// Ids sent in one request to forget.
const FORGET_BATCH: usize = 32_768;

/// Refuse to delete more than this share of the vault in one cycle, unless
/// asked: a missing disk or folder looks like a mass deletion.
const MASS_DELETE: f64 = 0.5;
const MASS_DELETE_MIN: usize = 20;

pub struct Device {
    dir: PathBuf,
    keys: Keys,
    pub info: VaultInfo,
    store: Arc<VaultStore>,
    metas: HashMap<EntryId, Meta>,
    by_path: HashMap<String, Vec<EntryId>>,
    has_child: HashSet<EntryId>,
    indexed: u64,
    state: State,
    state_dirty: bool,
    /// Paths with entries that the last cycles did not resolve yet.
    touched: BTreeSet<String>,
    pub allow_mass_delete: bool,
}

impl Device {
    /// Set up a device for a vault in `dir` (outside the vault).
    pub fn create(
        dir: &Path,
        info: VaultInfo,
        keys: Keys,
        device_name: &str,
    ) -> Result<Device, Error> {
        keys.check(&info)?;
        fs::create_dir_all(dir)?;
        write_private(&dir.join("keys"), &keys.to_bytes())?;
        let bytes = serde_json::to_vec_pretty(&info).map_err(|e| Error::Protocol(e.to_string()))?;
        atomic_write(&dir.join("vault.json"), &bytes).map_err(core_err)?;
        let state = State {
            device: device_name.to_string(),
            id: random_id(),
            format: STATE_FORMAT,
            ..State::default()
        };
        let s = serde_json::to_vec(&state).map_err(|e| Error::Protocol(e.to_string()))?;
        atomic_write(&dir.join("state.json"), &s).map_err(core_err)?;
        Device::open(dir)
    }

    /// Open a device set up before.
    pub fn open(dir: &Path) -> Result<Device, Error> {
        let info: VaultInfo = serde_json::from_slice(&fs::read(dir.join("vault.json"))?)
            .map_err(|e| Error::Damaged(e.to_string()))?;
        let keys = Keys::from_bytes(&fs::read(dir.join("keys"))?)?;
        keys.check(&info)?;
        let mut state: State = match fs::read(dir.join("state.json")) {
            Ok(b) => serde_json::from_slice(&b).map_err(|e| Error::Damaged(e.to_string()))?,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => State::default(),
            Err(e) => return Err(e.into()),
        };
        let new_id = state.id.is_empty();
        if new_id {
            state.id = random_id();
        }
        let upgraded = state.format < STATE_FORMAT;
        if upgraded {
            for c in state.remotes.values_mut() {
                c.pulled = 0;
            }
            state.format = STATE_FORMAT;
        }
        let log = Log::open(&dir.join("entries.log"))?;
        let store = Arc::new(VaultStore::open(info.clone(), log)?);
        let mut d = Device {
            dir: dir.to_path_buf(),
            keys,
            info,
            store,
            metas: HashMap::new(),
            by_path: HashMap::new(),
            has_child: HashSet::new(),
            indexed: 0,
            state,
            state_dirty: new_id || upgraded,
            touched: BTreeSet::new(),
            allow_mass_delete: false,
        };
        d.refresh()?;
        // After a restart, check every path once.
        d.touched = d.by_path.keys().cloned().collect();
        Ok(d)
    }

    /// The log, shared with the peer server.
    pub fn store(&self) -> Arc<VaultStore> {
        self.store.clone()
    }

    pub fn keys(&self) -> &Keys {
        &self.keys
    }

    pub fn dir(&self) -> &Path {
        &self.dir
    }

    /// Random id of this device, stable across restarts.
    pub fn device_id(&self) -> &str {
        &self.state.id
    }

    pub fn device_name(&self) -> &str {
        &self.state.device
    }

    pub fn entry_count(&self) -> u64 {
        self.store.count()
    }

    /// Read entries that reached the log since the last call.
    fn refresh(&mut self) -> Result<usize, Error> {
        let mut n = 0;
        loop {
            let batch = {
                let log = self.store.log.lock().unwrap();
                if self.indexed >= log.len() {
                    break;
                }
                log.read_after(self.indexed, PULL_BYTES)?
            };
            for (seq, id, blob) in batch {
                self.indexed = seq;
                // Entries in our own log were checked before they were stored.
                let Ok(e) = Entry::open(&self.keys, &id, &blob) else {
                    continue;
                };
                self.index(e, seq);
                n += 1;
            }
        }
        Ok(n)
    }

    fn index(&mut self, e: Entry, seq: u64) {
        if self.metas.contains_key(&e.id) {
            return;
        }
        for p in &e.header.parents {
            self.has_child.insert(*p);
        }
        self.by_path
            .entry(e.header.path.clone())
            .or_default()
            .push(e.id);
        self.touched.insert(e.header.path.clone());
        self.metas.insert(
            e.id,
            Meta {
                parents: e.header.parents,
                gen: e.header.gen,
                deleted: e.header.deleted,
                hash: e.header.hash,
                seq,
                device: e.header.device,
                time: e.header.time,
                moved: e.header.moved,
            },
        );
    }

    /// Store entries this device made.
    fn add(&mut self, entries: Vec<Entry>) -> Result<(), Error> {
        if entries.is_empty() {
            return Ok(());
        }
        let sealed: Vec<(EntryId, Vec<u8>)> = entries
            .iter()
            .map(|e| Ok((e.id, e.seal(&self.keys)?)))
            .collect::<Result<_, Error>>()?;
        self.store
            .log
            .lock()
            .unwrap()
            .append(sealed.iter().map(|(id, b)| (*id, &b[..])))?;
        self.refresh()?;
        Ok(())
    }

    fn content(&self, id: &EntryId) -> Result<Vec<u8>, Error> {
        let seq = self.metas.get(id).ok_or(Error::NotFound)?.seq;
        let (_, blob) = self.store.log.lock().unwrap().get(seq)?;
        Ok(Entry::open(&self.keys, id, &blob)?.content)
    }

    fn heads(&self, path: &str) -> Vec<EntryId> {
        let mut h: Vec<EntryId> = self
            .by_path
            .get(path)
            .map(|ids| {
                ids.iter()
                    .filter(|i| !self.has_child.contains(*i))
                    .copied()
                    .collect()
            })
            .unwrap_or_default();
        h.sort();
        h
    }

    /// The deepest version both `a` and `b` descend from.
    fn common_ancestor(&self, a: &EntryId, b: &EntryId) -> Option<EntryId> {
        let ancestors = |start: &EntryId| {
            let mut seen = HashSet::new();
            let mut q = VecDeque::from([*start]);
            while let Some(x) = q.pop_front() {
                if seen.insert(x) {
                    if let Some(m) = self.metas.get(&x) {
                        q.extend(m.parents.iter().copied());
                    }
                }
            }
            seen
        };
        let aa = ancestors(a);
        let bb = ancestors(b);
        aa.intersection(&bb)
            .filter_map(|x| self.metas.get(x).map(|m| (m.gen, std::cmp::Reverse(*x))))
            .max()
            .map(|(_, std::cmp::Reverse(x))| x)
    }

    /// Run one cycle against `remotes` (each with a stable key for its
    /// cursor).
    pub fn sync(
        &mut self,
        root: &Path,
        remotes: &[(String, &dyn Remote)],
        hooks: &mut dyn Hooks,
    ) -> Result<Report, Error> {
        let mut report = Report::default();
        if !root.is_dir() {
            return Err(Error::Protocol(format!(
                "{} is not a folder",
                root.display()
            )));
        }
        self.refresh()?;
        let mut known: HashMap<String, HashSet<EntryId>> = HashMap::new();
        for (key, remote) in remotes {
            match self.pull(key, *remote, &mut report) {
                Ok(ids) => {
                    known.insert(key.clone(), ids);
                }
                Err(e) => report.errors.push((remote.name(), e.to_string())),
            }
        }
        self.refresh()?;
        let hints = hooks.moves();
        self.scan(root, &hints, &mut report)?;
        self.resolve(&mut report)?;
        self.apply(root, hooks, &mut report)?;
        for (key, remote) in remotes {
            if report.errors.iter().any(|(n, _)| *n == remote.name()) {
                continue;
            }
            let empty = HashSet::new();
            if let Err(e) = self.push(key, *remote, known.get(key).unwrap_or(&empty), &mut report) {
                report.errors.push((remote.name(), e.to_string()));
            } else if key == FORGET_REMOTE {
                if let Err(e) = self.send_forgets(*remote) {
                    report.errors.push((remote.name(), e.to_string()));
                }
            }
        }
        self.save()?;
        Ok(report)
    }

    fn forget_path(&self) -> PathBuf {
        self.dir.join("forget.pending")
    }

    /// Ask the server to drop what this device compacted away. An older
    /// server that does not know the request keeps them.
    fn send_forgets(&mut self, remote: &dyn Remote) -> Result<(), Error> {
        let path = self.forget_path();
        let bytes = match fs::read(&path) {
            Ok(b) => b,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
            Err(e) => return Err(e.into()),
        };
        let ids: Vec<EntryId> = bytes
            .chunks_exact(16)
            .map(|c| c.try_into().unwrap())
            .collect();
        for chunk in ids.chunks(FORGET_BATCH) {
            match remote.forget(chunk) {
                Ok(()) | Err(Error::NotFound) => {}
                Err(e) => return Err(e),
            }
        }
        fs::remove_file(&path)?;
        Ok(())
    }

    /// When the log was last compacted (ms since the epoch), 0 if never.
    pub fn compacted_at(&self) -> u64 {
        self.state.compacted_at
    }

    /// Remove from the log the versions older than `retention_ms` that no
    /// file needs any more. Kept, whatever their age: the newest version of
    /// every path (its heads), the version each file on disk was written
    /// from, every version of a path whose concurrent versions are not merged
    /// yet, and every version newer than one kept (so that what is kept never
    /// looks like the newest version after a restart). The server is asked to
    /// do the same at the next cycle.
    pub fn compact(&mut self, retention_ms: u64) -> Result<Compaction, Error> {
        self.refresh()?;
        let now = now_ms();
        let applied: HashSet<EntryId> = self
            .state
            .applied
            .values()
            .filter_map(|a| crate::entry::id_from_hex(&a.id))
            .collect();
        let mut keep: HashSet<EntryId> = HashSet::new();
        let mut children: HashMap<EntryId, Vec<EntryId>> = HashMap::new();
        for ids in self.by_path.values() {
            let open = ids.iter().filter(|i| !self.has_child.contains(*i)).count() > 1;
            for id in ids {
                let m = &self.metas[id];
                for p in &m.parents {
                    children.entry(*p).or_default().push(*id);
                }
                if open
                    || !self.has_child.contains(id)
                    || applied.contains(id)
                    || now.saturating_sub(m.time) <= retention_ms
                {
                    keep.insert(*id);
                }
            }
        }
        // Everything that descends from a kept version is kept too.
        let mut stack: Vec<EntryId> = keep.iter().copied().collect();
        while let Some(x) = stack.pop() {
            if let Some(cs) = children.get(&x) {
                for c in cs {
                    if keep.insert(*c) {
                        stack.push(*c);
                    }
                }
            }
        }
        let drop: HashSet<EntryId> = self
            .metas
            .keys()
            .filter(|i| !keep.contains(*i))
            .copied()
            .collect();
        let bytes_before = self.store.log.lock().unwrap().bytes();
        let mut removed = 0;
        if !drop.is_empty() {
            removed = self
                .store
                .log
                .lock()
                .unwrap()
                .compact(|i| !drop.contains(i))?;
            // The log always keeps its last record; anything it kept stays known.
            let left: HashSet<EntryId> = {
                let log = self.store.log.lock().unwrap();
                drop.iter()
                    .filter(|i| log.seq_of(i).is_some())
                    .copied()
                    .collect()
            };
            let gone: Vec<EntryId> = drop
                .iter()
                .filter(|i| !left.contains(*i))
                .copied()
                .collect();
            for id in &gone {
                self.metas.remove(id);
                self.has_child.remove(id);
            }
            for ids in self.by_path.values_mut() {
                ids.retain(|i| self.metas.contains_key(i));
            }
            self.by_path.retain(|_, ids| !ids.is_empty());
            // Queue the ids for the server, after any not sent yet.
            let mut pending = fs::read(self.forget_path()).unwrap_or_default();
            for id in &gone {
                pending.extend_from_slice(id);
            }
            atomic_write(&self.forget_path(), &pending).map_err(core_err)?;
        }
        let bytes_after = self.store.log.lock().unwrap().bytes();
        self.state.compacted_at = now;
        self.state_dirty = true;
        self.save()?;
        Ok(Compaction {
            removed,
            bytes_before,
            bytes_after,
        })
    }

    /// Turn changes on disk into entries.
    fn scan(
        &mut self,
        root: &Path,
        hints: &[(String, String)],
        report: &mut Report,
    ) -> Result<(), Error> {
        let (files, unreadable) = walk(root);
        let mut new = Vec::new();
        let mut pending = 0usize;
        let seen: HashSet<&str> = files.iter().map(|(rel, _)| rel.as_str()).collect();
        let now = now_ms();
        // Check for a mass deletion before anything is stored.
        let gone: Vec<String> = self
            .state
            .applied
            .keys()
            .filter(|p| !seen.contains(p.as_str()))
            .filter(|p| !unreadable.iter().any(|u| p.starts_with(u.as_str())))
            .filter(|p| {
                // Applied deletions are kept with an empty hash.
                !self.state.applied[*p].hash.is_empty()
            })
            .cloned()
            .collect();
        // A file gone from one path and a new file with the same content at
        // another: a move (a rename, or another folder). Only files of a size
        // that went missing are read here.
        let moves = if gone.is_empty() {
            HashMap::new()
        } else {
            self.find_moves(root, &files, &gone, hints)
        };
        let live = self
            .state
            .applied
            .values()
            .filter(|a| !a.hash.is_empty())
            .count();
        let deleted = gone.len() - moves.len();
        if !self.allow_mass_delete
            && deleted >= MASS_DELETE_MIN
            && deleted as f64 > live as f64 * MASS_DELETE
        {
            return Err(Error::MassDelete {
                missing: deleted,
                total: live,
            });
        }
        for (rel, md) in &files {
            let applied = self.state.applied.get(rel).cloned();
            if let Some(a) = &applied {
                if a.mtime == mtime_ms(md) && a.size == md.len() {
                    continue;
                }
            }
            let Ok(bytes) = fs::read(root.join(rel)) else {
                continue;
            };
            let hash = blake3::hash(&bytes).to_hex().to_string();
            if applied.is_none() {
                // A file this device never synced that matches a version it
                // already has (the same vault copied by hand, say): adopt it.
                let same = self.heads(rel).into_iter().find(|h| {
                    let m = &self.metas[h];
                    !m.deleted && m.hash == hash
                });
                if let Some(h) = same {
                    self.state.applied.insert(
                        rel.clone(),
                        Applied {
                            id: id_hex(&h),
                            hash,
                            mtime: mtime_ms(md),
                            size: md.len(),
                        },
                    );
                    self.state_dirty = true;
                    continue;
                }
            }
            match &applied {
                Some(a) if a.hash == hash => {
                    self.state.applied.insert(
                        rel.clone(),
                        Applied {
                            mtime: mtime_ms(md),
                            size: md.len(),
                            ..a.clone()
                        },
                    );
                    self.state_dirty = true;
                }
                _ => {
                    // A moved file continues the history of where it was, so
                    // an edit made there on another device can follow it.
                    let from = moves.iter().find(|(_, to)| *to == rel).map(|(g, _)| g);
                    let parents = match (&applied, from) {
                        (Some(a), _) => self.parent(&a.id),
                        (None, Some(g)) => self.parent(&self.state.applied[g].id),
                        (None, None) => Vec::new(),
                    };
                    let e = Entry::new(
                        &self.keys,
                        rel,
                        parents,
                        bytes,
                        false,
                        &self.state.device,
                        now,
                    );
                    self.state.applied.insert(
                        rel.clone(),
                        Applied {
                            id: id_hex(&e.id),
                            hash,
                            mtime: mtime_ms(md),
                            size: md.len(),
                        },
                    );
                    self.state_dirty = true;
                    pending += e.content.len();
                    new.push(e);
                    if pending >= SCAN_BATCH_BYTES {
                        // Seal and store as it goes, so a first sync of a
                        // large vault never holds the whole vault in memory.
                        report.local_changes += new.len();
                        self.add(std::mem::take(&mut new))?;
                        pending = 0;
                    }
                }
            }
        }
        for rel in gone {
            let a = self.state.applied[&rel].clone();
            let mut e = Entry::new(
                &self.keys,
                &rel,
                self.parent(&a.id),
                Vec::new(),
                true,
                &self.state.device,
                now,
            );
            if let Some(to) = moves.get(&rel) {
                e = e.moved_to(&self.keys, to);
            }
            self.state.applied.insert(
                rel,
                Applied {
                    id: id_hex(&e.id),
                    hash: String::new(),
                    mtime: 0,
                    size: 0,
                },
            );
            self.state_dirty = true;
            new.push(e);
        }
        report.local_changes += new.len();
        self.add(new)
    }

    /// Pairs each missing file with the one new file holding the same bytes,
    /// when there is exactly one on each side.
    fn find_moves(
        &self,
        root: &Path,
        files: &[(String, fs::Metadata)],
        gone: &[String],
        hints: &[(String, String)],
    ) -> HashMap<String, String> {
        // Moves the app made, first: a file or a whole folder.
        let new: HashSet<&str> = files
            .iter()
            .map(|(rel, _)| rel.as_str())
            .filter(|rel| !self.state.applied.contains_key(*rel))
            .collect();
        let mut out: HashMap<String, String> = HashMap::new();
        for g in gone {
            for (from, to) in hints.iter().rev() {
                let target = if g == from {
                    Some(to.clone())
                } else {
                    g.strip_prefix(from.as_str())
                        .and_then(|rest| rest.strip_prefix('/'))
                        .map(|rest| format!("{to}/{rest}"))
                };
                if let Some(t) = target.filter(|t| new.contains(t.as_str())) {
                    out.insert(g.clone(), t);
                    break;
                }
            }
        }
        let taken: HashSet<String> = out.values().cloned().collect();
        let gone: Vec<&String> = gone.iter().filter(|g| !out.contains_key(*g)).collect();
        let mut by_hash: HashMap<&str, Vec<&String>> = HashMap::new();
        let mut sizes = HashSet::new();
        for g in &gone {
            let a = &self.state.applied[*g];
            by_hash.entry(a.hash.as_str()).or_default().push(g);
            sizes.insert(a.size);
        }
        let mut found: HashMap<String, Vec<String>> = HashMap::new();
        for (rel, md) in files {
            if self.state.applied.contains_key(rel)
                || taken.contains(rel)
                || !sizes.contains(&md.len())
            {
                continue;
            }
            let Ok(bytes) = fs::read(root.join(rel)) else {
                continue;
            };
            let hash = blake3::hash(&bytes).to_hex().to_string();
            if let Some(gs) = by_hash.get(hash.as_str()) {
                if gs.len() == 1 {
                    found
                        .entry(gs[0].to_string())
                        .or_default()
                        .push(rel.clone());
                }
            }
        }
        out.extend(
            found
                .into_iter()
                .filter(|(_, to)| to.len() == 1)
                .map(|(g, mut to)| (g, to.pop().unwrap())),
        );
        out
    }

    fn parent(&self, hex: &str) -> Vec<(EntryId, u64)> {
        crate::entry::id_from_hex(hex)
            .and_then(|id| self.metas.get(&id).map(|m| vec![(id, m.gen)]))
            .unwrap_or_default()
    }

    fn pull(
        &mut self,
        key: &str,
        remote: &dyn Remote,
        report: &mut Report,
    ) -> Result<HashSet<EntryId>, Error> {
        let mut cursor = self.state.remotes.get(key).cloned().unwrap_or_default();
        let mut ids = HashSet::new();
        loop {
            let (batch, count) = remote.pull(cursor.pulled, PULL_BYTES)?;
            // After a push the remote holds every local entry up to
            // `pushed`, so it can never hold fewer. If it does, it lost data
            // or was replaced: read it all again and give it everything again.
            if count < cursor.pulled || count < cursor.pushed {
                if cursor.pulled == 0 && cursor.pushed == 0 {
                    break;
                }
                cursor = Cursor::default();
                continue;
            }
            if batch.is_empty() {
                break;
            }
            let mut good = Vec::new();
            for (seq, id, blob) in batch {
                cursor.pulled = cursor.pulled.max(seq);
                ids.insert(id);
                if Entry::open(&self.keys, &id, &blob)
                    .map(|e| self.path_ok(&e.header.path))
                    .unwrap_or(false)
                {
                    good.push((id, blob));
                } else {
                    report.bad_entries += 1;
                }
            }
            let added = self
                .store
                .log
                .lock()
                .unwrap()
                .append(good.iter().map(|(id, b)| (*id, &b[..])))?;
            report.pulled += added;
            self.state.remotes.insert(key.to_string(), cursor.clone());
            self.state_dirty = true;
            if cursor.pulled >= count {
                break;
            }
        }
        if self.state.remotes.get(key).map(|c| (c.pulled, c.pushed))
            != Some((cursor.pulled, cursor.pushed))
        {
            self.state.remotes.insert(key.to_string(), cursor);
            self.state_dirty = true;
        }
        Ok(ids)
    }

    fn path_ok(&self, path: &str) -> bool {
        normalize_rel(path).is_ok_and(|p| p == path) && !path.split('/').any(is_ignored_name)
    }

    fn push(
        &mut self,
        key: &str,
        remote: &dyn Remote,
        known: &HashSet<EntryId>,
        report: &mut Report,
    ) -> Result<(), Error> {
        let mut cursor = self.state.remotes.get(key).cloned().unwrap_or_default();
        let len = self.store.last_seq();
        let mut batch: Vec<(EntryId, Vec<u8>)> = Vec::new();
        let mut bytes = 0usize;
        let mut seq = cursor.pushed;
        // Numbers that compaction removed are skipped.
        while seq < len {
            let read = self
                .store
                .log
                .lock()
                .unwrap()
                .read_after(seq, PUSH_BYTES as u64)?;
            if read.is_empty() {
                break;
            }
            for (s, id, blob) in read {
                seq = s;
                if known.contains(&id) {
                    continue;
                }
                bytes += blob.len();
                batch.push((id, blob));
                if bytes >= PUSH_BYTES {
                    remote.push(&batch)?;
                    report.pushed += batch.len();
                    batch.clear();
                    bytes = 0;
                    cursor.pushed = seq;
                    self.state.remotes.insert(key.to_string(), cursor.clone());
                    self.state_dirty = true;
                }
            }
        }
        if !batch.is_empty() {
            remote.push(&batch)?;
            report.pushed += batch.len();
        }
        cursor.pushed = len;
        self.state.remotes.insert(key.to_string(), cursor);
        self.state_dirty = true;
        Ok(())
    }

    /// Merge the heads of every path that has more than one.
    fn resolve(&mut self, report: &mut Report) -> Result<(), Error> {
        let paths: Vec<String> = self.touched.iter().cloned().collect();
        for path in paths {
            // A merge can make conflict copies, which are new paths: loop
            // until every path has one head.
            let heads = self.heads(&path);
            if heads.len() < 2 {
                continue;
            }
            if let Some(entries) = self.follow_move(&heads, report)? {
                self.add(entries)?;
                continue;
            }
            let entries = self.merge(&path, &heads, report)?;
            self.add(entries)?;
        }
        Ok(())
    }

    /// Where a file moved to, following moves made after it; `None` when it
    /// was not moved, or its new path is deleted or not settled yet.
    fn moved_to(&self, heads: &[EntryId]) -> Option<String> {
        let mut to = heads.iter().find_map(|h| {
            let m = &self.metas[h];
            if m.deleted {
                m.moved.clone()
            } else {
                None
            }
        })?;
        for _ in 0..16 {
            let h = self.heads(&to);
            if h.len() != 1 {
                return None;
            }
            let m = &self.metas[&h[0]];
            match (&m.moved, m.deleted) {
                (_, false) => return Some(to),
                (Some(next), true) => to = next.clone(),
                (None, true) => return None,
            }
        }
        None
    }

    /// A file moved on one device and edited at its old path on another: the
    /// edits join the file at its new path (merged, or kept in a conflict
    /// copy there), and the old path stays deleted.
    fn follow_move(
        &self,
        heads: &[EntryId],
        report: &mut Report,
    ) -> Result<Option<Vec<Entry>>, Error> {
        let live: Vec<EntryId> = heads
            .iter()
            .filter(|h| !self.metas[*h].deleted)
            .copied()
            .collect();
        if live.is_empty() {
            return Ok(None);
        }
        let Some(to) = self.moved_to(heads) else {
            return Ok(None);
        };
        let dest = self.heads(&to)[0];
        let mut parents = vec![(dest, self.metas[&dest].gen)];
        let mut acc = self.content(&dest)?;
        let mut out = Vec::new();
        let mut conflicted = false;
        for edit in live.iter().rev() {
            parents.push((*edit, self.metas[edit].gen));
            let theirs = self.content(edit)?;
            if theirs == acc {
                continue;
            }
            let base = match self.common_ancestor(&dest, edit) {
                Some(b) if !self.metas[&b].deleted => self.content(&b)?,
                _ => Vec::new(),
            };
            let merged = if mergeable(&to) {
                match (
                    std::str::from_utf8(&base),
                    std::str::from_utf8(&acc),
                    std::str::from_utf8(&theirs),
                ) {
                    (Ok(b), Ok(a), Ok(t)) => match merge3(b, a, t) {
                        MergeResult::Clean(m) if structured_ok(&to, &m) => Some(m.into_bytes()),
                        _ => None,
                    },
                    _ => None,
                }
            } else {
                None
            };
            match merged {
                Some(m) => acc = m,
                None => {
                    conflicted = true;
                    let m = &self.metas[edit];
                    let stamp = format!("{} {}", sanitize(&m.device), &id_hex(edit)[..6]);
                    let copy = conflict_copy_name(&to, &stamp);
                    out.push(Entry::new(
                        &self.keys,
                        &copy,
                        Vec::new(),
                        theirs,
                        false,
                        &m.device,
                        m.time,
                    ));
                    report.conflicts.push((to.clone(), copy));
                }
            }
        }
        if !conflicted {
            report.merged.push(to.clone());
        }
        out.insert(
            0,
            Entry::new(
                &self.keys,
                &to,
                parents,
                acc,
                false,
                &self.state.device,
                now_ms(),
            ),
        );
        Ok(Some(out))
    }

    fn merge(
        &self,
        path: &str,
        heads: &[EntryId],
        report: &mut Report,
    ) -> Result<Vec<Entry>, Error> {
        let parents: Vec<(EntryId, u64)> = heads.iter().map(|h| (*h, self.metas[h].gen)).collect();
        let live: Vec<EntryId> = heads
            .iter()
            .filter(|h| !self.metas[*h].deleted)
            .copied()
            .collect();
        let device = self.state.device.clone();
        let now = now_ms();
        // Every head deleted: the merge is a deletion.
        if live.is_empty() {
            return Ok(vec![Entry::new(
                &self.keys,
                path,
                parents,
                Vec::new(),
                true,
                &device,
                now,
            )]);
        }
        // Deletions lose against edits. The highest id wins a conflict, so
        // every device picks the same winner.
        let winner = *live.last().unwrap();
        let mut acc = self.content(&winner)?;
        let mut out = Vec::new();
        let mut conflicted = false;
        for other in live.iter().rev().skip(1) {
            let theirs = self.content(other)?;
            if theirs == acc {
                continue;
            }
            let base = match self.common_ancestor(&winner, other) {
                Some(b) if !self.metas[&b].deleted => self.content(&b)?,
                _ => Vec::new(),
            };
            let merged = if mergeable(path) {
                match (
                    std::str::from_utf8(&base),
                    std::str::from_utf8(&acc),
                    std::str::from_utf8(&theirs),
                ) {
                    (Ok(b), Ok(a), Ok(t)) => match merge3(b, a, t) {
                        MergeResult::Clean(m) if structured_ok(path, &m) => Some(m.into_bytes()),
                        _ => None,
                    },
                    _ => None,
                }
            } else {
                None
            };
            match merged {
                Some(m) => acc = m,
                None => {
                    conflicted = true;
                    let m = &self.metas[other];
                    let stamp = format!("{} {}", sanitize(&m.device), &id_hex(other)[..6]);
                    let copy = conflict_copy_name(path, &stamp);
                    out.push(Entry::new(
                        &self.keys,
                        &copy,
                        Vec::new(),
                        theirs,
                        false,
                        &m.device,
                        m.time,
                    ));
                    report.conflicts.push((path.to_string(), copy));
                }
            }
        }
        if !conflicted {
            report.merged.push(path.to_string());
        }
        out.insert(
            0,
            Entry::new(&self.keys, path, parents, acc, false, &device, now),
        );
        Ok(out)
    }

    /// Write each touched path whose single head is not what disk holds.
    fn apply(
        &mut self,
        root: &Path,
        hooks: &mut dyn Hooks,
        report: &mut Report,
    ) -> Result<(), Error> {
        let paths: Vec<String> = std::mem::take(&mut self.touched).into_iter().collect();
        for path in &paths {
            self.apply_move(root, path, hooks, report)?;
        }
        for path in paths {
            let heads = self.heads(&path);
            let Some(head) = heads.last().copied() else {
                continue;
            };
            if heads.len() > 1 {
                // Merged next cycle.
                self.touched.insert(path);
                continue;
            }
            let hex = id_hex(&head);
            let applied = self.state.applied.get(&path).cloned();
            if applied.as_ref().is_some_and(|a| a.id == hex) {
                continue;
            }
            let meta = self.metas[&head].clone();
            let file = root.join(&path);
            // What is on disk now must be what this device last applied (or
            // nothing); otherwise the user changed it and the next cycle
            // merges that change.
            let disk = match fs::read(&file) {
                Ok(b) => Some(b),
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
                Err(_) => {
                    report.deferred.push(path.clone());
                    self.touched.insert(path);
                    continue;
                }
            };
            let disk_hash = disk.as_ref().map(|b| blake3::hash(b).to_hex().to_string());
            let expected = applied
                .as_ref()
                .map(|a| a.hash.clone())
                .filter(|h| !h.is_empty());
            if disk_hash != expected {
                if disk_hash.as_deref() == Some(meta.hash.as_str()) && !meta.deleted {
                    // Already there (the same file on both devices).
                    self.mark_applied(&path, &hex, &meta.hash, &file);
                    continue;
                }
                report.deferred.push(path.clone());
                self.touched.insert(path);
                continue;
            }
            if meta.deleted {
                if let Some(old) = &disk {
                    hooks.before_change(&path, Some(old), None);
                    fs::remove_file(&file)?;
                    hooks.changed(&path, None);
                    report.deleted.push(path.clone());
                }
                self.state.applied.insert(
                    path,
                    Applied {
                        id: hex,
                        hash: String::new(),
                        mtime: 0,
                        size: 0,
                    },
                );
                self.state_dirty = true;
                continue;
            }
            let content = self.content(&head)?;
            hooks.before_change(&path, disk.as_deref(), Some(&content));
            if let Some(parent) = file.parent() {
                fs::create_dir_all(parent)?;
            }
            atomic_write(&file, &content).map_err(core_err)?;
            hooks.changed(&path, Some(&content));
            report.written.push(path.clone());
            self.mark_applied(&path, &hex, &meta.hash, &file);
        }
        Ok(())
    }

    /// A move from another device is made on disk as a move (one rename, the
    /// same file), when the file at the old path is what this device last
    /// applied and the new path holds the same bytes and is free.
    fn apply_move(
        &mut self,
        root: &Path,
        from: &str,
        hooks: &mut dyn Hooks,
        report: &mut Report,
    ) -> Result<(), Error> {
        let heads = self.heads(from);
        let [gone] = heads[..] else {
            return Ok(());
        };
        let meta = &self.metas[&gone];
        let (true, Some(to)) = (meta.deleted, meta.moved.clone()) else {
            return Ok(());
        };
        let Some(applied) = self.state.applied.get(from).cloned() else {
            return Ok(());
        };
        let to_heads = self.heads(&to);
        let [dest] = to_heads[..] else {
            return Ok(());
        };
        let dest_meta = self.metas[&dest].clone();
        if applied.id == id_hex(&gone)
            || dest_meta.deleted
            || dest_meta.hash != applied.hash
            || self
                .state
                .applied
                .get(&to)
                .is_some_and(|a| !a.hash.is_empty())
        {
            return Ok(());
        }
        let (old, new) = (root.join(from), root.join(&to));
        if new.symlink_metadata().is_ok() {
            return Ok(());
        }
        let Ok(bytes) = fs::read(&old) else {
            return Ok(());
        };
        if blake3::hash(&bytes).to_hex().as_str() != applied.hash {
            return Ok(());
        }
        hooks.before_change(from, Some(&bytes), None);
        hooks.before_change(&to, None, Some(&bytes));
        if let Some(parent) = new.parent() {
            fs::create_dir_all(parent)?;
        }
        fs::rename(&old, &new)?;
        hooks.changed(from, None);
        hooks.changed(&to, Some(&bytes));
        self.state.applied.insert(
            from.to_string(),
            Applied {
                id: id_hex(&gone),
                hash: String::new(),
                mtime: 0,
                size: 0,
            },
        );
        self.mark_applied(&to, &id_hex(&dest), &dest_meta.hash, &new);
        report.moved.push((from.to_string(), to));
        Ok(())
    }

    fn mark_applied(&mut self, path: &str, id: &str, hash: &str, file: &Path) {
        let md = fs::metadata(file).ok();
        self.state.applied.insert(
            path.to_string(),
            Applied {
                id: id.to_string(),
                hash: hash.to_string(),
                mtime: md.as_ref().map(mtime_ms).unwrap_or(0),
                size: md.map(|m| m.len()).unwrap_or(0),
            },
        );
        self.state_dirty = true;
    }

    fn save(&mut self) -> Result<(), Error> {
        if !self.state_dirty {
            return Ok(());
        }
        let b = serde_json::to_vec(&self.state).map_err(|e| Error::Protocol(e.to_string()))?;
        atomic_write(&self.dir.join("state.json"), &b).map_err(core_err)?;
        self.state_dirty = false;
        Ok(())
    }

    /// Forget a remote's cursors, for example when it is removed.
    pub fn forget_remote(&mut self, key: &str) -> Result<(), Error> {
        if self.state.remotes.remove(key).is_some() {
            self.state_dirty = true;
            self.save()?;
        }
        Ok(())
    }

    /// The versions of a path, newest first: id, device, time, deleted.
    pub fn versions(&self, path: &str) -> Vec<(String, String, u64, bool)> {
        let mut v: Vec<&EntryId> = self
            .by_path
            .get(path)
            .map(|v| v.iter().collect())
            .unwrap_or_default();
        v.sort_by_key(|id| std::cmp::Reverse((self.metas[*id].time, self.metas[*id].gen)));
        v.into_iter()
            .map(|id| {
                let m = &self.metas[id];
                (id_hex(id), m.device.clone(), m.time, m.deleted)
            })
            .collect()
    }
}

/// Files of the vault and the folders that could not be read (whose files
/// must not be taken as deleted).
fn walk(root: &Path) -> (Vec<(String, fs::Metadata)>, Vec<String>) {
    let mut files = Vec::new();
    let mut unreadable = Vec::new();
    let walker = walkdir::WalkDir::new(root)
        .follow_links(false)
        .into_iter()
        .filter_entry(|e| {
            e.depth() == 0 || !e.file_name().to_str().map(is_ignored_name).unwrap_or(true)
        });
    for entry in walker {
        let entry = match entry {
            Ok(e) => e,
            Err(e) => {
                if let Some(p) = e.path().and_then(|p| p.strip_prefix(root).ok()) {
                    let rel = p.to_string_lossy().replace('\\', "/");
                    unreadable.push(if rel.is_empty() {
                        String::new()
                    } else {
                        format!("{rel}/")
                    });
                }
                continue;
            }
        };
        if !entry.file_type().is_file() {
            continue;
        }
        let Ok(rel) = entry.path().strip_prefix(root) else {
            continue;
        };
        let Some(rel) = rel.to_str() else { continue };
        let rel = rel.replace('\\', "/");
        if let Ok(md) = entry.metadata() {
            files.push((rel, md));
        }
    }
    (files, unreadable)
}

/// Line merge makes sense for these; everything else keeps both versions.
fn mergeable(path: &str) -> bool {
    let ext = path
        .rsplit_once('.')
        .map(|(_, e)| e.to_ascii_lowercase())
        .unwrap_or_default();
    matches!(
        ext.as_str(),
        "md" | "markdown"
            | "txt"
            | "canvas"
            | "json"
            | "base"
            | "tql"
            | "css"
            | "csv"
            | "yaml"
            | "yml"
    )
}

/// A clean line merge of JSON can still be broken JSON.
fn structured_ok(path: &str, text: &str) -> bool {
    let ext = path
        .rsplit_once('.')
        .map(|(_, e)| e.to_ascii_lowercase())
        .unwrap_or_default();
    match ext.as_str() {
        "canvas" | "json" => serde_json::from_str::<serde_json::Value>(text).is_ok(),
        _ => true,
    }
}

fn sanitize(s: &str) -> String {
    let t: String = s
        .chars()
        .filter(|c| c.is_alphanumeric() || *c == ' ' || *c == '-' || *c == '_')
        .take(32)
        .collect();
    let t = t.trim().to_string();
    if t.is_empty() {
        "device".into()
    } else {
        t
    }
}

fn core_err(e: tessella_core::Error) -> Error {
    Error::Io(std::io::Error::other(e.to_string()))
}

fn write_private(path: &Path, bytes: &[u8]) -> Result<(), Error> {
    use std::io::Write;
    use std::os::unix::fs::OpenOptionsExt;
    let tmp = path.with_extension("tmp");
    let mut f = fs::OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(true)
        .mode(0o600)
        .open(&tmp)?;
    f.write_all(bytes)?;
    f.sync_all()?;
    fs::rename(&tmp, path)?;
    Ok(())
}

fn random_id() -> String {
    let mut b = [0u8; 8];
    rand_core::RngCore::fill_bytes(&mut rand_core::OsRng, &mut b);
    crate::keys::hex(&b)
}
