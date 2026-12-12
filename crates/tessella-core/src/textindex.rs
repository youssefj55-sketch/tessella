//! Full-text index: folded word vocabulary + compressed posting lists.
//! Substring queries scan the vocabulary (a few MB) instead of the documents.
//! Also keeps the folded path of every file for `file:`/`path:` queries.

use rustc_hash::FxHashMap as HashMap;

use memchr::memmem;

use crate::bitset::Bitset;
use crate::normalize::fold;
use crate::vault::{self, FileKind};

/// Sorted doc ids stored as LEB128 deltas. Ids only grow, so appends keep order.
#[derive(Debug, Default, Clone)]
pub struct Postings {
    data: Vec<u8>,
    last: u32,
    len: u32,
}

impl Postings {
    pub fn push(&mut self, id: u32) {
        let delta = if self.len == 0 { id } else { id - self.last };
        let mut v = delta;
        loop {
            let b = (v & 0x7f) as u8;
            v >>= 7;
            if v == 0 {
                self.data.push(b);
                break;
            }
            self.data.push(b | 0x80);
        }
        self.last = id;
        self.len += 1;
    }

    pub fn len(&self) -> usize {
        self.len as usize
    }

    pub fn is_empty(&self) -> bool {
        self.len == 0
    }

    pub fn iter(&self) -> impl Iterator<Item = u32> + '_ {
        let mut pos = 0usize;
        let mut acc = 0u32;
        let mut first = true;
        std::iter::from_fn(move || {
            if pos >= self.data.len() {
                return None;
            }
            let mut v = 0u32;
            let mut shift = 0;
            loop {
                let b = *self.data.get(pos)?;
                pos += 1;
                v |= ((b & 0x7f) as u32).wrapping_shl(shift);
                if b & 0x80 == 0 {
                    break;
                }
                shift += 7;
            }
            acc = if first { v } else { acc.wrapping_add(v) };
            first = false;
            Some(acc)
        })
    }

    fn bytes(&self) -> usize {
        self.data.capacity() + std::mem::size_of::<Self>()
    }
}

#[derive(Debug)]
struct DocSlot {
    /// Stable file id owned by the vault index.
    file: u32,
    path: Box<str>,
    folded: Box<str>,
    /// byte offset of the file name inside `folded`
    name_at: u32,
    /// note or canvas (searchable content)
    content: bool,
}

#[derive(Debug, Default)]
pub struct TextIndex {
    docs: Vec<Option<DocSlot>>,
    alive: usize,
    /// alive notes and canvases
    content_alive: usize,
    vocab: HashMap<Box<str>, u32>,
    /// `\0word\0word...`; word i starts at `starts[i]`.
    buf: Vec<u8>,
    starts: Vec<u32>,
    postings: Vec<Postings>,
    dead: usize,
}

impl TextIndex {
    pub fn new() -> Self {
        Self::default()
    }

    /// Number of id slots (alive or not). Bitsets are sized with this.
    pub fn capacity(&self) -> usize {
        self.docs.len()
    }

    pub fn alive(&self) -> usize {
        self.alive
    }

    pub fn path(&self, id: u32) -> Option<&str> {
        self.docs
            .get(id as usize)
            .and_then(|d| d.as_ref())
            .map(|d| &*d.path)
    }

    /// Stable file id of a doc.
    pub fn file_of(&self, id: u32) -> Option<u32> {
        self.docs
            .get(id as usize)
            .and_then(|d| d.as_ref())
            .map(|d| d.file)
    }

    /// Folded file name (sort key).
    pub fn sort_key(&self, id: u32) -> &str {
        self.docs
            .get(id as usize)
            .and_then(|d| d.as_ref())
            .map(|d| &d.folded[d.name_at as usize..])
            .unwrap_or("")
    }

    pub fn vocab_len(&self) -> usize {
        self.starts.len()
    }

    /// Serialize (for the on-disk cache).
    pub fn encode(&self, w: &mut crate::codec::Writer) {
        w.usize(self.docs.len());
        for d in &self.docs {
            match d {
                Some(d) => {
                    w.u8(1 | if d.content { 2 } else { 0 });
                    w.u32(d.file);
                    w.str(&d.path);
                }
                None => w.u8(0),
            }
        }
        w.bytes(&self.buf);
        w.usize(self.starts.len());
        let mut prev = 0u32;
        for s in &self.starts {
            w.u32(s - prev);
            prev = *s;
        }
        for p in &self.postings {
            w.u32(p.len);
            w.u32(p.last);
            w.bytes(&p.data);
        }
        w.usize(self.dead);
    }

