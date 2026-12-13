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
}
