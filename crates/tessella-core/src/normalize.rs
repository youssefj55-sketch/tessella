//! Text folding used by every fuzzy/insensitive comparison in Tessella:
//! lowercase + Unicode NFD with combining marks removed, so that
//! "Éléphant" and "elephant" compare equal.

use unicode_normalization::char::{decompose_canonical, is_combining_mark};

/// Fold one character into `out`. Returns nothing; may push 0..n chars.
#[inline]
fn fold_char_into(c: char, out: &mut String) {
    if c.is_ascii() {
        out.push(c.to_ascii_lowercase());
        return;
    }
    decompose_canonical(c, |d| {
        if !is_combining_mark(d) {
            for l in d.to_lowercase() {
                out.push(l);
            }
        }
    });
}

/// Lowercase and strip diacritics.
pub fn fold(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    if s.is_ascii() {
        out.push_str(s);
        out.make_ascii_lowercase();
        return out;
    }
    for c in s.chars() {
        fold_char_into(c, &mut out);
    }
    out
}

/// Fold and keep, for every byte of the folded string, the byte offset of the
/// original character it came from. `map.len() == folded.len() + 1`; the last
/// entry is `s.len()`, so that a folded range `[a, b)` maps to `[map[a], map[b])`.
pub fn fold_with_map(s: &str) -> (String, Vec<usize>) {
    let mut out = String::with_capacity(s.len());
    let mut map = Vec::with_capacity(s.len() + 1);
    for (i, c) in s.char_indices() {
        let before = out.len();
        fold_char_into(c, &mut out);
        for _ in before..out.len() {
            map.push(i);
        }
    }
    map.push(s.len());
    (out, map)
}

/// Map a folded byte range back to the original string, snapped so that the
/// end covers the whole original character.
pub fn map_range(map: &[usize], start: usize, end: usize) -> (usize, usize) {
    let s = map[start.min(map.len() - 1)];
    // the end position: first original offset strictly after the last folded byte's origin
    let e = if end == 0 {
        s
    } else {
        let last_origin = map[(end - 1).min(map.len() - 1)];
        // find the next distinct origin
        let mut j = end.min(map.len() - 1);
        while j < map.len() - 1 && map[j] == last_origin {
            j += 1;
        }
        map[j]
    };
    (s, e.max(s))
}

/// True for characters that can appear inside a "word" for indexing purposes.
#[inline]
pub fn is_word_char(c: char) -> bool {
    c.is_alphanumeric() || c == '_'
}

/// Split already-folded text into words.
pub fn words(folded: &str) -> Words<'_> {
    Words { s: folded, pos: 0 }
}

/// Iterator over the words of a string (byte-level fast path for ASCII).
pub struct Words<'a> {
    s: &'a str,
    pos: usize,
}

impl<'a> Words<'a> {
    /// Length in bytes of the word character starting at `i`, or 0 if it is not one.
    #[inline]
    fn word_char_len(&self, i: usize) -> (usize, bool) {
        let b = self.s.as_bytes()[i];
        if b < 0x80 {
            (1, b.is_ascii_alphanumeric() || b == b'_')
        } else {
            let c = self.s[i..].chars().next().unwrap_or(' ');
            (c.len_utf8(), is_word_char(c))
        }
    }
}

impl<'a> Iterator for Words<'a> {
    type Item = &'a str;

    fn next(&mut self) -> Option<&'a str> {
        let n = self.s.len();
        // skip separators
        while self.pos < n {
            let (l, w) = self.word_char_len(self.pos);
            if w {
                break;
            }
            self.pos += l;
        }
        if self.pos >= n {
            return None;
        }
        let start = self.pos;
        while self.pos < n {
            let (l, w) = self.word_char_len(self.pos);
            if !w {
                break;
            }
            self.pos += l;
        }
        Some(&self.s[start..self.pos])
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn folds_accents_and_case() {
        assert_eq!(fold("Éléphant Ça"), "elephant ca");
        assert_eq!(fold("ABC"), "abc");
        assert_eq!(fold("Straße"), "straße");
        assert_eq!(fold("Ångström"), "angstrom");
    }

    #[test]
    fn map_roundtrip() {
        let s = "aÉb";
        let (f, m) = fold_with_map(s);
        assert_eq!(f, "aeb");
        let (a, b) = map_range(&m, 1, 2);
        assert_eq!(&s[a..b], "É");
        let (a, b) = map_range(&m, 0, 3);
        assert_eq!(&s[a..b], s);
    }

    #[test]
    fn words_split() {
        let v: Vec<_> = words("hello, wörld_x 42!").collect();
        assert_eq!(v, vec!["hello", "wörld_x", "42"]);
        let v: Vec<_> = words("  é—x··").collect();
        assert_eq!(v, vec!["é", "x"]);
        assert_eq!(words("").count(), 0);
        assert_eq!(words("--").count(), 0);
    }

    #[test]
    fn empty() {
        assert_eq!(fold(""), "");
        let (f, m) = fold_with_map("");
        assert!(f.is_empty());
        assert_eq!(m, vec![0]);
        assert_eq!(map_range(&m, 0, 0), (0, 0));
    }
}