    pub fn decode(r: &mut crate::codec::Reader) -> Result<TextIndex, crate::Error> {
        let bad = || crate::Error::Other("index cache is corrupt".into());
        let mut t = TextIndex::new();
        let n = r.len(1)?;
        t.docs.reserve_exact(n);
        for _ in 0..n {
            let flag = r.u8()?;
            if flag & 1 == 0 {
                t.docs.push(None);
                continue;
            }
            let file = r.u32()?;
            let path = r.str()?;
            let folded = fold(path);
            let name_at = folded.rfind('/').map(|i| i + 1).unwrap_or(0) as u32;
            let content = flag & 2 != 0;
            t.alive += 1;
            if content {
                t.content_alive += 1;
            }
            t.docs.push(Some(DocSlot {
                file,
                path: path.into(),
                folded: folded.into(),
                name_at,
                content,
            }));
        }
        t.buf = r.bytes()?.to_vec();
        let nw = r.len(1)?;
        t.starts.reserve_exact(nw);
        let mut acc = 0u32;
        for _ in 0..nw {
            acc = acc.checked_add(r.u32()?).ok_or_else(bad)?;
            if acc as usize > t.buf.len() {
                return Err(bad());
            }
            t.starts.push(acc);
        }
        t.vocab.reserve(nw);
        for i in 0..nw {
            let s = t.starts[i] as usize;
            let e = if i + 1 < nw {
                (t.starts[i + 1] as usize).checked_sub(1).ok_or_else(bad)?
            } else {
                t.buf.len()
            };
            let word = std::str::from_utf8(t.buf.get(s..e).ok_or_else(bad)?).map_err(|_| bad())?;
            t.vocab.insert(word.into(), i as u32);
        }
        t.postings.reserve_exact(nw);
        for _ in 0..nw {
            let len = r.u32()?;
            let last = r.u32()?;
            let data = r.bytes()?.to_vec();
            let p = Postings { data, last, len };
            // ids must be strictly increasing, in range, and agree with the header
            let (mut count, mut prev) = (0u32, None::<u32>);
            for id in p.iter() {
                if id as usize >= n || prev.map(|x| id <= x).unwrap_or(false) {
                    return Err(bad());
                }
                prev = Some(id);
                count += 1;
            }
            if count != len || prev.unwrap_or(0) != last || (len == 0 && last != 0) {
                return Err(bad());
            }
            t.postings.push(p);
        }
        t.dead = r.usize()?;
        Ok(t)
    }

