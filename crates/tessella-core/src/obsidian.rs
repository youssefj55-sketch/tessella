//! The few settings of an Obsidian vault that decide where files go, read from
//! its `.obsidian/` folder so that such a vault works with no setting by hand.
//!
//! Read only: each file is opened for reading and nothing in `.obsidian/` is
//! ever created, changed or removed (ADR 0013). A file that is missing, empty
//! or not valid JSON gives nothing, and a key with an unexpected type is left
//! out: the caller keeps its own default.
//!
//! Which files and keys hold what comes from public sources only (the help
//! pages for the options, forum threads and vault files that people published,
//! listed in ADR 0013), never from the app's code:
//! - `app.json`: `attachmentFolderPath` ("/" the vault root, "./" the note's
//!   folder, "./name" a folder beside the note, anything else a vault folder),
//!   `useMarkdownLinks` (true: `[text](path)` links), `newFileLocation`
//!   ("folder" with `newFileFolderPath`: where new notes go);
//! - `daily-notes.json`: `folder`, `format` (a date format), `template` (a note
//!   path, usually without `.md`), `autorun` (open today's note at start);
//! - `templates.json`: `folder`.

use std::path::Path;

use serde_json::Value;

/// What an Obsidian vault's settings say. `None`: the vault says nothing.
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct ObsidianSettings {
    pub attachments_folder: Option<String>,
    pub markdown_links: Option<bool>,
    pub new_notes_folder: Option<String>,
    pub daily_folder: Option<String>,
    pub daily_format: Option<String>,
    pub daily_template: Option<String>,
    pub daily_open_on_start: Option<bool>,
    pub templates_folder: Option<String>,
}

fn read_json(dir: &Path, name: &str) -> Option<serde_json::Map<String, Value>> {
    // std::fs::read opens the file read-only; it never creates it.
    let bytes = std::fs::read(dir.join(name)).ok()?;
    match serde_json::from_slice::<Value>(&bytes).ok()? {
        Value::Object(m) => Some(m),
        _ => None,
    }
}

fn string(m: &serde_json::Map<String, Value>, key: &str) -> Option<String> {
    m.get(key).and_then(Value::as_str).map(str::to_string)
}

fn boolean(m: &serde_json::Map<String, Value>, key: &str) -> Option<bool> {
    m.get(key).and_then(Value::as_bool)
}

/// A folder as a vault-relative path with no leading or trailing slash.
fn folder(s: &str) -> String {
    s.trim().trim_matches('/').to_string()
}

impl ObsidianSettings {
    /// Reads the settings of the vault at `root`; an empty value when the
    /// vault has no `.obsidian/` folder.
    pub fn read(root: &Path) -> ObsidianSettings {
        let dir = root.join(".obsidian");
        let mut s = ObsidianSettings::default();
        if !dir.is_dir() {
            return s;
        }
        if let Some(app) = read_json(&dir, "app.json") {
            s.attachments_folder = string(&app, "attachmentFolderPath").map(|p| {
                let p = p.trim().to_string();
                if p == "/" {
                    String::new()
                } else if p == "." || p.starts_with("./") {
                    p
                } else {
                    folder(&p)
                }
            });
            s.markdown_links = boolean(&app, "useMarkdownLinks");
            if string(&app, "newFileLocation").as_deref() == Some("folder") {
                s.new_notes_folder = string(&app, "newFileFolderPath").map(|p| folder(&p));
            }
        }
        if let Some(d) = read_json(&dir, "daily-notes.json") {
            s.daily_folder = string(&d, "folder").map(|p| folder(&p));
            s.daily_format = string(&d, "format").filter(|f| !f.trim().is_empty());
            s.daily_template = string(&d, "template")
                .map(|p| folder(&p))
                .filter(|p| !p.is_empty())
                .map(|p| {
                    if p.ends_with(".md") {
                        p
                    } else {
                        format!("{p}.md")
                    }
                });
            s.daily_open_on_start = boolean(&d, "autorun");
        }
        if let Some(t) = read_json(&dir, "templates.json") {
            s.templates_folder = string(&t, "folder").map(|p| folder(&p));
        }
        s
    }

