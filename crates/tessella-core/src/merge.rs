//! Three-way merge used when a file changes on disk while it has unsaved
//! edits, and by sync. Nothing is ever dropped: a conflicting merge keeps both
//! sides between conflict markers, and callers also keep each side in history.

use serde::Serialize;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", content = "text", rename_all = "lowercase")]
pub enum MergeResult {
    /// Both sides' changes applied.
    Clean(String),
    /// Overlapping changes; the text holds both sides between markers.
    Conflict(String),
}

impl MergeResult {
    pub fn text(&self) -> &str {
        match self {
            MergeResult::Clean(s) | MergeResult::Conflict(s) => s,
        }
    }

    pub fn is_clean(&self) -> bool {
        matches!(self, MergeResult::Clean(_))
    }
}

/// Merge `ours` and `theirs`, both derived from `base`.
pub fn merge3(base: &str, ours: &str, theirs: &str) -> MergeResult {
    if ours == theirs {
        return MergeResult::Clean(ours.to_string());
    }
    if base == ours {
        return MergeResult::Clean(theirs.to_string());
    }
    if base == theirs {
        return MergeResult::Clean(ours.to_string());
    }
    // Line-based merge works on lines ending with '\n'; make the last line comparable.
    let fix = |s: &str| {
        if s.is_empty() || s.ends_with('\n') {
            (s.to_string(), false)
        } else {
            (format!("{s}\n"), true)
        }
    };
    let (b, _) = fix(base);
    let (o, o_added) = fix(ours);
    let (t, t_added) = fix(theirs);
    let strip = |mut s: String| {
        if o_added && t_added && s.ends_with('\n') {
            s.pop();
        }
        s
    };
    let mut opts = diffy::MergeOptions::new();
    opts.set_conflict_style(diffy::ConflictStyle::Diff3);
    match opts.merge(&b, &o, &t) {
        Ok(m) => MergeResult::Clean(strip(m)),
        Err(c) => MergeResult::Conflict(strip(c)),
    }
}

/// File name for a conflict copy: `Note (conflict 2026-12-12 1530).md`.
pub fn conflict_copy_name(path: &str, stamp: &str) -> String {
    let (stem, ext) = crate::vault::split_ext(path);
    if ext.is_empty() {
        format!("{stem} (conflict {stamp})")
    } else {
        format!("{stem} (conflict {stamp}){ext}")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn clean_merges() {
        let base = "a\nb\nc\nd\n";
        let ours = "A\nb\nc\nd\n";
        let theirs = "a\nb\nc\nD\n";
        assert_eq!(
            merge3(base, ours, theirs),
            MergeResult::Clean("A\nb\nc\nD\n".into())
        );
        assert_eq!(merge3(base, base, theirs).text(), theirs);
        assert_eq!(merge3(base, ours, base).text(), ours);
        assert_eq!(merge3(base, ours, ours).text(), ours);
        // no trailing newline on either side
        assert_eq!(
            merge3("x\nm\ny", "X\nm\ny", "x\nm\nY"),
            MergeResult::Clean("X\nm\nY".into())
        );
    }

    #[test]
    fn conflicts_keep_both_sides() {
        let r = merge3("a\nb\n", "a\nmine\n", "a\ntheirs\n");
        assert!(!r.is_clean());
        assert!(
            r.text().contains("mine")
                && r.text().contains("theirs")
                && r.text().contains("<<<<<<<")
        );
    }

    #[test]
    fn copy_names() {
        assert_eq!(
            conflict_copy_name("dir/Note.md", "2026-12-12 1530"),
            "dir/Note (conflict 2026-12-12 1530).md"
        );
        assert_eq!(conflict_copy_name("README", "x"), "README (conflict x)");
    }
}