    /// Add a document with its folded words (duplicates allowed).
    pub fn add<'a>(
        &mut self,
        file: u32,
        path: &str,
        words: impl IntoIterator<Item = &'a str>,
    ) -> u32 {
        let id = self.docs.len() as u32;
        let folded = fold(path);
        let name_at = folded.rfind('/').map(|i| i + 1).unwrap_or(0) as u32;
        let content = matches!(FileKind::from_path(path), FileKind::Note | FileKind::Canvas);
        self.docs.push(Some(DocSlot {
            file,
            path: path.into(),
            folded: folded.into(),
            name_at,
            content,
        }));
        self.alive += 1;
        if content {
            self.content_alive += 1;
        }
        let mut seen: Vec<u32> = Vec::new();
        for w in words {
            let wid = match self.vocab.get(w) {
                Some(&i) => i,
                None => {
                    let i = self.starts.len() as u32;
                    self.buf.push(0);
                    self.starts.push(self.buf.len() as u32);
                    self.buf.extend_from_slice(w.as_bytes());
                    self.vocab.insert(w.into(), i);
                    self.postings.push(Postings::default());
                    i
                }
            };
            seen.push(wid);
        }
        seen.sort_unstable();
        seen.dedup();
        for wid in seen {
            self.postings[wid as usize].push(id);
        }
        id
    }

    /// Mark a document as removed. Postings are purged lazily by `compact`.
    pub fn remove(&mut self, id: u32) {
        if let Some(slot) = self.docs.get_mut(id as usize) {
            if let Some(d) = slot.take() {
                self.alive -= 1;
                if d.content {
                    self.content_alive -= 1;
                }
                self.dead += 1;
                if self.dead > 1000 && self.dead * 4 > self.alive.max(1) {
                    self.compact();
                }
            }
        }
    }

    /// Drop removed ids from posting lists and release slack memory.
    pub fn compact(&mut self) {
        let docs = &self.docs;
        for p in self.postings.iter_mut() {
            if self.dead > 0 {
                let mut np = Postings::default();
                for id in p.iter() {
                    if docs[id as usize].is_some() {
                        np.push(id);
                    }
                }
                *p = np;
            }
            p.data.shrink_to_fit();
        }
        self.buf.shrink_to_fit();
        self.starts.shrink_to_fit();
        self.postings.shrink_to_fit();
        self.dead = 0;
    }

    /// Bitset of alive ids.
    pub fn alive_set(&self) -> Bitset {
        let mut b = Bitset::new(self.capacity());
        for (i, d) in self.docs.iter().enumerate() {
            if d.is_some() {
                b.set(i);
            }
        }
        b
    }

    /// Alive notes and canvases.
    pub fn content_set(&self) -> Bitset {
        let mut b = Bitset::new(self.capacity());
        for (i, d) in self.docs.iter().enumerate() {
            if d.as_ref().map(|d| d.content).unwrap_or(false) {
                b.set(i);
            }
        }
        b
    }

    /// Files whose folded path (or file name) contains `needle_folded`.
    pub fn path_matches(&self, needle_folded: &str, name_only: bool, content_only: bool) -> Bitset {
        let mut b = Bitset::new(self.capacity());
        let finder = memmem::Finder::new(needle_folded.as_bytes());
        for (i, d) in self.docs.iter().enumerate() {
            let Some(d) = d else { continue };
            if content_only && !d.content {
                continue;
            }
            let hay = if name_only {
                &d.folded[d.name_at as usize..]
            } else {
                &*d.folded
            };
            if finder.find(hay.as_bytes()).is_some() {
                b.set(i);
            }
        }
        b
    }

    /// Iterate (id, original path) of alive docs.
    pub fn iter_paths(&self) -> impl Iterator<Item = (u32, &str)> {
        self.docs
            .iter()
            .enumerate()
            .filter_map(|(i, d)| d.as_ref().map(|d| (i as u32, &*d.path)))
    }

    fn word_at(&self, i: usize) -> &str {
        let s = self.starts[i] as usize;
        let e = if i + 1 < self.starts.len() {
            self.starts[i + 1] as usize - 1
        } else {
            self.buf.len()
        };
        std::str::from_utf8(&self.buf[s..e]).unwrap_or("")
    }

    /// Word ids whose text contains `needle` (folded, no separators).
    pub fn words_containing(&self, needle: &str) -> Vec<u32> {
        let mut out = Vec::new();
        if needle.is_empty() {
            return out;
        }
        let mut last = u32::MAX;
        for pos in memmem::find_iter(&self.buf, needle.as_bytes()) {
            let wi = (self.starts.partition_point(|&s| s as usize <= pos) - 1) as u32;
            if wi != last {
                out.push(wi);
                last = wi;
            }
        }
        out
    }

    fn union_words(&self, wids: impl Iterator<Item = usize>) -> Bitset {
        let mut b = Bitset::new(self.capacity());
        let mut wids: Vec<usize> = wids.collect();
        // Longest lists first: once every content document is in, stop early.
        wids.sort_unstable_by_key(|w| std::cmp::Reverse(self.postings[*w].len()));
        let mut count = 0usize;
        for wi in wids {
            for id in self.postings[wi].iter() {
                if b.insert(id as usize) && self.docs[id as usize].is_some() {
                    count += 1;
                }
            }
            if count >= self.content_alive {
                break;
            }
        }
        self.mask_dead(&mut b);
        b
    }

    /// Documents containing a word that contains `needle` as a substring.
    pub fn docs_with_substring(&self, needle: &str) -> Bitset {
        self.union_words(
            self.words_containing(needle)
                .into_iter()
                .map(|w| w as usize),
        )
    }

    /// Documents containing exactly this word.
    pub fn docs_with_word(&self, word: &str) -> Bitset {
        self.union_words(self.vocab.get(word).map(|w| *w as usize).into_iter())
    }

    /// Documents having a word that starts with `prefix`.
    pub fn docs_with_prefix(&self, prefix: &str) -> Bitset {
        if prefix.is_empty() {
            return Bitset::new(self.capacity());
        }
        let mut needle = Vec::with_capacity(prefix.len() + 1);
        needle.push(0u8);
        needle.extend_from_slice(prefix.as_bytes());
        let wids: Vec<usize> = memmem::find_iter(&self.buf, &needle)
            .map(|pos| self.starts.partition_point(|&s| s as usize <= pos + 1) - 1)
            .collect();
        self.union_words(wids.into_iter())
    }

    fn mask_dead(&self, b: &mut Bitset) {
        if self.dead > 0 {
            for (i, d) in self.docs.iter().enumerate() {
                if d.is_none() {
                    b.clear(i);
                }
            }
        }
    }

    /// Approximate heap usage in bytes (for benchmarks).
    pub fn heap_bytes(&self) -> usize {
        self.buf.capacity()
            + self.starts.capacity() * 4
            + self.postings.iter().map(|p| p.bytes()).sum::<usize>()
            + self.vocab.capacity() * 32
            + self.vocab.keys().map(|k| k.len()).sum::<usize>()
            + self
                .docs
                .iter()
                .map(|d| {
                    d.as_ref()
                        .map(|s| s.path.len() + s.folded.len() + 48)
                        .unwrap_or(8)
                })
                .sum::<usize>()
    }

    /// Number of postings (for benchmarks).
    pub fn posting_count(&self) -> usize {
        self.postings.iter().map(|p| p.len()).sum()
    }

    pub fn word(&self, i: u32) -> &str {
        self.word_at(i as usize)
    }
}

