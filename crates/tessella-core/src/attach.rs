//! Attachments pasted or dropped into a note: where they go, what they are
//! called and the link written into the note.
//!
//! The folder setting reads like a path:
//! - empty or `/`: the vault's root;
//! - `./`: the note's own folder; `./sub`: a folder inside it;
//! - anything else: that folder of the vault.
//!
//! Nothing here touches the disk: the app writes the file atomically and
//! the index picks it up.

use serde::{Deserialize, Serialize};

use crate::error::Error;
use crate::vault::normalize_rel;

/// How a link to a new attachment is written.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum LinkStyle {
    /// `![[name.png]]`
    #[default]
    Wiki,
    /// `![name](relative%20path.png)`
    Markdown,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct AttachSettings {
    pub folder: String,
    pub link_style: LinkStyle,
}

impl Default for AttachSettings {
    fn default() -> Self {
        AttachSettings {
            folder: String::new(),
            link_style: LinkStyle::Wiki,
        }
    }
}

fn parent(path: &str) -> &str {
    path.rfind('/').map(|i| &path[..i]).unwrap_or("")
}

/// The vault folder where an attachment of `note` goes ("" = root).
/// A setting that would leave the vault is refused.
pub fn target_dir(setting: &str, note: &str) -> Result<String, Error> {
    let s = setting.trim().replace('\\', "/");
    let (base, rest) = if s == "." || s == "./" {
        (parent(note), "")
    } else if let Some(r) = s.strip_prefix("./") {
        (parent(note), r)
    } else {
        ("", s.as_str())
    };
    let joined = match (base.is_empty(), rest.trim_matches('/').is_empty()) {
        (_, true) => base.to_string(),
        (true, false) => rest.trim_matches('/').to_string(),
        (false, false) => format!("{base}/{}", rest.trim_matches('/')),
    };
    if joined.is_empty() {
        return Ok(String::new());
    }
    normalize_rel(&joined).map_err(|_| Error::InvalidPath(setting.to_string()))
}

/// A file name safe on disk and inside a link: no folders, no characters
/// that links use (`[ ] | # ^`), no control characters, never hidden.
pub fn clean_name(name: &str) -> String {
    let base = name.rsplit(['/', '\\']).next().unwrap_or("");
    let mut out: String = base
        .chars()
        .map(|c| match c {
            '[' | ']' | '|' | '#' | '^' | ':' | '*' | '?' | '"' | '<' | '>' => '-',
            c if c.is_control() => '-',
            c => c,
        })
        .collect();
    out = out.trim().trim_start_matches('.').trim().to_string();
    // Keep names to a size every file system accepts (255 bytes).
    if out.len() > 200 {
        let (stem, ext) = split_ext(&out);
        let ext = if ext.len() <= 16 { ext } else { "" };
        let mut cut = 200 - ext.len().min(200);
        while !stem.is_char_boundary(cut.min(stem.len())) {
            cut -= 1;
        }
        let stem = &stem[..cut.min(stem.len())];
        out = if ext.is_empty() {
            stem.to_string()
        } else {
            format!("{stem}.{ext}")
        };
    }
    if out.is_empty() || out.starts_with('.') {
        "file".to_string() + &out
    } else {
        out
    }
}

/// Stem and extension (without the dot); a leading dot is not an extension.
pub fn split_ext(name: &str) -> (&str, &str) {
    match name.rfind('.') {
        Some(i) if i > 0 && i + 1 < name.len() => (&name[..i], &name[i + 1..]),
        _ => (name, ""),
    }
}

/// Whether a file with this extension is shown inside the note (`!`).
pub fn is_embedded(ext: &str) -> bool {
    matches!(
        ext.to_ascii_lowercase().as_str(),
        "png"
            | "jpg"
            | "jpeg"
            | "gif"
            | "webp"
            | "avif"
            | "bmp"
            | "svg"
            | "mp3"
            | "wav"
            | "ogg"
            | "oga"
            | "m4a"
            | "flac"
            | "webm"
            | "mp4"
            | "m4v"
            | "mov"
            | "ogv"
            | "pdf"
    )
}

/// `path` relative to the folder of `from`, with `..` where needed.
pub fn relative(from: &str, path: &str) -> String {
    let a: Vec<&str> = parent(from).split('/').filter(|s| !s.is_empty()).collect();
    let b: Vec<&str> = path.split('/').collect();
    let common = a
        .iter()
        .zip(b.iter())
        .take(b.len().saturating_sub(1))
        .take_while(|(x, y)| x == y)
        .count();
    let mut parts: Vec<&str> = vec![".."; a.len() - common];
    parts.extend(&b[common..]);
    parts.join("/")
}

