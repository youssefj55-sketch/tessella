//! Full-text index: folded word vocabulary + posting lists. Substring
//! queries scan the vocabulary (a few MB) instead of the documents.

use std::collections::HashMap;

use memchr::memmem;

use crate::bitset::Bitset;

#[derive(Debug, Default)]
pub struct TextIndex {
    /// doc id -> path (None once removed)
    docs: Vec<Option<String>>,
    alive: usize,
    vocab: HashMap<Box<str>, u32>,
    /// `\0word\0word...`; word i starts at `starts[i]`.
    buf: Vec<u8>,
    starts: Vec<u32>,
    /// Sorted doc ids per word. Ids only grow, so appends keep order.
    postings: Vec<Vec<u32>>,
    dead_postings: usize,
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
        self.docs.get(id as usize).and_then(|p| p.as_deref())
    }

    pub fn vocab_len(&self) -> usize {
        self.starts.len()
    }

    /// Add a document with its (folded) words; duplicates are allowed.
    pub fn add<'a>(&mut self, path: &str, words: impl IntoIterator<Item = &'a str>) -> u32 {
        let id = self.docs.len() as u32;
        self.docs.push(Some(path.to_string()));
        self.alive += 1;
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
                    self.postings.push(Vec::new());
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
            if slot.take().is_some() {
                self.alive -= 1;
                self.dead_postings += 1;
                if self.dead_postings > 1000 && self.dead_postings * 4 > self.alive.max(1) {
                    self.compact();
                }
            }
        }
    }

    /// Drop removed ids from the posting lists.
    pub fn compact(&mut self) {
        let docs = &self.docs;
        for p in self.postings.iter_mut() {
            p.retain(|&id| docs[id as usize].is_some());
            p.shrink_to_fit();
        }
        self.dead_postings = 0;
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

    fn word_at(&self, i: usize) -> &str {
        let s = self.starts[i] as usize;
        let e = if i + 1 < self.starts.len() { self.starts[i + 1] as usize - 1 } else { self.buf.len() };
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

    /// Documents containing a word that contains `needle` as a substring.
    pub fn docs_with_substring(&self, needle: &str) -> Bitset {
        let mut b = Bitset::new(self.capacity());
        for wi in self.words_containing(needle) {
            for &id in &self.postings[wi as usize] {
                b.set(id as usize);
            }
        }
        self.mask_dead(&mut b);
        b
    }

    /// Documents containing exactly this word.
    pub fn docs_with_word(&self, word: &str) -> Bitset {
        let mut b = Bitset::new(self.capacity());
        if let Some(&wi) = self.vocab.get(word) {
            for &id in &self.postings[wi as usize] {
                b.set(id as usize);
            }
        }
        self.mask_dead(&mut b);
        b
    }

    /// Documents having a word that starts with `prefix`.
    pub fn docs_with_prefix(&self, prefix: &str) -> Bitset {
        let mut b = Bitset::new(self.capacity());
        if prefix.is_empty() {
            return b;
        }
        let mut needle = Vec::with_capacity(prefix.len() + 1);
        needle.push(0u8);
        needle.extend_from_slice(prefix.as_bytes());
        for pos in memmem::find_iter(&self.buf, &needle) {
            let wi = self.starts.partition_point(|&s| s as usize <= pos + 1) - 1;
            for &id in &self.postings[wi] {
                b.set(id as usize);
            }
        }
        self.mask_dead(&mut b);
        b
    }

    fn mask_dead(&self, b: &mut Bitset) {
        if self.dead_postings > 0 {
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
            + self.postings.iter().map(|p| p.capacity() * 4 + 24).sum::<usize>()
            + self.vocab.capacity() * 32
            + self.vocab.keys().map(|k| k.len()).sum::<usize>()
            + self.docs.iter().map(|d| d.as_ref().map(|s| s.capacity()).unwrap_or(0) + 24).sum::<usize>()
    }

    /// For debugging/tests.
    pub fn word(&self, i: u32) -> &str {
        self.word_at(i as usize)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn substring_and_removal() {
        let mut t = TextIndex::new();
        let a = t.add("a.md", ["banana", "split"]);
        let b = t.add("b.md", ["ananas", "cake"]);
        let c = t.add("c.md", ["apple"]);
        assert_eq!(t.docs_with_substring("ana").iter().collect::<Vec<_>>(), vec![a as usize, b as usize]);
        assert_eq!(t.docs_with_word("cake").iter().collect::<Vec<_>>(), vec![b as usize]);
        assert_eq!(t.docs_with_prefix("ap").iter().collect::<Vec<_>>(), vec![c as usize]);
        assert_eq!(t.docs_with_prefix("pl").count(), 0);
        t.remove(a);
        assert_eq!(t.docs_with_substring("ana").iter().collect::<Vec<_>>(), vec![b as usize]);
        assert_eq!(t.alive(), 2);
        t.compact();
        assert_eq!(t.docs_with_substring("ana").count(), 1);
        assert_eq!(t.path(b), Some("b.md"));
        assert_eq!(t.path(a), None);
        assert_eq!(t.alive_set().count(), 2);
        assert!(t.docs_with_substring("").is_empty());
        assert_eq!(t.word(0), "banana");
        assert!(t.heap_bytes() > 0);
        assert_eq!(t.vocab_len(), 5);
    }

    #[test]
    fn many_removals_trigger_compaction() {
        let mut t = TextIndex::new();
        for i in 0..3000 {
            t.add(&format!("{i}.md"), ["word"]);
        }
        for i in 0..2500 {
            t.remove(i);
        }
        assert_eq!(t.docs_with_word("word").count(), 500);
    }
}
