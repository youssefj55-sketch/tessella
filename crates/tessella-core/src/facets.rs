//! Inverted indexes over structured note data (tags, properties, tasks), so
//! `tag:`, `[prop]` and `task:` queries do not scan every note.

use rustc_hash::{FxHashMap as HashMap, FxHashSet as HashSet};

use crate::index::FileId;
use crate::intern::{Interner, Sym};
use crate::normalize::fold;
use crate::props::{PropKind, PropValue};

/// One distinct property value and the notes that hold it.
#[derive(Debug)]
pub struct ValueGroup {
    pub value: PropValue,
    pub files: Vec<FileId>,
}

#[derive(Debug, Default)]
struct PropColumn {
    /// Property name as first written (original case).
    name: Option<Sym>,
    /// Whole values (one entry per note).
    whole: HashMap<String, ValueGroup>,
    /// Items of list values.
    items: HashMap<String, ValueGroup>,
    notes: usize,
}

fn value_key(v: &PropValue) -> String {
    match v {
        PropValue::Null => "n".into(),
        PropValue::Bool(b) => format!("b{b}"),
        PropValue::Number(n) => format!("#{n}"),
        PropValue::Text(s) => format!("t{s}"),
        other => format!("j{}", other.to_json()),
    }
}

fn add_to(map: &mut HashMap<String, ValueGroup>, v: &PropValue, fid: FileId) {
    map.entry(value_key(v))
        .or_insert_with(|| ValueGroup {
            value: v.clone(),
            files: Vec::new(),
        })
        .files
        .push(fid);
}

fn remove_from(map: &mut HashMap<String, ValueGroup>, v: &PropValue, fid: FileId) {
    let k = value_key(v);
    if let Some(g) = map.get_mut(&k) {
        if let Some(i) = g.files.iter().position(|f| *f == fid) {
            g.files.swap_remove(i);
        }
        if g.files.is_empty() {
            map.remove(&k);
        }
    }
}

/// A task as stored for querying.
#[derive(Debug, Clone, Copy)]
pub struct TaskItem {
    pub file: FileId,
    pub line: u32,
    pub status: char,
    orig: (u32, u32),
    folded: (u32, u32),
}

impl TaskItem {
    pub fn is_done(&self) -> bool {
        self.status != ' '
    }
}

const DEAD: FileId = FileId::MAX;

/// Task texts in two contiguous buffers (original and folded).
#[derive(Debug, Default)]
pub struct TaskStore {
    items: Vec<TaskItem>,
    orig: String,
    folded: String,
    by_file: HashMap<FileId, (u32, u32)>,
    dead: usize,
}

impl TaskStore {
    pub fn add(&mut self, fid: FileId, tasks: &[(u32, char, &str, &str)]) {
        if tasks.is_empty() {
            return;
        }
        let start = self.items.len() as u32;
        for (line, status, text, folded) in tasks {
            let o = (
                self.orig.len() as u32,
                (self.orig.len() + text.len()) as u32,
            );
            self.orig.push_str(text);
            let f = (
                self.folded.len() as u32,
                (self.folded.len() + folded.len()) as u32,
            );
            self.folded.push_str(folded);
            self.items.push(TaskItem {
                file: fid,
                line: *line,
                status: *status,
                orig: o,
                folded: f,
            });
        }
        self.by_file.insert(fid, (start, self.items.len() as u32));
    }

    pub fn remove(&mut self, fid: FileId) {
        if let Some((s, e)) = self.by_file.remove(&fid) {
            for it in &mut self.items[s as usize..e as usize] {
                it.file = DEAD;
            }
            self.dead += (e - s) as usize;
            if self.dead > 4096 && self.dead * 2 > self.items.len() {
                self.compact();
            }
        }
    }