/// Characters a Markdown link destination cannot hold as they are.
fn encode_dest(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for c in s.chars() {
        match c {
            ' ' => out.push_str("%20"),
            '(' => out.push_str("%28"),
            ')' => out.push_str("%29"),
            '<' => out.push_str("%3C"),
            '>' => out.push_str("%3E"),
            '%' => out.push_str("%25"),
            c => out.push(c),
        }
    }
    out
}

/// The text inserted in `note` for the attachment at vault path `path`.
/// `short_ok` tells whether the bare file name resolves to that file from
/// the note (no other file has the same name).
pub fn link_text(note: &str, path: &str, style: LinkStyle, short_ok: bool) -> String {
    let name = path.rsplit('/').next().unwrap_or(path);
    let (stem, ext) = split_ext(name);
    let bang = if is_embedded(ext) { "!" } else { "" };
    match style {
        LinkStyle::Wiki => {
            let target = if short_ok { name } else { path };
            format!("{bang}[[{target}]]")
        }
        LinkStyle::Markdown => {
            let label = stem.replace(['[', ']'], "");
            format!("{bang}[{label}]({})", encode_dest(&relative(note, path)))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn folders() {
        assert_eq!(target_dir("", "a/b/N.md").unwrap(), "");
        assert_eq!(target_dir("/", "a/b/N.md").unwrap(), "");
        assert_eq!(target_dir("./", "a/b/N.md").unwrap(), "a/b");
        assert_eq!(target_dir(".", "N.md").unwrap(), "");
        assert_eq!(target_dir("./img", "a/N.md").unwrap(), "a/img");
        assert_eq!(target_dir("./img/", "N.md").unwrap(), "img");
        assert_eq!(
            target_dir("Pièces jointes/", "a/N.md").unwrap(),
            "Pièces jointes"
        );
        assert_eq!(target_dir(" /x/y ", "N.md").unwrap(), "x/y");
        assert!(target_dir("../dehors", "N.md").is_err());
        assert!(target_dir("./../..", "a/N.md").is_err());
    }

    #[test]
    fn names() {
        assert_eq!(clean_name("photo.png"), "photo.png");
        assert_eq!(clean_name("/tmp/x/Plan [v2]#1.pdf"), "Plan -v2--1.pdf");
        assert_eq!(clean_name("C:\\Users\\a\\b.txt"), "b.txt");
        assert_eq!(clean_name("..hidden"), "hidden");
        assert_eq!(clean_name("   "), "file");
        assert_eq!(clean_name("a\u{7}b"), "a-b");
        let long = format!("{}.png", "é".repeat(300));
        let c = clean_name(&long);
        assert!(c.len() <= 204 && c.ends_with(".png"), "{c}");
        assert_eq!(split_ext("a.tar.gz"), ("a.tar", "gz"));
        assert_eq!(split_ext(".x"), (".x", ""));
        assert_eq!(split_ext("x."), ("x.", ""));
    }

    #[test]
    fn links() {
        assert_eq!(relative("a/b/N.md", "a/b/i.png"), "i.png");
        assert_eq!(relative("a/b/N.md", "a/c/i.png"), "../c/i.png");
        assert_eq!(relative("N.md", "x/i.png"), "x/i.png");
        assert_eq!(relative("a/N.md", "i.png"), "../i.png");
        assert_eq!(relative("a/N.md", "a/i.png"), "i.png");
        assert_eq!(
            link_text("N.md", "img/Mon image.png", LinkStyle::Wiki, true),
            "![[Mon image.png]]"
        );
        assert_eq!(
            link_text("N.md", "img/Mon image.png", LinkStyle::Wiki, false),
            "![[img/Mon image.png]]"
        );
        assert_eq!(
            link_text("d/N.md", "img/Mon (1).png", LinkStyle::Markdown, true),
            "![Mon (1)](../img/Mon%20%281%29.png)"
        );
        assert_eq!(
            link_text("N.md", "Devis.odt", LinkStyle::Wiki, true),
            "[[Devis.odt]]"
        );
        assert_eq!(
            link_text("N.md", "x/50%.zip", LinkStyle::Markdown, true),
            "[50%](x/50%25.zip)"
        );
    }
}