/// Folded file name of a path (sort key for paths not in the index).
pub fn name_key(path: &str) -> String {
    fold(vault::file_name(path))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn encode_roundtrip() {
        let mut t = TextIndex::new();
        let a = t.add(0, "x/Été.md", ["ete", "alpha"]);
        let b = t.add(1, "c.png", []);
        t.add(2, "d.md", ["alpha", "beta"]);
        t.remove(b);
        let mut w = crate::codec::Writer::new();
        t.encode(&mut w);
        let mut r = crate::codec::Reader::new(&w.buf);
        let u = TextIndex::decode(&mut r).unwrap();
        assert!(r.at_end());
        assert_eq!(u.capacity(), 3);
        assert_eq!(u.alive(), 2);
        assert_eq!(u.path(a), Some("x/Été.md"));
        assert_eq!(u.file_of(2), Some(2));
        assert_eq!(u.sort_key(a), "ete.md");
        assert_eq!(u.docs_with_word("alpha").count(), 2);
        assert_eq!(u.docs_with_substring("et").count(), 2);
        assert_eq!(u.vocab_len(), t.vocab_len());
        // truncated data is rejected, never panics
        for cut in 0..w.buf.len() {
            let _ = TextIndex::decode(&mut crate::codec::Reader::new(&w.buf[..cut]));
        }
    }

    #[test]
    fn postings_roundtrip() {
        let mut p = Postings::default();
        let ids = [0u32, 1, 5, 127, 128, 300, 70000, 1 << 30];
        for i in ids {
            p.push(i);
        }
        assert_eq!(p.iter().collect::<Vec<_>>(), ids.to_vec());
        assert_eq!(p.len(), ids.len());
        assert!(!p.is_empty());
        let mut q = Postings::default();
        q.push(7);
        assert_eq!(q.iter().collect::<Vec<_>>(), vec![7]);
    }

    #[test]
    fn substring_and_removal() {
        let mut t = TextIndex::new();
        let a = t.add(0, "x/a.md", ["banana", "split"]);
        let b = t.add(1, "Été/b.md", ["ananas", "cake"]);
        let c = t.add(2, "c.png", []);
        assert_eq!(
            t.docs_with_substring("ana").iter().collect::<Vec<_>>(),
            vec![a as usize, b as usize]
        );
        assert_eq!(
            t.docs_with_word("cake").iter().collect::<Vec<_>>(),
            vec![b as usize]
        );
        assert_eq!(
            t.docs_with_prefix("sp").iter().collect::<Vec<_>>(),
            vec![a as usize]
        );
        assert_eq!(t.docs_with_prefix("pl").count(), 0);
        assert_eq!(
            t.path_matches("ete", false, false)
                .iter()
                .collect::<Vec<_>>(),
            vec![b as usize]
        );
        assert_eq!(t.path_matches("ete", true, false).count(), 0);
        assert_eq!(
            t.path_matches(".png", true, false)
                .iter()
                .collect::<Vec<_>>(),
            vec![c as usize]
        );
        assert_eq!(t.path_matches(".png", true, true).count(), 0);
        assert_eq!(t.content_set().count(), 2);
        assert_eq!(t.sort_key(b), "b.md");
        assert_eq!(t.file_of(b), Some(1));
        t.remove(a);
        assert_eq!(
            t.docs_with_substring("ana").iter().collect::<Vec<_>>(),
            vec![b as usize]
        );
        assert_eq!(t.alive(), 2);
        t.compact();
        assert_eq!(t.docs_with_substring("ana").count(), 1);
        assert_eq!(t.path(b), Some("Été/b.md"));
        assert_eq!(t.path(a), None);
        assert_eq!(t.alive_set().count(), 2);
        assert!(t.docs_with_substring("").is_empty());
        assert_eq!(t.word(0), "banana");
        assert!(t.heap_bytes() > 0);
        assert_eq!(t.vocab_len(), 4);
        assert_eq!(t.posting_count(), 2);
        assert_eq!(t.iter_paths().count(), 2);
        assert_eq!(name_key("A/Éb.md"), "eb.md");
    }

    #[test]
    fn many_removals_trigger_compaction() {
        let mut t = TextIndex::new();
        for i in 0..3000 {
            t.add(i, &format!("{i}.md"), ["word"]);
        }
        for i in 0..2500 {
            t.remove(i);
        }
        assert_eq!(t.docs_with_word("word").count(), 500);
        t.compact();
        assert_eq!(t.posting_count(), 500);
    }
}
