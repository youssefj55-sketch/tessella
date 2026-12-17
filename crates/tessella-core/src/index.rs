//! Vault index: notes, link resolution, backlinks, tags, properties, tasks and
//! the full-text index. Built in parallel, updated incrementally.
//!
//! Internally every file has a stable integer id (`FileId`) so the link graph
//! stores 4-byte ids instead of path strings.

use std::collections::{BTreeMap, HashMap, HashSet};

use rayon::prelude::*;
use serde::{Deserialize, Serialize};

use crate::bitset::Bitset;
use crate::codec::{Reader, Writer};
use crate::facets::{Facets, NoteFacts};
use crate::intern::{Interner, Sym};
use crate::normalize::{fold, words};
use crate::parse::{self, Document, LinkKind};
use crate::props::{self, PropValue};
use crate::textindex::TextIndex;
use crate::vault::{self, FileEntry, FileKind, Vault};
use crate::Error;

pub type FileId = u32;

/// Sentinel for "no file".
pub const NO_FILE: FileId = FileId::MAX;

/// One match of the quick switcher.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SwitchMatch {
    pub path: String,
    /// What matched: the path without `.md`, or an alias.
    pub label: String,
    pub is_alias: bool,
    pub score: i64,
    /// Matched character positions in `label`.
    pub positions: Vec<usize>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct LinkRec {
    /// Target as written (interned, original case), without subpath.
    pub target: Sym,
    /// Subpath (`Heading`, `^block`, …) or `Sym::EMPTY`.
    pub subpath: Sym,
    pub line: u32,
    flags: u8,
}

