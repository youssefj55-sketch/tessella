//! Text that could not be written to its note (disk full, read-only file
//! system, permission refused…), kept outside the vault until a save
//! succeeds. Each entry holds the unsaved text and the text it was edited
//! from, so that it can be merged with whatever the file holds later.
//!
//! Entries go to `$XDG_DATA_HOME/tessella/vaults/<id>/recovery/`. When that
//! cannot be written either (the same disk is full), they go to
//! `$XDG_RUNTIME_DIR/tessella/recovery/<id>/`, which lives in memory: it
//! survives a crash of the application, not a restart of the computer.

use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::dirs::{data_root, vault_id};
use crate::error::Error;
use crate::vault::atomic_write;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Entry {
    /// Note path, relative to the vault.
    pub path: String,
    /// The text that could not be saved.
    pub text: String,
    /// The text the edit started from (what the file held when it was opened
    /// or last saved), for a three-way merge.
    pub base: String,
    /// Milliseconds since the Unix epoch.
    pub time: u64,
}

pub struct Recovery {
    dirs: Vec<PathBuf>,
}

fn file_name(path: &str) -> String {
    format!("{}.json", &blake3::hash(path.as_bytes()).to_hex()[..20])
}

impl Recovery {
    /// The recovery store of the vault at `root` (its canonical path).
    pub fn for_vault(root: &Path) -> Recovery {
        let id = vault_id(root);
        let mut dirs = Vec::new();
        if let Some(d) = data_root() {
            dirs.push(d.join("vaults").join(&id).join("recovery"));
        }
        if let Some(r) = std::env::var_os("XDG_RUNTIME_DIR").filter(|r| !r.is_empty()) {
            let r = PathBuf::from(r);
            if r.is_absolute() {
                dirs.push(r.join("tessella").join("recovery").join(&id));
            }
        }
        Recovery { dirs }
    }

    /// A store in the given folders, tried in order (tests).
    pub fn in_dirs(dirs: Vec<PathBuf>) -> Recovery {
        Recovery { dirs }
    }

    /// Keeps `entry`, replacing any older one for the same note. Returns the
    /// folder it went to.
    pub fn put(&self, entry: &Entry) -> Result<PathBuf, Error> {
        let data = serde_json::to_vec(entry).map_err(|e| Error::Other(e.to_string()))?;
        let name = file_name(&entry.path);
        let mut last = Error::Other("no folder for recovery".into());
        for (i, d) in self.dirs.iter().enumerate() {
            match atomic_write(&d.join(&name), &data) {
                Ok(()) => {
                    // An older copy elsewhere would come back after this one.
                    for other in self.dirs.iter().skip(i + 1) {
                        let _ = fs::remove_file(other.join(&name));
                    }
                    return Ok(d.clone());
                }
                Err(e) => last = e,
            }
        }
        Err(last)
    }

    /// Every kept entry, newest first, one per note.
    pub fn list(&self) -> Vec<Entry> {
        let mut out: Vec<Entry> = Vec::new();
        for d in &self.dirs {
            let Ok(rd) = fs::read_dir(d) else { continue };
            for f in rd.flatten() {
                let p = f.path();
                if p.extension().and_then(|e| e.to_str()) != Some("json") {
                    continue;
                }
                let Ok(b) = fs::read(&p) else { continue };
                let Ok(e) = serde_json::from_slice::<Entry>(&b) else {
                    continue;
                };
                match out.iter_mut().find(|o| o.path == e.path) {
                    Some(o) if o.time < e.time => *o = e,
                    Some(_) => {}
                    None => out.push(e),
                }
            }
        }
        out.sort_by_key(|e| std::cmp::Reverse(e.time));
        out
    }

    /// Forgets the entry of `path`, once its text is on disk.
    pub fn clear(&self, path: &str) {
        let name = file_name(path);
        for d in &self.dirs {
            let _ = fs::remove_file(d.join(&name));
        }
    }

    /// Moves the entry of a renamed note to its new path.
    pub fn rename(&self, from: &str, to: &str) {
        if let Some(mut e) = self.list().into_iter().find(|e| e.path == from) {
            e.path = to.to_string();
            if self.put(&e).is_ok() {
                self.clear(from);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn entry(path: &str, text: &str, time: u64) -> Entry {
        Entry {
            path: path.into(),
            text: text.into(),
            base: "b".into(),
            time,
        }
    }

    #[test]
    fn put_list_clear() {
        let d = tempfile::tempdir().unwrap();
        let r = Recovery::in_dirs(vec![d.path().join("a"), d.path().join("b")]);
        r.put(&entry("x.md", "one", 1)).unwrap();
        r.put(&entry("x.md", "two", 2)).unwrap();
        r.put(&entry("y/z.md", "three", 3)).unwrap();
        let l = r.list();
        assert_eq!(l.len(), 2);
        assert_eq!(l[0].path, "y/z.md");
        assert_eq!(l[1].text, "two");
        r.rename("y/z.md", "w.md");
        assert!(r
            .list()
            .iter()
            .any(|e| e.path == "w.md" && e.text == "three"));
        r.clear("x.md");
        r.clear("w.md");
        assert!(r.list().is_empty());
    }

    #[test]
    fn falls_back_when_the_first_folder_cannot_be_written() {
        let d = tempfile::tempdir().unwrap();
        // A file where the first folder should be: it cannot be created.
        fs::write(d.path().join("a"), b"not a folder").unwrap();
        let r = Recovery::in_dirs(vec![d.path().join("a"), d.path().join("b")]);
        let went = r.put(&entry("x.md", "kept", 1)).unwrap();
        assert_eq!(went, d.path().join("b"));
        assert_eq!(r.list()[0].text, "kept");
    }
}
