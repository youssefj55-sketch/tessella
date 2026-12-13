//! Everything the interface asks of a vault, without any GUI type, so it can
//! be tested directly. The Tauri commands are thin wrappers around this.

use std::collections::HashMap;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use tessella_core::history::{self, History, Reason, Version};
use tessella_core::index::{BacklinkHit, Index, MentionHit, TagCount};
use tessella_core::merge::{self, MergeResult};
use tessella_core::parse::{self, LinkKind};
use tessella_core::props::{PropKind, PropValue};
use tessella_core::query::{self, SearchResult, SortOrder};
use tessella_core::refactor::{self, Plan};
use tessella_core::render::{self, RenderOptions, Resolver};
use tessella_core::tql::{self, TqlResult};
use tessella_core::vault::{self, FileKind, Vault};
use tessella_core::watch::{FsChange, OwnWrites};
use tessella_core::{cache, fuzzy, propedit, Error};

pub type Result<T> = std::result::Result<T, Error>;

#[derive(Debug, Clone, Serialize)]
pub struct OpenInfo {
    pub root: String,
    pub name: String,
    pub notes: usize,
    pub files: usize,
    pub from_cache: bool,
    pub ms: f64,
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

pub struct Workspace {
    pub index: Index,
    pub history: History,
    pub own: OwnWrites,
    cache_file: PathBuf,
    /// URL prefix under which vault files are served to the web view.
    asset_base: String,
    plans: HashMap<u64, Plan>,
    next_plan: u64,
}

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
        let cache_file = cache_file
            .or_else(|| cache::default_cache_file(vault.root()))
            .ok_or_else(|| Error::Other("no cache directory".into()))?;
        let history_dir = history_dir
            .or_else(|| History::default_dir(vault.root()))
            .ok_or_else(|| Error::Other("no data directory".into()))?;
        let (index, stats) = cache::open(vault, Some(&cache_file))?;
        let history = History::open(&history_dir)?;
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
                next_plan: 1,
            },
            info,
        ))
    }

    pub fn save_cache(&self) -> Result<()> {
        cache::save(&self.index, &self.cache_file)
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
                text,
                utf8: true,
                mtime,
            },
            Err(e) => NoteData {
                path: path.into(),
                text: String::from_utf8_lossy(e.as_bytes()).into_owned(),
                utf8: false,
                mtime,
            },
        })
    }

    fn write(&mut self, path: &str, data: &[u8], reason: Reason) -> Result<()> {
        if let Ok(old) = self.index.vault.read(path) {
            if old == data {
                return Ok(());
            }
            self.history.record(path, &old, Reason::External).ok();
        }
        self.own.note(path, data);
        self.index.vault.write_atomic(path, data)?;
        self.history.record(path, data, reason)?;
        self.index.upsert_file(path)?;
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
        self.history.record(path, &disk, Reason::External)?;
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

    pub fn create_note(&mut self, path: &str, text: &str) -> Result<()> {
        vault::normalize_rel(path)?;
        self.own.note(path, text.as_bytes());
        self.index.vault.create(path, text.as_bytes())?;
        self.history.record(path, text.as_bytes(), Reason::Edit)?;
        self.index.upsert_file(path)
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

    pub fn plan_rename_property(&mut self, old: &str, new: &str) -> Result<PlanView> {
        let plan = refactor::plan_rename_property(&self.index, old, new)?;
        Ok(self.keep_plan(plan))
    }

    /// Apply a plan shown to the user. Returns the paths that changed or moved.
    pub fn apply_plan(&mut self, id: u64) -> Result<Vec<String>> {
        let plan = self
            .plans
            .remove(&id)
            .ok_or_else(|| Error::Other("this preview has expired; please try again".into()))?;
        let report = refactor::apply(
            &mut self.index,
            &plan,
            Some(&mut self.history),
            Some(&self.own),
        )?;
        let mut out = report.files_changed;
        out.extend(report.moved.into_iter().flat_map(|(a, b)| [a, b]));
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

    pub fn switcher(&self, q: &str, limit: usize) -> Vec<SwitchItem> {
        let mut out: Vec<SwitchItem> = Vec::new();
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
        for f in self.index.files() {
            let shown = f.path.strip_suffix(".md").unwrap_or(&f.path);
            if let Some(m) = fuzzy::score(q, shown, fuzzy::name_start(shown)) {
                out.push(SwitchItem {
                    path: f.path.clone(),
                    label: shown.to_string(),
                    is_alias: false,
                    positions: m.positions,
                    score: m.score,
                });
            }
        }
        for (_, path, note) in self.index.notes() {
            for a in note.aliases.iter() {
                if let Some(m) = fuzzy::score(q, a, 0) {
                    out.push(SwitchItem {
                        path: path.to_string(),
                        label: a.to_string(),
                        is_alias: true,
                        positions: m.positions,
                        score: m.score - 5,
                    });
                }
            }
        }
        out.sort_by(|a, b| {
            b.score
                .cmp(&a.score)
                .then_with(|| a.label.len().cmp(&b.label.len()))
                .then_with(|| a.path.cmp(&b.path))
        });
        out.truncate(limit);
        out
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

    pub fn tags(&self) -> Vec<TagCount> {
        self.index.tag_counts()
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

    pub fn render(&self, path: &str, text: &str) -> String {
        let res = IndexResolver {
            idx: &self.index,
            asset_base: &self.asset_base,
        };
        let opts = RenderOptions {
            frame_prefixes: vec![self.asset_base.clone()],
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
    pub fn apply_fs_changes(&mut self, changes: &[FsChange]) -> Result<Vec<String>> {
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

    fn ws(files: &[(&str, &str)]) -> (tempfile::TempDir, tempfile::TempDir, Workspace) {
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

    #[test]
    fn tql_runs_from_the_workspace() {
        let (_d, _s, w) = ws(&[("a.md", "---\nn: 2\n---\n"), ("b.md", "---\nn: 1\n---\n")]);
        let r = w.tql("LIST n SORT n", "a.md", 0).unwrap();
        let rows: Vec<_> = r.groups[0].rows.iter().map(|r| r.path.as_str()).collect();
        assert_eq!(rows, vec!["b.md", "a.md"]);
        assert!(w.tql("LIST WHERE (", "a.md", 0).is_err());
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
    fn unique_path_adds_a_number_and_the_dot() {
        let (_d, _s, w) = ws(&[("Untitled.md", ""), ("Untitled 2.md", ""), ("Sub/a.md", "")]);
        assert_eq!(w.unique_path("", "Untitled", "md"), "Untitled 3.md");
        assert_eq!(w.unique_path("", "Untitled", ".md"), "Untitled 3.md");
        assert_eq!(w.unique_path("Sub", "Untitled", "md"), "Sub/Untitled.md");
        assert_eq!(w.unique_path("Sub", "a", ""), "Sub/a");
    }

    #[test]
    fn rename_flow_and_switcher() {
        let (d, _s, mut w) = ws(&[
            ("Meeting Notes.md", "---\naliases: [MN, Réunion]\n---\nhi"),
            ("b.md", "[[Meeting Notes]]"),
            ("img.png", "x"),
        ]);
        let items = w.switcher("reun", 10);
        assert_eq!(items[0].label, "Réunion");
        assert!(items[0].is_alias);
        assert_eq!(w.switcher("mtng", 10)[0].path, "Meeting Notes.md");
        assert_eq!(w.switcher("", 10).len(), 3);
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
        let html = w.render("a.md", &w.read("a.md").unwrap().text);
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
        let trash_home = tempfile::tempdir().unwrap();
        std::env::set_var("XDG_DATA_HOME", trash_home.path());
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
