//! Application settings, stored in `$XDG_CONFIG_HOME/tessella/settings.json`.
//! Nothing is written there until a setting is changed.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use tessella_core::Error;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct Settings {
    /// "auto" (system language), "fr" or "en".
    pub language: String,
    /// "system", "light" or "dark".
    pub theme: String,
    /// Accent colour as #rrggbb; `system` = the desktop's accent; empty = the theme's own.
    pub accent: String,
    pub font_size: u8,
    pub readable_width: bool,
    pub spellcheck: bool,
    pub vim: bool,
    pub line_numbers: bool,
    /// Load images and media from the internet inside notes.
    pub remote_media: bool,
    /// Milliseconds of inactivity before an edited note is saved.
    pub autosave_ms: u32,
    /// Minutes between automatic Git commits of the vault; 0 = off.
    pub git_auto_commit_minutes: u32,
    /// After an automatic commit, also pull and push.
    pub git_auto_sync: bool,
    pub recent_vaults: Vec<RecentVault>,
    /// Match whole words in the quick switcher, the palette and link
    /// suggestions instead of fuzzy matching.
    pub exact_match: bool,
    /// Show a desktop notification when background sync fails or leaves
    /// conflicts while the window is not in front.
    pub system_notifications: bool,
    /// Key bindings chosen by the user, by command id; an empty list
    /// removes the command's default keys.
    pub keys: std::collections::BTreeMap<String, Vec<String>>,
    /// While typing, the panels, tabs and status bar fade away until the
    /// pointer moves or the keyboard leaves the text.
    pub focus_mode: bool,
    /// Version of the design the settings were saved under: a file from an
    /// older design has none (0), so its defaults can move with the design.
    #[serde(default)]
    pub design: u8,
}

/// The design the defaults belong to (2: 17 px text).
pub const DESIGN: u8 = 2;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RecentVault {
    pub path: String,
    pub opened_at: u64,
}

impl Default for Settings {
    fn default() -> Self {
        Settings {
            language: "auto".into(),
            theme: "system".into(),
            accent: String::new(),
            font_size: 17,
            readable_width: true,
            spellcheck: true,
            vim: false,
            line_numbers: false,
            remote_media: true,
            autosave_ms: 600,
            git_auto_commit_minutes: 0,
            git_auto_sync: false,
            recent_vaults: Vec::new(),
            exact_match: false,
            system_notifications: true,
            keys: Default::default(),
            focus_mode: true,
            design: DESIGN,
        }
    }
}

impl Settings {
    pub fn default_file() -> Option<PathBuf> {
        tessella_core::dirs::config_root().map(|d| d.join("settings.json"))
    }

    /// Read settings; a missing or unreadable file gives the defaults.
    pub fn load(file: &Path) -> Settings {
        std::fs::read(file)
            .ok()
            .and_then(|b| serde_json::from_slice(&b).ok())
            .unwrap_or_default()
    }

    pub fn save(&self, file: &Path) -> Result<(), Error> {
        if let Some(dir) = file.parent() {
            std::fs::create_dir_all(dir)?;
        }
        let data = serde_json::to_vec_pretty(self).map_err(|e| Error::Other(e.to_string()))?;
        tessella_core::vault::atomic_write(file, &data)
    }

    /// Clamp values a hand-edited file may have set out of range.
    pub fn sanitized(mut self) -> Settings {
        if !["auto", "fr", "en"].contains(&self.language.as_str()) {
            self.language = "auto".into();
        }
        if !["system", "light", "dark"].contains(&self.theme.as_str()) {
            self.theme = "system".into();
        }
        let hex = self.accent.len() == 7
            && self.accent.starts_with('#')
            && self.accent[1..].chars().all(|c| c.is_ascii_hexdigit());
        if !hex && self.accent != "system" {
            self.accent.clear();
        }
        // The text grew from 16 to 17 px: a size left at the old default follows it.
        if self.design < DESIGN {
            if self.font_size == 16 {
                self.font_size = 17;
            }
            self.design = DESIGN;
        }
        self.font_size = self.font_size.clamp(10, 32);
        self.autosave_ms = self.autosave_ms.clamp(100, 10_000);
        if self.git_auto_commit_minutes > 0 {
            self.git_auto_commit_minutes = self.git_auto_commit_minutes.clamp(1, 1440);
        }
        self.recent_vaults.truncate(20);
        // Bounded, so a hand-edited file cannot slow the start down.
        self.keys.retain(|id, _| !id.is_empty() && id.len() <= 100);
        while self.keys.len() > 1000 {
            let last = self.keys.keys().next_back().cloned().unwrap_or_default();
            self.keys.remove(&last);
        }
        for keys in self.keys.values_mut() {
            keys.retain(|k| !k.is_empty() && k.len() <= 40);
            keys.truncate(4);
            keys.dedup();
        }
        self
    }

    pub fn remember_vault(&mut self, path: &str, now: u64) {
        self.recent_vaults.retain(|v| v.path != path);
        self.recent_vaults.insert(
            0,
            RecentVault {
                path: path.to_string(),
                opened_at: now,
            },
        );
        self.recent_vaults.truncate(20);
    }
}