    fn compact(&mut self) {
        let old_items = std::mem::take(&mut self.items);
        let old_orig = std::mem::take(&mut self.orig);
        let old_folded = std::mem::take(&mut self.folded);
        self.by_file.clear();
        self.dead = 0;
        for it in old_items.into_iter().filter(|i| i.file != DEAD) {
            let o = &old_orig[it.orig.0 as usize..it.orig.1 as usize];
            let f = &old_folded[it.folded.0 as usize..it.folded.1 as usize];
            let idx = self.items.len() as u32;
            let no = (self.orig.len() as u32, (self.orig.len() + o.len()) as u32);
            self.orig.push_str(o);
            let nf = (
                self.folded.len() as u32,
                (self.folded.len() + f.len()) as u32,
            );
            self.folded.push_str(f);
            self.items.push(TaskItem {
                orig: no,
                folded: nf,
                ..it
            });
            self.by_file
                .entry(it.file)
                .and_modify(|r| r.1 = idx + 1)
                .or_insert((idx, idx + 1));
        }
        self.items.shrink_to_fit();
        self.orig.shrink_to_fit();
        self.folded.shrink_to_fit();
    }

    pub fn encode(&self, w: &mut crate::codec::Writer) {
        w.usize(self.items.len());
        for it in &self.items {
            w.u32(it.file);
            w.u32(it.line);
            w.u32(it.status as u32);
            w.u32(it.orig.0);
            w.u32(it.orig.1);
            w.u32(it.folded.0);
            w.u32(it.folded.1);
        }
        w.str(&self.orig);
        w.str(&self.folded);
    }

    pub fn decode(r: &mut crate::codec::Reader) -> Result<TaskStore, crate::Error> {
        let bad = || crate::Error::Other("index cache is corrupt".into());
        let n = r.len(7)?;
        let mut items = Vec::with_capacity(n);
        for _ in 0..n {
            let file = r.u32()?;
            let line = r.u32()?;
            let status = char::from_u32(r.u32()?).ok_or_else(bad)?;
            let orig = (r.u32()?, r.u32()?);
            let folded = (r.u32()?, r.u32()?);
            items.push(TaskItem {
                file,
                line,
                status,
                orig,
                folded,
            });
        }
        let orig = r.str()?.to_string();
        let folded = r.str()?.to_string();
        let mut t = TaskStore {
            items,
            orig,
            folded,
            by_file: HashMap::default(),
            dead: 0,
        };
        for (i, it) in t.items.iter().enumerate() {
            let ok =
                |(a, b): (u32, u32), s: &str| a <= b && s.get(a as usize..b as usize).is_some();
            if !ok(it.orig, &t.orig) || !ok(it.folded, &t.folded) {
                return Err(bad());
            }
            if it.file == DEAD {
                t.dead += 1;
                continue;
            }
            let i = i as u32;
            match t.by_file.get_mut(&it.file) {
                Some(r) if r.1 == i => r.1 = i + 1,
                Some(_) => return Err(bad()),
                None => {
                    t.by_file.insert(it.file, (i, i + 1));
                }
            }
        }
        Ok(t)
    }

    /// Release spare capacity (after a bulk build).
    pub fn shrink(&mut self) {
        self.compact();
    }

    /// Live tasks.
    pub fn iter(&self) -> impl Iterator<Item = &TaskItem> {
        self.items.iter().filter(|i| i.file != DEAD)
    }

    /// Tasks of one file.
    pub fn of_file(&self, fid: FileId) -> &[TaskItem] {
        match self.by_file.get(&fid) {
            Some((s, e)) => &self.items[*s as usize..*e as usize],
            None => &[],
        }
    }

    pub fn text(&self, it: &TaskItem) -> &str {
        &self.orig[it.orig.0 as usize..it.orig.1 as usize]
    }

    pub fn folded(&self, it: &TaskItem) -> &str {
        &self.folded[it.folded.0 as usize..it.folded.1 as usize]
    }

    pub fn len(&self) -> usize {
        self.items.len() - self.dead
    }

    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }

    pub fn heap_bytes(&self) -> usize {
        self.items.capacity() * std::mem::size_of::<TaskItem>()
            + self.orig.capacity()
            + self.folded.capacity()
    }
}

#[derive(Debug, Default)]
pub struct Facets {
    /// folded tag -> files having it (each file once)
    tags: HashMap<Sym, Vec<FileId>>,
    /// folded tag -> original spelling first seen
    tag_display: HashMap<Sym, Sym>,
    /// lowercase property key -> column
    props: HashMap<Sym, PropColumn>,
    pub tasks: TaskStore,
}

/// What a note contributes to the facets.
pub struct NoteFacts<'a> {
    /// (original tag, folded tag) pairs, deduplicated by folded tag.
    pub tags: &'a [(Sym, Sym)],
    /// (original key, lowercase key, value)
    pub props: &'a [(Sym, Sym, PropValue)],
}

