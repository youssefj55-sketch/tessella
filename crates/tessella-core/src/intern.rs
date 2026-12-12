//! String interner: repeated strings (link targets, tag names, property keys)
//! are stored once and referred to by a 4-byte symbol.

use rustc_hash::FxHashMap as HashMap;
use std::sync::Arc;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct Sym(u32);

impl Sym {
    /// The empty string; always symbol 0.
    pub const EMPTY: Sym = Sym(0);

    pub fn raw(self) -> u32 {
        self.0
    }
}

#[derive(Debug)]
pub struct Interner {
    map: HashMap<Arc<str>, Sym>,
    strs: Vec<Arc<str>>,
}

impl Default for Interner {
    fn default() -> Self {
        Self::new()
    }
}

impl Interner {
    pub fn new() -> Self {
        let mut i = Interner {
            map: HashMap::default(),
            strs: Vec::new(),
        };
        i.intern("");
        i
    }

    pub fn intern(&mut self, s: &str) -> Sym {
        if let Some(x) = self.map.get(s) {
            return *x;
        }
        let a: Arc<str> = Arc::from(s);
        let sym = Sym(self.strs.len() as u32);
        self.strs.push(a.clone());
        self.map.insert(a, sym);
        sym
    }

    pub fn get(&self, s: &str) -> Option<Sym> {
        self.map.get(s).copied()
    }

    pub fn resolve(&self, s: Sym) -> &str {
        &self.strs[s.0 as usize]
    }

    /// Symbol from its raw number, if it exists in this interner.
    pub fn sym(&self, raw: u32) -> Option<Sym> {
        ((raw as usize) < self.strs.len()).then_some(Sym(raw))
    }

    pub fn encode(&self, w: &mut crate::codec::Writer) {
        w.usize(self.strs.len());
        for s in &self.strs[1..] {
            w.str(s);
        }
    }

    pub fn decode(r: &mut crate::codec::Reader) -> Result<Interner, crate::Error> {
        let n = r.len(1)?;
        let mut i = Interner::new();
        i.map.reserve(n);
        i.strs.reserve_exact(n);
        for k in 1..n {
            if i.intern(r.str()?) != Sym(k as u32) {
                return Err(crate::Error::Other("index cache is corrupt".into()));
            }
        }
        Ok(i)
    }

    pub fn len(&self) -> usize {
        self.strs.len()
    }

    pub fn is_empty(&self) -> bool {
        self.strs.len() <= 1
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn interning() {
        let mut i = Interner::new();
        assert!(i.is_empty());
        let a = i.intern("note");
        let b = i.intern("other");
        assert_eq!(i.intern("note"), a);
        assert_ne!(a, b);
        assert_eq!(i.resolve(b), "other");
        assert_eq!(i.get("note"), Some(a));
        assert_eq!(i.get("x"), None);
        assert_eq!(i.intern(""), Sym::EMPTY);
        assert_eq!(i.len(), 3);
        let mut w = crate::codec::Writer::new();
        i.encode(&mut w);
        let j = Interner::decode(&mut crate::codec::Reader::new(&w.buf)).unwrap();
        assert_eq!(j.get("other"), Some(b));
        assert_eq!(j.sym(2), Some(b));
        assert_eq!(j.sym(3), None);
        assert_eq!(b.raw(), 2);
    }
}
