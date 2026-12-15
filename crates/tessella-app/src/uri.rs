//! `tessella://` links, so that other apps, scripts and web pages can point at a note.
//!
//! The scheme is Tessella's own (see docs/URI.md):
//!
//! - `tessella://open?vault=<name or path>&file=<path in the vault>`
//! - `tessella://open?path=<absolute path of a file or folder>`
//! - `tessella://new?vault=<…>&name=<path in the vault>&content=<text>`
//! - `tessella://search?vault=<…>&query=<text>`
//!
//! A link can only reach a vault the user has already opened (one of the recent
//! vaults), named by its folder name or its full path, so a web page cannot make
//! Tessella open an arbitrary folder. `new` never writes on its own: the window
//! asks the user first and shows what would be created.

use percent_encoding::percent_decode_str;
use serde::Serialize;
use std::path::{Component, Path};

pub const SCHEME: &str = "tessella://";
/// Longest link accepted, so a page cannot hand over megabytes of "content".
pub const MAX_LEN: usize = 64 * 1024;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "action", rename_all = "lowercase")]
pub enum Request {
    Open {
        vault: String,
        file: Option<String>,
    },
    New {
        vault: String,
        name: String,
        content: String,
    },
    Search {
        vault: String,
        query: String,
    },
}

impl Request {
    pub fn vault(&self) -> &str {
        match self {
            Request::Open { vault, .. }
            | Request::New { vault, .. }
            | Request::Search { vault, .. } => vault,
        }
    }
}

/// A link, or the reason it was turned down, as the window shows it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase", tag = "kind")]
pub enum Outcome {
    Ok {
        request: Request,
    },
    Error {
        /// Stable code the window translates (`uri.why.<code>`).
        code: &'static str,
        /// The path, vault or action the reason names; may be empty.
        arg: String,
        /// The reason in English, for logs and older windows.
        message: String,
    },
}

/// Why a link was turned down: a code the window translates, and what it names.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Refusal {
    pub code: &'static str,
    pub arg: String,
}

impl Refusal {
    fn new(code: &'static str, arg: impl Into<String>) -> Self {
        Refusal {
            code,
            arg: arg.into(),
        }
    }
}

impl std::fmt::Display for Refusal {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let a = &self.arg;
        match self.code {
            "utf8" => write!(f, "the link is not valid UTF-8"),
            "badPath" => write!(f, "“{a}” is not a path inside a vault"),
            "tooLong" => write!(f, "the link is too long"),
            "notTessella" => write!(f, "not a tessella:// link"),
            "noVault" => write!(f, "the link names no vault"),
            "unknownVault" => write!(f, "“{a}” is not a vault you have opened in Tessella"),
            "severalVaults" => write!(f, "several vaults are named “{a}”: use the full path"),
            "missing" => write!(f, "“{a}” does not exist"),
            "unknownAction" => write!(f, "unknown action “{a}”"),
            other => write!(f, "{other}"),
        }
    }
}

fn decode(v: &str) -> Result<String, Refusal> {
    // In a query, "+" stands for a space.
    let v = v.replace('+', " ");
    percent_decode_str(&v)
        .decode_utf8()
        .map(|s| s.into_owned())
        .map_err(|_| Refusal::new("utf8", ""))
}

/// A path inside a vault: relative, with no `..`, no empty name, no NUL.
fn vault_path(p: &str) -> Result<String, Refusal> {
    let p = p.trim().trim_start_matches('/');
    if p.is_empty() || p.contains('\0') || p.contains('\\') {
        return Err(Refusal::new("badPath", p));
    }
    if Path::new(p)
        .components()
        .any(|c| !matches!(c, Component::Normal(_)))
    {
        return Err(Refusal::new("badPath", p));
    }
    Ok(p.to_string())
}