    pub fn is_empty(&self) -> bool {
        *self == ObsidianSettings::default()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn reads_the_settings_that_decide_where_files_go() {
        let d = tempfile::tempdir().unwrap();
        let o = d.path().join(".obsidian");
        fs::create_dir(&o).unwrap();
        fs::write(o.join("app.json"), r#"{"attachmentFolderPath":"Pièces/Images/","useMarkdownLinks":true,"newFileLocation":"folder","newFileFolderPath":"Inbox","vimMode":true}"#).unwrap();
        fs::write(o.join("daily-notes.json"), r#"{"folder":"Journal/","format":"YYYY/MM/YYYY-MM-DD","template":"Modèles/Jour","autorun":true}"#).unwrap();
        fs::write(o.join("templates.json"), r#"{"folder":"Modèles"}"#).unwrap();
        let s = ObsidianSettings::read(d.path());
        assert_eq!(s.attachments_folder.as_deref(), Some("Pièces/Images"));
        assert_eq!(s.markdown_links, Some(true));
        assert_eq!(s.new_notes_folder.as_deref(), Some("Inbox"));
        assert_eq!(s.daily_folder.as_deref(), Some("Journal"));
        assert_eq!(s.daily_format.as_deref(), Some("YYYY/MM/YYYY-MM-DD"));
        assert_eq!(s.daily_template.as_deref(), Some("Modèles/Jour.md"));
        assert_eq!(s.daily_open_on_start, Some(true));
        assert_eq!(s.templates_folder.as_deref(), Some("Modèles"));
    }

    #[test]
    fn root_and_note_relative_attachment_folders() {
        let d = tempfile::tempdir().unwrap();
        let o = d.path().join(".obsidian");
        fs::create_dir(&o).unwrap();
        for (v, want) in [
            ("/", ""),
            ("./", "./"),
            ("./assets", "./assets"),
            ("media", "media"),
        ] {
            fs::write(
                o.join("app.json"),
                format!(r#"{{"attachmentFolderPath":"{v}"}}"#),
            )
            .unwrap();
            assert_eq!(
                ObsidianSettings::read(d.path())
                    .attachments_folder
                    .as_deref(),
                Some(want),
                "{v}"
            );
        }
    }

    #[test]
    fn missing_empty_or_broken_files_give_nothing_and_nothing_is_created() {
        let d = tempfile::tempdir().unwrap();
        assert!(ObsidianSettings::read(d.path()).is_empty());
        assert!(!d.path().join(".obsidian").exists());
        let o = d.path().join(".obsidian");
        fs::create_dir(&o).unwrap();
        fs::write(o.join("app.json"), "").unwrap();
        fs::write(o.join("daily-notes.json"), "{not json").unwrap();
        fs::write(o.join("templates.json"), r#"{"folder":42}"#).unwrap();
        assert!(ObsidianSettings::read(d.path()).is_empty());
        let mut names: Vec<_> = fs::read_dir(&o)
            .unwrap()
            .map(|e| e.unwrap().file_name())
            .collect();
        names.sort();
        assert_eq!(names, ["app.json", "daily-notes.json", "templates.json"]);
    }

    #[test]
    fn new_notes_folder_only_for_the_folder_choice() {
        let d = tempfile::tempdir().unwrap();
        let o = d.path().join(".obsidian");
        fs::create_dir(&o).unwrap();
        fs::write(
            o.join("app.json"),
            r#"{"newFileLocation":"current","newFileFolderPath":"Inbox"}"#,
        )
        .unwrap();
        assert_eq!(ObsidianSettings::read(d.path()).new_notes_folder, None);
    }
}