/// Settings of one vault, kept outside it in
/// `$XDG_CONFIG_HOME/tessella/vaults/<id>.json` so the vault stays untouched.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct VaultSettings {
    pub periodic: tessella_core::periodic::PeriodicSettings,
    pub templates: tessella_core::template::TemplateSettings,
    pub attachments: tessella_core::attach::AttachSettings,
    pub graph: GraphPrefs,
    /// Last options of the static site export, and where it went.
    pub publish: tessella_core::publish::PublishOptions,
    pub publish_dir: String,
    /// Bookmarked notes, headings, searches and folders, in the user's order.
    pub bookmarks: Vec<Bookmark>,
    /// Names of the CSS snippets turned on for this vault, in the order applied.
    pub snippets: Vec<String>,
}

/// One bookmark. `kind` is "note", "heading", "search" or "folder"; `sub` is
/// the heading of a "heading" bookmark and `query` the text of a "search" one.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct Bookmark {
    pub kind: String,
    pub path: String,
    pub sub: String,
    pub query: String,
    /// Optional name shown instead of the path or query.
    pub title: String,
}

/// How the graph view of a vault is set up (filters, groups, forces, display).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct GraphPrefs {
    pub filter: String,
    pub attachments: bool,
    pub unresolved: bool,
    pub orphans: bool,
    pub tags: bool,
    pub groups: Vec<tessella_core::graph::GroupRule>,
    /// Repulsion between nodes.
    pub repel: f32,
    /// Rest length of a link.
    pub link_distance: f32,
    /// Pull towards the centre.
    pub gravity: f32,
    /// Node size multiplier.
    pub node_size: f32,
    /// Zoom level from which names are drawn.
    pub label_zoom: f32,
    pub local_depth: u32,
    pub local_incoming: bool,
    pub local_outgoing: bool,
    pub local_tags: bool,
}

impl Default for GraphPrefs {
    fn default() -> Self {
        GraphPrefs {
            filter: String::new(),
            attachments: false,
            unresolved: false,
            orphans: true,
            tags: false,
            groups: Vec::new(),
            repel: 1.0,
            link_distance: 1.0,
            gravity: 1.0,
            node_size: 1.0,
            label_zoom: 1.2,
            local_depth: 1,
            local_incoming: true,
            local_outgoing: true,
            local_tags: false,
        }
    }
}

impl VaultSettings {
    pub fn default_file(root: &Path) -> Option<PathBuf> {
        tessella_core::dirs::config_root().map(|d| {
            d.join("vaults")
                .join(format!("{}.json", tessella_core::dirs::vault_id(root)))
        })
    }

    pub fn load(file: &Path) -> VaultSettings {
        std::fs::read(file)
            .ok()
            .and_then(|b| serde_json::from_slice(&b).ok())
            .unwrap_or_default()
    }

    pub fn save(&self, file: &Path) -> Result<(), Error> {
        if let Some(dir) = file.parent() {
            std::fs::create_dir_all(dir)?;
        }
        let data = serde_json::to_vec_pretty(self).map_err(|e| Error::Other(e.to_string()))?;
        tessella_core::vault::atomic_write(file, &data)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn roundtrip_defaults_and_clamping() {
        let d = tempfile::tempdir().unwrap();
        let f = d.path().join("cfg/settings.json");
        assert_eq!(Settings::load(&f), Settings::default());
        let mut s = Settings {
            language: "fr".into(),
            accent: "#12abef".into(),
            ..Default::default()
        };
        s.remember_vault("/a", 1);
        s.remember_vault("/b", 2);
        s.remember_vault("/a", 3);
        assert_eq!(
            s.recent_vaults
                .iter()
                .map(|v| v.path.as_str())
                .collect::<Vec<_>>(),
            vec!["/a", "/b"]
        );
        s.save(&f).unwrap();
        assert_eq!(Settings::load(&f), s);
        std::fs::write(
            &f,
            r#"{"theme":"neon","fontSize":200,"accent":"red","unknown":1}"#,
        )
        .unwrap();
        let l = Settings::load(&f).sanitized();
        assert_eq!(
            (
                l.theme.as_str(),
                l.font_size,
                l.accent.as_str(),
                l.language.as_str()
            ),
            ("system", 32, "", "auto")
        );
        // A file from the first design moves its default text size to 17 px.
        std::fs::write(&f, r#"{"fontSize":16}"#).unwrap();
        let old = Settings::load(&f).sanitized();
        assert_eq!((old.font_size, old.design), (17, DESIGN));
        std::fs::write(&f, r#"{"fontSize":15}"#).unwrap();
        assert_eq!(Settings::load(&f).sanitized().font_size, 15);
        let mut kept = Settings::default();
        kept.font_size = 16;
        assert_eq!(kept.sanitized().font_size, 16);
        std::fs::write(&f, "not json").unwrap();
        assert_eq!(Settings::load(&f), Settings::default());
    }
}
