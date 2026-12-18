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
    /// Folder of new notes; empty = the folder of the note open at the time.
    pub new_notes_folder: String,
    /// The values last taken from the vault's `.obsidian/` settings: one that
    /// still equals the setting here is followed when the vault changes it; a
    /// setting changed here is kept.
    pub from_obsidian: ObsidianTaken,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct ObsidianTaken {
    pub attachments_folder: Option<String>,
    pub link_style: Option<tessella_core::attach::LinkStyle>,
    pub new_notes_folder: Option<String>,
    pub daily_folder: Option<String>,
    pub daily_format: Option<String>,
    pub daily_template: Option<String>,
    pub daily_open_on_start: Option<bool>,
    pub templates_folder: Option<String>,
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
    /// Follows what an Obsidian vault's own settings say, for each setting
    /// that the user has not changed here since it was last taken (or, on the
    /// first open, whatever the layout suggested). True if anything changed.
    pub fn follow_obsidian(
        &mut self,
        o: &tessella_core::obsidian::ObsidianSettings,
        first_open: bool,
    ) -> bool {
        use tessella_core::attach::LinkStyle;
        let before = self.clone();
        fn take<T: Clone + PartialEq>(
            cur: &mut T,
            last: &mut Option<T>,
            new: Option<T>,
            first: bool,
        ) {
            let Some(v) = new else { return };
            if first || last.as_ref().is_none_or(|l| l == cur) {
                *cur = v.clone();
            }
            *last = Some(v);
        }
        let t = &mut self.from_obsidian;
        take(
            &mut self.attachments.folder,
            &mut t.attachments_folder,
            o.attachments_folder.clone(),
            first_open,
        );
        take(
            &mut self.attachments.link_style,
            &mut t.link_style,
            o.markdown_links.map(|m| {
                if m {
                    LinkStyle::Markdown
                } else {
                    LinkStyle::Wiki
                }
            }),
            first_open,
        );
        take(
            &mut self.new_notes_folder,
            &mut t.new_notes_folder,
            o.new_notes_folder.clone(),
            first_open,
        );
        take(
            &mut self.periodic.day.folder,
            &mut t.daily_folder,
            o.daily_folder.clone(),
            first_open,
        );
        take(
            &mut self.periodic.day.format,
            &mut t.daily_format,
            o.daily_format.clone(),
            first_open,
        );
        take(
            &mut self.periodic.day.template,
            &mut t.daily_template,
            o.daily_template.clone(),
            first_open,
        );
        take(
            &mut self.periodic.open_on_start,
            &mut t.daily_open_on_start,
            o.daily_open_on_start,
            first_open,
        );
        take(
            &mut self.templates.folder,
            &mut t.templates_folder,
            o.templates_folder.clone(),
            first_open,
        );
        *self != before
    }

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
    fn obsidian_settings_are_followed_unless_changed_here() {
        use tessella_core::attach::LinkStyle;
        use tessella_core::obsidian::ObsidianSettings;
        let mut o = ObsidianSettings {
            attachments_folder: Some("media".into()),
            markdown_links: Some(true),
            daily_folder: Some("Journal".into()),
            daily_format: Some("DD-MM-YYYY".into()),
            templates_folder: Some("Modèles".into()),
            ..Default::default()
        };
        let mut v = VaultSettings::default();
        v.attachments.folder = "assets".into(); // guessed from the layout
        assert!(v.follow_obsidian(&o, true));
        assert_eq!(v.attachments.folder, "media");
        assert_eq!(v.attachments.link_style, LinkStyle::Markdown);
        assert_eq!(v.periodic.day.folder, "Journal");
        assert_eq!(v.periodic.day.format, "DD-MM-YYYY");
        assert_eq!(v.templates.folder, "Modèles");
        assert!(!v.follow_obsidian(&o, false));
        // Changed here: kept. Not changed here: follows the vault.
        v.periodic.day.folder = "Jours".into();
        o.daily_folder = Some("Daily".into());
        o.attachments_folder = Some("./".into());
        assert!(v.follow_obsidian(&o, false));
        assert_eq!(v.periodic.day.folder, "Jours");
        assert_eq!(v.attachments.folder, "./");
    }

    #[test]
    fn roundtrip_defaults_and_clamping() {
        let d = tempfile::tempdir().unwrap();
        let f = d.path().join("cfg/settings.json");
        assert_eq!(Settings::load(&f), Settings::default());
        let mut s = Settings {
            language: "fr".into(),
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
            (l.theme.as_str(), l.font_size, l.language.as_str()),
            ("system", 32, "auto")
        );
        // A file from the first design moves its default text size to 17 px.
        std::fs::write(&f, r#"{"fontSize":16}"#).unwrap();
        let old = Settings::load(&f).sanitized();
        assert_eq!((old.font_size, old.design), (17, DESIGN));
        std::fs::write(&f, r#"{"fontSize":15}"#).unwrap();
        assert_eq!(Settings::load(&f).sanitized().font_size, 15);
        let kept = Settings {
            font_size: 16,
            ..Default::default()
        };
        assert_eq!(kept.sanitized().font_size, 16);
        std::fs::write(&f, "not json").unwrap();
        assert_eq!(Settings::load(&f), Settings::default());
    }
}
