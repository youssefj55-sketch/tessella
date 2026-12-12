//! String interner: repeated strings (link targets, tag names, property keys)
//! are stored once and referred to by a 4-byte symbol.

use rustc_hash::FxHashMap as HashMap;
use std::sync::Arc;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct Sym(u32);

impl Sym {
    /// The empty string; always symbol 0.
    pub const EMPTY: Sym = Sym(0);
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
    }
}