/// Reads a `tessella://` link. `recent` lists the vault folders the user has opened;
/// `vault=` must name one of them, by full path or by folder name.
pub fn parse(link: &str, recent: &[String]) -> Result<Request, Refusal> {
    if link.len() > MAX_LEN {
        return Err(Refusal::new("tooLong", ""));
    }
    let rest = link
        .strip_prefix(SCHEME)
        .or_else(|| link.strip_prefix("tessella:"))
        .ok_or_else(|| Refusal::new("notTessella", ""))?;
    let (action, query) = rest.split_once('?').unwrap_or((rest, ""));
    let action = action.trim_end_matches('/').to_ascii_lowercase();
    let mut get = std::collections::HashMap::new();
    for pair in query.split('&').filter(|p| !p.is_empty()) {
        let (k, v) = pair.split_once('=').unwrap_or((pair, ""));
        get.entry(decode(k)?).or_insert(decode(v)?);
    }
    let vault = |get: &std::collections::HashMap<String, String>| -> Result<String, Refusal> {
        let v = get
            .get("vault")
            .map(|s| s.trim())
            .filter(|s| !s.is_empty())
            .ok_or_else(|| Refusal::new("noVault", ""))?;
        let by_path = recent
            .iter()
            .find(|r| Path::new(r.as_str()) == Path::new(v));
        let by_name: Vec<&String> = recent
            .iter()
            .filter(|r| {
                Path::new(r.as_str())
                    .file_name()
                    .is_some_and(|n| n.to_string_lossy() == v)
            })
            .collect();
        match (by_path, by_name.as_slice()) {
            (Some(p), _) => Ok(p.clone()),
            (None, [one]) => Ok((*one).clone()),
            (None, []) => Err(Refusal::new("unknownVault", v)),
            (None, _) => Err(Refusal::new("severalVaults", v)),
        }
    };
    match action.as_str() {
        "open" => {
            if let Some(p) = get.get("path") {
                // A full path: the file must exist, and its vault must be a known one.
                let path = Path::new(p);
                if !path.is_absolute() || !path.exists() {
                    return Err(Refusal::new("missing", p.as_str()));
                }
                let (root, rel) = crate::locate_vault(path, recent);
                let root = root.to_string_lossy().to_string();
                if !recent.iter().any(|r| Path::new(r) == Path::new(&root)) {
                    return Err(Refusal::new("unknownVault", root));
                }
                return Ok(Request::Open {
                    vault: root,
                    file: rel,
                });
            }
            let file = get.get("file").map(|f| vault_path(f)).transpose()?;
            Ok(Request::Open {
                vault: vault(&get)?,
                file,
            })
        }
        "new" => {
            let mut name = vault_path(get.get("name").map(String::as_str).unwrap_or(""))?;
            if !name.to_ascii_lowercase().ends_with(".md") {
                name.push_str(".md");
            }
            Ok(Request::New {
                vault: vault(&get)?,
                name,
                content: get.get("content").cloned().unwrap_or_default(),
            })
        }
        "search" => Ok(Request::Search {
            vault: vault(&get)?,
            query: get.get("query").cloned().unwrap_or_default(),
        }),
        other => Err(Refusal::new("unknownAction", other)),
    }
}

/// The first `tessella:` link among command-line arguments.
pub fn find_link(args: &[String]) -> Option<&str> {
    args.iter()
        .skip(1)
        .map(String::as_str)
        .find(|a| a.starts_with("tessella:"))
}

