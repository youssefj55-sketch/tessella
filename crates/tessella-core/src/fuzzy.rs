//! Fuzzy matching for the quick switcher and the command palette.
//!
//! A query matches when its characters appear in order in the candidate,
//! ignoring case and accents. Matches that start words, run consecutively and
//! fall in the file name rank higher. Positions are returned (in characters)
//! so the interface can highlight them.

use unicode_normalization::char::{decompose_canonical, is_combining_mark};

fn fold_char(c: char) -> char {
    if c.is_ascii() {
        return c.to_ascii_lowercase();
    }
    let mut base = None;
    decompose_canonical(c, |d| {
        if base.is_none() && !is_combining_mark(d) {
            base = Some(d);
        }
    });
    base.unwrap_or(c).to_lowercase().next().unwrap_or(c)
}

/// `s` folded one character for one (case and accents dropped), so that
/// character positions in the key are those of `s`.
pub fn fold_key(s: &str) -> String {
    s.chars().map(fold_char).collect()
}

/// A cheap test that rules out candidates before the scoring proper: with
/// fuzzy matching every query character must appear in order in the folded
/// candidate; with exact matching every query word must appear in it. It
/// never rejects a candidate that `score` or `exact` would accept.
pub struct Prefilter {
    chars: Vec<char>,
    /// `chars` as bytes when they are all ASCII: an ASCII byte never occurs
    /// inside a multi-byte UTF-8 character, so a byte search is exact then.
    ascii: Option<Vec<u8>>,
    words: Vec<String>,
    exact: bool,
}

impl Prefilter {
    pub fn new(query: &str, exact: bool) -> Prefilter {
        let chars: Vec<char> = query
            .chars()
            .filter(|c| !c.is_whitespace())
            .map(fold_char)
            .collect();
        let ascii = chars
            .iter()
            .all(char::is_ascii)
            .then(|| chars.iter().map(|&c| c as u8).collect());
        Prefilter {
            chars,
            ascii,
            words: query.split_whitespace().map(fold_key).collect(),
            exact,
        }
    }

    /// `key` is the candidate folded by `fold_key`.
    pub fn may_match(&self, key: &str) -> bool {
        if self.exact {
            return self.words.iter().all(|w| key.contains(w.as_str()));
        }
        if let Some(bytes) = &self.ascii {
            let mut rest = key.as_bytes();
            for &b in bytes {
                match memchr::memchr(b, rest) {
                    Some(i) => rest = &rest[i + 1..],
                    None => return false,
                }
            }
            return true;
        }
        self.in_order(key.chars())
    }

    /// The same test on a candidate that is not folded yet.
    pub fn may_match_raw(&self, candidate: &str) -> bool {
        if self.exact {
            return self.may_match(&fold_key(candidate));
        }
        self.in_order(candidate.chars().map(fold_char))
    }

