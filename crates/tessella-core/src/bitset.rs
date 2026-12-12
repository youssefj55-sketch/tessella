//! Dense bit set over document ids, used to combine query results.

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct Bitset {
    words: Vec<u64>,
    len: usize,
}

impl Bitset {
    pub fn new(len: usize) -> Self {
        Bitset {
            words: vec![0; len.div_ceil(64)],
            len,
        }
    }

    pub fn full(len: usize) -> Self {
        let mut b = Bitset {
            words: vec![u64::MAX; len.div_ceil(64)],
            len,
        };
        b.trim();
        b
    }

    fn trim(&mut self) {
        let extra = self.words.len() * 64 - self.len;
        if extra > 0 {
            if let Some(last) = self.words.last_mut() {
                *last &= u64::MAX >> extra;
            }
        }
    }

    pub fn len(&self) -> usize {
        self.len
    }

    pub fn is_empty(&self) -> bool {
        self.words.iter().all(|w| *w == 0)
    }

    /// Set bit `i`; returns true if it was not set before.
    #[inline]
    pub fn insert(&mut self, i: usize) -> bool {
        if i < self.len {
            let w = &mut self.words[i / 64];
            let m = 1u64 << (i % 64);
            let new = *w & m == 0;
            *w |= m;
            new
        } else {
            false
        }
    }

    pub fn set(&mut self, i: usize) {
        if i < self.len {
            self.words[i / 64] |= 1 << (i % 64);
        }
    }

    #[inline]
    pub fn clear(&mut self, i: usize) {
        if i < self.len {
            self.words[i / 64] &= !(1 << (i % 64));
        }
    }

    #[inline]
    pub fn get(&self, i: usize) -> bool {
        i < self.len && self.words[i / 64] & (1 << (i % 64)) != 0
    }

    pub fn and_with(&mut self, o: &Bitset) {
        for (a, b) in self.words.iter_mut().zip(o.words.iter()) {
            *a &= *b;
        }
        for a in self.words.iter_mut().skip(o.words.len()) {
            *a = 0;
        }
    }

    pub fn or_with(&mut self, o: &Bitset) {
        for (a, b) in self.words.iter_mut().zip(o.words.iter()) {
            *a |= *b;
        }
    }

    pub fn and_not_with(&mut self, o: &Bitset) {
        for (a, b) in self.words.iter_mut().zip(o.words.iter()) {
            *a &= !*b;
        }
    }

    pub fn invert(&mut self) {
        for w in self.words.iter_mut() {
            *w = !*w;
        }
        self.trim();
    }

    pub fn count(&self) -> usize {
        self.words.iter().map(|w| w.count_ones() as usize).sum()
    }

    pub fn iter(&self) -> impl Iterator<Item = usize> + '_ {
        self.words.iter().enumerate().flat_map(|(wi, &w)| {
            let mut w = w;
            std::iter::from_fn(move || {
                if w == 0 {
                    None
                } else {
                    let t = w.trailing_zeros() as usize;
                    w &= w - 1;
                    Some(wi * 64 + t)
                }
            })
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ops() {
        let mut a = Bitset::new(130);
        a.set(0);
        a.set(64);
        a.set(129);
        a.set(500); // ignored
        assert_eq!(a.iter().collect::<Vec<_>>(), vec![0, 64, 129]);
        let mut f = Bitset::full(130);
        assert_eq!(f.count(), 130);
        f.and_not_with(&a);
        assert_eq!(f.count(), 127);
        f.invert();
        assert_eq!(f, a);
        let mut b = Bitset::new(130);
        b.set(64);
        b.set(3);
        let mut c = a.clone();
        c.and_with(&b);
        assert_eq!(c.iter().collect::<Vec<_>>(), vec![64]);
        c.or_with(&b);
        assert_eq!(c.count(), 2);
        c.clear(3);
        assert!(!c.get(3));
        assert!(!Bitset::new(0).get(0));
        assert!(Bitset::new(10).is_empty());
        assert_eq!(Bitset::full(64).count(), 64);
    }
}