pub fn outcome(link: &str, recent: &[String]) -> Outcome {
    match parse(link, recent) {
        Ok(request) => Outcome::Ok { request },
        Err(r) => Outcome::Error {
            code: r.code,
            message: r.to_string(),
            arg: r.arg,
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn recent(d: &Path) -> Vec<String> {
        vec![
            d.join("Work").to_string_lossy().into(),
            d.join("Home").to_string_lossy().into(),
        ]
    }

    #[test]
    fn opens_a_note_by_vault_name_or_path() {
        let d = tempfile::tempdir().unwrap();
        let r = recent(d.path());
        assert_eq!(
            parse("tessella://open?vault=Work&file=Daily%2F2026-01-02.md", &r).unwrap(),
            Request::Open {
                vault: r[0].clone(),
                file: Some("Daily/2026-01-02.md".into())
            }
        );
        let by_path = format!("tessella://open/?vault={}", r[1]);
        assert_eq!(
            parse(&by_path, &r).unwrap(),
            Request::Open {
                vault: r[1].clone(),
                file: None
            }
        );
    }

    #[test]
    fn opens_a_full_path_only_inside_a_known_vault() {
        let d = tempfile::tempdir().unwrap();
        let work = d.path().join("Work");
        std::fs::create_dir_all(work.join(".tessella")).unwrap();
        std::fs::write(work.join("a b.md"), "x").unwrap();
        let r = recent(d.path());
        let link = format!(
            "tessella://open?path={}",
            work.join("a%20b.md").to_string_lossy()
        );
        assert_eq!(
            parse(&link, &r).unwrap(),
            Request::Open {
                vault: r[0].clone(),
                file: Some("a b.md".into())
            }
        );
        let other = tempfile::tempdir().unwrap();
        std::fs::write(other.path().join("n.md"), "x").unwrap();
        let link = format!(
            "tessella://open?path={}",
            other.path().join("n.md").to_string_lossy()
        );
        assert!(parse(&link, &r)
            .unwrap_err()
            .to_string()
            .contains("not a vault"));
        assert!(parse("tessella://open?path=relative.md", &r).is_err());
    }

    #[test]
    fn new_and_search_decode_their_text() {
        let d = tempfile::tempdir().unwrap();
        let r = recent(d.path());
        assert_eq!(
            parse(
                "tessella://new?vault=Home&name=Inbox/idea&content=Hello+world%0A%23tag",
                &r
            )
            .unwrap(),
            Request::New {
                vault: r[1].clone(),
                name: "Inbox/idea.md".into(),
                content: "Hello world\n#tag".into()
            }
        );
        assert_eq!(
            parse("tessella://search?vault=Home&query=tag%3Aproject", &r).unwrap(),
            Request::Search {
                vault: r[1].clone(),
                query: "tag:project".into()
            }
        );
    }

    #[test]
    fn refuses_unknown_vaults_escapes_and_bad_links() {
        let d = tempfile::tempdir().unwrap();
        let r = recent(d.path());
        assert!(parse("tessella://open?vault=Nope", &r)
            .unwrap_err()
            .to_string()
            .contains("not a vault"));
        assert!(parse("tessella://open?vault=/etc", &r).is_err());
        assert!(parse("tessella://open?vault=Work&file=../secret.md", &r).is_err());
        assert!(parse("tessella://new?vault=Work&name=%2Fetc%2Fpasswd%2F..", &r).is_err());
        assert!(parse("tessella://new?vault=Work", &r).is_err());
        assert!(parse("tessella://delete?vault=Work", &r)
            .unwrap_err()
            .to_string()
            .contains("unknown action"));
        assert!(parse("https://example.org", &r).is_err());
        assert!(parse("tessella://open?vault=%FF", &r).is_err());
        let long = format!(
            "tessella://new?vault=Work&name=a&content={}",
            "x".repeat(MAX_LEN)
        );
        assert!(parse(&long, &r)
            .unwrap_err()
            .to_string()
            .contains("too long"));
    }

    #[test]
    fn same_named_vaults_need_a_path() {
        let r = vec!["/a/Notes".to_string(), "/b/Notes".to_string()];
        assert!(parse("tessella://open?vault=Notes", &r)
            .unwrap_err()
            .to_string()
            .contains("several"));
        assert!(parse("tessella://open?vault=/b/Notes", &r).is_ok());
    }

    #[test]
    fn finds_the_link_among_arguments() {
        let args = vec![
            "tessella".to_string(),
            "--x".into(),
            "tessella://open?vault=W".into(),
        ];
        assert_eq!(find_link(&args), Some("tessella://open?vault=W"));
        assert_eq!(find_link(&args[..2]), None);
    }
}
