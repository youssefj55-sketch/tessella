//! Vault index: notes, link resolution, backlinks, tags, properties, tasks and
//! the full-text index. Built in parallel, updated incrementally.
//!
//! Internally every file has a stable integer id (`FileId`) so the link graph
//! stores 4-byte ids instead of path strings.

use std::collections::{BTreeMap, HashMap, HashSet};

use rayon::prelude::*;
use serde::{Deserialize, Serialize};

use crate::bitset::Bitset;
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

/// Keys under which a file can be found by a link target's last segment.
fn name_keys(path: &str) -> Vec<String> {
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
fn target_key(target: &str) -> String {
    let t = target.trim().trim_end_matches('/');
    fold(t.rsplit('/').next().unwrap_or(t))
}

/// Normalise `a/./b/../c` (no leading slash). None if it escapes the root.
fn normalize_join(base_dir: &str, rel: &str) -> Option<String> {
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
        self.recs.push(Some(FileRec {
            entry: f,
            doc_id,
            note,
        }));
        fid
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
            if has_dir {
                let fc = fold(cp);
                if ![&ft, &ft_md]
                    .iter()
                    .any(|s| fc == **s || fc.ends_with(&format!("/{s}")))
                {
                    continue;
                }
            } else {
                let fname = fold(vault::file_name(cp));
                let is_note = FileKind::from_path(cp) == FileKind::Note;
                if !(fname == ft || (is_note && fold(vault::stem(cp)) == ft)) {
                    continue;
                }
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

/// Prefer: same folder as the source, then fewer path segments, then shorter, then alphabetical.
fn better_candidate(a: &str, b: &str, from_dir: &str) -> bool {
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