    fn in_order(&self, key: impl Iterator<Item = char>) -> bool {
        let mut want = self.chars.iter();
        let mut next = want.next();
        for c in key {
            match next {
                None => return true,
                Some(&w) if w == c => next = want.next(),
                _ => {}
            }
        }
        next.is_none()
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FuzzyMatch {
    pub score: i64,
    /// Matched character positions in the candidate.
    pub positions: Vec<usize>,
}

fn is_boundary(prev: Option<char>, c: char) -> bool {
    match prev {
        None => true,
        Some(p) => {
            matches!(p, '/' | ' ' | '-' | '_' | '.' | '(' | '[')
                || (p.is_lowercase() && c.is_uppercase())
                || (!p.is_ascii_digit() && c.is_ascii_digit())
        }
    }
}

/// Score `candidate` for `query`. `name_start` is the character index where
/// the file name begins (matches after it score higher). Spaces in the query
/// separate words that may match anywhere, in order.
pub fn score(query: &str, candidate: &str, name_start: usize) -> Option<FuzzyMatch> {
    let q: Vec<char> = query
        .chars()
        .filter(|c| !c.is_whitespace())
        .map(fold_char)
        .collect();
    if q.is_empty() {
        return Some(FuzzyMatch {
            score: 0,
            positions: Vec::new(),
        });
    }
    let chars: Vec<char> = candidate.chars().collect();
    let folded: Vec<char> = chars.iter().map(|&c| fold_char(c)).collect();
    if q.len() > folded.len() {
        return None;
    }
    // Quick reject: every query char present in order.
    {
        let mut k = 0;
        for &c in &folded {
            if k < q.len() && c == q[k] {
                k += 1;
            }
        }
        if k < q.len() {
            return None;
        }
    }
    // Dynamic programming over (query index, candidate index) for the best
    // alignment, which beats the greedy first match (e.g. "nb" in "n_ote b").
    let n = folded.len();
    let m = q.len();
    const NEG: i64 = i64::MIN / 4;
    // best[j][i]: best score with q[..=j] matched and q[j] at i.
    let mut best = vec![vec![NEG; n]; m];
    let mut from = vec![vec![usize::MAX; n]; m];
    let bonus = |i: usize| -> i64 {
        let mut b = 0;
        if is_boundary(if i == 0 { None } else { Some(chars[i - 1]) }, chars[i]) {
            b += 30;
        }
        if i >= name_start {
            b += 10;
            if i == name_start {
                b += 20;
            }
        }
        b
    };
    for i in 0..n {
        if folded[i] == q[0] {
            best[0][i] = 100 + bonus(i) - (i.saturating_sub(name_start.min(i)) as i64).min(20) / 4;
        }
    }
    for j in 1..m {
        // Running best of previous row up to i-1 (with its index), minus gap.
        let mut run: i64 = NEG;
        let mut run_at = usize::MAX;
        for i in 1..n {
            let prev = best[j - 1][i - 1];
            // Extend the running best by one more gap.
            if run > NEG {
                run -= 2;
            }
            if prev > NEG && prev - 3 > run {
                run = prev - 3;
                run_at = i - 1;
            }
            if folded[i] != q[j] {
                continue;
            }
            let consecutive = if prev > NEG {
                prev + 100 + 40 + bonus(i)
            } else {
                NEG
            };
            let gapped = if run > NEG { run + 100 + bonus(i) } else { NEG };
            if consecutive >= gapped && consecutive > NEG {
                best[j][i] = consecutive;
                from[j][i] = i - 1;
            } else if gapped > NEG {
                best[j][i] = gapped;
                from[j][i] = run_at;
            }
        }
    }
    let (end, &top) = best[m - 1]
        .iter()
        .enumerate()
        .max_by_key(|(i, s)| (**s, std::cmp::Reverse(*i)))?;
    if top <= NEG {
        return None;
    }
    let mut positions = vec![0; m];
    let mut at = end;
    for j in (0..m).rev() {
        positions[j] = at;
        if j > 0 {
            at = from[j][at];
        }
    }
    // Shorter candidates win ties.
    let score = top - (n as i64) / 2;
    Some(FuzzyMatch { score, positions })
}

/// Exact matching, for people who find fuzzy results noisy: every word of
/// the query must appear whole in the candidate, in order, ignoring case
/// and accents. Matches in the file name, at word starts and in shorter
/// candidates come first.
pub fn exact(query: &str, candidate: &str, name_start: usize) -> Option<FuzzyMatch> {
    let words: Vec<Vec<char>> = query
        .split_whitespace()
        .map(|w| w.chars().map(fold_char).collect())
        .collect();
    if words.is_empty() {
        return Some(FuzzyMatch {
            score: 0,
            positions: Vec::new(),
        });
    }
    let chars: Vec<char> = candidate.chars().collect();
    let folded: Vec<char> = chars.iter().map(|&c| fold_char(c)).collect();
    let starts_word =
        |i: usize| is_boundary(if i == 0 { None } else { Some(chars[i - 1]) }, chars[i]);
    let mut at = 0;
    let mut score = 0i64;
    let mut positions = Vec::new();
    for w in &words {
        if at + w.len() > folded.len() {
            return None;
        }
        // Prefer a start of word, then the file name, then the first one.
        let start = (at..=folded.len() - w.len())
            .filter(|&i| folded[i..i + w.len()] == w[..])
            .max_by_key(|&i| (starts_word(i), i >= name_start, std::cmp::Reverse(i)))?;
        score += 100 * w.len() as i64;
        if starts_word(start) {
            score += 30;
        }
        if start >= name_start {
            score += 10;
            if start == name_start {
                score += 20;
            }
        }
        positions.extend(start..start + w.len());
        at = start + w.len();
    }
    score -= (folded.len() / 2) as i64;
    Some(FuzzyMatch { score, positions })
}

/// Character index where the file name starts in a vault path.
pub fn name_start(path: &str) -> usize {
    match path.rfind('/') {
        Some(i) => path[..=i].chars().count(),
        None => 0,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn prefilter_never_drops_a_match() {
        let cands = [
            "Projets/Réunion d'équipe",
            "d1/d6/d6/Note 058346",
            "Journal/2026-12-15",
            "CamelCase/ÉtéIndien",
            "img.png",
            "",
        ];
        let queries = [
            "",
            "reu",
            "réunion équipe",
            "nt5834",
            "d1/d6 note",
            "ete",
            "2026 15",
            "png",
            "zz",
            "  ",
        ];
        for exact in [false, true] {
            for q in queries {
                let f = Prefilter::new(q, exact);
                for c in cands {
                    let hit = if exact {
                        super::exact(q, c, name_start(c))
                    } else {
                        score(q, c, name_start(c))
                    };
                    if hit.is_some() {
                        assert!(f.may_match(&fold_key(c)), "{q:?} {c:?} exact={exact}");
                        assert!(f.may_match_raw(c), "{q:?} {c:?} exact={exact}");
                    }
                }
            }
        }
        assert!(!Prefilter::new("zz", false).may_match(&fold_key("Projets/Réunion")));
        assert!(!Prefilter::new("reunion zz", true).may_match(&fold_key("Projets/Réunion")));
        assert_eq!(fold_key("Été").chars().count(), 3);
    }

    fn s(q: &str, c: &str) -> Option<i64> {
        score(q, c, name_start(c)).map(|m| m.score)
    }

    #[test]
    fn matching_and_positions() {
        assert!(s("xyz", "abc").is_none());
        assert!(s("cba", "abc").is_none());
        let m = score("pln", "Projets/Plan.md", 8).unwrap();
        assert_eq!(m.positions, vec![8, 9, 11]);
        assert_eq!(
            score("ete", "Notes Été.md", 0).unwrap().positions,
            vec![6, 7, 8]
        );
        assert_eq!(score("", "x", 0).unwrap().score, 0);
        assert_eq!(score("a b", "a/b.md", 2).unwrap().positions, vec![0, 2]);
    }

    #[test]
    fn ranking() {
        // Word starts beat scattered letters.
        assert!(s("mn", "Meeting Notes.md") > s("mn", "commandment.md"));
        // Consecutive beats gapped.
        assert!(s("plan", "plan.md") > s("plan", "p-l-a-n.md"));
        // File name beats folder.
        assert!(s("idea", "x/ideas.md") > s("idea", "ideas/x.md"));
        // Shorter wins on equal matches.
        assert!(s("todo", "todo.md") > s("todo", "todo list for later.md"));
    }

    #[test]
    fn exact_words() {
        let e = |q: &str, c: &str| exact(q, c, name_start(c));
        assert!(e("mtng", "Meeting Notes").is_none());
        let m = e("note", "Projets/Meeting Notes").unwrap();
        assert_eq!(m.positions, vec![16, 17, 18, 19]);
        // Accents and case are ignored; words must come in order.
        assert!(e("ete reunion", "Été/Réunion du lundi").is_some());
        assert!(e("reunion ete", "Été/Réunion du lundi").is_none());
        // A word start in the file name beats a match inside a folder word.
        let a = e("plan", "Explanations/Plan").unwrap();
        assert_eq!(a.positions[0], 13);
        assert!(e("plan", "Plan").unwrap().score > a.score);
        assert_eq!(e("  ", "x").unwrap().score, 0);
        assert!(e("abc", "ab").is_none());
    }
}
