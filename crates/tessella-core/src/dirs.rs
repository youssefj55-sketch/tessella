//! Per-user directories (XDG Base Directory specification). Tessella never
//! stores its own data inside a vault.

use std::path::{Path, PathBuf};

fn xdg(var: &str, fallback: &str) -> Option<PathBuf> {
    if let Some(x) = std::env::var_os(var).filter(|x| !x.is_empty()) {
        let p = PathBuf::from(x);
        if p.is_absolute() {
            return Some(p.join("tessella"));
        }
    }
    std::env::var_os("HOME")
        .filter(|h| !h.is_empty())
        .map(|h| PathBuf::from(h).join(fallback).join("tessella"))
}

/// `$XDG_CACHE_HOME/tessella` (rebuildable data: index cache).
pub fn cache_root() -> Option<PathBuf> {
    xdg("XDG_CACHE_HOME", ".cache")
}

/// `$XDG_DATA_HOME/tessella` (data worth keeping: version history).
pub fn data_root() -> Option<PathBuf> {
    xdg("XDG_DATA_HOME", ".local/share")
}

/// `$XDG_CONFIG_HOME/tessella` (settings).
pub fn config_root() -> Option<PathBuf> {
    xdg("XDG_CONFIG_HOME", ".config")
}

/// Stable identifier of a vault, derived from its canonical path.
pub fn vault_id(root: &Path) -> String {
    let h = blake3::hash(root.as_os_str().as_encoded_bytes());
    h.to_hex()[..16].to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ids_and_roots() {
        let id = vault_id(Path::new("/home/x/notes"));
        assert_eq!(id.len(), 16);
        assert_ne!(id, vault_id(Path::new("/home/x/notes2")));
        for r in [cache_root(), data_root(), config_root()]
            .into_iter()
            .flatten()
        {
            assert!(r.ends_with("tessella"));
            assert!(r.is_absolute());
        }
    }
}
