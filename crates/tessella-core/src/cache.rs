//! On-disk index cache, kept outside the vault in
//! `$XDG_CACHE_HOME/tessella/vaults/<id>/index.bin`, so a vault is indexed
//! once and later opens only re-read the files that changed.
//!
//! The cache is a pure optimisation: any doubt (other format, other vault,
//! corrupt data) means it is ignored and the vault is indexed from scratch.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::time::{Instant, SystemTime, UNIX_EPOCH};

use serde::Serialize;

use crate::codec::{Reader, Writer};
use crate::index::Index;
use crate::vault::{self, Vault};
use crate::Error;

const MAGIC: &[u8; 8] = b"TSLINDEX";
/// Bump whenever the encoding or the analysis changes.
pub const FORMAT: u32 = 1;
/// Files modified this close (ms) to the moment the cache was written are
/// re-read even if size and mtime match (same-millisecond edits).
const MTIME_SLACK_MS: u64 = 2000;

/// `$XDG_CACHE_HOME/tessella` (or `~/.cache/tessella`).
pub fn cache_root() -> Option<PathBuf> {
    if let Some(x) = std::env::var_os("XDG_CACHE_HOME").filter(|x| !x.is_empty()) {
        let p = PathBuf::from(x);
        if p.is_absolute() {
            return Some(p.join("tessella"));
        }
    }
    std::env::var_os("HOME")
        .filter(|h| !h.is_empty())
        .map(|h| PathBuf::from(h).join(".cache").join("tessella"))
}

/// Stable identifier of a vault, derived from its canonical path.
pub fn vault_id(root: &Path) -> String {
    let h = blake3::hash(root.as_os_str().as_encoded_bytes());
    h.to_hex()[..16].to_string()
}

