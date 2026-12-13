//! Vault = a plain folder. File listing, safe path handling and crash-safe
//! (atomic) writes.

use std::fs::{self, File, OpenOptions};
use std::io::{self, Write};
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::UNIX_EPOCH;

use serde::{Deserialize, Serialize};

use crate::Error;

pub const TMP_MARKER: &str = ".tessella-tmp-";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum FileKind {
    Note,
    Canvas,
    Base,
    Image,
    Pdf,
    Audio,
    Video,
    Other,
}

impl FileKind {
    pub fn from_path(p: &str) -> FileKind {
        let ext = p
            .rsplit_once('.')
            .map(|(_, e)| e.to_ascii_lowercase())
            .unwrap_or_default();
        match ext.as_str() {
            "md" | "markdown" => FileKind::Note,
            "canvas" => FileKind::Canvas,
            "base" | "tql" => FileKind::Base,
            "png" | "jpg" | "jpeg" | "gif" | "webp" | "svg" | "bmp" | "avif" => FileKind::Image,
            "pdf" => FileKind::Pdf,
            "mp3" | "wav" | "ogg" | "m4a" | "flac" | "webm" | "3gp" => FileKind::Audio,
            "mp4" | "mkv" | "mov" | "ogv" => FileKind::Video,
            _ => FileKind::Other,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct FileEntry {
    /// Vault-relative path with `/` separators.
    pub path: String,
    pub kind: FileKind,
    pub size: u64,
    /// Modification time in milliseconds since the Unix epoch.
    pub mtime: u64,
}

#[derive(Debug, Clone)]
pub struct Vault {
    root: PathBuf,
}

/// Names that are never part of the vault content.
pub fn is_ignored_name(name: &str) -> bool {
    name.starts_with('.') || name == "node_modules"
}

/// Validate and normalise a vault-relative path: forward slashes, no `..`,
/// no absolute paths, no empty segments, no hidden segments.
pub fn normalize_rel(rel: &str) -> Result<String, Error> {
    let rel = rel.replace('\\', "/");
    let mut parts = Vec::new();
    for comp in Path::new(&rel).components() {
        match comp {
            Component::Normal(s) => {
                let s = s.to_str().ok_or_else(|| Error::InvalidPath(rel.clone()))?;
                parts.push(s.to_string());
            }
            Component::CurDir => {}
            _ => return Err(Error::InvalidPath(rel.clone())),
        }
    }
    if parts.is_empty() {
        return Err(Error::InvalidPath(rel));
    }
    Ok(parts.join("/"))
}

pub fn mtime_ms(md: &fs::Metadata) -> u64 {
    md.modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

impl Vault {
    pub fn open(root: impl AsRef<Path>) -> Result<Self, Error> {
        let root = root.as_ref();
        let md = fs::metadata(root)?;
        if !md.is_dir() {
            return Err(Error::InvalidPath(root.display().to_string()));
        }
        Ok(Vault {
            root: fs::canonicalize(root)?,
        })
    }

    pub fn root(&self) -> &Path {
        &self.root
    }

    /// Absolute path for a vault-relative path. Rejects escapes from the vault.
    pub fn abs(&self, rel: &str) -> Result<PathBuf, Error> {
        Ok(self.root.join(normalize_rel(rel)?))
    }

    /// Vault-relative path for an absolute path inside the vault.
    pub fn rel(&self, abs: &Path) -> Option<String> {
        let r = abs.strip_prefix(&self.root).ok()?;
        let s = r.to_str()?.replace('\\', "/");
        if s.is_empty() {
            None
        } else {
            Some(s)
        }
    }

    /// True if any segment of the relative path is ignored (hidden folder…).
    pub fn is_ignored_rel(rel: &str) -> bool {
        rel.split('/').any(is_ignored_name)
    }

    /// List every file of the vault (hidden folders skipped). Sorted by path.
    pub fn list_files(&self) -> Result<Vec<FileEntry>, Error> {
        let mut out = Vec::new();
        let walker = walkdir::WalkDir::new(&self.root)
            .follow_links(false)
            .into_iter()
            .filter_entry(|e| {
                e.depth() == 0 || !e.file_name().to_str().map(is_ignored_name).unwrap_or(true)
            });
        for entry in walker {
            let entry = match entry {
                Ok(e) => e,
                Err(_) => continue, // unreadable entry: skip, never fail the whole vault
            };
            if !entry.file_type().is_file() {
                continue;
            }
            let Some(rel) = self.rel(entry.path()) else {
                continue;
            };
            let md = match entry.metadata() {
                Ok(m) => m,
                Err(_) => continue,
            };
            out.push(FileEntry {
                kind: FileKind::from_path(&rel),
                path: rel,
                size: md.len(),
                mtime: mtime_ms(&md),
            });
        }
        out.sort_by(|a, b| a.path.cmp(&b.path));
        Ok(out)
    }

    /// List folders (vault-relative), sorted.
    pub fn list_folders(&self) -> Result<Vec<String>, Error> {
        let mut out = Vec::new();
        let walker = walkdir::WalkDir::new(&self.root)
            .follow_links(false)
            .into_iter()
            .filter_entry(|e| {
                e.depth() == 0 || !e.file_name().to_str().map(is_ignored_name).unwrap_or(true)
            });
        for e in walker.flatten() {
            if e.depth() > 0 && e.file_type().is_dir() {
                if let Some(r) = self.rel(e.path()) {
                    out.push(r);
                }
            }
        }
        out.sort();
        Ok(out)
    }

    pub fn read(&self, rel: &str) -> Result<Vec<u8>, Error> {
        let p = self.abs(rel)?;
        fs::read(&p).map_err(|e| {
            if e.kind() == io::ErrorKind::NotFound {
                Error::NotFound(rel.to_string())
            } else {
                e.into()
            }
        })
    }

    /// Read as UTF-8 text (lossy for invalid sequences; such files are still searchable).
    pub fn read_text(&self, rel: &str) -> Result<String, Error> {
        let bytes = self.read(rel)?;
        Ok(match String::from_utf8(bytes) {
            Ok(s) => s,
            Err(e) => String::from_utf8_lossy(e.as_bytes()).into_owned(),
        })
    }

    pub fn exists(&self, rel: &str) -> bool {
        self.abs(rel).map(|p| p.exists()).unwrap_or(false)
    }

    pub fn metadata(&self, rel: &str) -> Result<fs::Metadata, Error> {
        Ok(fs::metadata(self.abs(rel)?)?)
    }

    /// Crash-safe write (see ADR 0005). Creates parent folders if needed.
    pub fn write_atomic(&self, rel: &str, data: &[u8]) -> Result<(), Error> {
        let target = self.abs(rel)?;
        atomic_write(&target, data)
    }

    /// Create a new file; fails if it already exists.
    pub fn create(&self, rel: &str, data: &[u8]) -> Result<(), Error> {
        let target = self.abs(rel)?;
        if target.exists() {
            return Err(Error::Exists(rel.to_string()));
        }
        atomic_write(&target, data)
    }

    pub fn create_folder(&self, rel: &str) -> Result<(), Error> {
        fs::create_dir_all(self.abs(rel)?)?;
        Ok(())
    }

    /// Rename/move a file or folder. Fails if the destination exists.
    pub fn rename(&self, from: &str, to: &str) -> Result<(), Error> {
        let a = self.abs(from)?;
        let b = self.abs(to)?;
        if !a.exists() {
            return Err(Error::NotFound(from.to_string()));
        }
        // Case-only renames on case-insensitive filesystems: allow when same file.
        if b.exists() && fs::canonicalize(&a)? != fs::canonicalize(&b)? {
            return Err(Error::Exists(to.to_string()));
        }
        if let Some(parent) = b.parent() {
            fs::create_dir_all(parent)?;
        }
        fs::rename(&a, &b)?;
        if let Some(parent) = b.parent() {
            sync_dir(parent);
        }
        Ok(())
    }

    /// Move to the vault's `.trash` folder (keeps the relative path, adds a
    /// suffix on collision). Returns the new location.
    pub fn trash_local(&self, rel: &str) -> Result<String, Error> {
        let src = self.abs(rel)?;
        if !src.exists() {
            return Err(Error::NotFound(rel.to_string()));
        }
        let mut dest_rel = format!(".trash/{}", normalize_rel(rel)?);
        let mut n = 1;
        while self.root.join(&dest_rel).exists() {
            let (stem, ext) = split_ext(rel);
            dest_rel = format!(".trash/{stem} ({n}){ext}");
            n += 1;
        }
        let dest = self.root.join(&dest_rel);
        if let Some(p) = dest.parent() {
            fs::create_dir_all(p)?;
        }
        fs::rename(&src, &dest)?;
        Ok(dest_rel)
    }

    /// Remove temporary files left by an interrupted atomic write.
    pub fn cleanup_temp_files(&self) -> Result<usize, Error> {
        let mut n = 0;
        for e in walkdir::WalkDir::new(&self.root)
            .follow_links(false)
            .into_iter()
            .flatten()
        {
            if e.file_type().is_file()
                && e.file_name()
                    .to_str()
                    .map(|s| s.starts_with('.') && s.contains(TMP_MARKER))
                    .unwrap_or(false)
                && fs::remove_file(e.path()).is_ok()
            {
                n += 1;
            }
        }
        Ok(n)
    }
}

/// `("a/b", ".md")` for `"a/b.md"`.
pub fn split_ext(path: &str) -> (&str, &str) {
    let name_start = path.rfind('/').map(|i| i + 1).unwrap_or(0);
    match path[name_start..].rfind('.') {
        Some(i) if i > 0 => (&path[..name_start + i], &path[name_start + i..]),
        _ => (path, ""),
    }
}

/// File name without folder and without extension.
pub fn stem(path: &str) -> &str {
    let (s, _) = split_ext(path);
    s.rsplit('/').next().unwrap_or(s)
}

pub fn file_name(path: &str) -> &str {
    path.rsplit('/').next().unwrap_or(path)
}

pub fn parent(path: &str) -> &str {
    path.rfind('/').map(|i| &path[..i]).unwrap_or("")
}

fn sync_dir(dir: &Path) {
    if let Ok(f) = File::open(dir) {
        let _ = f.sync_all();
    }
}

static TMP_COUNTER: AtomicU64 = AtomicU64::new(0);

/// Write `data` to `target` atomically: temp file in the same folder, fsync,
/// copy permissions of the existing file, rename over the target, fsync folder.
pub fn atomic_write(target: &Path, data: &[u8]) -> Result<(), Error> {
    let dir = target
        .parent()
        .ok_or_else(|| Error::InvalidPath(target.display().to_string()))?;
    fs::create_dir_all(dir)?;
    let name = target
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or_else(|| Error::InvalidPath(target.display().to_string()))?;
    let tmp = dir.join(format!(
        ".{name}{TMP_MARKER}{}-{}",
        std::process::id(),
        TMP_COUNTER.fetch_add(1, Ordering::Relaxed)
    ));
    let result = (|| -> Result<(), Error> {
        let mut f = OpenOptions::new().write(true).create_new(true).open(&tmp)?;
        f.write_all(data)?;
        if let Ok(md) = fs::metadata(target) {
            let _ = fs::set_permissions(&tmp, md.permissions());
        }
        f.sync_all()?;
        drop(f);
        fs::rename(&tmp, target)?;
        sync_dir(dir);
        Ok(())
    })();
    if result.is_err() {
        let _ = fs::remove_file(&tmp);
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rel_validation() {
        assert_eq!(normalize_rel("a/./b.md").unwrap(), "a/b.md");
        assert_eq!(normalize_rel("a\\b.md").unwrap(), "a/b.md");
        assert!(normalize_rel("../x").is_err());
        assert!(normalize_rel("/etc/passwd").is_err());
        assert!(normalize_rel("").is_err());
        assert!(normalize_rel("a/../../b").is_err());
    }

    #[test]
    fn names() {
        assert_eq!(split_ext("a/b.c.md"), ("a/b.c", ".md"));
        assert_eq!(split_ext("a.d/b"), ("a.d/b", ""));
        assert_eq!(split_ext(".hidden"), (".hidden", ""));
        assert_eq!(stem("x/y/Note.md"), "Note");
        assert_eq!(parent("x/y/Note.md"), "x/y");
        assert_eq!(parent("Note.md"), "");
        assert_eq!(file_name("x/Note.md"), "Note.md");
        assert_eq!(FileKind::from_path("a.PNG"), FileKind::Image);
        assert_eq!(FileKind::from_path("a.canvas"), FileKind::Canvas);
        assert_eq!(FileKind::from_path("noext"), FileKind::Other);
    }

    #[test]
    fn atomic_write_and_listing() {
        let d = tempfile::tempdir().unwrap();
        fs::create_dir_all(d.path().join(".obsidian")).unwrap();
        fs::write(d.path().join(".obsidian/app.json"), "{}").unwrap();
        let v = Vault::open(d.path()).unwrap();
        v.write_atomic("f/n.md", b"hello").unwrap();
        v.write_atomic("f/n.md", b"hello2").unwrap();
        assert_eq!(v.read_text("f/n.md").unwrap(), "hello2");
        assert!(v.create("f/n.md", b"x").is_err());
        let files = v.list_files().unwrap();
        assert_eq!(files.len(), 1);
        assert_eq!(files[0].path, "f/n.md");
        assert_eq!(v.list_folders().unwrap(), vec!["f"]);
        // no temp files left
        assert_eq!(fs::read_dir(d.path().join("f")).unwrap().count(), 1);
        v.rename("f/n.md", "g/m.md").unwrap();
        assert!(v.exists("g/m.md"));
        assert!(v.rename("missing.md", "x.md").is_err());
        v.write_atomic("g/o.md", b"o").unwrap();
        assert!(matches!(
            v.rename("g/m.md", "g/o.md"),
            Err(Error::Exists(_))
        ));
        let t = v.trash_local("g/m.md").unwrap();
        assert_eq!(t, ".trash/g/m.md");
        v.write_atomic("g/m.md", b"again").unwrap();
        assert_eq!(v.trash_local("g/m.md").unwrap(), ".trash/g/m (1).md");
        assert!(v.read("nope.md").is_err());
    }

    #[test]
    fn preserves_permissions_and_cleans_tmp() {
        use std::os::unix::fs::PermissionsExt;
        let d = tempfile::tempdir().unwrap();
        let v = Vault::open(d.path()).unwrap();
        v.write_atomic("a.md", b"1").unwrap();
        fs::set_permissions(d.path().join("a.md"), fs::Permissions::from_mode(0o600)).unwrap();
        v.write_atomic("a.md", b"2").unwrap();
        assert_eq!(
            fs::metadata(d.path().join("a.md"))
                .unwrap()
                .permissions()
                .mode()
                & 0o777,
            0o600
        );
        fs::write(d.path().join(".a.md.tessella-tmp-1-1"), b"partial").unwrap();
        assert_eq!(v.cleanup_temp_files().unwrap(), 1);
    }

    #[test]
    fn invalid_utf8_is_lossy() {
        let d = tempfile::tempdir().unwrap();
        fs::write(d.path().join("b.md"), [0x66, 0xff, 0x67]).unwrap();
        let v = Vault::open(d.path()).unwrap();
        assert_eq!(v.read_text("b.md").unwrap(), "f\u{fffd}g");
    }
}
