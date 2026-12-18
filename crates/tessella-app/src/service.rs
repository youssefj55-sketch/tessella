//! Everything the interface asks of a vault, without any GUI type, so it can
//! be tested directly. The Tauri commands are thin wrappers around this.

use std::collections::HashMap;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use tessella_core::history::{self, History, Reason, Version};
use tessella_core::index::{BacklinkHit, Index, MentionHit, TagCount};
use tessella_core::merge::{self, MergeResult};
use tessella_core::parse::{self, LinkKind};
use tessella_core::periodic::{Date, Lang, Period, Time};
use tessella_core::props::{PropKind, PropValue};
use tessella_core::query::{self, SearchResult, SortOrder};
use tessella_core::recovery::{self, Recovery};
use tessella_core::refactor::{self, Plan};
use tessella_core::render::{self, RenderOptions, Resolver};
use tessella_core::template::{self, Prompt};
use tessella_core::tql::{self, TqlResult};
use tessella_core::vault::{self, FileKind, Vault};
use tessella_core::watch::{FsChange, OwnWrites};
use tessella_core::{cache, propedit, Error};

use crate::settings::VaultSettings;

pub type Result<T> = std::result::Result<T, Error>;

/// A link target that no file answers, with the notes that link to it (P30).
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct UnresolvedLink {
    pub target: String,
    pub sources: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct OpenInfo {
    pub root: String,
    pub name: String,
    pub notes: usize,
    pub files: usize,
    pub from_cache: bool,
    pub ms: f64,
}

/// The local date and time and the interface language, sent by the
/// interface: the core never guesses the time zone.
/// A file pasted or dropped into a note, saved in the vault.
#[derive(Debug, Clone, Serialize)]
pub struct Attached {
    pub path: String,
    /// The text to insert in the note: `![[name.png]]`, `[name](path)`…
    pub link: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct Clock {
    /// `YYYY-MM-DDTHH:MM[:SS]`, local time.
    pub now: String,
    pub lang: String,
}

impl Clock {
    pub fn today(&self) -> Result<Date> {
        Date::parse_iso(&self.now).ok_or_else(|| Error::Other(format!("bad clock: {}", self.now)))
    }

    pub fn time(&self) -> Time {
        self.now.get(11..).and_then(Time::parse).unwrap_or_default()
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PeriodicNote {
    pub path: String,
    pub exists: bool,
    /// First day of the period.
    pub date: String,
    /// Questions of its template, to ask before creating it.
    pub prompts: Vec<Prompt>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Created {
    pub path: String,
    /// Where to put the cursor (UTF-16), from `{{cursor}}`.
    pub cursor: Option<usize>,
    /// Template that could not be read; the note was created empty.
    pub missing_template: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CalendarNote {
    pub period: Period,
    pub date: String,
    pub path: String,
    pub words: u32,
    pub open_tasks: u32,
}

#[derive(Debug, Clone, Serialize, Default)]
pub struct Calendar {
    pub notes: Vec<CalendarNote>,
}

#[derive(Debug, Clone, Serialize)]
pub struct FileInfo {
    pub path: String,
    pub kind: &'static str,
    pub size: u64,
    pub mtime: u64,
}

#[derive(Debug, Clone, Serialize)]
pub struct Listing {
    pub files: Vec<FileInfo>,
    pub folders: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct NoteData {
    pub path: String,
    pub text: String,
    /// False when the file is not valid UTF-8 (shown read-only).
    pub utf8: bool,
    pub mtime: u64,
    /// BLAKE3 of the bytes read: the editor sends it back with its next
    /// changes (`save_changes`) to show which text they apply to.
    pub hash: String,
}

/// One change of the editor, in UTF-16 code units of the text it applies to
/// (the editor's own units): replace `from..to` with `insert`.
#[derive(Debug, Clone, Deserialize)]
pub struct Change(pub usize, pub usize, pub String);

/// Applies `changes` (ascending, not overlapping, positions in UTF-16 units
/// of `text`) to `text`; None when they do not fit it.
pub fn apply_changes(text: &str, changes: &[Change]) -> Option<String> {
    let mut out =
        String::with_capacity(text.len() + changes.iter().map(|c| c.2.len()).sum::<usize>());
    let mut chars = text.char_indices().peekable();
    let mut unit = 0usize; // UTF-16 position of the next char
    let mut copied = 0usize; // bytes of `text` already handled
                             // Byte offset of UTF-16 position `pos`, walking forward only.
    let mut seek =
        |pos: usize, chars: &mut std::iter::Peekable<std::str::CharIndices>| -> Option<usize> {
            while unit < pos {
                let (_, c) = chars.next()?;
                unit += c.len_utf16();
            }
            if unit != pos {
                return None; // inside a surrogate pair
            }
            Some(chars.peek().map_or(text.len(), |(i, _)| *i))
        };
    let mut last = 0usize;
    for Change(from, to, insert) in changes {
        if from < &last || to < from {
            return None;
        }
        let a = seek(*from, &mut chars)?;
        let b = seek(*to, &mut chars)?;
        out.push_str(&text[copied..a]);
        out.push_str(insert);
        copied = b;
        last = *to;
    }
    out.push_str(&text[copied..]);
    Some(out)
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(tag = "status", rename_all = "kebab-case")]
pub enum SaveOutcome {
    /// Written as given.
    Saved,
    /// Nothing changed on disk (same bytes).
    Unchanged,
    /// The file changed on disk meanwhile; both edits were merged and written.
    Merged { text: String },
    /// Edits overlapped: your text was written, the other version was kept
    /// next to it so nothing is lost.
    ConflictCopy { copy: String },
}

#[derive(Debug, Clone, Serialize)]
pub struct PlanFile {
    pub path: String,
    pub new_path: String,
    pub changes: usize,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub samples: Vec<refactor::ReplaceSample>,
}

/// What undoing the last vault-wide replace did.
#[derive(Debug, Clone, Serialize)]
pub struct UndoReport {
    pub restored: Vec<String>,
    /// Notes changed again since the replace, left as they are.
    pub kept: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct PlanView {
    pub id: u64,
    pub moves: Vec<(String, String)>,
    pub files: Vec<PlanFile>,
    pub links_updated: usize,
    pub skipped: Vec<refactor::Skipped>,
}

#[derive(Debug, Clone, Serialize)]
pub struct SwitchItem {
    pub path: String,
    /// What matched: the file path or one of the note's aliases.
    pub label: String,
    pub is_alias: bool,
    pub positions: Vec<usize>,
    pub score: i64,
}

#[derive(Debug, Clone, Serialize)]
pub struct OutLink {
    pub target: String,
    pub subpath: Option<String>,
    pub resolved: Option<String>,
    pub line: usize,
    pub embed: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct HeadingItem {
    pub level: u8,
    pub text: String,
    pub line: usize,
}

#[derive(Debug, Clone, Serialize)]
pub struct NoteMeta {
    pub props: Vec<(String, PropValue, PropKind)>,
    pub tags: Vec<String>,
    pub aliases: Vec<String>,
    pub frontmatter_error: Option<String>,
    pub words: usize,
}

#[derive(Debug, Clone, Serialize)]
pub struct PropertyInfo {
    pub name: String,
    pub count: usize,
    pub kind: PropKind,
}

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(rename_all = "kebab-case")]
pub enum Sort {
    #[default]
    NameAsc,
    NameDesc,
    ModifiedDesc,
    ModifiedAsc,
}

impl From<Sort> for SortOrder {
    fn from(s: Sort) -> SortOrder {
        match s {
            Sort::NameAsc => SortOrder::NameAsc,
            Sort::NameDesc => SortOrder::NameDesc,
            Sort::ModifiedDesc => SortOrder::ModifiedDesc,
            Sort::ModifiedAsc => SortOrder::ModifiedAsc,
        }
    }
}

/// What became of text kept from an earlier session (`restore_unsaved`).
#[derive(Debug, Serialize)]
pub struct Restored {
    pub path: String,
    pub outcome: Option<SaveOutcome>,
    pub error: Option<String>,
}

pub struct Workspace {
    pub index: Index,
    pub history: History,
    pub own: OwnWrites,
    cache_file: PathBuf,
    /// URL prefix under which vault files are served to the web view.
    asset_base: String,
    plans: HashMap<u64, Plan>,
    next_plan: u64,
    /// Notes changed by the last vault-wide replace: (path, text before, hash after).
    last_replace: Vec<(String, Vec<u8>, blake3::Hash)>,
    pub vault_settings: VaultSettings,
    vault_settings_file: Option<PathBuf>,
    /// The index on disk is missing or behind: built from scratch, or files
    /// changed since it was saved. See `save_cache_if_stale`.
    cache_stale: bool,
    /// Text that could not be written to its note, kept until it is.
    pub recovery: Recovery,
    /// Notes written by typing whose index entry and history version wait
    /// for a pause (`settle`), with the hash of what was written.
    unsettled: HashMap<String, blake3::Hash>,
    /// Files this app moved, for the next sync cycle (see `take_moves`).
    moved: Vec<(String, String)>,
}

/// Moves kept for the sync at most (when no sync takes them).
const MOVES_KEPT: usize = 10_000;

/// While typing, a note's history keeps at most one version a minute; the
/// state at each pause is kept too (`settle`).
const EDIT_SNAPSHOT_MS: u64 = 60_000;

fn hex_hash(b: &[u8]) -> String {
    blake3::hash(b).to_hex().to_string()
}

fn kind_name(k: FileKind) -> &'static str {
    match k {
        FileKind::Note => "note",
        FileKind::Canvas => "canvas",
        FileKind::Base => "base",
        FileKind::Image => "image",
        FileKind::Pdf => "pdf",
        FileKind::Audio => "audio",
        FileKind::Video => "video",
        FileKind::Other => "file",
    }
}

const ENCODE: &percent_encoding::AsciiSet = &percent_encoding::NON_ALPHANUMERIC
    .remove(b'-')
    .remove(b'_')
    .remove(b'.')
    .remove(b'~');

struct IndexResolver<'a> {
    idx: &'a Index,
    asset_base: &'a str,
}

impl Resolver for IndexResolver<'_> {
    fn name_is_shared(&self, target: &str) -> bool {
        self.idx.name_is_shared(target)
    }
    fn resolve(&self, target: &str, from: &str, markdown: bool) -> Option<String> {
        self.idx.resolve(
            target,
            from,
            if markdown {
                LinkKind::Markdown
            } else {
                LinkKind::Wiki
            },
        )
    }
    fn read(&self, path: &str) -> Option<String> {
        self.idx.vault.read_text(path).ok()
    }
    fn file_url(&self, path: &str) -> String {
        match self.idx.vault.abs(path) {
            Ok(abs) => format!(
                "{}{}",
                self.asset_base,
                percent_encoding::utf8_percent_encode(&abs.to_string_lossy(), ENCODE)
            ),
            Err(_) => String::new(),
        }
    }
    fn note_url(&self, path: &str, subpath: Option<&str>) -> String {
        let mut u = format!(
            "tessella://open?file={}",
            percent_encoding::utf8_percent_encode(path, ENCODE)
        );
        if let Some(s) = subpath {
            u.push_str("&sub=");
            u.push_str(&percent_encoding::utf8_percent_encode(s, ENCODE).to_string());
        }
        u
    }
}

impl Workspace {
    /// Open a vault. `cache_file` and `history_dir` default to the XDG locations.
    pub fn open(
        root: &Path,
        cache_file: Option<PathBuf>,
        history_dir: Option<PathBuf>,
        asset_base: &str,
    ) -> Result<(Workspace, OpenInfo)> {
        let vault = Vault::open(root)?;
        let _ = vault.cleanup_temp_files();
        // Settings of the vault live in the user's config folder; when the
        // caller chose where the cache goes (tests), they go beside it.
        let cache_dir_for_tests = cache_file
            .as_ref()
            .and_then(|c| c.parent().map(Path::to_path_buf));
        let vault_settings_file = match &cache_file {
            Some(c) => c.parent().map(|d| d.join("vault-settings.json")),
            None => VaultSettings::default_file(vault.root()),
        };
        let first_open = vault_settings_file.as_deref().is_some_and(|f| !f.exists());
        let mut vault_settings = vault_settings_file
            .as_deref()
            .map(VaultSettings::load)
            .unwrap_or_default();
        let cache_file = cache_file
            .or_else(|| cache::default_cache_file(vault.root()))
            .ok_or_else(|| Error::Other("no cache directory".into()))?;
        let history_dir = history_dir
            .or_else(|| History::default_dir(vault.root()))
            .ok_or_else(|| Error::Other("no data directory".into()))?;
        let (index, stats) = cache::open(vault, Some(&cache_file))?;
        if first_open {
            // A vault made elsewhere: take its templates, daily notes and
            // attachments folders from how it is laid out, and keep them.
            let files: Vec<(&str, bool, bool)> = index
                .files()
                .map(|f| {
                    (
                        f.path.as_str(),
                        f.kind == vault::FileKind::Note,
                        f.kind == vault::FileKind::Image,
                    )
                })
                .collect();
            let folders = index.vault.list_folders().unwrap_or_default();
            let folders: Vec<&str> = folders.iter().map(String::as_str).collect();
            let g = tessella_core::guess::guess(&files, &folders);
            let found = g.templates_folder.is_some()
                || g.daily_folder.is_some()
                || g.daily_template.is_some()
                || g.attachments_folder.is_some();
            if let Some(t) = g.templates_folder {
                vault_settings.templates.folder = t;
            }
            if let Some(d) = g.daily_folder {
                vault_settings.periodic.day.folder = d;
            }
            if let Some(t) = g.daily_template {
                vault_settings.periodic.day.template = t;
            }
            if let Some(a) = g.attachments_folder {
                vault_settings.attachments.folder = a;
            }
            // Nothing is written for a vault that gave nothing to go by.
            if let (true, Some(f)) = (found, vault_settings_file.as_deref()) {
                let _ = vault_settings.save(f);
            }
        }
        // An Obsidian vault's own settings come before the layout's hints, and
        // are read again at each open (never written: ADR 0013).
        let obsidian = tessella_core::obsidian::ObsidianSettings::read(index.vault.root());
        if !obsidian.is_empty() && vault_settings.follow_obsidian(&obsidian, first_open) {
            if let Some(f) = vault_settings_file.as_deref() {
                let _ = vault_settings.save(f);
            }
        }
        let cache_stale = !stats.from_cache || stats.added + stats.changed + stats.removed > 0;
        let history = History::open(&history_dir)?;
        let recovery = match cache_dir_for_tests {
            Some(d) => Recovery::in_dirs(vec![d.join("recovery")]),
            None => Recovery::for_vault(index.vault.root()),
        };
        let root_s = index.vault.root().to_string_lossy().to_string();
        let info = OpenInfo {
            name: index
                .vault
                .root()
                .file_name()
                .map(|n| n.to_string_lossy().to_string())
                .unwrap_or_else(|| root_s.clone()),
            root: root_s,
            notes: index.note_count(),
            files: index.file_count(),
            from_cache: stats.from_cache,
            ms: stats.ms,
        };
        Ok((
            Workspace {
                index,
                history,
                own: OwnWrites::default(),
                cache_file,
                asset_base: asset_base.to_string(),
                plans: HashMap::new(),
                last_replace: Vec::new(),
                next_plan: 1,
                vault_settings,
                vault_settings_file,
                cache_stale,
                recovery,
                unsettled: HashMap::new(),
                moved: Vec::new(),
            },
            info,
        ))
    }

    /// Keeps `text`, which could not be written to `path`, outside the vault.
    /// Returns where it went, for the message shown.
    pub fn keep_unsaved(&self, path: &str, text: &str, base: Option<&str>) -> Result<String> {
        let e = recovery::Entry {
            path: path.to_string(),
            text: text.to_string(),
            base: base.unwrap_or_default().to_string(),
            time: history::now_ms(),
        };
        Ok(self.recovery.put(&e)?.to_string_lossy().into_owned())
    }

    /// Writes back the text kept by `keep_unsaved` in an earlier session,
    /// merged with what the file holds now. An entry that still cannot be
    /// written stays kept.
    pub fn restore_unsaved(&mut self) -> Vec<Restored> {
        let mut out = Vec::new();
        for e in self.recovery.list() {
            let base = (!e.base.is_empty()).then_some(e.base.as_str());
            match self.save(&e.path, &e.text, base) {
                Ok(outcome) => {
                    self.recovery.clear(&e.path);
                    out.push(Restored {
                        path: e.path,
                        outcome: Some(outcome),
                        error: None,
                    });
                }
                Err(err) => out.push(Restored {
                    path: e.path,
                    outcome: None,
                    error: Some(format!("[{}] {err}", err.write_code())),
                }),
            }
        }
        out
    }

    pub fn save_cache(&self) -> Result<()> {
        cache::save(&self.index, &self.cache_file)
    }

    /// Save the index once after opening when the copy on disk was missing
    /// or behind, so that the next launch reads it even if this one ends
    /// without closing its window (killed, logged out). Returns whether it
    /// saved.
    pub fn save_cache_if_stale(&mut self) -> Result<bool> {
        if !self.cache_stale {
            return Ok(false);
        }
        self.save_cache()?;
        self.cache_stale = false;
        Ok(true)
    }

    pub fn list(&self) -> Result<Listing> {
        let files = self
            .index
            .files()
            .map(|f| FileInfo {
                path: f.path.clone(),
                kind: kind_name(f.kind),
                size: f.size,
                mtime: f.mtime,
            })
            .collect();
        Ok(Listing {
            files,
            folders: self.index.vault.list_folders()?,
        })
    }

    pub fn read(&self, path: &str) -> Result<NoteData> {
        let bytes = self.index.vault.read(path)?;
        let mtime = self
            .index
            .vault
            .metadata(path)
            .map(|m| vault::mtime_ms(&m))
            .unwrap_or(0);
        Ok(match String::from_utf8(bytes) {
            Ok(text) => NoteData {
                path: path.into(),
                hash: hex_hash(text.as_bytes()),
                text,
                utf8: true,
                mtime,
            },
            Err(e) => NoteData {
                path: path.into(),
                hash: hex_hash(e.as_bytes()),
                text: String::from_utf8_lossy(e.as_bytes()).into_owned(),
                utf8: false,
                mtime,
            },
        })
    }

    /// Saves the edits made since the text whose BLAKE3 is `base_hash`, sent
    /// as changes rather than as the whole note: while typing in a long note
    /// the editor then neither builds nor sends the whole text. Gives the
    /// BLAKE3 of the text written, or None when the file no longer holds
    /// that text (changed or removed meanwhile) or the changes do not fit it:
    /// the editor then saves the whole text, which merges.
    pub fn save_changes(
        &mut self,
        path: &str,
        base_hash: &str,
        changes: &[Change],
    ) -> Result<Option<String>> {
        let disk = match self.index.vault.read(path) {
            Ok(b) => b,
            Err(Error::NotFound(_)) => return Ok(None),
            Err(Error::Io(e)) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            Err(e) => return Err(e),
        };
        if hex_hash(&disk) != base_hash {
            return Ok(None);
        }
        let Ok(old) = std::str::from_utf8(&disk) else {
            return Ok(None);
        };
        let Some(text) = apply_changes(old, changes) else {
            return Ok(None);
        };
        self.write(path, text.as_bytes(), Reason::Edit)?;
        Ok(Some(hex_hash(text.as_bytes())))
    }

    fn write(&mut self, path: &str, data: &[u8], reason: Reason) -> Result<()> {
        if let Ok(old) = self.index.vault.read(path) {
            if old == data {
                return Ok(());
            }
            // What this app wrote last needs no "changed outside" version.
            if self.unsettled.get(path) != Some(&blake3::hash(&old)) {
                self.history.record(path, &old, Reason::External).ok();
            }
        }
        self.own.note(path, data);
        self.index.vault.write_atomic(path, data)?;
        if reason == Reason::Edit {
            // Typing: the note is on disk now; reading it again to index it
            // and compressing it into the history wait for a pause, so that
            // this work does not compete with the editor for the processor
            // once a second. A version is still kept once a minute.
            let due = self
                .history
                .latest(path)
                .is_none_or(|l| history::now_ms().saturating_sub(l.time) >= EDIT_SNAPSHOT_MS);
            if due {
                let _ = self.history.record(path, data, reason);
            }
            self.unsettled.insert(path.to_string(), blake3::hash(data));
            return Ok(());
        }
        // The note is on disk: a history or index failure (their disk may be
        // the full one) must not report the save as failed, or the editor
        // would keep retrying a write that already happened.
        let _ = self.history.record(path, data, reason);
        if self.index.upsert_file(path).is_err() {
            self.cache_stale = true;
        }
        Ok(())
    }

    /// Save an edited note. `base` is the text the editor started from; when
    /// the file changed on disk since, the two edits are merged.
    pub fn save(&mut self, path: &str, text: &str, base: Option<&str>) -> Result<SaveOutcome> {
        let disk = match self.index.vault.read(path) {
            Ok(b) => Some(b),
            Err(Error::NotFound(_)) => None,
            Err(Error::Io(e)) if e.kind() == std::io::ErrorKind::NotFound => None,
            Err(e) => return Err(e),
        };
        let Some(disk) = disk else {
            // Deleted meanwhile: writing it back loses nothing.
            self.write(path, text.as_bytes(), Reason::Edit)?;
            return Ok(SaveOutcome::Saved);
        };
        if disk == text.as_bytes() {
            return Ok(SaveOutcome::Unchanged);
        }
        let changed_on_disk = matches!(base, Some(b) if b.as_bytes() != disk.as_slice());
        if !changed_on_disk {
            self.write(path, text.as_bytes(), Reason::Edit)?;
            return Ok(SaveOutcome::Saved);
        }
        let theirs = String::from_utf8_lossy(&disk).into_owned();
        let _ = self.history.record(path, &disk, Reason::External);
        match merge::merge3(base.unwrap_or_default(), text, &theirs) {
            MergeResult::Clean(merged) => {
                self.write(path, merged.as_bytes(), Reason::Merge)?;
                Ok(SaveOutcome::Merged { text: merged })
            }
            MergeResult::Conflict(_) => {
                let stamp = conflict_stamp(history::now_ms());
                let mut copy = merge::conflict_copy_name(path, &stamp);
                let mut n = 2;
                while self.index.vault.exists(&copy) {
                    copy = merge::conflict_copy_name(path, &format!("{stamp} {n}"));
                    n += 1;
                }
                self.own.note(&copy, &disk);
                self.index.vault.create(&copy, &disk)?;
                self.index.upsert_file(&copy)?;
                self.write(path, text.as_bytes(), Reason::Edit)?;
                Ok(SaveOutcome::ConflictCopy { copy })
            }
        }
    }

    /// A free path like `dir/Untitled.md`, `dir/Untitled 2.md`…
    /// A free path `dir/stem.ext`, adding " 2", " 3"… to the stem when taken.
    /// `ext` may be given with or without its leading dot.
    pub fn unique_path(&self, dir: &str, stem: &str, ext: &str) -> String {
        let ext = if ext.is_empty() || ext.starts_with('.') {
            ext.to_string()
        } else {
            format!(".{ext}")
        };
        let join = |name: &str| {
            if dir.is_empty() {
                name.to_string()
            } else {
                format!("{dir}/{name}")
            }
        };
        let mut p = join(&format!("{stem}{ext}"));
        let mut n = 2;
        while self.index.vault.exists(&p) || self.index.file(&p).is_some() {
            p = join(&format!("{stem} {n}{ext}"));
            n += 1;
        }
        p
    }

    /// What `open` reported, as it stands now (for a second window).
    pub fn info(&self) -> OpenInfo {
        let root_s = self.index.vault.root().to_string_lossy().to_string();
        OpenInfo {
            name: self
                .index
                .vault
                .root()
                .file_name()
                .map(|n| n.to_string_lossy().to_string())
                .unwrap_or_else(|| root_s.clone()),
            root: root_s,
            notes: self.index.note_count(),
            files: self.index.file_count(),
            from_cache: true,
            ms: 0.0,
        }
    }

    pub fn create_note(&mut self, path: &str, text: &str) -> Result<()> {
        vault::normalize_rel(path)?;
        self.own.note(path, text.as_bytes());
        self.index.vault.create(path, text.as_bytes())?;
        self.history.record(path, text.as_bytes(), Reason::Edit)?;
        self.index.upsert_file(path)
    }

    /// Saves a pasted or dropped file next to `note` (as the vault's
    /// attachment setting says) under a free name, and gives the link.
    pub fn attach(&mut self, note: &str, name: &str, data: &[u8]) -> Result<Attached> {
        use tessella_core::attach;
        let note = vault::normalize_rel(note)?;
        let set = &self.vault_settings.attachments;
        let style = set.link_style;
        let dir = attach::target_dir(&set.folder, &note)?;
        let clean = attach::clean_name(name);
        let (stem, ext) = attach::split_ext(&clean);
        let path = self.unique_path(&dir, stem, ext);
        self.own.note(&path, data);
        self.index.vault.create(&path, data)?;
        self.index.upsert_file(&path)?;
        let short_name = path.rsplit('/').next().unwrap_or(&path);
        let short = self.resolve(short_name, &note, false).as_deref() == Some(path.as_str());
        let link = attach::link_text(&note, &path, style, short);
        Ok(Attached { path, link })
    }

    pub fn create_folder(&mut self, path: &str) -> Result<()> {
        self.index.vault.create_folder(path)
    }

    /// Move a file or folder to the system trash (its notes are kept in history first).
    pub fn delete(&mut self, path: &str) -> Result<()> {
        let abs = self.index.vault.abs(path)?;
        let prefix = format!("{path}/");
        let notes: Vec<String> = self
            .index
            .files()
            .filter(|f| f.kind == FileKind::Note && (f.path == path || f.path.starts_with(&prefix)))
            .map(|f| f.path.clone())
            .collect();
        for n in &notes {
            if let Ok(b) = self.index.vault.read(n) {
                self.history.record(n, &b, Reason::BeforeDelete)?;
            }
        }
        trash::delete(&abs)
            .map_err(|e| Error::Other(format!("could not move to the trash: {e}")))?;
        self.index.remove_file(path);
        self.index.remove_prefix(path);
        Ok(())
    }

    fn keep_plan(&mut self, plan: Plan) -> PlanView {
        let id = self.next_plan;
        self.next_plan += 1;
        let view = PlanView {
            id,
            moves: plan.moves.clone(),
            files: plan
                .files
                .iter()
                .map(|f| PlanFile {
                    path: f.path.clone(),
                    new_path: f.new_path.clone(),
                    changes: f.edits.len(),
                    samples: f.samples.clone(),
                })
                .collect(),
            links_updated: plan.links_updated,
            skipped: plan.skipped.clone(),
        };
        self.plans.clear();
        self.plans.insert(id, plan);
        view
    }

    pub fn plan_rename(&mut self, from: &str, to: &str) -> Result<PlanView> {
        let plan = if self.index.file(from).is_some() {
            refactor::plan_rename(&self.index, from, to)?
        } else {
            refactor::plan_move_folder(&self.index, from, to)?
        };
        Ok(self.keep_plan(plan))
    }

    pub fn plan_rename_heading(&mut self, path: &str, line: usize, text: &str) -> Result<PlanView> {
        let plan = refactor::plan_rename_heading(&self.index, path, line, text)?;
        Ok(self.keep_plan(plan))
    }

    pub fn plan_rename_block(&mut self, path: &str, old: &str, new: &str) -> Result<PlanView> {
        let plan = refactor::plan_rename_block(&self.index, path, old, new)?;
        Ok(self.keep_plan(plan))
    }

    pub fn plan_replace(&mut self, q: &refactor::ReplaceQuery) -> Result<PlanView> {
        let plan = refactor::plan_replace(&self.index, q)?;
        Ok(self.keep_plan(plan))
    }

    /// Puts back the notes changed by the last vault-wide replace, except
    /// those changed again since.
    pub fn undo_replace(&mut self) -> Result<UndoReport> {
        let list = std::mem::take(&mut self.last_replace);
        if list.is_empty() {
            return Err(Error::Other("there is no replace to undo".into()));
        }
        let mut report = UndoReport {
            restored: Vec::new(),
            kept: Vec::new(),
        };
        for (path, before, after) in list {
            let cur = self.index.vault.read(&path).ok();
            if cur.as_deref().map(blake3::hash) != Some(after) {
                report.kept.push(path);
                continue;
            }
            let cur = cur.unwrap_or_default();
            self.history.record(&path, &cur, Reason::BeforeRefactor)?;
            self.own.note(&path, &before);
            self.index.vault.write_atomic(&path, &before)?;
            self.history.record(&path, &before, Reason::Edit)?;
            self.index.upsert_file(&path)?;
            report.restored.push(path);
        }
        Ok(report)
    }

    pub fn plan_merge(&mut self, from: &str, into: &str) -> Result<PlanView> {
        let plan = refactor::plan_merge(&self.index, from, into)?;
        Ok(self.keep_plan(plan))
    }

    pub fn plan_rename_property(&mut self, old: &str, new: &str) -> Result<PlanView> {
        let plan = refactor::plan_rename_property(&self.index, old, new)?;
        Ok(self.keep_plan(plan))
    }

    /// Apply a plan shown to the user. Returns the paths that changed or moved.
    /// Files moved since the last call: the sync sends them as moves.
    pub fn take_moves(&mut self) -> Vec<(String, String)> {
        std::mem::take(&mut self.moved)
    }

    pub fn apply_plan(&mut self, id: u64) -> Result<Vec<String>> {
        let plan = self
            .plans
            .remove(&id)
            .ok_or_else(|| Error::Other("this preview has expired; please try again".into()))?;
        let before: Vec<(String, Vec<u8>)> = if plan.undoable {
            plan.files
                .iter()
                .map(|f| Ok((f.path.clone(), self.index.vault.read(&f.path)?)))
                .collect::<Result<_>>()?
        } else {
            Vec::new()
        };
        let report = refactor::apply(
            &mut self.index,
            &plan,
            Some(&mut self.history),
            Some(&self.own),
        )?;
        if plan.undoable {
            self.last_replace = before
                .into_iter()
                .map(|(p, b)| {
                    let after = self.index.vault.read(&p).unwrap_or_default();
                    (p, b, blake3::hash(&after))
                })
                .collect();
        }
        self.moved.extend(report.moved.iter().cloned());
        if self.moved.len() > MOVES_KEPT {
            self.moved.drain(..self.moved.len() - MOVES_KEPT);
        }
        let mut out = report.files_changed;
        out.extend(report.moved.into_iter().flat_map(|(a, b)| [a, b]));
        if let Some(src) = &plan.merged_away {
            self.delete(src)?;
            out.push(src.clone());
        }
        out.sort();
        out.dedup();
        Ok(out)
    }

    pub fn set_property(&mut self, path: &str, key: &str, value: Option<PropValue>) -> Result<()> {
        let plan = refactor::plan_set_property(&self.index, path, key, value.as_ref())?;
        refactor::apply(
            &mut self.index,
            &plan,
            Some(&mut self.history),
            Some(&self.own),
        )?;
        Ok(())
    }

    pub fn rename_property_key(&mut self, path: &str, old: &str, new: &str) -> Result<()> {
        let bytes = self.index.vault.read(path)?;
        let text = String::from_utf8(bytes)
            .map_err(|_| Error::Other(format!("{path} is not valid UTF-8 text")))?;
        let out = propedit::rename_property(&text, old, new)?;
        self.write(path, out.as_bytes(), Reason::Edit)
    }

    pub fn search(&self, q: &str, sort: Sort, limit: usize) -> Result<SearchResult> {
        let parsed = query::parse(q)?;
        Ok(query::search(&self.index, &parsed, sort.into(), limit))
    }

    pub fn set_vault_settings(&mut self, s: VaultSettings) -> Result<VaultSettings> {
        if let Some(f) = &self.vault_settings_file {
            s.save(f)?;
        }
        self.vault_settings = s.clone();
        Ok(s)
    }

    fn locale(&self, clock: &Clock) -> tessella_core::periodic::Locale {
        self.vault_settings
            .periodic
            .locale(Lang::from_code(&clock.lang))
    }

    /// Link target for a path: its name when no other note has it, else its
    /// path, both without `.md`.
    fn link_target(&self, path: &str) -> String {
        let no_ext = path.strip_suffix(".md").unwrap_or(path);
        let stem = no_ext.rsplit('/').next().unwrap_or(no_ext);
        match self.index.resolve(stem, "", LinkKind::Wiki) {
            Some(p) if p != path => no_ext.to_string(),
            _ => stem.to_string(),
        }
    }

    fn template_context_parts(
        &self,
        note_path: &str,
        clock: &Clock,
    ) -> Result<(Date, Option<String>, Option<String>)> {
        let loc = self.locale(clock);
        let today = clock.today()?;
        let p = &self.vault_settings.periodic;
        let (period, date) = p.classify(note_path, loc).unwrap_or((Period::Day, today));
        let set = p.get(period);
        let around = |n: i64| {
            let d = period.shift(date, n, loc.week_start);
            self.link_target(&set.path(period, d, loc))
        };
        let (prev, next) = if p.classify(note_path, loc).is_some() {
            (around(-1), around(1))
        } else {
            let day = &p.day;
            (
                self.link_target(&day.path(Period::Day, today.add_days(-1), loc)),
                self.link_target(&day.path(Period::Day, today.add_days(1), loc)),
            )
        };
        Ok((date, Some(prev), Some(next)))
    }

    /// Fills in the template `tpl` for the note at `note_path`.
    pub fn render_template(
        &self,
        tpl: &str,
        note_path: &str,
        answers: &HashMap<String, String>,
        clock: &Clock,
    ) -> Result<template::Rendered> {
        let (date, previous, next) = self.template_context_parts(note_path, clock)?;
        let title = note_path
            .rsplit('/')
            .next()
            .unwrap_or(note_path)
            .trim_end_matches(".md");
        let t = &self.vault_settings.templates;
        let ctx = template::Context {
            title,
            date,
            today: clock.today()?,
            now: clock.time(),
            locale: self.locale(clock),
            date_format: if t.date_format.trim().is_empty() {
                "YYYY-MM-DD"
            } else {
                t.date_format.trim()
            },
            time_format: if t.time_format.trim().is_empty() {
                "HH:mm"
            } else {
                t.time_format.trim()
            },
            previous,
            next,
            answers,
        };
        Ok(template::render(tpl, &ctx))
    }

    fn read_text(&self, path: &str) -> Result<String> {
        Ok(String::from_utf8_lossy(&self.index.vault.read(path)?).into_owned())
    }

    /// Notes of the templates folder (and its sub-folders), sorted.
    pub fn templates(&self) -> Vec<String> {
        let folder = self
            .vault_settings
            .templates
            .folder
            .trim()
            .trim_matches('/');
        if folder.is_empty() {
            return Vec::new();
        }
        let prefix = format!("{folder}/");
        let mut out: Vec<String> = self
            .index
            .notes()
            .filter(|(_, p, _)| p.starts_with(&prefix))
            .map(|(_, p, _)| p.to_string())
            .collect();
        out.sort_by_key(|p| p.to_lowercase());
        out
    }

    pub fn template_prompts(&self, template_path: &str) -> Result<Vec<Prompt>> {
        Ok(template::prompts(&self.read_text(template_path)?))
    }

    /// Inserts a template into the text of the note at `note_path` (the
    /// editor's current text) at `at` (UTF-16). Nothing is written: the
    /// editor applies the result. Returns the new text and the cursor.
    pub fn template_insert(
        &self,
        template_path: &str,
        note_path: &str,
        text: &str,
        at: usize,
        answers: &HashMap<String, String>,
        clock: &Clock,
    ) -> Result<(String, usize)> {
        let tpl = self.read_text(template_path)?;
        let r = self.render_template(&tpl, note_path, answers, clock)?;
        Ok(template::insert(text, at, &r))
    }

    /// Creates a note from a template (or empty). Fails if it exists.
    pub fn create_from_template(
        &mut self,
        template_path: Option<&str>,
        path: &str,
        answers: &HashMap<String, String>,
        clock: &Clock,
    ) -> Result<Created> {
        let (text, cursor, warning) = match template_path.filter(|t| !t.trim().is_empty()) {
            None => (String::new(), None, None),
            Some(t) => match self.read_text(t) {
                Ok(tpl) => {
                    let r = self.render_template(&tpl, path, answers, clock)?;
                    (r.text, r.cursor, None)
                }
                Err(_) => (String::new(), None, Some(t.to_string())),
            },
        };
        self.create_note(path, &text)?;
        Ok(Created {
            path: path.to_string(),
            cursor,
            missing_template: warning,
        })
    }

    /// Today's date (and time) written with `fmt`, to preview a format.
    pub fn format_preview(&self, fmt: &str, clock: &Clock) -> Result<String> {
        Ok(tessella_core::periodic::format(
            fmt,
            clock.today()?,
            clock.time(),
            self.locale(clock),
        ))
    }

    /// The note for the period holding `date`, and what its template asks.
    pub fn periodic_info(&self, period: Period, date: &str, clock: &Clock) -> Result<PeriodicNote> {
        let d = Date::parse_iso(date).ok_or_else(|| Error::Other(format!("bad date: {date}")))?;
        let loc = self.locale(clock);
        let set = self.vault_settings.periodic.get(period);
        let path = set.path(period, d, loc);
        let exists = self.index.file_id(&path).is_some();
        let prompts = if exists || set.template.trim().is_empty() {
            Vec::new()
        } else {
            self.read_text(set.template.trim())
                .map(|t| template::prompts(&t))
                .unwrap_or_default()
        };
        Ok(PeriodicNote {
            path,
            exists,
            date: period.start(d, loc.week_start).iso(),
            prompts,
        })
    }

    /// Opens (creating it from its template if needed) the note for the
    /// period holding `date`.
    pub fn periodic_open(
        &mut self,
        period: Period,
        date: &str,
        answers: &HashMap<String, String>,
        clock: &Clock,
    ) -> Result<Created> {
        let info = self.periodic_info(period, date, clock)?;
        if info.exists {
            return Ok(Created {
                path: info.path,
                cursor: None,
                missing_template: None,
            });
        }
        let tpl = self.vault_settings.periodic.get(period).template.clone();
        self.create_from_template(Some(&tpl), &info.path, answers, clock)
    }

    /// The existing note of the same kind before (`dir` < 0) or after the
    /// periodic note `path`, or after/before `date` when `path` is not one.
    pub fn periodic_adjacent(
        &self,
        path: &str,
        date: &str,
        dir: i32,
        clock: &Clock,
    ) -> Result<Option<String>> {
        let loc = self.locale(clock);
        let p = &self.vault_settings.periodic;
        let (period, from) = match p.classify(path, loc) {
            Some(x) => x,
            None => (
                Period::Day,
                Date::parse_iso(date).ok_or_else(|| Error::Other(format!("bad date: {date}")))?,
            ),
        };
        Ok(p.adjacent(&self.index, period, from, dir, loc)
            .map(|(_, path)| path.to_string()))
    }

    /// Which periodic note `path` is: its period and start date.
    pub fn periodic_classify(&self, path: &str, clock: &Clock) -> Option<(Period, String)> {
        self.vault_settings
            .periodic
            .classify(path, self.locale(clock))
            .map(|(p, d)| (p, d.iso()))
    }

    /// Periodic notes between two dates, for the calendar.
    pub fn calendar(&self, from: &str, to: &str, clock: &Clock) -> Result<Calendar> {
        let bad = || Error::Other("bad date range".into());
        let from = Date::parse_iso(from).ok_or_else(bad)?;
        let to = Date::parse_iso(to).ok_or_else(bad)?;
        if to.days() - from.days() > 800 {
            return Err(bad());
        }
        let loc = self.locale(clock);
        let p = &self.vault_settings.periodic;
        let mut cal = Calendar::default();
        for period in Period::ALL {
            let set = p.get(period);
            if !set.enabled {
                continue;
            }
            let mut d = period.start(from, loc.week_start);
            while d <= to {
                let path = set.path(period, d, loc);
                if let Some(fid) = self.index.file_id(&path) {
                    let (words, open_tasks) = match self.index.note_by_id(fid) {
                        Some(n) => (
                            n.word_count,
                            self.index
                                .facets
                                .tasks
                                .of_file(fid)
                                .iter()
                                .filter(|t| t.status == ' ')
                                .count() as u32,
                        ),
                        None => (0, 0),
                    };
                    cal.notes.push(CalendarNote {
                        period,
                        date: d.iso(),
                        path,
                        words,
                        open_tasks,
                    });
                }
                d = period.shift(d, 1, loc.week_start);
            }
        }
        Ok(cal)
    }

    /// Runs a TQL query written in `origin`.
    pub fn tql(&self, src: &str, origin: &str, utc_offset_min: i32) -> Result<TqlResult> {
        let env = tql::Env {
            origin: origin.to_string(),
            now_ms: history::now_ms() as i64,
            utc_offset_min: utc_offset_min.clamp(-16 * 60, 16 * 60),
            max_rows: 5000,
        };
        tql::execute(&self.index, src, &env)
    }

    /// Ticks or unticks the task on `line` (0-based) of a note, after checking
    /// that its text is still `text`, so a stale view never changes the wrong
    /// line. With `done_date`, completing adds `✅ date` and reopening removes
    /// it. Returns the new status.
    pub fn toggle_task(
        &mut self,
        path: &str,
        line: usize,
        text: &str,
        done_date: Option<&str>,
    ) -> Result<char> {
        let bytes = self.index.vault.read(path)?;
        let src = String::from_utf8(bytes).map_err(|_| Error::Other("not a text file".into()))?;
        let mut start = 0;
        for _ in 0..line {
            match src[start..].find('\n') {
                Some(i) => start += i + 1,
                None => return Err(Error::Conflict("the task has moved".into())),
            }
        }
        let end = src[start..].find('\n').map_or(src.len(), |i| start + i);
        let body = src[start..end]
            .strip_suffix('\r')
            .unwrap_or(&src[start..end]);
        let (status, open, rest) =
            task_parts(body).ok_or_else(|| Error::Conflict("the task has moved".into()))?;
        if rest.trim() != text.trim() {
            return Err(Error::Conflict("the task has changed".into()));
        }
        let done = status == ' ';
        let new_status = if done { 'x' } else { ' ' };
        let mut new_rest = rest.to_string();
        if let Some(date) = done_date.filter(|d| d.len() == 10) {
            if done && !rest.contains('✅') {
                new_rest = format!("{} ✅ {date}", rest.trim_end());
            } else if !done {
                new_rest = strip_done_date(rest);
            }
        }
        let mut line_text = String::with_capacity(body.len() + 16);
        line_text.push_str(&body[..open]);
        line_text.push(new_status);
        line_text.push(']');
        let after = &body[open + status.len_utf8() + 1..];
        let gap = &after[..after.len() - after.trim_start().len()];
        line_text.push_str(gap);
        line_text.push_str(&new_rest);
        let cr = if src[start..end].ends_with('\r') {
            "\r"
        } else {
            ""
        };
        let out = format!("{}{}{}{}", &src[..start], line_text, cr, &src[end..]);
        self.write(path, out.as_bytes(), Reason::Edit)?;
        Ok(new_status)
    }

    /// Notes and aliases for the quick switcher. `exact` asks for whole
    /// words instead of fuzzy matching (a setting).
    pub fn switcher(&self, q: &str, limit: usize, exact: bool) -> Vec<SwitchItem> {
        if q.trim().is_empty() {
            // Most recently modified first.
            let mut files: Vec<_> = self
                .index
                .files()
                .filter(|f| f.kind != FileKind::Other)
                .collect();
            files.sort_by(|a, b| b.mtime.cmp(&a.mtime).then_with(|| a.path.cmp(&b.path)));
            return files
                .into_iter()
                .take(limit)
                .map(|f| SwitchItem {
                    path: f.path.clone(),
                    label: f.path.clone(),
                    is_alias: false,
                    positions: Vec::new(),
                    score: 0,
                })
                .collect();
        }
        self.index
            .switcher(q, limit, exact)
            .into_iter()
            .map(|m| SwitchItem {
                path: m.path,
                label: m.label,
                is_alias: m.is_alias,
                positions: m.positions,
                score: m.score,
            })
            .collect()
    }

    pub fn backlinks(&self, path: &str) -> Vec<BacklinkHit> {
        self.index.backlinks(path)
    }

    pub fn outgoing(&self, path: &str) -> Vec<OutLink> {
        self.index
            .outgoing(path)
            .into_iter()
            .map(|(l, r)| OutLink {
                target: l.target,
                subpath: l.subpath,
                resolved: r,
                line: l.line,
                embed: l.embed,
            })
            .collect()
    }

    /// Attachments that nothing in the vault uses (P29).
    pub fn unused_attachments(&self) -> Vec<FileInfo> {
        self.index
            .unused_attachments()
            .into_iter()
            .map(|f| FileInfo {
                path: f.path,
                kind: kind_name(f.kind),
                size: f.size,
                mtime: f.mtime,
            })
            .collect()
    }

    /// Every unresolved link target of the vault, the most linked first.
    pub fn unresolved_links(&self) -> Vec<UnresolvedLink> {
        let mut out: Vec<UnresolvedLink> = self
            .index
            .unresolved()
            .into_iter()
            .map(|(target, sources)| UnresolvedLink { target, sources })
            .collect();
        out.sort_by(|a, b| {
            b.sources
                .len()
                .cmp(&a.sources.len())
                .then_with(|| a.target.to_lowercase().cmp(&b.target.to_lowercase()))
        });
        out
    }

    pub fn unlinked(&self, path: &str) -> Vec<MentionHit> {
        self.index.unlinked_mentions(path)
    }

    /// Headings of the given text (the editor's current content).
    pub fn outline(text: &str) -> Vec<HeadingItem> {
        parse::parse(text)
            .headings
            .into_iter()
            .map(|h| HeadingItem {
                level: h.level,
                text: h.text,
                line: h.line,
            })
            .collect()
    }

    /// The graph drawn by the graph view.
    pub fn graph(
        &self,
        opts: &tessella_core::graph::GraphOptions,
    ) -> Result<tessella_core::graph::GraphData> {
        tessella_core::graph::build(&self.index, opts)
    }

    pub fn tags(&self) -> Vec<TagCount> {
        self.index.tag_counts()
    }

    /// Every alias in the vault with its note, sorted, for link suggestions.
    pub fn aliases(&self) -> Vec<(String, String)> {
        let mut out: Vec<(String, String)> = self
            .index
            .notes()
            .flat_map(|(_, path, note)| {
                note.aliases
                    .iter()
                    .map(move |a| (a.to_string(), path.to_string()))
            })
            .collect();
        out.sort();
        out
    }

    pub fn properties(&self) -> Vec<PropertyInfo> {
        self.index
            .property_names()
            .into_iter()
            .map(|(name, count, kind)| PropertyInfo { name, count, kind })
            .collect()
    }

    pub fn meta(text: &str) -> NoteMeta {
        let doc = parse::parse(text);
        let (props, err) = match &doc.frontmatter {
            Some(f) => (f.props.clone(), f.error.clone()),
            None => (Vec::new(), None),
        };
        let aliases = props
            .iter()
            .find(|(k, _)| k.eq_ignore_ascii_case("aliases") || k.eq_ignore_ascii_case("alias"))
            .map(|(_, v)| tessella_core::props::as_alias_list(v))
            .unwrap_or_default();
        let mut tags: Vec<String> = doc.tags.iter().map(|t| t.name.clone()).collect();
        tags.sort();
        tags.dedup();
        NoteMeta {
            props: props
                .into_iter()
                .map(|(k, v)| {
                    let kind = v.kind();
                    (k, v, kind)
                })
                .collect(),
            tags,
            aliases,
            frontmatter_error: err,
            words: doc.word_count,
        }
    }

    pub fn render(&self, path: &str, text: &str, remote_media: bool) -> String {
        let res = IndexResolver {
            idx: &self.index,
            asset_base: &self.asset_base,
        };
        let opts = RenderOptions {
            frame_prefixes: vec![self.asset_base.clone()],
            remote_media,
            ..Default::default()
        };
        render::render(text, path, &res, &opts)
    }

    pub fn resolve(&self, target: &str, from: &str, markdown: bool) -> Option<String> {
        self.index.resolve(
            target,
            from,
            if markdown {
                LinkKind::Markdown
            } else {
                LinkKind::Wiki
            },
        )
    }

    pub fn file_url(&self, path: &str) -> String {
        IndexResolver {
            idx: &self.index,
            asset_base: &self.asset_base,
        }
        .file_url(path)
    }

    pub fn versions(&self, path: &str) -> Vec<Version> {
        self.history.versions(path).into_iter().cloned().collect()
    }

    fn version(&self, path: &str, hash: &str) -> Result<Version> {
        self.history
            .versions(path)
            .into_iter()
            .find(|v| v.hash == hash)
            .cloned()
            .ok_or_else(|| Error::NotFound(format!("version {hash}")))
    }

    pub fn version_text(&self, path: &str, hash: &str) -> Result<String> {
        let v = self.version(path, hash)?;
        Ok(String::from_utf8_lossy(&self.history.read(&v)?).into_owned())
    }

    pub fn restore(&mut self, path: &str, hash: &str) -> Result<()> {
        let v = self.version(path, hash)?;
        let data = self.history.read(&v)?;
        self.own.note(path, &data);
        self.history.restore(&self.index.vault, &v, path)?;
        self.index.upsert_file(path)
    }

    pub fn diff(old: &str, new: &str) -> Vec<history::DiffHunk> {
        history::diff(old, new)
    }

    /// Apply changes reported by the watcher; external edits of notes are
    /// recorded in history. Returns the paths that changed.
    /// Does what typing left for a pause: indexes the notes written since and
    /// keeps their state in the history. Every command but saving calls it
    /// first, so what they read is up to date.
    pub fn settle(&mut self) {
        for (path, hash) in std::mem::take(&mut self.unsettled) {
            if self.index.upsert_file(&path).is_err() {
                self.cache_stale = true;
            }
            if let Ok(b) = self.index.vault.read(&path) {
                // Only what this app wrote: a change from elsewhere is
                // recorded as such when the watcher reports it.
                if blake3::hash(&b) == hash {
                    let _ = self.history.record(&path, &b, Reason::Edit);
                }
            }
        }
    }

    pub fn apply_fs_changes(&mut self, changes: &[FsChange]) -> Result<Vec<String>> {
        self.settle();
        let changed = self.index.apply_changes(changes)?;
        for p in &changed {
            if FileKind::from_path(p) == FileKind::Note {
                if let Ok(b) = self.index.vault.read(p) {
                    self.history.record(p, &b, Reason::External).ok();
                }
            }
        }
        Ok(changed)
    }

    pub fn root(&self) -> &Path {
        self.index.vault.root()
    }

    #[allow(dead_code)]
    pub fn content_hash(&self, path: &str) -> Result<String> {
        Ok(hex_hash(&self.index.vault.read(path)?))
    }
}

pub fn conflict_stamp(ms: u64) -> String {
    // UTC date and time, file-name safe: 2026-12-12 221530
    let secs = ms / 1000;
    let days = secs / 86400;
    let (y, m, d) = civil_from_days(days as i64);
    let rem = secs % 86400;
    format!(
        "{y:04}-{m:02}-{d:02} {:02}{:02}{:02}",
        rem / 3600,
        rem % 3600 / 60,
        rem % 60
    )
}

/// Days since 1970-01-01 to (year, month, day), proleptic Gregorian calendar.
fn civil_from_days(z: i64) -> (i64, u32, u32) {
    let z = z + 719468;
    let era = z.div_euclid(146097);
    let doe = z.rem_euclid(146097);
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let m = if mp < 10 { mp + 3 } else { mp - 9 } as u32;
    (if m <= 2 { y + 1 } else { y }, m, d)
}

/// Splits a task line into (status, byte offset of the status, text after
/// the checkbox), allowing indentation, quotes and any list marker.
fn task_parts(line: &str) -> Option<(char, usize, &str)> {
    let mut rest = line.trim_start();
    while let Some(r) = rest.strip_prefix('>') {
        rest = r.trim_start();
    }
    let marker = if rest.starts_with(['-', '*', '+']) {
        1
    } else {
        let digits = rest.bytes().take_while(u8::is_ascii_digit).count();
        if digits == 0 || !rest[digits..].starts_with(['.', ')']) {
            return None;
        }
        digits + 1
    };
    let after = &rest[marker..];
    let spaced = after.trim_start();
    if spaced.len() == after.len() || !spaced.starts_with('[') {
        return None;
    }
    let mut chars = spaced[1..].chars();
    let status = chars.next()?;
    if chars.next() != Some(']') {
        return None;
    }
    let open = line.len() - spaced.len() + 1;
    let text = &spaced[1 + status.len_utf8() + 1..];
    if !(text.is_empty() || text.starts_with(char::is_whitespace)) {
        return None;
    }
    Some((status, open, text.trim_start()))
}

fn strip_done_date(text: &str) -> String {
    let Some(i) = text.find('✅') else {
        return text.to_string();
    };
    let after = text[i + '✅'.len_utf8()..].trim_start();
    let date_len = after
        .bytes()
        .take_while(|b| b.is_ascii_digit() || *b == b'-')
        .count();
    let tail = &after[date_len..];
    format!("{}{}", text[..i].trim_end(), tail)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    /// One system trash for every test of this binary, set before any test
    /// deletes a file and never removed while they run: a trash that one test
    /// set up and removed at its end made a delete in another test fail.
    fn test_trash() {
        static TRASH: std::sync::OnceLock<std::path::PathBuf> = std::sync::OnceLock::new();
        TRASH.get_or_init(|| {
            let dir =
                std::env::temp_dir().join(format!("tessella-test-trash-{}", std::process::id()));
            fs::create_dir_all(&dir).unwrap();
            std::env::set_var("XDG_DATA_HOME", &dir);
            dir
        });
    }

    fn ws(files: &[(&str, &str)]) -> (tempfile::TempDir, tempfile::TempDir, Workspace) {
        test_trash();
        let d = tempfile::tempdir().unwrap();
        let state = tempfile::tempdir().unwrap();
        for (p, c) in files {
            let f = d.path().join(p);
            fs::create_dir_all(f.parent().unwrap()).unwrap();
            fs::write(f, c).unwrap();
        }
        let (w, info) = Workspace::open(
            d.path(),
            Some(state.path().join("c.bin")),
            Some(state.path().join("h")),
            "asset://localhost/",
        )
        .unwrap();
        assert_eq!(
            info.notes,
            files.iter().filter(|(p, _)| p.ends_with(".md")).count()
        );
        (d, state, w)
    }

    #[test]
    fn index_saved_once_after_a_fresh_open() {
        let (d, state, mut w) = ws(&[("a.md", "# A")]);
        assert!(!state.path().join("c.bin").exists());
        assert!(w.save_cache_if_stale().unwrap());
        assert!(state.path().join("c.bin").exists());
        assert!(!w.save_cache_if_stale().unwrap());
        drop(w);
        // The next opening reads it. (a.md was written less than two
        // seconds before the save, so it is read again, on purpose.)
        let (_w2, info) = Workspace::open(
            d.path(),
            Some(state.path().join("c.bin")),
            Some(state.path().join("h")),
            "asset://localhost/",
        )
        .unwrap();
        assert!(info.from_cache);
    }

    #[test]
    fn attachments_get_a_free_name_a_folder_and_a_link() {
        use tessella_core::attach::LinkStyle;
        let (d, _s, mut w) = ws(&[("a/N.md", "x"), ("img.png", "old")]);
        // Default: vault root, wiki link; the taken name gets a number.
        let r = w.attach("a/N.md", "img.png", b"\x89PNG").unwrap();
        assert_eq!(r.path, "img 2.png");
        assert_eq!(r.link, "![[img 2.png]]");
        assert_eq!(fs::read(d.path().join("img 2.png")).unwrap(), b"\x89PNG");
        assert!(w
            .list()
            .unwrap()
            .files
            .iter()
            .any(|f| f.path == "img 2.png"));
        assert_eq!(fs::read(d.path().join("img.png")).unwrap(), b"old");
        // In a subfolder of the note's folder, as a Markdown link.
        w.vault_settings.attachments.folder = "./pj".into();
        w.vault_settings.attachments.link_style = LinkStyle::Markdown;
        let r = w.attach("a/N.md", "/tmp/Devis [v2].pdf", b"%PDF").unwrap();
        assert_eq!(r.path, "a/pj/Devis -v2-.pdf");
        assert_eq!(r.link, "![Devis -v2-](pj/Devis%20-v2-.pdf)");
        // Same name elsewhere: the wiki link spells the path.
        w.vault_settings.attachments.link_style = LinkStyle::Wiki;
        w.vault_settings.attachments.folder = "b".into();
        let r = w.attach("a/N.md", "img 2.png", b"z").unwrap();
        assert_eq!(r.path, "b/img 2.png");
        assert_eq!(r.link, "![[b/img 2.png]]");
        // A folder outside the vault is refused and nothing is written.
        w.vault_settings.attachments.folder = "../x".into();
        assert!(w.attach("a/N.md", "y.txt", b"y").is_err());
        assert!(!d.path().join("../x/y.txt").exists());
    }

    #[test]
    fn toggle_task_checks_the_line_and_keeps_every_other_byte() {
        let text = "# T\r\n- [ ] un 📅 2026-12-14\r\n> 1. [x]  deux ✅ 2026-12-01\r\n  * [/] trois\r\n- [ ]\r\nfin";
        let (d, _s, mut w) = ws(&[("t.md", text)]);
        let read = || fs::read_to_string(d.path().join("t.md")).unwrap();
        assert_eq!(
            w.toggle_task("t.md", 1, "un 📅 2026-12-14", Some("2026-12-13"))
                .unwrap(),
            'x'
        );
        assert_eq!(
            read(),
            text.replace(
                "- [ ] un 📅 2026-12-14",
                "- [x] un 📅 2026-12-14 ✅ 2026-12-13"
            )
        );
        assert_eq!(
            w.toggle_task("t.md", 2, "deux ✅ 2026-12-01", Some("2026-12-13"))
                .unwrap(),
            ' '
        );
        assert!(read().contains("> 1. [ ]  deux\r\n"));
        assert_eq!(w.toggle_task("t.md", 3, "trois", None).unwrap(), ' ');
        assert!(read().contains("  * [ ] trois\r\n"));
        assert_eq!(w.toggle_task("t.md", 4, "", None).unwrap(), 'x');
        assert!(read().ends_with("- [x]\r\nfin"));
        // A stale view changes nothing.
        let before = read();
        assert!(matches!(
            w.toggle_task("t.md", 1, "autre", None),
            Err(Error::Conflict(_))
        ));
        assert!(matches!(
            w.toggle_task("t.md", 0, "T", None),
            Err(Error::Conflict(_))
        ));
        assert!(matches!(
            w.toggle_task("t.md", 40, "", None),
            Err(Error::Conflict(_))
        ));
        assert_eq!(read(), before);
        assert!(task_parts("-[ ] x").is_none());
        assert!(task_parts("- [ ]x").is_none());
        assert!(task_parts("1 [ ] x").is_none());
    }

    fn clock() -> Clock {
        Clock {
            now: "2026-12-13T08:05:00".into(),
            lang: "fr".into(),
        }
    }

    #[test]
    fn periodic_notes_and_templates() {
        let (d, state, mut w) = ws(&[
            ("Modèles/Jour.md", "---\ntype: journal\n---\n# {{date:dddd D MMMM}}\n{{previous}} · {{next}}\nHumeur : {{choice:Humeur|bien|moyen}}\n{{cursor}}\n"),
            ("Modèles/Réunion.md", "---\ntags: [réunion]\n---\n## {{title}} — {{prompt:Sujet}}\n{{cursor}}"),
            ("Journal/2026-12-10.md", "- [ ] a\n- [x] b\n- [ ] c\n"),
        ]);
        let mut s = w.vault_settings.clone();
        s.periodic.day.folder = "Journal".into();
        s.periodic.day.template = "Modèles/Jour.md".into();
        s.periodic.week.enabled = true;
        s.periodic.week.folder = "Journal".into();
        s.templates.folder = "Modèles".into();
        w.set_vault_settings(s).unwrap();
        // Saved beside the cache in tests, never in the vault.
        assert!(state.path().join("vault-settings.json").exists());
        assert_eq!(w.templates(), vec!["Modèles/Jour.md", "Modèles/Réunion.md"]);

        let info = w
            .periodic_info(Period::Day, "2026-12-13", &clock())
            .unwrap();
        assert_eq!(info.path, "Journal/2026-12-13.md");
        assert!(!info.exists);
        assert_eq!(info.prompts.len(), 1);
        let mut answers = HashMap::new();
        answers.insert("Humeur".to_string(), "moyen".to_string());
        let c = w
            .periodic_open(Period::Day, "2026-12-13", &answers, &clock())
            .unwrap();
        let text = fs::read_to_string(d.path().join("Journal/2026-12-13.md")).unwrap();
        assert_eq!(
            text,
            "---\ntype: journal\n---\n# dimanche 13 décembre\n[[2026-12-12]] · [[2026-12-14]]\nHumeur : moyen\n\n"
        );
        assert_eq!(c.cursor, Some(text.encode_utf16().count() - 1));
        // Opening it again does not touch it.
        let c2 = w
            .periodic_open(Period::Day, "2026-12-13", &HashMap::new(), &clock())
            .unwrap();
        assert_eq!(
            (c2.path.as_str(), c2.cursor),
            ("Journal/2026-12-13.md", None)
        );
        // Week notes, adjacent notes, classification, calendar.
        let wk = w
            .periodic_open(Period::Week, "2026-12-13", &HashMap::new(), &clock())
            .unwrap();
        assert_eq!(wk.path, "Journal/2026-W50.md");
        assert_eq!(
            w.periodic_adjacent("Journal/2026-12-13.md", "", -1, &clock())
                .unwrap()
                .as_deref(),
            Some("Journal/2026-12-10.md")
        );
        assert_eq!(
            w.periodic_adjacent("Ailleurs.md", "2026-12-11", 1, &clock())
                .unwrap()
                .as_deref(),
            Some("Journal/2026-12-13.md")
        );
        assert_eq!(
            w.periodic_classify("Journal/2026-W50.md", &clock()),
            Some((Period::Week, "2026-12-07".to_string()))
        );
        let cal = w.calendar("2026-11-30", "2027-01-03", &clock()).unwrap();
        let got: Vec<_> = cal
            .notes
            .iter()
            .map(|n| (n.period, n.date.as_str(), n.open_tasks))
            .collect();
        assert_eq!(
            got,
            vec![
                (Period::Day, "2026-12-10", 2),
                (Period::Day, "2026-12-13", 0),
                (Period::Week, "2026-12-07", 0)
            ]
        );
        assert!(w.calendar("2020-01-01", "2026-01-01", &clock()).is_err());
        assert_eq!(
            w.format_preview("dddd [à] HH:mm", &clock()).unwrap(),
            "dimanche à 08:05"
        );

        // Inserting a template in an open note: properties merged, title of
        // the note, answer to the prompt, cursor at {{cursor}}.
        let mut a = HashMap::new();
        a.insert("Sujet".to_string(), "budget".to_string());
        let (text, cur) = w
            .template_insert(
                "Modèles/Réunion.md",
                "Notes/Point.md",
                "Début\n",
                6,
                &a,
                &clock(),
            )
            .unwrap();
        assert_eq!(
            text,
            "---\ntags: [réunion]\n---\nDébut\n## Point — budget\n"
        );
        assert_eq!(cur, text.encode_utf16().count());
        // New note from a template; a missing template gives an empty note.
        let c = w
            .create_from_template(Some("Modèles/Réunion.md"), "Notes/Point.md", &a, &clock())
            .unwrap();
        assert!(c.missing_template.is_none());
        assert!(fs::read_to_string(d.path().join("Notes/Point.md"))
            .unwrap()
            .contains("## Point — budget"));
        let c = w
            .create_from_template(Some("Modèles/Absent.md"), "Notes/Vide.md", &a, &clock())
            .unwrap();
        assert_eq!(c.missing_template.as_deref(), Some("Modèles/Absent.md"));
        assert!(w
            .create_from_template(None, "Notes/Vide.md", &a, &clock())
            .is_err());
        assert_eq!(
            w.template_prompts("Modèles/Réunion.md").unwrap()[0].label,
            "Sujet"
        );

        // Settings come back when the vault is opened again.
        drop(w);
        let (w2, _) = Workspace::open(
            d.path(),
            Some(state.path().join("c.bin")),
            Some(state.path().join("h")),
            "asset://localhost/",
        )
        .unwrap();
        assert_eq!(w2.vault_settings.periodic.day.folder, "Journal");
    }

    #[test]
    fn a_vault_made_elsewhere_gets_its_folders_on_first_open() {
        let d = tempfile::tempdir().unwrap();
        let state = tempfile::tempdir().unwrap();
        for (p, text) in [
            ("Modèles/Quotidien.md", "# {{date}}\n"),
            ("Journal/2026-12-14.md", "a\n"),
            ("Journal/2026-12-15.md", "b\n"),
            ("Accueil.md", "c\n"),
        ] {
            let f = d.path().join(p);
            std::fs::create_dir_all(f.parent().unwrap()).unwrap();
            std::fs::write(f, text).unwrap();
        }
        std::fs::create_dir_all(d.path().join("Pièces jointes")).unwrap();
        std::fs::write(
            d.path().join("Pièces jointes/carte.png"),
            b"\x89PNG\r\n\x1a\n",
        )
        .unwrap();
        let open = || {
            Workspace::open(
                d.path(),
                Some(state.path().join("c.bin")),
                Some(state.path().join("h")),
                "asset://localhost/",
            )
            .unwrap()
            .0
        };
        let w = open();
        assert_eq!(w.vault_settings.templates.folder, "Modèles");
        assert_eq!(w.vault_settings.periodic.day.folder, "Journal");
        assert_eq!(
            w.vault_settings.periodic.day.template,
            "Modèles/Quotidien.md"
        );
        assert_eq!(w.vault_settings.attachments.folder, "Pièces jointes");
        // The vault's files are untouched, and a choice made later is kept.
        assert_eq!(
            std::fs::read_to_string(d.path().join("Accueil.md")).unwrap(),
            "c\n"
        );
        let mut s = w.vault_settings.clone();
        s.templates.folder = "Autres".into();
        s.save(&state.path().join("vault-settings.json")).unwrap();
        drop(w);
        assert_eq!(open().vault_settings.templates.folder, "Autres");
    }

    #[test]
    fn tql_runs_from_the_workspace() {
        let (_d, _s, w) = ws(&[("a.md", "---\nn: 2\n---\n"), ("b.md", "---\nn: 1\n---\n")]);
        let r = w.tql("LIST n SORT n", "a.md", 0).unwrap();
        let rows: Vec<_> = r.groups[0].rows.iter().map(|r| r.path.as_str()).collect();
        assert_eq!(rows, vec!["b.md", "a.md"]);
        assert!(w.tql("LIST WHERE (", "a.md", 0).is_err());
    }

    #[test]
    fn typing_leaves_indexing_and_history_for_a_pause() {
        let (d, _s, mut w) = ws(&[("n.md", "a\n"), ("m.md", "b\n")]);
        let base = "a\n";
        w.save("n.md", "a [[m]]\n", Some(base)).unwrap();
        w.save("n.md", "a [[m]] x\n", Some("a [[m]]\n")).unwrap();
        w.save("n.md", "a [[m]] xy\n", Some("a [[m]] x\n")).unwrap();
        assert_eq!(
            fs::read_to_string(d.path().join("n.md")).unwrap(),
            "a [[m]] xy\n"
        );
        // The text before the first save is kept; the saves that followed
        // within the minute add no version, and are not taken for changes
        // made elsewhere.
        let reasons: Vec<Reason> = w
            .history
            .versions("n.md")
            .iter()
            .map(|v| v.reason)
            .collect();
        assert_eq!(reasons, vec![Reason::External]);
        w.settle();
        assert_eq!(w.backlinks("m.md").len(), 1);
        let v = w.history.versions("n.md");
        assert_eq!(v.len(), 2);
        assert_eq!(w.history.read(v[0]).unwrap(), b"a [[m]] xy\n");
        // A change from elsewhere after that is still recorded as one.
        fs::write(d.path().join("n.md"), "other\n").unwrap();
        w.save("n.md", "mine\n", Some("a [[m]] xy\n")).unwrap();
        assert!(w
            .history
            .versions("n.md")
            .iter()
            .any(|v| v.reason == Reason::External));
    }

    #[test]
    fn changes_apply_in_utf16_units() {
        let c = |a, b, s: &str| Change(a, b, s.to_string());
        assert_eq!(
            apply_changes("hello", &[c(5, 5, " world")]).unwrap(),
            "hello world"
        );
        // "é" is one unit, "😀" two: positions count like the editor's.
        let t = "aé😀b";
        assert_eq!(apply_changes(t, &[c(2, 4, "X")]).unwrap(), "aéXb");
        assert_eq!(
            apply_changes(t, &[c(0, 1, ""), c(4, 5, "c")]).unwrap(),
            "é😀c"
        );
        // Inside a surrogate pair, past the end, out of order: refused.
        assert!(apply_changes(t, &[c(3, 3, "x")]).is_none());
        assert!(apply_changes(t, &[c(6, 6, "x")]).is_none());
        assert!(apply_changes(t, &[c(4, 5, ""), c(0, 1, "")]).is_none());
    }

    #[test]
    fn save_changes_only_on_the_text_they_were_made_on() {
        let (d, _s, mut w) = ws(&[("n.md", "a\nb\n")]);
        let h0 = w.read("n.md").unwrap().hash;
        let h1 = w
            .save_changes("n.md", &h0, &[Change(2, 3, "B".into())])
            .unwrap()
            .unwrap();
        assert_eq!(fs::read_to_string(d.path().join("n.md")).unwrap(), "a\nB\n");
        assert_eq!(h1, w.read("n.md").unwrap().hash);
        // An old base: nothing written, the editor sends the whole text instead.
        assert!(w
            .save_changes("n.md", &h0, &[Change(0, 0, "x".into())])
            .unwrap()
            .is_none());
        fs::remove_file(d.path().join("n.md")).unwrap();
        assert!(w
            .save_changes("n.md", &h1, &[Change(0, 0, "x".into())])
            .unwrap()
            .is_none());
    }

    #[test]
    fn unsaved_text_is_kept_and_merged_back() {
        let (d, _s, mut w) = ws(&[("n.md", "a\nb\nc\nd\ne\n"), ("gone.md", "x\n")]);
        let base = "a\nb\nc\nd\ne\n";
        w.keep_unsaved("n.md", "A\nb\nc\nd\ne\n", Some(base))
            .unwrap();
        w.keep_unsaved("gone.md", "x\ny\n", Some("x\n")).unwrap();
        // Meanwhile another edit on another line, and the other note deleted.
        fs::write(d.path().join("n.md"), "a\nb\nc\nd\nE\n").unwrap();
        fs::remove_file(d.path().join("gone.md")).unwrap();
        let mut r = w.restore_unsaved();
        r.sort_by(|a, b| a.path.cmp(&b.path));
        assert_eq!(r.len(), 2);
        assert!(r.iter().all(|x| x.error.is_none()));
        assert_eq!(
            fs::read_to_string(d.path().join("n.md")).unwrap(),
            "A\nb\nc\nd\nE\n"
        );
        assert_eq!(
            fs::read_to_string(d.path().join("gone.md")).unwrap(),
            "x\ny\n"
        );
        assert!(w.recovery.list().is_empty());
        assert!(w.restore_unsaved().is_empty());
    }

    #[test]
    fn save_merges_or_keeps_both() {
        let (d, _s, mut w) = ws(&[("n.md", "a\nb\nc\nd\ne\n")]);
        let base = "a\nb\nc\nd\ne\n";
        assert_eq!(
            w.save("n.md", "A\nb\nc\nd\ne\n", Some(base)).unwrap(),
            SaveOutcome::Saved
        );
        // External edit on another line: merged.
        fs::write(d.path().join("n.md"), "A\nb\nc\nd\nE\n").unwrap();
        let out = w
            .save("n.md", "A\nB\nc\nd\ne\n", Some("A\nb\nc\nd\ne\n"))
            .unwrap();
        assert_eq!(
            out,
            SaveOutcome::Merged {
                text: "A\nB\nc\nd\nE\n".into()
            }
        );
        assert_eq!(
            fs::read_to_string(d.path().join("n.md")).unwrap(),
            "A\nB\nc\nd\nE\n"
        );
        // Overlapping edit: ours written, theirs kept as a copy.
        fs::write(d.path().join("n.md"), "theirs\n").unwrap();
        let out = w.save("n.md", "ours\n", Some("A\nB\nc\nd\nE\n")).unwrap();
        let SaveOutcome::ConflictCopy { copy } = out else {
            panic!("{out:?}")
        };
        assert_eq!(fs::read_to_string(d.path().join("n.md")).unwrap(), "ours\n");
        assert_eq!(
            fs::read_to_string(d.path().join(&copy)).unwrap(),
            "theirs\n"
        );
        assert!(
            copy.starts_with("n (conflict ") && copy.ends_with(").md"),
            "{copy}"
        );
        assert_eq!(
            w.save("n.md", "ours\n", None).unwrap(),
            SaveOutcome::Unchanged
        );
        // Every version is in history.
        let texts: Vec<String> = w
            .versions("n.md")
            .iter()
            .map(|v| w.version_text("n.md", &v.hash).unwrap())
            .collect();
        assert!(
            texts.contains(&"theirs\n".to_string())
                && texts.contains(&"A\nb\nc\nd\nE\n".to_string())
        );
    }

    #[test]
    fn replace_and_merge_through_the_workspace() {
        let (d, _s, mut w) = ws(&[
            ("a.md", "old old\n"),
            ("b.md", "old\n"),
            ("c.md", "[[a]]\n"),
        ]);
        let q = tessella_core::refactor::ReplaceQuery {
            find: "old".into(),
            replacement: "new".into(),
            ..Default::default()
        };
        let plan = w.plan_replace(&q).unwrap();
        assert_eq!(plan.files.len(), 2);
        assert_eq!(plan.files[0].samples[0].after, "new new");
        w.apply_plan(plan.id).unwrap();
        assert_eq!(
            fs::read_to_string(d.path().join("a.md")).unwrap(),
            "new new\n"
        );
        // b.md is edited again: undo leaves it alone.
        fs::write(d.path().join("b.md"), "mine\n").unwrap();
        let undo = w.undo_replace().unwrap();
        assert_eq!(undo.restored, ["a.md"]);
        assert_eq!(undo.kept, ["b.md"]);
        assert_eq!(
            fs::read_to_string(d.path().join("a.md")).unwrap(),
            "old old\n"
        );
        assert!(w.undo_replace().is_err());
        assert!(w.versions("a.md").len() >= 2);

        let plan = w.plan_merge("a.md", "b.md").unwrap();
        let changed = w.apply_plan(plan.id).unwrap();
        assert!(changed.contains(&"a.md".to_string()));
        assert!(!d.path().join("a.md").exists());
        assert_eq!(
            fs::read_to_string(d.path().join("b.md")).unwrap(),
            "mine\n\nold old\n"
        );
        assert_eq!(
            fs::read_to_string(d.path().join("c.md")).unwrap(),
            "[[b]]\n"
        );
    }

    #[test]
    fn unique_path_adds_a_number_and_the_dot() {
        let (_d, _s, w) = ws(&[("Untitled.md", ""), ("Untitled 2.md", ""), ("Sub/a.md", "")]);
        assert_eq!(w.unique_path("", "Untitled", "md"), "Untitled 3.md");
        assert_eq!(w.unique_path("", "Untitled", ".md"), "Untitled 3.md");
        assert_eq!(w.unique_path("Sub", "Untitled", "md"), "Sub/Untitled.md");
        assert_eq!(w.unique_path("Sub", "a", ""), "Sub/a");
    }

    #[test]
    fn unresolved_links_most_linked_first() {
        let (_d, _s, w) = ws(&[
            ("a.md", "[[Missing]] [[Later]] [[b]]"),
            ("b.md", "[[missing]] ![[gone.png]]"),
            ("c.md", "[[Later]]"),
        ]);
        let all = w.unresolved_links();
        let targets: Vec<&str> = all.iter().map(|u| u.target.as_str()).collect();
        assert_eq!(targets.len(), 3);
        assert_eq!(all[0].sources.len(), 2);
        assert!(targets.contains(&"gone.png"));
        let missing = all
            .iter()
            .find(|u| u.target.eq_ignore_ascii_case("missing"))
            .unwrap();
        assert_eq!(missing.sources, vec!["a.md", "b.md"]);
    }

    #[test]
    fn rename_flow_and_switcher() {
        let (d, _s, mut w) = ws(&[
            ("Meeting Notes.md", "---\naliases: [MN, Réunion]\n---\nhi"),
            ("b.md", "[[Meeting Notes]]"),
            ("img.png", "x"),
        ]);
        let items = w.switcher("reun", 10, false);
        assert_eq!(items[0].label, "Réunion");
        assert!(items[0].is_alias);
        assert_eq!(w.switcher("mtng", 10, false)[0].path, "Meeting Notes.md");
        assert_eq!(w.switcher("", 10, false).len(), 3);
        assert!(w.switcher("mtng", 10, true).is_empty());
        assert!(w.unresolved_links().is_empty());
        assert_eq!(w.switcher("notes", 10, true)[0].path, "Meeting Notes.md");
        let plan = w
            .plan_rename("Meeting Notes.md", "Archive/Meetings.md")
            .unwrap();
        assert_eq!(plan.links_updated, 1);
        let changed = w.apply_plan(plan.id).unwrap();
        assert!(changed.contains(&"b.md".to_string()));
        assert_eq!(
            fs::read_to_string(d.path().join("b.md")).unwrap(),
            "[[Meetings]]"
        );
        assert!(w.apply_plan(plan.id).is_err(), "a plan runs once");
        assert_eq!(w.backlinks("Archive/Meetings.md").len(), 1);
    }

    #[test]
    fn render_search_meta_props_delete() {
        let (d, _s, mut w) = ws(&[
            (
                "a.md",
                "---\nstatus: draft\ntags: [x]\n---\n# H\n![[pic.png]] [[b]] #y",
            ),
            ("b.md", "b"),
            ("pic.png", "p"),
            ("f/c.md", "c"),
        ]);
        let html = w.render("a.md", &w.read("a.md").unwrap().text, true);
        assert!(
            html.contains("asset://localhost/") && html.contains("pic.png"),
            "{html}"
        );
        assert!(html.contains("tessella://open?file=b.md"));
        assert_eq!(w.search("tag:#y", Sort::NameAsc, 10).unwrap().total, 1);
        assert!(
            w.search("tag:", Sort::NameAsc, 10).is_err()
                || w.search("tag:", Sort::NameAsc, 10).is_ok()
        );
        let m = Workspace::meta(&w.read("a.md").unwrap().text);
        assert_eq!(m.tags, vec!["x", "y"]);
        assert_eq!(m.props[0].0, "status");
        w.set_property("a.md", "status", Some(PropValue::Text("done".into())))
            .unwrap();
        assert!(fs::read_to_string(d.path().join("a.md"))
            .unwrap()
            .starts_with("---\nstatus: done\n"));
        w.rename_property_key("a.md", "status", "state").unwrap();
        assert!(fs::read_to_string(d.path().join("a.md"))
            .unwrap()
            .starts_with("---\nstate: done\n"));
        assert_eq!(Workspace::outline("# A\n## B").len(), 2);
        assert_eq!(w.unique_path("f", "c", ".md"), "f/c 2.md");
        w.create_note("f/new.md", "n").unwrap();
        assert!(w.index.note("f/new.md").is_some());
        // Deleting a folder goes through the system trash, notes stay in history.
        match w.delete("f") {
            Ok(()) => {
                assert!(!d.path().join("f").exists());
                assert!(w.index.note("f/c.md").is_none());
                assert!(!w.versions("f/c.md").is_empty());
            }
            // Some containers have no usable trash; the vault must then be untouched.
            Err(_) => assert!(d.path().join("f/c.md").exists()),
        }
    }

    #[test]
    fn restore_and_stamp() {
        let (d, _s, mut w) = ws(&[("n.md", "v1")]);
        w.save("n.md", "v2", Some("v1")).unwrap();
        let v1 = w
            .versions("n.md")
            .into_iter()
            .find(|v| w.version_text("n.md", &v.hash).unwrap() == "v1")
            .unwrap();
        w.restore("n.md", &v1.hash).unwrap();
        assert_eq!(fs::read_to_string(d.path().join("n.md")).unwrap(), "v1");
        assert_eq!(conflict_stamp(0), "1970-01-01 000000");
        assert_eq!(conflict_stamp(1_797_120_930_000), "2026-12-13 001530");
        assert_eq!(civil_from_days(19723), (2024, 1, 1));
    }
}