impl LinkRec {
    pub fn embed(&self) -> bool {
        self.flags & 1 != 0
    }
    pub fn kind(&self) -> LinkKind {
        if self.flags & 2 != 0 {
            LinkKind::Markdown
        } else {
            LinkKind::Wiki
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HeadingRec {
    pub level: u8,
    pub line: u32,
    pub text: Box<str>,
}

/// What the index keeps in memory for a note. Anything else (ranges,
/// display texts, task details) is re-parsed from the file on demand.
#[derive(Debug, Clone)]
pub struct NoteEntry {
    pub hash: [u8; 16],
    pub word_count: u32,
    pub line_count: u32,
    pub headings: Box<[HeadingRec]>,
    pub block_ids: Box<[Box<str>]>,
    pub links: Box<[LinkRec]>,
    /// Resolved target of each link (`NO_FILE` when unresolved).
    pub resolved: Box<[FileId]>,
    /// (original, folded) tag names, distinct by folded name.
    pub tags: Box<[(Sym, Sym)]>,
    /// (original key, lowercase key, value)
    pub props: Box<[(Sym, Sym, PropValue)]>,
    pub aliases: Box<[Box<str>]>,
    pub frontmatter_error: bool,
}

impl NoteEntry {
    fn facts(&self) -> NoteFacts<'_> {
        NoteFacts {
            tags: &self.tags,
            props: &self.props,
        }
    }
}

#[derive(Debug)]
struct FileRec {
    entry: FileEntry,
    doc_id: u32,
    note: Option<Box<NoteEntry>>,
    /// The path as the quick switcher shows it, folded one character for
    /// one (see `fuzzy::fold_key`), so a query can skip most files without
    /// folding them again.
    switch_key: Box<str>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct BacklinkHit {
    pub source: String,
    pub line: usize,
    pub context: String,
    pub subpath: Option<String>,
    pub embed: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct MentionHit {
    pub source: String,
    pub line: usize,
    pub context: String,
    /// Byte range of the mention inside the source file.
    pub start: usize,
    pub end: usize,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct TagCount {
    pub tag: String,
    pub count: usize,
}

pub struct Index {
    pub vault: Vault,
    pub text: TextIndex,
    pub facets: Facets,
    pub strings: Interner,
    recs: Vec<Option<FileRec>>,
    by_path: BTreeMap<String, FileId>,
    note_count: usize,
    /// folded name key -> files (see `name_keys`)
    names: HashMap<String, Vec<FileId>>,
    /// target -> (source, link index)
    backlinks: HashMap<FileId, Vec<(FileId, u32)>>,
    /// folded link key -> sources whose links use that key (for re-resolution)
    link_watch: HashMap<String, Vec<FileId>>,
}

/// The path as the quick switcher shows it: without `.md`.
fn switch_label(path: &str) -> &str {
    path.strip_suffix(".md").unwrap_or(path)
}

/// Keys under which a file can be found by a link target's last segment.
pub(crate) fn name_keys(path: &str) -> Vec<String> {
    let name = fold(vault::file_name(path));
    match FileKind::from_path(path) {
        FileKind::Note => {
            let stem = fold(vault::stem(path));
            if stem == name {
                vec![name]
            } else {
                vec![stem, name]
            }
        }
        _ => vec![name],
    }
}

/// Key used to look up a link target.
pub(crate) fn target_key(target: &str) -> String {
    let t = target.trim().trim_end_matches('/');
    fold(t.rsplit('/').next().unwrap_or(t))
}

/// Normalise `a/./b/../c` (no leading slash). None if it escapes the root.
pub(crate) fn normalize_join(base_dir: &str, rel: &str) -> Option<String> {
    let mut parts: Vec<&str> = if base_dir.is_empty() {
        Vec::new()
    } else {
        base_dir.split('/').collect()
    };
    for seg in rel.split('/') {
        match seg {
            "" | "." => {}
            ".." => {
                parts.pop()?;
            }
            s => parts.push(s),
        }
    }
    Some(parts.join("/"))
}

/// Result of parsing one note (computed in parallel, interned sequentially).
pub struct Parsed {
    pub doc: Document,
    pub hash: [u8; 16],
    pub words: Vec<String>,
    pub tags_folded: Vec<String>,
    pub tasks_folded: Vec<String>,
}

/// Parse one note's text (pure function, used in parallel).
pub fn analyze(text: &str) -> Parsed {
    let doc = parse::parse(text);
    let tags_folded: Vec<String> = doc.tags.iter().map(|t| fold(&t.name)).collect();
    let tasks_folded: Vec<String> = doc.tasks.iter().map(|t| fold(&t.text)).collect();
    let folded = fold(text);
    let mut seen: rustc_hash::FxHashSet<&str> = rustc_hash::FxHashSet::default();
    let ws: Vec<String> = words(&folded)
        .filter(|w| seen.insert(w))
        .map(|w| w.to_string())
        .collect();
    let mut hash = [0u8; 16];
    hash.copy_from_slice(&blake3::hash(text.as_bytes()).as_bytes()[..16]);
    Parsed {
        doc,
        hash,
        words: ws,
        tags_folded,
        tasks_folded,
    }
}

/// Turn a parsed document into the compact in-memory entry.
fn compact(p: &Parsed, strings: &mut Interner) -> NoteEntry {
    let doc = &p.doc;
    let links: Vec<LinkRec> = doc
        .links
        .iter()
        .map(|l| LinkRec {
            target: strings.intern(&l.target),
            subpath: l
                .subpath
                .as_deref()
                .map(|s| strings.intern(s))
                .unwrap_or(Sym::EMPTY),
            line: l.line as u32,
            flags: (l.embed as u8) | if l.kind == LinkKind::Markdown { 2 } else { 0 },
        })
        .collect();
    let mut tags: Vec<(Sym, Sym)> = Vec::new();
    for (t, f) in doc.tags.iter().zip(&p.tags_folded) {
        let fs = strings.intern(f);
        if !tags.iter().any(|(_, x)| *x == fs) {
            tags.push((strings.intern(&t.name), fs));
        }
    }
    let (props, aliases, fm_err) = match &doc.frontmatter {
        Some(fm) => {
            let props: Vec<(Sym, Sym, PropValue)> = fm
                .props
                .iter()
                .map(|(k, v)| {
                    (
                        strings.intern(k),
                        strings.intern(&k.to_lowercase()),
                        v.clone(),
                    )
                })
                .collect();
            let aliases: Vec<Box<str>> = fm
                .props
                .iter()
                .find(|(k, _)| k.eq_ignore_ascii_case("aliases") || k.eq_ignore_ascii_case("alias"))
                .map(|(_, v)| props::as_alias_list(v))
                .unwrap_or_default()
                .into_iter()
                .map(|s| s.into_boxed_str())
                .collect();
            (props, aliases, fm.error.is_some())
        }
        None => (Vec::new(), Vec::new(), false),
    };
    NoteEntry {
        hash: p.hash,
        word_count: doc.word_count as u32,
        line_count: doc.line_count as u32,
        headings: doc
            .headings
            .iter()
            .map(|h| HeadingRec {
                level: h.level,
                line: h.line as u32,
                text: h.text.clone().into_boxed_str(),
            })
            .collect(),
        block_ids: doc
            .blocks
            .iter()
            .filter_map(|b| b.id.clone())
            .map(|s| s.into_boxed_str())
            .collect(),
        resolved: vec![NO_FILE; links.len()].into_boxed_slice(),
        links: links.into_boxed_slice(),
        tags: tags.into_boxed_slice(),
        props: props.into_boxed_slice(),
        aliases: aliases.into_boxed_slice(),
        frontmatter_error: fm_err,
    }
}

/// Words of a JSON Canvas file (text nodes and labels), for search.
fn canvas_words(text: &str) -> Vec<String> {
    let mut out = Vec::new();
    if let Ok(v) = serde_json::from_str::<serde_json::Value>(text) {
        let mut stack = vec![&v];
        while let Some(x) = stack.pop() {
            match x {
                serde_json::Value::String(s) => out.extend(words(&fold(s)).map(|w| w.to_string())),
                serde_json::Value::Array(a) => stack.extend(a.iter()),
                serde_json::Value::Object(o) => stack.extend(o.values()),
                _ => {}
            }
        }
    }
    out.sort_unstable();
    out.dedup();
    out
}

impl Index {
    /// Build the index of a vault. Never writes to the vault.
    pub fn build(vault: Vault) -> Result<Index, Error> {
        let files = vault.list_files()?;
        let mut idx = Index {
            vault,
            text: TextIndex::new(),
            facets: Facets::default(),
            strings: Interner::new(),
            recs: Vec::with_capacity(files.len()),
            by_path: BTreeMap::new(),
            note_count: 0,
            names: HashMap::default(),
            backlinks: HashMap::default(),
            link_watch: HashMap::default(),
        };
        let timing = std::env::var_os("TESSELLA_TIMING").is_some();
        let t0 = std::time::Instant::now();
        let (mut t_parse, mut t_insert) = (std::time::Duration::ZERO, std::time::Duration::ZERO);
        // Parse in parallel, insert sequentially, chunk by chunk to bound memory.
        for chunk in files.chunks(2048) {
            let tp = std::time::Instant::now();
            let vault = &idx.vault;
            let parsed: Vec<(Option<Parsed>, Vec<String>)> = chunk
                .par_iter()
                .map(|f| match f.kind {
                    FileKind::Note => (
                        Some(analyze(&vault.read_text(&f.path).unwrap_or_default())),
                        Vec::new(),
                    ),
                    FileKind::Canvas => (
                        None,
                        canvas_words(&vault.read_text(&f.path).unwrap_or_default()),
                    ),
                    _ => (None, Vec::new()),
                })
                .collect();
            t_parse += tp.elapsed();
            let ti = std::time::Instant::now();
            for (f, (p, extra)) in chunk.iter().zip(parsed) {
                idx.insert_rec(f.clone(), p.as_ref(), &extra);
            }
            t_insert += ti.elapsed();
        }
        let tc = std::time::Instant::now();
        idx.text.compact();
        idx.facets.tasks.shrink();
        let t_compact = tc.elapsed();
        let tr = std::time::Instant::now();
        for fid in 0..idx.recs.len() as FileId {
            idx.resolve_and_register(fid);
        }
        if timing {
            eprintln!(
                "index: list {:?} parse {:?} insert {:?} compact {:?} resolve {:?}",
                t0.elapsed() - t_parse - t_insert - t_compact - tr.elapsed(),
                t_parse,
                t_insert,
                t_compact,
                tr.elapsed()
            );
        }
        Ok(idx)
    }

    /// Store the compact note and feed the text index and facets.
    fn set_note(&mut self, fid: FileId, p: &Parsed) -> NoteEntry {
        let entry = compact(p, &mut self.strings);
        self.facets.add(fid, &entry.facts());
        let tasks: Vec<(u32, char, &str, &str)> = p
            .doc
            .tasks
            .iter()
            .zip(&p.tasks_folded)
            .map(|(t, f)| (t.line as u32, t.status, t.text.as_str(), f.as_str()))
            .collect();
        self.facets.tasks.add(fid, &tasks);
        entry
    }

    fn insert_rec(&mut self, f: FileEntry, p: Option<&Parsed>, extra_words: &[String]) -> FileId {
        let fid = self.recs.len() as FileId;
        for k in name_keys(&f.path) {
            self.names.entry(k).or_default().push(fid);
        }
        let doc_id = match p {
            Some(p) => self
                .text
                .add(fid, &f.path, p.words.iter().map(|s| s.as_str())),
            None => self
                .text
                .add(fid, &f.path, extra_words.iter().map(|s| s.as_str())),
        };
        let note = p.map(|p| Box::new(self.set_note(fid, p)));
        if note.is_some() {
            self.note_count += 1;
        }
        self.by_path.insert(f.path.clone(), fid);
        let switch_key = crate::fuzzy::fold_key(switch_label(&f.path)).into();
        self.recs.push(Some(FileRec {
            entry: f,
            doc_id,
            note,
            switch_key,
        }));
        fid
    }

    // ------------------------------------------------------------ cache encoding

    /// Serialize the whole index (see `cache`).
    pub fn encode(&self, w: &mut Writer) {
        self.strings.encode(w);
        w.usize(self.recs.len());
        for rec in &self.recs {
            let Some(rec) = rec else {
                w.u8(0);
                continue;
            };
            w.u8(if rec.note.is_some() { 2 } else { 1 });
            w.str(&rec.entry.path);
            w.uv(rec.entry.size);
            w.uv(rec.entry.mtime);
            w.u32(rec.doc_id);
            if let Some(n) = &rec.note {
                encode_note(n, w);
            }
        }
        self.text.encode(w);
        self.facets.tasks.encode(w);
    }

    /// Rebuild an index from its serialized form. The vault is not read.
    pub fn decode(vault: Vault, r: &mut Reader) -> Result<Index, Error> {
        let bad = || Error::Other("index cache is corrupt".into());
        let strings = Interner::decode(r)?;
        let n = r.len(1)?;
        let mut idx = Index {
            vault,
            text: TextIndex::new(),
            facets: Facets::default(),
            strings,
            recs: Vec::with_capacity(n),
            by_path: BTreeMap::new(),
            note_count: 0,
            names: HashMap::default(),
            backlinks: HashMap::default(),
            link_watch: HashMap::default(),
        };
        for fid in 0..n as FileId {
            let flag = r.u8()?;
            if flag == 0 {
                idx.recs.push(None);
                continue;
            }
            let path = r.str()?.to_string();
            vault::normalize_rel(&path).map_err(|_| bad())?;
            let size = r.uv()?;
            let mtime = r.uv()?;
            let doc_id = r.u32()?;
            let note = if flag == 2 {
                Some(Box::new(decode_note(r, &idx.strings)?))
            } else {
                None
            };
            for k in name_keys(&path) {
                idx.names.entry(k).or_default().push(fid);
            }
            if let Some(nt) = &note {
                idx.facets.add(fid, &nt.facts());
                idx.note_count += 1;
            }
            if idx.by_path.insert(path.clone(), fid).is_some() {
                return Err(bad());
            }
            let kind = FileKind::from_path(&path);
            let switch_key = crate::fuzzy::fold_key(switch_label(&path)).into();
            idx.recs.push(Some(FileRec {
                switch_key,
                entry: FileEntry {
                    path,
                    kind,
                    size,
                    mtime,
                },
                doc_id,
                note,
            }));
        }
        idx.text = TextIndex::decode(r)?;
        idx.facets.tasks = crate::facets::TaskStore::decode(r)?;
        // cross-checks between the parts
        for (fid, rec) in idx.recs.iter().enumerate() {
            if let Some(rec) = rec {
                if idx.text.file_of(rec.doc_id) != Some(fid as FileId) {
                    return Err(bad());
                }
                if let Some(nt) = &rec.note {
                    if nt.resolved.iter().any(|t| {
                        *t != NO_FILE
                            && idx
                                .recs
                                .get(*t as usize)
                                .map(|x| x.is_none())
                                .unwrap_or(true)
                    }) {
                        return Err(bad());
                    }
                }
            }
        }
        // link graph from the stored resolutions
        for fid in 0..n as FileId {
            let Some(nt) = idx.note_by_id(fid) else {
                continue;
            };
            let pairs: Vec<(String, FileId)> = nt
                .links
                .iter()
                .zip(nt.resolved.iter())
                .map(|(l, t)| (target_key(idx.strings.resolve(l.target)), *t))
                .collect();
            for (i, (key, t)) in pairs.into_iter().enumerate() {
                if !key.is_empty() {
                    let w = idx.link_watch.entry(key).or_default();
                    if w.last() != Some(&fid) {
                        w.push(fid);
                    }
                }
                if t != NO_FILE {
                    idx.backlinks.entry(t).or_default().push((fid, i as u32));
                }
            }
        }
        Ok(idx)
    }

    // ------------------------------------------------------------ accessors

    pub fn file_id(&self, path: &str) -> Option<FileId> {
        self.by_path.get(path).copied()
    }

    pub fn path_of(&self, fid: FileId) -> Option<&str> {
        self.recs
            .get(fid as usize)?
            .as_ref()
            .map(|r| r.entry.path.as_str())
    }

    pub fn file(&self, path: &str) -> Option<&FileEntry> {
        self.file_id(path).and_then(|f| self.entry_by_id(f))
    }

    pub fn entry_by_id(&self, fid: FileId) -> Option<&FileEntry> {
        self.recs.get(fid as usize)?.as_ref().map(|r| &r.entry)
    }

    pub fn note(&self, path: &str) -> Option<&NoteEntry> {
        self.file_id(path).and_then(|f| self.note_by_id(f))
    }

    pub fn note_by_id(&self, fid: FileId) -> Option<&NoteEntry> {
        self.recs.get(fid as usize)?.as_ref()?.note.as_deref()
    }

    /// Text-index document id of a file.
    pub fn doc_of(&self, fid: FileId) -> Option<u32> {
        self.recs.get(fid as usize)?.as_ref().map(|r| r.doc_id)
    }

    pub fn doc_id(&self, path: &str) -> Option<u32> {
        self.file_id(path).and_then(|f| self.doc_of(f))
    }

    pub fn note_count(&self) -> usize {
        self.note_count
    }

    pub fn file_count(&self) -> usize {
        self.by_path.len()
    }

    /// Resolve an interned string.
    pub fn str(&self, s: Sym) -> &str {
        self.strings.resolve(s)
    }

    /// Value of a note property (case-insensitive name).
    pub fn prop<'a>(&self, n: &'a NoteEntry, name: &str) -> Option<&'a PropValue> {
        let lower = self.strings.get(&name.to_lowercase())?;
        n.props
            .iter()
            .find(|(_, k, _)| *k == lower)
            .map(|(_, _, v)| v)
    }

    /// Original-case tag names of a note.
    pub fn tags_of<'a>(&'a self, n: &'a NoteEntry) -> impl Iterator<Item = &'a str> + 'a {
        n.tags.iter().map(move |(o, _)| self.strings.resolve(*o))
    }

    /// All files sorted by path.
    pub fn files(&self) -> impl Iterator<Item = &FileEntry> {
        self.by_path.values().filter_map(|f| self.entry_by_id(*f))
    }

    /// Notes sorted by path.
    pub fn note_paths(&self) -> Vec<&str> {
        self.by_path
            .iter()
            .filter(|(_, f)| self.note_by_id(**f).is_some())
            .map(|(p, _)| p.as_str())
            .collect()
    }

    /// Iterate (file id, path, note) in no particular order.
    pub fn notes(&self) -> impl Iterator<Item = (FileId, &str, &NoteEntry)> {
        self.recs
            .iter()
            .enumerate()
            .filter_map(|(i, r)| r.as_ref().map(|r| (i as FileId, r)))
            .filter_map(|(i, r)| r.note.as_deref().map(|n| (i, r.entry.path.as_str(), n)))
    }

    /// Parse a note from disk (full detail: ranges, display texts, task metadata).
    pub fn parse_note(&self, path: &str) -> Result<(String, Document), Error> {
        let text = self.vault.read_text(path)?;
        let doc = parse::parse(&text);
        Ok((text, doc))
    }

    // ------------------------------------------------------------ resolution

    /// Resolve a link target written in `from` to a vault path.
    /// True when more than one file answers to the last part of `target`
    /// ("Plan" for both "A/Plan.md" and "B/Plan.md"): a link then shows its path.
    pub fn name_is_shared(&self, target: &str) -> bool {
        self.names
            .get(&target_key(target))
            .is_some_and(|v| v.len() > 1)
    }

    pub fn resolve(&self, target: &str, from: &str, kind: LinkKind) -> Option<String> {
        self.resolve_id(target, from, kind)
            .and_then(|f| self.path_of(f))
            .map(|s| s.to_string())
    }

    pub fn resolve_id(&self, target: &str, from: &str, kind: LinkKind) -> Option<FileId> {
        let t = target.trim();
        if t.is_empty() {
            return self.file_id(from);
        }
        let t = t.trim_start_matches("./");
        let from_dir = vault::parent(from);
        let try_md = |p: String| -> Option<FileId> {
            self.file_id(&p)
                .or_else(|| self.file_id(&format!("{p}.md")))
        };
        if let Some(abs) = t.strip_prefix('/') {
            if let Some(f) = normalize_join("", abs).and_then(try_md) {
                return Some(f);
            }
        }
        if kind == LinkKind::Markdown || t.starts_with("../") {
            if let Some(f) = normalize_join(from_dir, t).and_then(try_md) {
                return Some(f);
            }
        }
        if let Some(f) = normalize_join("", t).and_then(try_md) {
            return Some(f);
        }
        // Shortest-path resolution by name.
        let cands = self.names.get(&target_key(t))?;
        let ft = fold(t.trim_start_matches('/'));
        let ft_md = if ft.ends_with(".md") {
            ft.clone()
        } else {
            format!("{ft}.md")
        };
        let has_dir = ft.contains('/');
        let mut best: Option<(FileId, &str)> = None;
        for &c in cands {
            let Some(cp) = self.path_of(c) else { continue };
            if !name_matches(cp, &ft, &ft_md, has_dir) {
                continue;
            }
            best = match best {
                Some((bf, bp)) if !better_candidate(cp, bp, from_dir) => Some((bf, bp)),
                _ => Some((c, cp)),
            };
        }
        best.map(|(f, _)| f)
    }

    fn resolve_and_register(&mut self, source: FileId) {
        let Some(src_path) = self.path_of(source).map(|s| s.to_string()) else {
            return;
        };
        let Some(note) = self.note_by_id(source) else {
            return;
        };
        let links: Vec<LinkRec> = note.links.to_vec();
        let resolved: Vec<FileId> = links
            .iter()
            .map(|l| {
                self.resolve_id(self.strings.resolve(l.target), &src_path, l.kind())
                    .unwrap_or(NO_FILE)
            })
            .collect();
        for (i, (l, r)) in links.iter().zip(&resolved).enumerate() {
            let key = target_key(self.strings.resolve(l.target));
            if !key.is_empty() {
                let w = self.link_watch.entry(key).or_default();
                if w.last() != Some(&source) {
                    w.push(source);
                }
            }
            if *r != NO_FILE {
                self.backlinks
                    .entry(*r)
                    .or_default()
                    .push((source, i as u32));
            }
        }
        if let Some(Some(rec)) = self.recs.get_mut(source as usize) {
            if let Some(n) = rec.note.as_mut() {
                n.resolved = resolved.into_boxed_slice();
            }
        }
    }

    fn unregister(&mut self, source: FileId) {
        let Some(note) = self.note_by_id(source) else {
            return;
        };
        let targets: Vec<(String, FileId)> = note
            .links
            .iter()
            .zip(note.resolved.iter())
            .map(|(l, r)| (target_key(self.strings.resolve(l.target)), *r))
            .collect();
        for (key, r) in targets {
            if let Some(v) = self.link_watch.get_mut(&key) {
                v.retain(|s| *s != source);
                if v.is_empty() {
                    self.link_watch.remove(&key);
                }
            }
            if r != NO_FILE {
                if let Some(v) = self.backlinks.get_mut(&r) {
                    v.retain(|(s, _)| *s != source);
                    if v.is_empty() {
                        self.backlinks.remove(&r);
                    }
                }
            }
        }
    }

    /// Re-resolve the links of notes that point at any key of `path`.
    fn reresolve_watchers(&mut self, path: &str) {
        let mut sources: Vec<FileId> = Vec::new();
        for k in name_keys(path) {
            if let Some(s) = self.link_watch.get(&k) {
                sources.extend(s.iter().copied());
            }
        }
        sources.sort_unstable();
        sources.dedup();
        for s in sources {
            self.unregister(s);
            self.resolve_and_register(s);
        }
    }

    /// Remove a note's contribution to facets and tasks.
    fn drop_note_facts(&mut self, fid: FileId) {
        if let Some(n) = self
            .recs
            .get_mut(fid as usize)
            .and_then(|r| r.as_mut())
            .and_then(|r| r.note.take())
        {
            self.facets.remove(fid, &n.facts());
            self.facets.tasks.remove(fid);
            self.note_count -= 1;
        }
    }

    // ------------------------------------------------------------ updates

    /// Insert or refresh a file after it changed on disk (or was written by us).
    pub fn upsert_file(&mut self, path: &str) -> Result<(), Error> {
        let md = self.vault.metadata(path)?;
        let entry = FileEntry {
            path: path.to_string(),
            kind: FileKind::from_path(path),
            size: md.len(),
            mtime: vault::mtime_ms(&md),
        };
        let (parsed, extra) = match entry.kind {
            FileKind::Note => (Some(analyze(&self.vault.read_text(path)?)), Vec::new()),
            FileKind::Canvas => (None, canvas_words(&self.vault.read_text(path)?)),
            _ => (None, Vec::new()),
        };
        match self.file_id(path) {
            Some(fid) => {
                self.unregister(fid);
                self.drop_note_facts(fid);
                let old_doc = self.recs[fid as usize]
                    .as_ref()
                    .expect("live record")
                    .doc_id;
                self.text.remove(old_doc);
                let words: &[String] = parsed
                    .as_ref()
                    .map(|p| p.words.as_slice())
                    .unwrap_or(&extra);
                let doc_id = self.text.add(fid, path, words.iter().map(|s| s.as_str()));
                let note = parsed.as_ref().map(|p| Box::new(self.set_note(fid, p)));
                if note.is_some() {
                    self.note_count += 1;
                }
                let rec = self.recs[fid as usize].as_mut().expect("live record");
                rec.doc_id = doc_id;
                rec.entry = entry;
                rec.note = note;
                self.resolve_and_register(fid);
            }
            None => {
                let fid = self.insert_rec(entry, parsed.as_ref(), &extra);
                self.reresolve_watchers(path);
                self.resolve_and_register(fid);
            }
        }
        Ok(())
    }

    /// Forget a file that disappeared from disk.
    pub fn remove_file(&mut self, path: &str) {
        let Some(fid) = self.file_id(path) else {
            return;
        };
        self.unregister(fid);
        self.drop_note_facts(fid);
        let rec = self.recs[fid as usize].take().expect("live record");
        self.text.remove(rec.doc_id);
        self.by_path.remove(path);
        for k in name_keys(path) {
            if let Some(v) = self.names.get_mut(&k) {
                v.retain(|f| *f != fid);
                if v.is_empty() {
                    self.names.remove(&k);
                }
            }
        }
        // links that pointed at this file become unresolved (or resolve elsewhere)
        self.backlinks.remove(&fid);
        self.reresolve_watchers(path);
    }

    /// Remove every indexed file under a folder (after the folder was deleted).
    pub fn remove_prefix(&mut self, folder: &str) {
        let pre = format!("{}/", folder.trim_end_matches('/'));
        let victims: Vec<String> = self
            .by_path
            .range(pre.clone()..)
            .take_while(|(k, _)| k.starts_with(&pre))
            .map(|(k, _)| k.clone())
            .collect();
        for v in victims {
            self.remove_file(&v);
        }
    }

    // ------------------------------------------------------------ queries

    /// Incoming links to `path`, sorted by source then line.
    pub fn backlinks(&self, path: &str) -> Vec<BacklinkHit> {
        let Some(fid) = self.file_id(path) else {
            return Vec::new();
        };
        let mut out: Vec<BacklinkHit> = Vec::new();
        for (src, li) in self
            .backlinks
            .get(&fid)
            .map(|v| v.as_slice())
            .unwrap_or(&[])
        {
            if *src == fid {
                continue;
            }
            let (Some(sp), Some(n)) = (self.path_of(*src), self.note_by_id(*src)) else {
                continue;
            };
            let Some(l) = n.links.get(*li as usize) else {
                continue;
            };
            let subpath = if l.subpath == Sym::EMPTY {
                None
            } else {
                Some(self.str(l.subpath).to_string())
            };
            out.push(BacklinkHit {
                source: sp.to_string(),
                line: l.line as usize,
                context: String::new(),
                subpath,
                embed: l.embed(),
            });
        }
        out.sort_by(|a, b| a.source.cmp(&b.source).then(a.line.cmp(&b.line)));
        let mut cache: HashMap<String, String> = HashMap::default();
        for h in out.iter_mut() {
            let text = cache
                .entry(h.source.clone())
                .or_insert_with(|| self.vault.read_text(&h.source).unwrap_or_default());
            h.context = text.lines().nth(h.line).unwrap_or("").trim().to_string();
        }
        out
    }

    pub fn backlink_count(&self, path: &str) -> usize {
        let Some(fid) = self.file_id(path) else {
            return 0;
        };
        let mut s: Vec<FileId> = self
            .backlinks
            .get(&fid)
            .map(|v| v.iter().map(|(s, _)| *s).filter(|s| *s != fid).collect())
            .unwrap_or_default();
        s.sort_unstable();
        s.dedup();
        s.len()
    }

    /// Outgoing links of a note (re-parsed from disk) with their resolved target path.
    pub fn outgoing(&self, path: &str) -> Vec<(parse::Link, Option<String>)> {
        let Ok((_, doc)) = self.parse_note(path) else {
            return Vec::new();
        };
        doc.links
            .into_iter()
            .map(|l| {
                let r = self.resolve(&l.target, path, l.kind);
                (l, r)
            })
            .collect()
    }

    /// Matches for the quick switcher (F63): every file by its path without
    /// `.md`, and every alias, best first, at most `limit`. `exact` asks for
    /// whole words instead of fuzzy matching (P18).
    pub fn switcher(&self, q: &str, limit: usize, exact: bool) -> Vec<SwitchMatch> {
        let matcher = if exact {
            crate::fuzzy::exact
        } else {
            crate::fuzzy::score
        };
        let filter = crate::fuzzy::Prefilter::new(q, exact);
        use rayon::prelude::*;
        let mut out: Vec<SwitchMatch> = self
            .recs
            .par_iter()
            .filter_map(|r| r.as_ref())
            .filter(|rec| filter.may_match(&rec.switch_key))
            .filter_map(|rec| {
                let shown = switch_label(&rec.entry.path);
                let m = matcher(q, shown, crate::fuzzy::name_start(shown))?;
                Some(SwitchMatch {
                    path: rec.entry.path.clone(),
                    label: shown.to_string(),
                    is_alias: false,
                    score: m.score,
                    positions: m.positions,
                })
            })
            .collect();
        for (_, path, note) in self.notes() {
            for a in note.aliases.iter() {
                if !filter.may_match_raw(a) {
                    continue;
                }
                if let Some(m) = matcher(q, a, 0) {
                    out.push(SwitchMatch {
                        path: path.to_string(),
                        label: a.to_string(),
                        is_alias: true,
                        score: m.score - 5,
                        positions: m.positions,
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

    /// Attachments (anything but notes, canvases and bases) that nothing in
    /// the vault uses (P29), sorted by path. A file counts as used when a
    /// note links or embeds it, and also, to stay on the safe side, when its
    /// name appears anywhere in the text of a note, a canvas or a base: that
    /// covers canvas cards, HTML `<img>` tags and paths that the link syntax
    /// does not see. Reads every note once.
    pub fn unused_attachments(&self) -> Vec<FileEntry> {
        let mut unused: Vec<FileEntry> = self
            .files()
            .filter(|f| !matches!(f.kind, FileKind::Note | FileKind::Canvas | FileKind::Base))
            .filter(|f| self.backlink_count(&f.path) == 0)
            .cloned()
            .collect();
        if unused.is_empty() {
            return unused;
        }
        let texts: Vec<String> = self
            .files()
            .filter(|f| matches!(f.kind, FileKind::Note | FileKind::Canvas | FileKind::Base))
            .map(|f| f.path.clone())
            .collect();
        for path in texts {
            let Ok(text) = self.vault.read_text(&path) else {
                continue;
            };
            unused.retain(|f| {
                let name = f.path.rsplit('/').next().unwrap_or(&f.path);
                !(text.contains(name) || text.contains(&name.replace(' ', "%20")))
            });
            if unused.is_empty() {
                break;
            }
        }
        unused.sort_by(|a, b| a.path.cmp(&b.path));
        unused
    }

    /// Unresolved link targets across the vault: (target as written, sources).
    pub fn unresolved(&self) -> Vec<(String, Vec<String>)> {
        let mut m: BTreeMap<String, (String, HashSet<&str>)> = BTreeMap::new();
        for (_, p, n) in self.notes() {
            for (l, r) in n.links.iter().zip(n.resolved.iter()) {
                if *r == NO_FILE {
                    let t = self.str(l.target);
                    let e = m
                        .entry(fold(t))
                        .or_insert_with(|| (t.to_string(), HashSet::default()));
                    e.1.insert(p);
                }
            }
        }
        m.into_values()
            .map(|(t, s)| {
                let mut v: Vec<String> = s.into_iter().map(|x| x.to_string()).collect();
                v.sort();
                (t, v)
            })
            .collect()
    }

    /// Plain-text mentions of a note's name or aliases in other notes that do not link to it.
    pub fn unlinked_mentions(&self, path: &str) -> Vec<MentionHit> {
        let (Some(fid), Some(target)) = (self.file_id(path), self.note(path)) else {
            return Vec::new();
        };
        let mut names: Vec<String> = vec![vault::stem(path).to_string()];
        names.extend(target.aliases.iter().map(|a| a.to_string()));
        let mut names: Vec<String> = names
            .into_iter()
            .map(|n| fold(&n))
            .filter(|n| !n.trim().is_empty())
            .collect();
        names.sort();
        names.dedup();
        let linking: HashSet<FileId> = self
            .backlinks
            .get(&fid)
            .map(|v| v.iter().map(|(s, _)| *s).collect())
            .unwrap_or_default();
        let mut cand = Bitset::new(self.text.capacity());
        for name in &names {
            let parts: Vec<&str> = words(name).collect();
            if parts.is_empty() {
                continue;
            }
            let mut c = self.text.content_set();
            for p in &parts {
                c.and_with(&self.text.docs_with_word(p));
            }
            cand.or_with(&c);
        }
        let mut out: Vec<MentionHit> = Vec::new();
        for id in cand.iter() {
            let Some(src_fid) = self.text.file_of(id as u32) else {
                continue;
            };
            if src_fid == fid || linking.contains(&src_fid) || self.note_by_id(src_fid).is_none() {
                continue;
            }
            let Some(src) = self.path_of(src_fid) else {
                continue;
            };
            let Ok((text, doc)) = self.parse_note(src) else {
                continue;
            };
            let (folded, map) = crate::normalize::fold_with_map(&text);
            let lines = parse::LineIndex::new(&text);
            let mut hits: Vec<MentionHit> = Vec::new();
            for name in &names {
                let mut from = 0;
                while let Some(i) = folded[from..].find(name.as_str()) {
                    let fs = from + i;
                    let fe = fs + name.len();
                    from = fe;
                    let before_ok = folded[..fs]
                        .chars()
                        .next_back()
                        .map(|c| !crate::normalize::is_word_char(c))
                        .unwrap_or(true);
                    let after_ok = folded[fe..]
                        .chars()
                        .next()
                        .map(|c| !crate::normalize::is_word_char(c))
                        .unwrap_or(true);
                    if !before_ok || !after_ok {
                        continue;
                    }
                    let (s, e) = crate::normalize::map_range(&map, fs, fe);
                    if doc
                        .links
                        .iter()
                        .any(|l| l.range.start <= s && s < l.range.end)
                    {
                        continue;
                    }
                    if doc
                        .frontmatter
                        .as_ref()
                        .map(|f| f.range.contains(&s))
                        .unwrap_or(false)
                    {
                        continue;
                    }
                    if hits.iter().any(|m| m.start <= s && s < m.end) {
                        continue;
                    }
                    let line = lines.line_of(s);
                    hits.push(MentionHit {
                        source: src.to_string(),
                        line,
                        context: text.lines().nth(line).unwrap_or("").trim().to_string(),
                        start: s,
                        end: e,
                    });
                }
            }
            out.extend(hits);
        }
        out.sort_by(|a, b| a.source.cmp(&b.source).then(a.start.cmp(&b.start)));
        out
    }

    /// All tags with note counts (nested tags also count for their parents).
    pub fn tag_counts(&self) -> Vec<TagCount> {
        self.facets
            .tag_counts(&self.strings)
            .into_iter()
            .map(|(tag, count)| TagCount { tag, count })
            .collect()
    }

    /// All property names with the number of notes using them and the most common type.
    pub fn property_names(&self) -> Vec<(String, usize, props::PropKind)> {
        self.facets.property_names(&self.strings)
    }

    /// Edges of the link graph between existing files (deduplicated), as file ids.
    pub fn graph_edge_ids(&self) -> Vec<(FileId, FileId)> {
        let mut v: Vec<(FileId, FileId)> = Vec::new();
        for (fid, _, n) in self.notes() {
            for t in n.resolved.iter() {
                if *t != NO_FILE && *t != fid {
                    v.push((fid, *t));
                }
            }
        }
        v.sort_unstable();
        v.dedup();
        v
    }

    /// Edges of the link graph as paths.
    pub fn graph_edges(&self) -> Vec<(String, String)> {
        let mut v: Vec<(String, String)> = self
            .graph_edge_ids()
            .into_iter()
            .filter_map(|(a, b)| Some((self.path_of(a)?.to_string(), self.path_of(b)?.to_string())))
            .collect();
        v.sort();
        v
    }

    /// Approximate heap bytes of the main structures (for benchmarks).
    pub fn heap_report(&self) -> Vec<(&'static str, usize)> {
        let mut notes = 0usize;
        for (_, _, n) in self.notes() {
            notes += std::mem::size_of::<NoteEntry>()
                + n.headings
                    .iter()
                    .map(|h| std::mem::size_of::<HeadingRec>() + h.text.len())
                    .sum::<usize>()
                + n.block_ids.iter().map(|b| 16 + b.len()).sum::<usize>()
                + n.links.len() * (std::mem::size_of::<LinkRec>() + 4)
                + n.tags.len() * 8
                + n.props.len() * (8 + std::mem::size_of::<PropValue>())
                + n.aliases.iter().map(|a| 16 + a.len()).sum::<usize>();
        }
        vec![
            ("text_index", self.text.heap_bytes()),
            ("notes", notes),
            ("tasks", self.facets.tasks.heap_bytes()),
        ]
    }
}

fn encode_prop(v: &PropValue, w: &mut Writer) {
    match v {
        PropValue::Null => w.u8(0),
        PropValue::Bool(b) => w.u8(if *b { 2 } else { 1 }),
        PropValue::Number(n) => {
            w.u8(3);
            w.f64(*n);
        }
        PropValue::Text(s) => {
            w.u8(4);
            w.str(s);
        }
        PropValue::List(items) => {
            w.u8(5);
            w.usize(items.len());
            for i in items {
                encode_prop(i, w);
            }
        }
        PropValue::Map(m) => {
            w.u8(6);
            w.usize(m.len());
            for (k, v) in m {
                w.str(k);
                encode_prop(v, w);
            }
        }
    }
}

fn decode_prop(r: &mut Reader, depth: u32) -> Result<PropValue, Error> {
    let bad = || Error::Other("index cache is corrupt".into());
    if depth > 64 {
        return Err(bad());
    }
    Ok(match r.u8()? {
        0 => PropValue::Null,
        1 => PropValue::Bool(false),
        2 => PropValue::Bool(true),
        3 => PropValue::Number(r.f64()?),
        4 => PropValue::Text(r.str()?.to_string()),
        5 => {
            let n = r.len(1)?;
            let mut v = Vec::with_capacity(n);
            for _ in 0..n {
                v.push(decode_prop(r, depth + 1)?);
            }
            PropValue::List(v)
        }
        6 => {
            let n = r.len(2)?;
            let mut v = Vec::with_capacity(n);
            for _ in 0..n {
                let k = r.str()?.to_string();
                v.push((k, decode_prop(r, depth + 1)?));
            }
            PropValue::Map(v)
        }
        _ => return Err(bad()),
    })
}

fn encode_note(n: &NoteEntry, w: &mut Writer) {
    w.raw(&n.hash);
    w.u32(n.word_count);
    w.u32(n.line_count);
    w.u8(n.frontmatter_error as u8);
    w.usize(n.headings.len());
    for h in n.headings.iter() {
        w.u8(h.level);
        w.u32(h.line);
        w.str(&h.text);
    }
    w.usize(n.block_ids.len());
    for b in n.block_ids.iter() {
        w.str(b);
    }
    w.usize(n.links.len());
    for (l, t) in n.links.iter().zip(n.resolved.iter()) {
        w.u32(l.target.raw());
        w.u32(l.subpath.raw());
        w.u32(l.line);
        w.u8(l.flags);
        w.uv(if *t == NO_FILE { 0 } else { *t as u64 + 1 });
    }
    w.usize(n.tags.len());
    for (o, f) in n.tags.iter() {
        w.u32(o.raw());
        w.u32(f.raw());
    }
    w.usize(n.props.len());
    for (k, lk, v) in n.props.iter() {
        w.u32(k.raw());
        w.u32(lk.raw());
        encode_prop(v, w);
    }
    w.usize(n.aliases.len());
    for a in n.aliases.iter() {
        w.str(a);
    }
}

fn decode_note(r: &mut Reader, strings: &Interner) -> Result<NoteEntry, Error> {
    let bad = || Error::Other("index cache is corrupt".into());
    let sym = |r: &mut Reader| -> Result<Sym, Error> { strings.sym(r.u32()?).ok_or_else(bad) };
    let mut hash = [0u8; 16];
    hash.copy_from_slice(r.raw(16)?);
    let word_count = r.u32()?;
    let line_count = r.u32()?;
    let frontmatter_error = r.u8()? != 0;
    let nh = r.len(3)?;
    let mut headings = Vec::with_capacity(nh);
    for _ in 0..nh {
        let level = r.u8()?;
        let line = r.u32()?;
        headings.push(HeadingRec {
            level,
            line,
            text: r.str()?.into(),
        });
    }
    let nb = r.len(1)?;
    let mut block_ids = Vec::with_capacity(nb);
    for _ in 0..nb {
        block_ids.push(r.str()?.into());
    }
    let nl = r.len(5)?;
    let mut links = Vec::with_capacity(nl);
    let mut resolved = Vec::with_capacity(nl);
    for _ in 0..nl {
        let target = sym(r)?;
        let subpath = sym(r)?;
        let line = r.u32()?;
        let flags = r.u8()?;
        links.push(LinkRec {
            target,
            subpath,
            line,
            flags,
        });
        let t = r.uv()?;
        resolved.push(if t == 0 {
            NO_FILE
        } else {
            FileId::try_from(t - 1).map_err(|_| bad())?
        });
    }
    let nt = r.len(2)?;
    let mut tags = Vec::with_capacity(nt);
    for _ in 0..nt {
        tags.push((sym(r)?, sym(r)?));
    }
    let np = r.len(3)?;
    let mut props = Vec::with_capacity(np);
    for _ in 0..np {
        let k = sym(r)?;
        let lk = sym(r)?;
        props.push((k, lk, decode_prop(r, 0)?));
    }
    let na = r.len(1)?;
    let mut aliases = Vec::with_capacity(na);
    for _ in 0..na {
        aliases.push(r.str()?.into());
    }
    Ok(NoteEntry {
        hash,
        word_count,
        line_count,
        headings: headings.into(),
        block_ids: block_ids.into(),
        links: links.into(),
        resolved: resolved.into(),
        tags: tags.into(),
        props: props.into(),
        aliases: aliases.into(),
        frontmatter_error,
    })
}

/// Does `candidate` answer a by-name link whose folded target is `ft`
/// (`ft_md` = `ft` with `.md`)?
pub(crate) fn name_matches(candidate: &str, ft: &str, ft_md: &str, has_dir: bool) -> bool {
    if has_dir {
        let fc = fold(candidate);
        [ft, ft_md]
            .iter()
            .any(|s| fc == *s || fc.ends_with(&format!("/{s}")))
    } else {
        let fname = fold(vault::file_name(candidate));
        let is_note = FileKind::from_path(candidate) == FileKind::Note;
        fname == ft || (is_note && fold(vault::stem(candidate)) == ft)
    }
}

/// Prefer: same folder as the source, then fewer path segments, then shorter, then alphabetical.
pub(crate) fn better_candidate(a: &str, b: &str, from_dir: &str) -> bool {
    let same_a = vault::parent(a) == from_dir;
    let same_b = vault::parent(b) == from_dir;
    if same_a != same_b {
        return same_a;
    }
    let sa = a.matches('/').count();
    let sb = b.matches('/').count();
    if sa != sb {
        return sa < sb;
    }
    if a.len() != b.len() {
        return a.len() < b.len();
    }
    a < b
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    pub(crate) fn vault_with(files: &[(&str, &str)]) -> (tempfile::TempDir, Index) {
        let d = tempfile::tempdir().unwrap();
        for (p, c) in files {
            let full = d.path().join(p);
            fs::create_dir_all(full.parent().unwrap()).unwrap();
            fs::write(full, c).unwrap();
        }
        let idx = Index::build(Vault::open(d.path()).unwrap()).unwrap();
        (d, idx)
    }

    #[test]
    fn resolution_rules() {
        let (_d, idx) = vault_with(&[
            ("Note.md", "x"),
            ("deep/a/Note.md", "x"),
            (
                "deep/Other.md",
                "[[Note]] [[a/Note]] [rel](../Note.md) [[img.png]] [[Missing]] [[#Head]]",
            ),
            ("deep/img.png", "png"),
            ("Café.md", "x"),
            ("z/Note.md", "[[note]] [[cafe]]"),
        ]);
        let o = idx.outgoing("deep/Other.md");
        let r: Vec<Option<&str>> = o.iter().map(|(_, r)| r.as_deref()).collect();
        assert_eq!(
            r,
            vec![
                Some("Note.md"),
                Some("deep/a/Note.md"),
                Some("Note.md"),
                Some("deep/img.png"),
                None,
                Some("deep/Other.md")
            ]
        );
        let z: Vec<Option<String>> = idx
            .outgoing("z/Note.md")
            .into_iter()
            .map(|(_, r)| r)
            .collect();
        assert_eq!(z[0].as_deref(), Some("z/Note.md"));
        assert_eq!(z[1].as_deref(), Some("Café.md"));
        assert_eq!(
            idx.resolve("/deep/Other", "x.md", LinkKind::Wiki)
                .as_deref(),
            Some("deep/Other.md")
        );
        assert_eq!(idx.file_count(), 6);
        assert_eq!(idx.files().count(), 6);
    }

    #[test]
    fn switcher_matches_paths_and_aliases() {
        let (_d, idx) = vault_with(&[
            ("Projets/Réunion.md", "---\naliases: [Point hebdo]\n---\n"),
            ("Recettes.md", ""),
            ("img.png", "x"),
        ]);
        let m = idx.switcher("reun", 10, false);
        assert_eq!(m[0].label, "Projets/Réunion");
        assert_eq!(m[0].positions, vec![8, 9, 10, 11]);
        let a = idx.switcher("hebdo", 10, false);
        assert!(a[0].is_alias && a[0].path == "Projets/Réunion.md");
        assert_eq!(idx.switcher("rc", 1, false).len(), 1);
        assert!(idx.switcher("rcts", 10, true).is_empty());
        assert_eq!(idx.switcher("png", 10, true)[0].path, "img.png");
    }

    #[test]
    fn unused_attachments_only_when_nothing_names_them() {
        let (_d, idx) = vault_with(&[
            ("A.md", "![[used.png]] and ![doc](files/My%20Doc.pdf)"),
            ("B.md", "<img src=\"html.jpg\">"),
            (
                "C.canvas",
                r#"{"nodes":[{"id":"1","type":"file","file":"img/board.png","x":0,"y":0,"width":1,"height":1}],"edges":[]}"#,
            ),
            ("used.png", "x"),
            ("files/My Doc.pdf", "x"),
            ("html.jpg", "x"),
            ("img/board.png", "x"),
            ("old/orphan.png", "x"),
            ("song.mp3", "x"),
        ]);
        let unused: Vec<String> = idx
            .unused_attachments()
            .into_iter()
            .map(|f| f.path)
            .collect();
        assert_eq!(unused, vec!["old/orphan.png", "song.mp3"]);
    }

    #[test]
    fn backlinks_and_incremental() {
        let (d, mut idx) = vault_with(&[
            ("A.md", "Link to [[B]] and [[C]]"),
            ("B.md", "Back to [[A]]\nmention of C here"),
        ]);
        assert_eq!(idx.backlinks("B.md").len(), 1);
        assert_eq!(idx.backlinks("B.md")[0].context, "Link to [[B]] and [[C]]");
        assert_eq!(
            idx.unresolved(),
            vec![("C".to_string(), vec!["A.md".to_string()])]
        );
        fs::write(d.path().join("C.md"), "I am C").unwrap();
        idx.upsert_file("C.md").unwrap();
        assert_eq!(idx.backlink_count("C.md"), 1);
        assert!(idx.unresolved().is_empty());
        let m = idx.unlinked_mentions("C.md");
        assert_eq!(m.len(), 1);
        assert_eq!(m[0].source, "B.md");
        assert_eq!(
            &fs::read_to_string(d.path().join("B.md")).unwrap()[m[0].start..m[0].end],
            "C"
        );
        fs::remove_file(d.path().join("C.md")).unwrap();
        idx.remove_file("C.md");
        assert_eq!(idx.unresolved().len(), 1);
        assert_eq!(idx.note_count(), 2);
        fs::write(d.path().join("A.md"), "no links").unwrap();
        idx.upsert_file("A.md").unwrap();
        assert_eq!(idx.backlink_count("B.md"), 0);
        assert_eq!(
            idx.graph_edges(),
            vec![("B.md".to_string(), "A.md".to_string())]
        );
        // a note turned into a non-note path is handled by remove + upsert
        assert!(idx.note("A.md").is_some());
        assert_eq!(idx.text.docs_with_word("links").count(), 1);
    }

    #[test]
    fn tags_props_aliases() {
        let (_d, idx) = vault_with(&[
            (
                "a.md",
                "---\ntags: [proj/x]\naliases: [Alpha]\nstatus: done\nn: 3\n---\n#proj/y #other",
            ),
            ("b.md", "---\nstatus: todo\n---\n#proj"),
            ("c.md", "mentions alpha here"),
        ]);
        let tags: Vec<(String, usize)> = idx
            .tag_counts()
            .into_iter()
            .map(|t| (t.tag, t.count))
            .collect();
        assert_eq!(
            tags,
            vec![
                ("other".into(), 1),
                ("proj".into(), 2),
                ("proj/x".into(), 1),
                ("proj/y".into(), 1)
            ]
        );
        let props = idx.property_names();
        assert_eq!(
            props
                .iter()
                .map(|p| (p.0.as_str(), p.1))
                .collect::<Vec<_>>(),
            vec![("aliases", 1), ("n", 1), ("status", 2), ("tags", 1)]
        );
        let a = idx.note("a.md").unwrap();
        assert_eq!(
            a.aliases.iter().map(|x| &**x).collect::<Vec<_>>(),
            vec!["Alpha"]
        );
        assert_eq!(
            idx.tags_of(a).collect::<Vec<_>>(),
            vec!["proj/x", "proj/y", "other"]
        );
        assert_eq!(idx.unlinked_mentions("a.md").len(), 1);
        assert_eq!(
            idx.prop(idx.note("a.md").unwrap(), "STATUS"),
            Some(&PropValue::Text("done".into()))
        );
        assert_eq!(idx.note_paths(), vec!["a.md", "b.md", "c.md"]);
    }

    #[test]
    fn folder_removal_and_canvas() {
        let (d, mut idx) = vault_with(&[
            ("f/a.md", "a"),
            ("f/b.md", "b"),
            (
                "x.canvas",
                r#"{"nodes":[{"type":"text","text":"Zebra crossing"}]}"#,
            ),
        ]);
        assert_eq!(idx.text.docs_with_word("zebra").count(), 1);
        fs::remove_dir_all(d.path().join("f")).unwrap();
        idx.remove_prefix("f");
        assert_eq!(idx.note_count(), 0);
        assert_eq!(idx.file_count(), 1);
        assert_eq!(idx.note_paths().len(), 0);
        // updating a canvas
        fs::write(
            d.path().join("x.canvas"),
            r#"{"nodes":[{"type":"text","text":"Horse"}]}"#,
        )
        .unwrap();
        idx.upsert_file("x.canvas").unwrap();
        assert_eq!(idx.text.docs_with_word("zebra").count(), 0);
        assert_eq!(idx.text.docs_with_word("horse").count(), 1);
    }

    #[test]
    fn join_paths() {
        assert_eq!(normalize_join("a/b", "../c.md").as_deref(), Some("a/c.md"));
        assert_eq!(normalize_join("", "../c.md"), None);
        assert_eq!(normalize_join("a", "./x/./y").as_deref(), Some("a/x/y"));
    }
}