impl Facets {
    pub fn add(&mut self, fid: FileId, facts: &NoteFacts) {
        for (orig, folded) in facts.tags {
            self.tags.entry(*folded).or_default().push(fid);
            self.tag_display.entry(*folded).or_insert(*orig);
        }
        for (orig, lower, v) in facts.props {
            let col = self.props.entry(*lower).or_default();
            col.name.get_or_insert(*orig);
            col.notes += 1;
            add_to(&mut col.whole, v, fid);
            if let PropValue::List(items) = v {
                for it in items {
                    add_to(&mut col.items, it, fid);
                }
            }
        }
    }

    pub fn remove(&mut self, fid: FileId, facts: &NoteFacts) {
        for (_, folded) in facts.tags {
            if let Some(v) = self.tags.get_mut(folded) {
                if let Some(i) = v.iter().position(|f| *f == fid) {
                    v.swap_remove(i);
                }
                if v.is_empty() {
                    self.tags.remove(folded);
                    self.tag_display.remove(folded);
                }
            }
        }
        for (_, lower, v) in facts.props {
            if let Some(col) = self.props.get_mut(lower) {
                col.notes -= 1;
                remove_from(&mut col.whole, v, fid);
                if let PropValue::List(items) = v {
                    for it in items {
                        remove_from(&mut col.items, it, fid);
                    }
                }
                if col.notes == 0 {
                    self.props.remove(lower);
                }
            }
        }
    }

    /// Files tagged `tag` (folded, without `#`) or one of its children `tag/…`.
    pub fn tag_files(&self, tag: &str, strings: &Interner) -> Vec<FileId> {
        let child = format!("{tag}/");
        let mut out: Vec<FileId> = Vec::new();
        for (t, files) in &self.tags {
            let s = strings.resolve(*t);
            if s == tag || s.starts_with(&child) {
                out.extend_from_slice(files);
            }
        }
        out.sort_unstable();
        out.dedup();
        out
    }

    /// Every tag with the number of notes using it or a child tag.
    pub fn tag_counts(&self, strings: &Interner) -> Vec<(String, usize)> {
        let mut m: HashMap<String, (String, HashSet<FileId>)> = HashMap::default();
        // Deterministic spelling: tags of the oldest files win.
        let mut entries: Vec<(&Sym, &Vec<FileId>)> = self.tags.iter().collect();
        entries.sort_by_key(|(t, f)| (f.iter().min().copied(), **t));
        for (t, files) in entries {
            let orig = strings.resolve(self.tag_display[t]);
            let mut acc = String::new();
            for (i, seg) in orig.split('/').enumerate() {
                if i > 0 {
                    acc.push('/');
                }
                acc.push_str(seg);
                let e = m
                    .entry(fold(&acc))
                    .or_insert_with(|| (acc.clone(), HashSet::default()));
                e.1.extend(files.iter().copied());
            }
        }
        let mut v: Vec<(String, usize)> = m.into_values().map(|(t, s)| (t, s.len())).collect();
        v.sort_by_key(|t| fold(&t.0));
        v
    }

    /// Files whose property `key` (lowercase) has a whole value satisfying `pred`.
    /// With `items`, list values are tested item by item instead of as a whole.
    pub fn prop_files(
        &self,
        key: &str,
        strings: &Interner,
        items: bool,
        pred: impl Fn(&PropValue) -> bool,
    ) -> Vec<FileId> {
        let Some(col) = strings.get(key).and_then(|k| self.props.get(&k)) else {
            return Vec::new();
        };
        let mut out: Vec<FileId> = Vec::new();
        for g in col.whole.values() {
            let take = match (&g.value, items) {
                (PropValue::List(_), true) => false,
                (v, _) => pred(v),
            };
            if take {
                out.extend_from_slice(&g.files);
            }
        }
        if items {
            for g in col.items.values() {
                if pred(&g.value) {
                    out.extend_from_slice(&g.files);
                }
            }
        }
        out.sort_unstable();
        out.dedup();
        out
    }