/// Default cache file for a vault.
pub fn default_cache_file(root: &Path) -> Option<PathBuf> {
    cache_root().map(|c| c.join("vaults").join(vault_id(root)).join("index.bin"))
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// Write the cache atomically.
pub fn save(idx: &Index, file: &Path) -> Result<(), Error> {
    let mut body = Writer::new();
    idx.encode(&mut body);
    let compressed = zstd::bulk::compress(&body.buf, 3).map_err(Error::Io)?;
    let mut w = Writer::new();
    w.raw(MAGIC);
    w.u32(FORMAT);
    w.str(&idx.vault.root().to_string_lossy());
    w.uv(now_ms());
    w.usize(body.buf.len());
    w.raw(blake3::hash(&body.buf).as_bytes());
    w.bytes(&compressed);
    if let Some(dir) = file.parent() {
        std::fs::create_dir_all(dir)?;
    }
    vault::atomic_write(file, &w.buf)
}

/// Load a cache written for this vault. The files are not checked here.
pub fn load(vault: Vault, file: &Path) -> Result<(Index, u64), Error> {
    let bad = |m: &str| Error::Other(format!("index cache ignored: {m}"));
    let data = std::fs::read(file)?;
    let mut r = Reader::new(&data);
    if r.raw(8).map_err(|_| bad("too short"))? != MAGIC {
        return Err(bad("not a Tessella cache"));
    }
    if r.u32()? != FORMAT {
        return Err(bad("other format version"));
    }
    if r.str()? != vault.root().to_string_lossy() {
        return Err(bad("written for another vault"));
    }
    let saved_at = r.uv()?;
    let raw_len = r.usize()?;
    if raw_len > 64 << 30 {
        return Err(bad("implausible size"));
    }
    let checksum = r.raw(32)?;
    let compressed = r.bytes()?;
    let body =
        zstd::bulk::decompress(compressed, raw_len).map_err(|_| bad("decompression failed"))?;
    if blake3::hash(&body).as_bytes() != checksum {
        return Err(bad("checksum mismatch"));
    }
    let mut br = Reader::new(&body);
    let idx = Index::decode(vault, &mut br)?;
    if !br.at_end() {
        return Err(bad("trailing data"));
    }
    Ok((idx, saved_at))
}

#[derive(Debug, Default, Clone, Serialize)]
pub struct OpenStats {
    pub from_cache: bool,
    /// Why the cache was not used, if it was not.
    pub cache_error: Option<String>,
    pub added: usize,
    pub changed: usize,
    pub removed: usize,
    pub ms: f64,
}

/// Open a vault's index, from the cache when possible, bringing it up to date
/// with the files on disk. Never writes to the vault.
pub fn open(vault: Vault, cache_file: Option<&Path>) -> Result<(Index, OpenStats), Error> {
    let t = Instant::now();
    let mut stats = OpenStats::default();
    if let Some(cf) = cache_file.filter(|p| p.exists()) {
        let root = vault.root().to_path_buf();
        match load(vault, cf) {
            Ok((mut idx, saved_at)) => {
                let disk = idx.vault.list_files()?;
                let on_disk: HashMap<&str, &vault::FileEntry> =
                    disk.iter().map(|f| (f.path.as_str(), f)).collect();
                let gone: Vec<String> = idx
                    .files()
                    .filter(|f| !on_disk.contains_key(f.path.as_str()))
                    .map(|f| f.path.clone())
                    .collect();
                let mut stale: Vec<&str> = Vec::new();
                for f in &disk {
                    match idx.file(&f.path) {
                        None => {
                            stats.added += 1;
                            stale.push(&f.path);
                        }
                        Some(old)
                            if old.size != f.size
                                || old.mtime != f.mtime
                                || f.mtime + MTIME_SLACK_MS >= saved_at =>
                        {
                            stats.changed += 1;
                            stale.push(&f.path);
                        }
                        _ => {}
                    }
                }
                stats.removed = gone.len();
                // A largely different vault is faster to rebuild than to patch.
                if stats.added + stats.changed + stats.removed <= disk.len() / 4 + 64 {
                    for g in &gone {
                        idx.remove_file(g);
                    }
                    for p in stale {
                        // A file that vanished in between is simply skipped.
                        if idx.upsert_file(p).is_err() {
                            idx.remove_file(p);
                        }
                    }
                    stats.from_cache = true;
                    stats.ms = t.elapsed().as_secs_f64() * 1000.0;
                    return Ok((idx, stats));
                }
                stats.cache_error = Some("too many changes since the cache was written".into());
                let idx = Index::build(Vault::open(&root)?)?;
                stats.ms = t.elapsed().as_secs_f64() * 1000.0;
                return Ok((idx, stats));
            }
            Err(e) => {
                stats.cache_error = Some(e.to_string());
                let idx = Index::build(Vault::open(&root)?)?;
                stats.ms = t.elapsed().as_secs_f64() * 1000.0;
                return Ok((idx, stats));
            }
        }
    }
    let idx = Index::build(vault)?;
    stats.ms = t.elapsed().as_secs_f64() * 1000.0;
    Ok((idx, stats))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::query;
    use std::fs;

    fn write(d: &Path, p: &str, c: &str) {
        let f = d.join(p);
        fs::create_dir_all(f.parent().unwrap()).unwrap();
        fs::write(f, c).unwrap();
    }

    fn snapshot(idx: &Index) -> String {
        let mut s = String::new();
        for p in idx.note_paths() {
            s += &format!(
                "{p} bl={} out={:?}\n",
                idx.backlink_count(p),
                idx.outgoing(p)
                    .iter()
                    .map(|(_, r)| r.clone())
                    .collect::<Vec<_>>()
            );
        }
        s += &format!(
            "{:?}\n{:?}\n{:?}\n",
            idx.tag_counts(),
            idx.property_names(),
            idx.unresolved()
        );
        for q in [
            "alpha",
            "tag:#x",
            "[status:done]",
            "task-todo:call",
            "file:b",
            "/al.ha/",
        ] {
            s += &format!("{q} => {:?}\n", query::search_paths(idx, q).unwrap());
        }
        s
    }

    #[test]
    fn roundtrip_and_incremental_reopen() {
        let v = tempfile::tempdir().unwrap();
        let c = tempfile::tempdir().unwrap();
        let cf = c.path().join("sub/index.bin");
        write(
            v.path(),
            "a.md",
            "---\nstatus: done\ntags: [x/y]\n---\nalpha [[b]] [[missing]]\n- [ ] call Bob\n",
        );
        write(v.path(), "b.md", "# Head\nbeta ^blk\n#x\n");
        write(v.path(), "img.png", "png");
        write(
            v.path(),
            "c.canvas",
            r#"{"nodes":[{"type":"text","text":"alpha canvas"}]}"#,
        );
        let vault = Vault::open(v.path()).unwrap();
        let (idx, st) = open(vault.clone(), Some(&cf)).unwrap();
        assert!(!st.from_cache);
        let before = snapshot(&idx);
        save(&idx, &cf).unwrap();

        // identical reopen from cache
        let (idx2, st) = open(Vault::open(v.path()).unwrap(), Some(&cf)).unwrap();
        assert!(st.from_cache, "{:?}", st.cache_error);
        assert_eq!(snapshot(&idx2), before);

        // changes made while the app was closed are picked up
        std::thread::sleep(std::time::Duration::from_millis(5));
        write(v.path(), "missing.md", "now exists, links [[a]]");
        fs::remove_file(v.path().join("img.png")).unwrap();
        write(v.path(), "b.md", "# Head\nbeta changed\n");
        let (idx3, st) = open(Vault::open(v.path()).unwrap(), Some(&cf)).unwrap();
        assert!(st.from_cache);
        assert_eq!((st.added, st.removed), (1, 1));
        let fresh = Index::build(Vault::open(v.path()).unwrap()).unwrap();
        assert_eq!(snapshot(&idx3), snapshot(&fresh));
        assert!(idx3.unresolved().is_empty());
    }

    #[test]
    fn bad_caches_are_ignored() {
        let v = tempfile::tempdir().unwrap();
        let c = tempfile::tempdir().unwrap();
        write(v.path(), "a.md", "alpha [[b]]");
        write(v.path(), "b.md", "beta");
        let cf = c.path().join("index.bin");
        let (idx, _) = open(Vault::open(v.path()).unwrap(), Some(&cf)).unwrap();
        save(&idx, &cf).unwrap();
        let good = fs::read(&cf).unwrap();
        // corrupt every byte position in turn (sampled): never panics, never wrong
        for i in (0..good.len()).step_by(7) {
            let mut b = good.clone();
            b[i] ^= 0x5a;
            fs::write(&cf, &b).unwrap();
            let (idx, st) = open(Vault::open(v.path()).unwrap(), Some(&cf)).unwrap();
            assert_eq!(idx.backlink_count("b.md"), 1, "byte {i}: {st:?}");
            // the header's vault path and save time may change harmlessly; anything else is refused
            if st.from_cache {
                assert!(i < 60, "corruption at byte {i} was accepted");
            }
        }
        fs::write(&cf, b"garbage").unwrap();
        let (_, st) = open(Vault::open(v.path()).unwrap(), Some(&cf)).unwrap();
        assert!(!st.from_cache && st.cache_error.is_some());
        // a cache from another vault is refused
        let v2 = tempfile::tempdir().unwrap();
        write(v2.path(), "z.md", "zeta");
        fs::write(&cf, &good).unwrap();
        let (idx, st) = open(Vault::open(v2.path()).unwrap(), Some(&cf)).unwrap();
        assert!(!st.from_cache);
        assert_eq!(idx.note_paths(), vec!["z.md"]);
    }

    #[test]
    fn paths() {
        let id = vault_id(Path::new("/home/x/notes"));
        assert_eq!(id.len(), 16);
        assert_ne!(id, vault_id(Path::new("/home/x/notes2")));
        if let Some(f) = default_cache_file(Path::new("/v")) {
            assert!(f.ends_with("index.bin"));
        }
    }
}
