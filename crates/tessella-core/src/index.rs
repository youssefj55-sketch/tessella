//! Vault index: notes, link resolution, backlinks, tags, properties, tasks and
//! the full-text index. Built in parallel, updated incrementally.

use std::collections::{BTreeMap, HashMap, HashSet};

use rayon::prelude::*;
use serde::{Deserialize, Serialize};

use crate::normalize::{fold, words};
use crate::parse::{self, Document, LinkKind};
use crate::props::{self, PropValue};
use crate::textindex::TextIndex;
use crate::vault::{self, FileEntry, FileKind, Vault};
use crate::Error;

#[derive(Debug, Clone)]
pub struct NoteEntry {
    pub path: String,
    pub doc: Document,
    pub size: u64,
    pub mtime: u64,
    pub hash: [u8; 32],
    pub aliases: Vec<String>,
    /// Resolved target path of each link of `doc.links` (None = unresolved).
    pub resolved: Vec<Option<String>>,
}

impl NoteEntry {
    pub fn prop(&self, name: &str) -> Option<&PropValue> {
        let fm = self.doc.frontmatter.as_ref()?;
        fm.props.iter().find(|(k, _)| k.eq_ignore_ascii_case(name)).map(|(_, v)| v)
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub struct LinkRef {
    pub source: String,
    /// Index into the source's `doc.links`.
    pub link: usize,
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
    pub notes: HashMap<String, NoteEntry>,
    pub files: BTreeMap<String, FileEntry>,
    pub text: TextIndex,
    /// path -> doc id in `text`
    doc_ids: HashMap<String, u32>,
    /// folded name key -> paths (see `name_keys`)
    names: HashMap<String, Vec<String>>,
    backlinks: HashMap<String, HashSet<LinkRef>>,
    /// folded link key -> sources whose links use that key (for re-resolution)
    link_watch: HashMap<String, HashSet<String>>,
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
    let mut parts: Vec<&str> = if base_dir.is_empty() { Vec::new() } else { base_dir.split('/').collect() };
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

pub struct Parsed {
    pub entry: NoteEntry,
    pub words: Vec<String>,
}

/// Parse one note's text (pure function, used in parallel).
pub fn analyze(path: &str, text: &str, size: u64, mtime: u64) -> Parsed {
    let doc = parse::parse(text);
    let aliases = doc
        .frontmatter
        .as_ref()
        .and_then(|fm| fm.props.iter().find(|(k, _)| k.eq_ignore_ascii_case("aliases") || k.eq_ignore_ascii_case("alias")))
        .map(|(_, v)| props::as_alias_list(v))
        .unwrap_or_default();
    let folded = fold(text);
    let mut ws: Vec<String> = words(&folded).map(|w| w.to_string()).collect();
    ws.sort_unstable();
    ws.dedup();
    Parsed {
        entry: NoteEntry { path: path.to_string(), doc, size, mtime, hash: *blake3::hash(text.as_bytes()).as_bytes(), aliases, resolved: Vec::new() },
        words: ws,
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
        let parsed: Vec<(FileEntry, Option<Parsed>, Vec<String>)> = files
            .into_par_iter()
            .map(|f| match f.kind {
                FileKind::Note => {
                    let text = vault.read_text(&f.path).unwrap_or_default();
                    let p = analyze(&f.path, &text, f.size, f.mtime);
                    (f, Some(p), Vec::new())
                }
                FileKind::Canvas => {
                    let text = vault.read_text(&f.path).unwrap_or_default();
                    let w = canvas_words(&text);
                    (f, None, w)
                }
                _ => (f, None, Vec::new()),
            })
            .collect();
        let mut idx = Index {
            vault,
            notes: HashMap::with_capacity(parsed.len()),
            files: BTreeMap::new(),
            text: TextIndex::new(),
            doc_ids: HashMap::with_capacity(parsed.len()),
            names: HashMap::new(),
            backlinks: HashMap::new(),
            link_watch: HashMap::new(),
        };
        for (f, p, extra_words) in parsed {
            let path = f.path.clone();
            for k in name_keys(&path) {
                idx.names.entry(k).or_default().push(path.clone());
            }
            let id = match &p {
                Some(p) => idx.text.add(&path, p.words.iter().map(|s| s.as_str())),
                None => idx.text.add(&path, extra_words.iter().map(|s| s.as_str())),
            };
            idx.doc_ids.insert(path.clone(), id);
            if let Some(p) = p {
                idx.notes.insert(path.clone(), p.entry);
            }
            idx.files.insert(path, f);
        }
        let paths: Vec<String> = idx.notes.keys().cloned().collect();
        for p in &paths {
            idx.resolve_and_register(p);
        }
        Ok(idx)
    }

    pub fn doc_id(&self, path: &str) -> Option<u32> {
        self.doc_ids.get(path).copied()
    }

    /// Resolve a link target written in `from` to a vault path.
    pub fn resolve(&self, target: &str, from: &str, kind: LinkKind) -> Option<String> {
        let t = target.trim();
        if t.is_empty() {
            return Some(from.to_string());
        }
        let t = t.trim_start_matches("./");
        let from_dir = vault::parent(from);
        let exists = |p: &str| self.files.contains_key(p);
        let try_md = |p: String| -> Option<String> {
            if exists(&p) {
                return Some(p);
            }
            let with = format!("{p}.md");
            if exists(&with) {
                return Some(with);
            }
            None
        };
        // Absolute vault path ("/a/b" or "a/b").
        if let Some(abs) = t.strip_prefix('/') {
            if let Some(p) = normalize_join("", abs).and_then(try_md) {
                return Some(p);
            }
        }
        if kind == LinkKind::Markdown || t.starts_with("../") {
            if let Some(p) = normalize_join(from_dir, t).and_then(try_md) {
                return Some(p);
            }
        }
        if let Some(p) = normalize_join("", t).and_then(try_md) {
            return Some(p);
        }
        // Shortest-path resolution by name.
        let key = target_key(t);
        let cands = self.names.get(&key)?;
        let ft = fold(t.trim_start_matches('/'));
        let ft_md = if ft.ends_with(".md") { ft.clone() } else { format!("{ft}.md") };
        let has_dir = ft.contains('/');
        let mut best: Option<&String> = None;
        for c in cands {
            if has_dir {
                let fc = fold(c);
                let ok = [&ft, &ft_md].iter().any(|s| fc == **s || fc.ends_with(&format!("/{s}")));
                if !ok {
                    continue;
                }
            } else {
                // a name key matched; make sure the extension agrees if one was given
                let fname = fold(vault::file_name(c));
                let fstem = fold(vault::stem(c));
                let is_note = FileKind::from_path(c) == FileKind::Note;
                if !(fname == ft || (is_note && fstem == ft)) {
                    continue;
                }
            }
            best = Some(match best {
                None => c,
                Some(b) => {
                    if better_candidate(c, b, from_dir) {
                        c
                    } else {
                        b
                    }
                }
            });
        }
        best.cloned()
    }

    fn resolve_and_register(&mut self, source: &str) {
        let Some(entry) = self.notes.get(source) else { return };
        let links: Vec<(String, LinkKind)> = entry.doc.links.iter().map(|l| (l.target.clone(), l.kind)).collect();
        let resolved: Vec<Option<String>> = links.iter().map(|(t, k)| self.resolve(t, source, *k)).collect();
        for (i, r) in resolved.iter().enumerate() {
            let key = target_key(&links[i].0);
            if !key.is_empty() {
                self.link_watch.entry(key).or_default().insert(source.to_string());
            }
            if let Some(t) = r {
                self.backlinks.entry(t.clone()).or_default().insert(LinkRef { source: source.to_string(), link: i });
            }
        }
        if let Some(e) = self.notes.get_mut(source) {
            e.resolved = resolved;
        }
    }

    fn unregister(&mut self, source: &str) {
        let Some(entry) = self.notes.get(source) else { return };
        let targets: Vec<(String, Option<String>)> =
            entry.doc.links.iter().zip(entry.resolved.iter()).map(|(l, r)| (target_key(&l.target), r.clone())).collect();
        for (i, (key, r)) in targets.into_iter().enumerate() {
            if let Some(set) = self.link_watch.get_mut(&key) {
                set.remove(source);
                if set.is_empty() {
                    self.link_watch.remove(&key);
                }
            }
            if let Some(t) = r {
                if let Some(set) = self.backlinks.get_mut(&t) {
                    set.remove(&LinkRef { source: source.to_string(), link: i });
                    if set.is_empty() {
                        self.backlinks.remove(&t);
                    }
                }
            }
        }
    }

    /// Re-resolve the links of notes that point at any key of `path`.
    fn reresolve_watchers(&mut self, path: &str) {
        let mut sources: HashSet<String> = HashSet::new();
        for k in name_keys(path) {
            if let Some(s) = self.link_watch.get(&k) {
                sources.extend(s.iter().cloned());
            }
        }
        // Links written as full paths ("folder/x") share the last-segment key, already covered.
        for s in sources {
            self.unregister(&s);
            self.resolve_and_register(&s);
        }
    }

    /// Insert or refresh a file after it changed on disk (or was written by us).
    pub fn upsert_file(&mut self, path: &str) -> Result<(), Error> {
        let md = self.vault.metadata(path)?;
        let entry = FileEntry { path: path.to_string(), kind: FileKind::from_path(path), size: md.len(), mtime: vault::mtime_ms(&md) };
        let is_new = !self.files.contains_key(path);
        if let Some(old) = self.doc_ids.remove(path) {
            self.text.remove(old);
        }
        match entry.kind {
            FileKind::Note => {
                let text = self.vault.read_text(path)?;
                self.unregister(path);
                let p = analyze(path, &text, entry.size, entry.mtime);
                let id = self.text.add(path, p.words.iter().map(|s| s.as_str()));
                self.doc_ids.insert(path.to_string(), id);
                self.notes.insert(path.to_string(), p.entry);
            }
            FileKind::Canvas => {
                let w = canvas_words(&self.vault.read_text(path)?);
                let id = self.text.add(path, w.iter().map(|s| s.as_str()));
                self.doc_ids.insert(path.to_string(), id);
            }
            _ => {
                let id = self.text.add(path, std::iter::empty());
                self.doc_ids.insert(path.to_string(), id);
            }
        }
        self.files.insert(path.to_string(), entry);
        if is_new {
            for k in name_keys(path) {
                self.names.entry(k).or_default().push(path.to_string());
            }
            self.reresolve_watchers(path);
        }
        if self.notes.contains_key(path) {
            self.resolve_and_register(path);
        }
        Ok(())
    }

    /// Forget a file that disappeared from disk.
    pub fn remove_file(&mut self, path: &str) {
        if !self.files.contains_key(path) {
            return;
        }
        self.unregister(path);
        self.notes.remove(path);
        self.files.remove(path);
        if let Some(id) = self.doc_ids.remove(path) {
            self.text.remove(id);
        }
        for k in name_keys(path) {
            if let Some(v) = self.names.get_mut(&k) {
                v.retain(|p| p != path);
                if v.is_empty() {
                    self.names.remove(&k);
                }
            }
        }
        self.reresolve_watchers(path);
    }

    /// Remove every indexed file under a folder (after the folder was deleted).
    pub fn remove_prefix(&mut self, folder: &str) {
        let pre = format!("{}/", folder.trim_end_matches('/'));
        let victims: Vec<String> = self.files.range(pre.clone()..).take_while(|(k, _)| k.starts_with(&pre)).map(|(k, _)| k.clone()).collect();
        for v in victims {
            self.remove_file(&v);
        }
    }

    /// Incoming links to `path`, sorted by source then line.
    pub fn backlinks(&self, path: &str) -> Vec<BacklinkHit> {
        let mut out: Vec<BacklinkHit> = Vec::new();
        if let Some(set) = self.backlinks.get(path) {
            for r in set {
                if r.source == path {
                    continue;
                }
                let Some(n) = self.notes.get(&r.source) else { continue };
                let Some(l) = n.doc.links.get(r.link) else { continue };
                out.push(BacklinkHit { source: r.source.clone(), line: l.line, context: String::new(), subpath: l.subpath.clone(), embed: l.embed });
            }
        }
        out.sort_by(|a, b| a.source.cmp(&b.source).then(a.line.cmp(&b.line)));
        // contexts: read each source once
        let mut cache: HashMap<String, String> = HashMap::new();
        for h in out.iter_mut() {
            let text = cache.entry(h.source.clone()).or_insert_with(|| self.vault.read_text(&h.source).unwrap_or_default());
            h.context = text.lines().nth(h.line).unwrap_or("").trim().to_string();
        }
        out
    }

    pub fn backlink_count(&self, path: &str) -> usize {
        self.backlinks.get(path).map(|s| s.iter().filter(|r| r.source != path).count()).unwrap_or(0)
    }

    /// Outgoing links of a note: (link index, resolved target).
    pub fn outgoing(&self, path: &str) -> Vec<(parse::Link, Option<String>)> {
        self.notes.get(path).map(|n| n.doc.links.iter().cloned().zip(n.resolved.iter().cloned()).collect()).unwrap_or_default()
    }

    /// Unresolved link targets across the vault: (target as written, sources).
    pub fn unresolved(&self) -> Vec<(String, Vec<String>)> {
        let mut m: BTreeMap<String, (String, HashSet<String>)> = BTreeMap::new();
        for n in self.notes.values() {
            for (l, r) in n.doc.links.iter().zip(n.resolved.iter()) {
                if r.is_none() {
                    let e = m.entry(fold(&l.target)).or_insert_with(|| (l.target.clone(), HashSet::new()));
                    e.1.insert(n.path.clone());
                }
            }
        }
        m.into_values()
            .map(|(t, s)| {
                let mut v: Vec<String> = s.into_iter().collect();
                v.sort();
                (t, v)
            })
            .collect()
    }

    /// Plain-text mentions of a note's name or aliases in other notes that do not link to it.
    pub fn unlinked_mentions(&self, path: &str) -> Vec<MentionHit> {
        let Some(target) = self.notes.get(path) else { return Vec::new() };
        let mut names: Vec<String> = vec![vault::stem(path).to_string()];
        names.extend(target.aliases.iter().cloned());
        let names: Vec<String> = names.into_iter().map(|n| fold(&n)).filter(|n| !n.trim().is_empty()).collect();
        let linking: HashSet<&str> = self.backlinks.get(path).map(|s| s.iter().map(|r| r.source.as_str()).collect()).unwrap_or_default();
        let mut out = Vec::new();
        for name in &names {
            let parts: Vec<&str> = words(name).collect();
            if parts.is_empty() {
                continue;
            }
            let mut cand = self.text.alive_set();
            for p in &parts {
                cand.and_with(&self.text.docs_with_word(p));
            }
            for id in cand.iter() {
                let Some(src) = self.text.path(id as u32) else { continue };
                if src == path || linking.contains(src) || !self.notes.contains_key(src) {
                    continue;
                }
                let Ok(text) = self.vault.read_text(src) else { continue };
                let note = &self.notes[src];
                let (folded, map) = crate::normalize::fold_with_map(&text);
                let lines = parse::LineIndex::new(&text);
                let mut from = 0;
                while let Some(i) = folded[from..].find(name.as_str()) {
                    let fs = from + i;
                    let fe = fs + name.len();
                    from = fe;
                    let before_ok = folded[..fs].chars().next_back().map(|c| !crate::normalize::is_word_char(c)).unwrap_or(true);
                    let after_ok = folded[fe..].chars().next().map(|c| !crate::normalize::is_word_char(c)).unwrap_or(true);
                    if !before_ok || !after_ok {
                        continue;
                    }
                    let (s, e) = crate::normalize::map_range(&map, fs, fe);
                    // skip mentions inside links, frontmatter or code-like spans
                    if note.doc.links.iter().any(|l| l.range.start <= s && s < l.range.end) {
                        continue;
                    }
                    if note.doc.frontmatter.as_ref().map(|f| f.range.contains(&s)).unwrap_or(false) {
                        continue;
                    }
                    let line = lines.line_of(s);
                    if out.iter().any(|m: &MentionHit| m.source == src && m.start <= s && s < m.end) {
                        continue;
                    }
                    out.push(MentionHit { source: src.to_string(), line, context: text.lines().nth(line).unwrap_or("").trim().to_string(), start: s, end: e });
                }
            }
        }
        out.sort_by(|a, b| a.source.cmp(&b.source).then(a.start.cmp(&b.start)));
        out
    }

    /// All tags with note counts (nested tags also count for their parents).
    pub fn tag_counts(&self) -> Vec<TagCount> {
        let mut m: HashMap<String, (String, HashSet<&str>)> = HashMap::new();
        for n in self.notes.values() {
            for t in &n.doc.tags {
                let mut acc = String::new();
                for (i, seg) in t.name.split('/').enumerate() {
                    if i > 0 {
                        acc.push('/');
                    }
                    acc.push_str(seg);
                    let e = m.entry(fold(&acc)).or_insert_with(|| (acc.clone(), HashSet::new()));
                    e.1.insert(n.path.as_str());
                }
            }
        }
        let mut v: Vec<TagCount> = m.into_values().map(|(tag, s)| TagCount { tag, count: s.len() }).collect();
        v.sort_by(|a, b| fold(&a.tag).cmp(&fold(&b.tag)));
        v
    }

    /// All property names with the number of notes using them and the most common type.
    pub fn property_names(&self) -> Vec<(String, usize, props::PropKind)> {
        let mut m: HashMap<String, (String, usize, HashMap<props::PropKind, usize>)> = HashMap::new();
        for n in self.notes.values() {
            if let Some(fm) = &n.doc.frontmatter {
                for (k, v) in &fm.props {
                    let e = m.entry(k.to_lowercase()).or_insert_with(|| (k.clone(), 0, HashMap::new()));
                    e.1 += 1;
                    if !matches!(v, PropValue::Null) {
                        *e.2.entry(v.kind()).or_default() += 1;
                    }
                }
            }
        }
        let mut v: Vec<_> = m
            .into_values()
            .map(|(k, c, kinds)| (k, c, kinds.into_iter().max_by_key(|(_, n)| *n).map(|(k, _)| k).unwrap_or(props::PropKind::Text)))
            .collect();
        v.sort_by(|a, b| a.0.to_lowercase().cmp(&b.0.to_lowercase()));
        v
    }

    /// Notes sorted by path.
    pub fn note_paths(&self) -> Vec<&str> {
        let mut v: Vec<&str> = self.notes.keys().map(|s| s.as_str()).collect();
        v.sort_unstable();
        v
    }

    /// Edges of the link graph between existing files (deduplicated).
    pub fn graph_edges(&self) -> Vec<(String, String)> {
        let mut set: HashSet<(String, String)> = HashSet::new();
        for n in self.notes.values() {
            for t in n.resolved.iter().flatten() {
                if t != &n.path {
                    set.insert((n.path.clone(), t.clone()));
                }
            }
        }
        let mut v: Vec<_> = set.into_iter().collect();
        v.sort();
        v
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

    fn vault_with(files: &[(&str, &str)]) -> (tempfile::TempDir, Index) {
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
            ("deep/Other.md", "[[Note]] [[a/Note]] [rel](../Note.md) [[img.png]] [[Missing]] [[#Head]]"),
            ("deep/img.png", "png"),
            ("Café.md", "x"),
            ("z/Note.md", "[[note]] [[cafe]]"),
        ]);
        let o = idx.outgoing("deep/Other.md");
        let r: Vec<Option<&str>> = o.iter().map(|(_, r)| r.as_deref()).collect();
        assert_eq!(r, vec![Some("Note.md"), Some("deep/a/Note.md"), Some("Note.md"), Some("deep/img.png"), None, Some("deep/Other.md")]);
        // same-folder preference
        let z: Vec<Option<String>> = idx.outgoing("z/Note.md").into_iter().map(|(_, r)| r).collect();
        assert_eq!(z[0].as_deref(), Some("z/Note.md"));
        assert_eq!(z[1].as_deref(), Some("Café.md")); // accent-insensitive
    }

    #[test]
    fn backlinks_and_incremental() {
        let (d, mut idx) = vault_with(&[("A.md", "Link to [[B]] and [[C]]"), ("B.md", "Back to [[A]]\nmention of C here")]);
        assert_eq!(idx.backlinks("B.md").len(), 1);
        assert_eq!(idx.backlinks("B.md")[0].context, "Link to [[B]] and [[C]]");
        assert_eq!(idx.unresolved(), vec![("C".to_string(), vec!["A.md".to_string()])]);
        // create C: A's link becomes resolved
        fs::write(d.path().join("C.md"), "I am C").unwrap();
        idx.upsert_file("C.md").unwrap();
        assert_eq!(idx.backlink_count("C.md"), 1);
        assert!(idx.unresolved().is_empty());
        // unlinked mention of C in B
        let m = idx.unlinked_mentions("C.md");
        assert_eq!(m.len(), 1);
        assert_eq!(m[0].source, "B.md");
        assert_eq!(&fs::read_to_string(d.path().join("B.md")).unwrap()[m[0].start..m[0].end], "C");
        // delete C
        fs::remove_file(d.path().join("C.md")).unwrap();
        idx.remove_file("C.md");
        assert_eq!(idx.unresolved().len(), 1);
        // edit A to drop the link to B
        fs::write(d.path().join("A.md"), "no links").unwrap();
        idx.upsert_file("A.md").unwrap();
        assert_eq!(idx.backlink_count("B.md"), 0);
        assert_eq!(idx.graph_edges(), vec![("B.md".to_string(), "A.md".to_string())]);
    }

    #[test]
    fn tags_props_aliases() {
        let (_d, idx) = vault_with(&[
            ("a.md", "---\ntags: [proj/x]\naliases: [Alpha]\nstatus: done\nn: 3\n---\n#proj/y #other"),
            ("b.md", "---\nstatus: todo\n---\n#proj"),
            ("c.md", "mentions alpha here"),
        ]);
        let tags: Vec<(String, usize)> = idx.tag_counts().into_iter().map(|t| (t.tag, t.count)).collect();
        assert_eq!(tags, vec![("other".into(), 1), ("proj".into(), 2), ("proj/x".into(), 1), ("proj/y".into(), 1)]);
        let props = idx.property_names();
        assert_eq!(props.iter().map(|p| (p.0.as_str(), p.1)).collect::<Vec<_>>(), vec![("aliases", 1), ("n", 1), ("status", 2), ("tags", 1)]);
        assert_eq!(idx.notes["a.md"].aliases, vec!["Alpha"]);
        assert_eq!(idx.unlinked_mentions("a.md").len(), 1);
        assert_eq!(idx.notes["a.md"].prop("STATUS"), Some(&PropValue::Text("done".into())));
    }

    #[test]
    fn folder_removal_and_canvas() {
        let (d, mut idx) = vault_with(&[("f/a.md", "a"), ("f/b.md", "b"), ("x.canvas", r#"{"nodes":[{"type":"text","text":"Zebra crossing"}]}"#)]);
        assert_eq!(idx.text.docs_with_word("zebra").count(), 1);
        fs::remove_dir_all(d.path().join("f")).unwrap();
        idx.remove_prefix("f");
        assert_eq!(idx.notes.len(), 0);
        assert_eq!(idx.files.len(), 1);
        assert_eq!(idx.note_paths().len(), 0);
    }

    #[test]
    fn join_paths() {
        assert_eq!(normalize_join("a/b", "../c.md").as_deref(), Some("a/c.md"));
        assert_eq!(normalize_join("", "../c.md"), None);
        assert_eq!(normalize_join("a", "./x/./y").as_deref(), Some("a/x/y"));
    }
}