    /// (name, number of notes, most common kind) for every property.
    pub fn property_names(&self, strings: &Interner) -> Vec<(String, usize, PropKind)> {
        let mut v: Vec<(String, usize, PropKind)> = self
            .props
            .values()
            .map(|c| {
                let mut kinds: HashMap<PropKind, usize> = HashMap::default();
                for g in c.whole.values() {
                    if !matches!(g.value, PropValue::Null) {
                        *kinds.entry(g.value.kind()).or_default() += g.files.len();
                    }
                }
                let kind = kinds
                    .into_iter()
                    .max_by_key(|(k, n)| (*n, std::cmp::Reverse(*k as u8)))
                    .map(|(k, _)| k)
                    .unwrap_or(PropKind::Text);
                (
                    c.name
                        .map(|s| strings.resolve(s).to_string())
                        .unwrap_or_default(),
                    c.notes,
                    kind,
                )
            })
            .collect();
        v.sort_by_key(|a| a.0.to_lowercase());
        v
    }

    pub fn tag_len(&self) -> usize {
        self.tags.len()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tags_and_props() {
        let mut s = Interner::new();
        let mut f = Facets::default();
        let t = |s: &mut Interner, o: &str| (s.intern(o), s.intern(&fold(o)));
        let tags_a = [t(&mut s, "Proj/X"), t(&mut s, "other")];
        let tags_b = [t(&mut s, "proj")];
        let (k, kl) = (s.intern("Status"), s.intern("status"));
        let props_a = [(k, kl, PropValue::Text("done".into()))];
        let props_b = [(
            k,
            kl,
            PropValue::List(vec![
                PropValue::Text("done".into()),
                PropValue::Text("x".into()),
            ]),
        )];
        f.add(
            1,
            &NoteFacts {
                tags: &tags_a,
                props: &props_a,
            },
        );
        f.add(
            2,
            &NoteFacts {
                tags: &tags_b,
                props: &props_b,
            },
        );
        assert_eq!(f.tag_files("proj", &s), vec![1, 2]);
        assert_eq!(f.tag_files("proj/x", &s), vec![1]);
        assert_eq!(f.tag_files("x", &s), Vec::<FileId>::new());
        assert_eq!(
            f.tag_counts(&s),
            vec![
                ("other".into(), 1),
                ("Proj".into(), 2),
                ("Proj/X".into(), 1)
            ]
        );
        let done = |v: &PropValue| v.display() == "done";
        assert_eq!(f.prop_files("status", &s, true, done), vec![1, 2]);
        assert_eq!(f.prop_files("status", &s, false, |_| true), vec![1, 2]);
        assert_eq!(
            f.property_names(&s),
            vec![("Status".into(), 2, PropKind::Text)]
        );
        f.remove(
            2,
            &NoteFacts {
                tags: &tags_b,
                props: &props_b,
            },
        );
        assert_eq!(f.tag_files("proj", &s), vec![1]);
        assert_eq!(f.prop_files("status", &s, true, done), vec![1]);
        assert_eq!(f.tag_len(), 2);
    }

    #[test]
    fn task_store_compacts() {
        let mut ts = TaskStore::default();
        for fid in 0..10_000u32 {
            ts.add(
                fid,
                &[(fid, ' ', "Do it", "do it"), (fid + 1, 'x', "Done", "done")],
            );
        }
        assert_eq!(ts.len(), 20_000);
        for fid in 0..6_000u32 {
            ts.remove(fid);
        }
        assert_eq!(ts.len(), 8_000);
        assert_eq!(ts.iter().count(), 8_000);
        let t = ts.of_file(9_999);
        assert_eq!(t.len(), 2);
        assert_eq!(ts.text(&t[0]), "Do it");
        assert_eq!(ts.folded(&t[1]), "done");
        assert!(t[1].is_done());
        assert!(ts.heap_bytes() > 0);
        assert!(!ts.is_empty());
        let mut w = crate::codec::Writer::new();
        ts.encode(&mut w);
        let u = TaskStore::decode(&mut crate::codec::Reader::new(&w.buf)).unwrap();
        assert_eq!(u.len(), 8_000);
        assert_eq!(u.text(&u.of_file(9_999)[0]), "Do it");
        for cut in (0..w.buf.len()).step_by(997) {
            let _ = TaskStore::decode(&mut crate::codec::Reader::new(&w.buf[..cut]));
        }
    }
}
