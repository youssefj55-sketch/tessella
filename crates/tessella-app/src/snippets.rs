//! CSS snippets (F97): small style sheets that the user drops in
//! `$XDG_CONFIG_HOME/tessella/snippets/`, outside every vault (ADR 0013),
//! and turns on per vault. The folder is polled so that an edit shows at once.
//!
//! A snippet never reaches the network: `@import` rules and `url()` values
//! that point outside the app are taken out before the sheet is applied, and
//! the user is told how many were.

use std::fs;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use serde::Serialize;

/// Largest snippet read, so a stray big file cannot freeze the window.
pub const MAX_BYTES: u64 = 512 * 1024;

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct SnippetInfo {
    /// File name without `.css`.
    pub name: String,
    pub size: u64,
    /// Seconds since the epoch, 0 when unknown.
    pub modified: u64,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct SnippetCss {
    pub css: String,
    /// `@import` rules and outside `url()` values taken out.
    pub removed: usize,
}

pub fn default_dir() -> Option<PathBuf> {
    tessella_core::dirs::config_root().map(|d| d.join("snippets"))
}

/// The snippets of `dir`, by name. A missing folder has none.
pub fn list(dir: &Path) -> Vec<SnippetInfo> {
    let Ok(rd) = fs::read_dir(dir) else {
        return Vec::new();
    };
    let mut out: Vec<SnippetInfo> = rd
        .filter_map(|e| e.ok())
        .filter_map(|e| {
            let p = e.path();
            let name = p.file_name()?.to_str()?.strip_suffix(".css")?.to_string();
            if !valid_name(&name) {
                return None;
            }
            let md = e.metadata().ok()?;
            if !md.is_file() {
                return None;
            }
            let modified = md
                .modified()
                .ok()
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .map(|d| d.as_secs())
                .unwrap_or(0);
            Some(SnippetInfo {
                name,
                size: md.len(),
                modified,
            })
        })
        .collect();
    out.sort_by(|a, b| {
        a.name
            .to_lowercase()
            .cmp(&b.name.to_lowercase())
            .then(a.name.cmp(&b.name))
    });
    out
}

/// A name is one plain file name: no folder, no hidden file.
pub fn valid_name(name: &str) -> bool {
    !name.is_empty()
        && !name.starts_with('.')
        && !name.contains(['/', '\\', '\0'])
        && name.len() <= 200
}

/// Reads one snippet, made safe to apply.
pub fn read(dir: &Path, name: &str) -> Result<SnippetCss, String> {
    if !valid_name(name) {
        return Err(format!("not a snippet name: {name}"));
    }
    let path = dir.join(format!("{name}.css"));
    let md = fs::metadata(&path).map_err(|e| format!("{name}.css: {e}"))?;
    if !md.is_file() {
        return Err(format!("{name}.css is not a file"));
    }
    if md.len() > MAX_BYTES {
        return Err(format!("{name}.css is larger than {} KB", MAX_BYTES / 1024));
    }
    let bytes = fs::read(&path).map_err(|e| format!("{name}.css: {e}"))?;
    let text = String::from_utf8_lossy(&bytes);
    let (css, removed) = sanitize(&text);
    Ok(SnippetCss { css, removed })
}

/// A value that changes whenever a snippet is added, removed or edited.
pub fn fingerprint(dir: &Path) -> String {
    let mut h = blake3::Hasher::new();
    for s in list(dir) {
        h.update(s.name.as_bytes());
        h.update(&s.size.to_le_bytes());
        h.update(&s.modified.to_le_bytes());
        // Edits within the same second keep the time; the length or the
        // content tells them apart.
        if let Ok(b) = fs::read(dir.join(format!("{}.css", s.name))) {
            h.update(blake3::hash(&b).as_bytes());
        }
    }
    h.finalize().to_hex().to_string()
}

/// Takes out `@import` rules and `url()` values that would load anything
/// from outside the app. Comments and strings are kept as written, so text
/// that only looks like a rule inside them is left alone.
pub fn sanitize(css: &str) -> (String, usize) {
    let b = css.as_bytes();
    let mut out = String::with_capacity(css.len());
    let mut removed = 0;
    let mut i = 0;
    let mut last = 0;
    while i < b.len() {
        match b[i] {
            b'/' if b.get(i + 1) == Some(&b'*') => {
                i = css[i + 2..]
                    .find("*/")
                    .map(|p| i + 2 + p + 2)
                    .unwrap_or(b.len());
            }
            q @ (b'"' | b'\'') => i = skip_string(b, i, q),
            b'@' if starts_ci(b, i + 1, b"import") => {
                out.push_str(&css[last..i]);
                i = end_of_statement(b, i);
                last = i;
                removed += 1;
            }
            b'u' | b'U' if starts_ci(b, i, b"url(") && (i == 0 || !is_ident(b[i - 1])) => {
                let end = end_of_url(b, i + 4);
                let inner = css[i + 4..end].trim_end_matches(')').trim();
                let target = inner.trim_matches(|c| c == '"' || c == '\'').trim();
                if !local_url(target) {
                    out.push_str(&css[last..i]);
                    out.push_str("none");
                    last = end;
                    removed += 1;
                }
                i = end;
            }
            _ => i += 1,
        }
    }
    out.push_str(&css[last..]);
    (out, removed)
}

/// `data:` URLs and fragment references stay inside the page.
fn local_url(u: &str) -> bool {
    let l = u.to_ascii_lowercase();
    l.starts_with("data:") || l.starts_with('#')
}

fn is_ident(c: u8) -> bool {
    c.is_ascii_alphanumeric() || c == b'-' || c == b'_'
}

fn starts_ci(b: &[u8], at: usize, word: &[u8]) -> bool {
    b.len() >= at + word.len() && b[at..at + word.len()].eq_ignore_ascii_case(word)
}

fn skip_string(b: &[u8], start: usize, q: u8) -> usize {
    let mut i = start + 1;
    while i < b.len() {
        match b[i] {
            b'\\' => i += 2,
            c if c == q => return i + 1,
            b'\n' => return i + 1,
            _ => i += 1,
        }
    }
    b.len()
}

/// End of an at-rule statement: after its `;`, or the end of its line when
/// it has none, so one broken rule never swallows the rest of the sheet.
fn end_of_statement(b: &[u8], start: usize) -> usize {
    let mut i = start;
    while i < b.len() {
        match b[i] {
            q @ (b'"' | b'\'') => i = skip_string(b, i, q),
            b';' => return i + 1,
            b'\n' | b'{' | b'}' => return i,
            _ => i += 1,
        }
    }
    b.len()
}

/// Index just past the `)` that closes a `url(`.
fn end_of_url(b: &[u8], start: usize) -> usize {
    let mut i = start;
    while i < b.len() {
        match b[i] {
            q @ (b'"' | b'\'') => i = skip_string(b, i, q),
            b'\\' => i += 2,
            b')' => return i + 1,
            _ => i += 1,
        }
    }
    b.len()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn imports_and_remote_urls_are_taken_out() {
        let css = "@import url(https://x.test/a.css);\n@IMPORT 'b.css';\nbody { color: red; background: url(\"https://x.test/i.png\") }\n.a { background: url(data:image/png;base64,AAA) }\n.b { mask: url(#m) }\n.c { background-image: URL( //x.test/t.png ) }\n";
        let (out, n) = sanitize(css);
        assert_eq!(n, 4, "{out}");
        assert!(!out.contains("x.test"), "{out}");
        assert!(out.contains("color: red"));
        assert!(out.contains("url(data:image/png;base64,AAA)"));
        assert!(out.contains("url(#m)"));
        assert!(out.contains("background: none"));
    }

    #[test]
    fn comments_and_strings_are_left_alone() {
        let css = "/* @import 'x'; url(https://a) */\n.a::after { content: \"url(https://a) @import\" }\n.burl(x) {}\n";
        let (out, n) = sanitize(css);
        assert_eq!(n, 0);
        assert_eq!(out, css);
    }

    #[test]
    fn a_broken_import_stops_at_its_line() {
        let (out, n) = sanitize("@import 'a'\n.b { color: blue }");
        assert_eq!(n, 1);
        assert_eq!(out, "\n.b { color: blue }");
        let (out, n) = sanitize("a { b: url(https://x");
        assert_eq!(n, 1);
        assert_eq!(out, "a { b: none");
    }

    #[test]
    fn list_read_and_fingerprint() {
        let dir = tempfile::tempdir().unwrap();
        let d = dir.path();
        assert!(list(&d.join("missing")).is_empty());
        fs::write(d.join("Wide.css"), "body{max-width:none}").unwrap();
        fs::write(d.join("accent.css"), "@import 'x';:root{--accent:red}").unwrap();
        fs::write(d.join(".hidden.css"), "").unwrap();
        fs::write(d.join("notes.txt"), "").unwrap();
        fs::create_dir(d.join("dir.css")).unwrap();
        let names: Vec<_> = list(d).into_iter().map(|s| s.name).collect();
        assert_eq!(names, ["accent", "Wide"]);
        let r = read(d, "accent").unwrap();
        assert_eq!(r.removed, 1);
        assert_eq!(r.css, ":root{--accent:red}");
        assert!(read(d, "../x").is_err());
        assert!(read(d, "nope").is_err());
        let before = fingerprint(d);
        fs::write(d.join("Wide.css"), "body{max-width:1px}").unwrap();
        assert_ne!(fingerprint(d), before);
        fs::write(d.join("big.css"), vec![b' '; MAX_BYTES as usize + 1]).unwrap();
        assert!(read(d, "big").is_err());
    }
}
