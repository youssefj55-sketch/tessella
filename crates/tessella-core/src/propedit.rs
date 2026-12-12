//! Minimal, byte-preserving edits of a note's frontmatter properties.
//!
//! Only the lines of the property being changed are rewritten; comments,
//! key order, quoting style and line endings of everything else stay as they
//! were. Every edit is checked by parsing the result again: if the YAML would
//! not read back with exactly the intended value, the edit is refused and the
//! text is left untouched.

use std::ops::Range;

use crate::parse::find_frontmatter;
use crate::props::{parse_yaml, to_yaml_fragment, PropValue};
use crate::Error;

/// One top-level `key: value` entry of the YAML block (offsets in the whole text).
#[derive(Debug, Clone)]
struct Entry {
    key: String,
    /// Byte range of the key token as written (quotes included).
    key_range: Range<usize>,
    /// The entry's lines, final line break included.
    range: Range<usize>,
}

fn line_ending(text: &str) -> &'static str {
    match text.find('\n') {
        Some(i) if i > 0 && text.as_bytes()[i - 1] == b'\r' => "\r\n",
        _ => "\n",
    }
}

/// Parse the key token at the start of a top-level line. Returns (key, token length).
fn key_token(line: &str) -> Option<(String, usize)> {
    let b = line.as_bytes();
    let (key, len) = match b.first()? {
        q @ (b'"' | b'\'') => {
            let mut out = String::new();
            let i;
            let chars: Vec<(usize, char)> = line.char_indices().collect();
            let mut k = 1;
            loop {
                let &(pos, c) = chars.get(k)?;
                if c as u32 == *q as u32 {
                    if *q == b'\'' && chars.get(k + 1).map(|x| x.1) == Some('\'') {
                        out.push('\'');
                        k += 2;
                        continue;
                    }
                    i = pos + 1;
                    break;
                }
                if *q == b'"' && c == '\\' {
                    let &(_, n) = chars.get(k + 1)?;
                    out.push(match n {
                        'n' => '\n',
                        't' => '\t',
                        other => other,
                    });
                    k += 2;
                    continue;
                }
                out.push(c);
                k += 1;
            }
            (out, i)
        }
        b'#' | b' ' | b'\t' | b'-' | b'?' | b'{' | b'[' => return None,
        _ => {
            let mut end = None;
            for (i, c) in line.char_indices() {
                if c == ':'
                    && line[i + 1..]
                        .chars()
                        .next()
                        .is_none_or(|n| n == ' ' || n == '\t' || n == '\r')
                {
                    end = Some(i);
                    break;
                }
            }
            let end = end?;
            (
                line[..end].trim_end().to_string(),
                line[..end].trim_end().len(),
            )
        }
    };
    // The token must be followed by optional spaces and a ':'.
    let rest = line[len..].trim_start_matches([' ', '\t']);
    rest.starts_with(':').then_some((key, len))
}

/// Top-level entries of the YAML in `text[yaml]`.
fn entries(text: &str, yaml: Range<usize>) -> Vec<Entry> {
    let mut out: Vec<Entry> = Vec::new();
    let mut pos = yaml.start;
    // End of the last non-blank, non-comment line that belongs to the current entry.
    let mut last_content_end = pos;
    let mut open = false;
    while pos < yaml.end {
        let nl = text[pos..yaml.end]
            .find('\n')
            .map(|i| pos + i + 1)
            .unwrap_or(yaml.end);
        let line = &text[pos..nl];
        let trimmed = line.trim_end_matches(['\r', '\n']);
        let is_blank = trimmed.trim().is_empty();
        let top_level = !is_blank && !trimmed.starts_with([' ', '\t']) && !trimmed.starts_with('-');
        if top_level {
            if open {
                if let Some(e) = out.last_mut() {
                    e.range.end = last_content_end;
                }
            }
            open = false;
            if trimmed.starts_with('#') {
                // A top-level comment ends the previous entry and belongs to none.
                pos = nl;
                continue;
            }
            if let Some((key, len)) = key_token(trimmed) {
                out.push(Entry {
                    key,
                    key_range: pos..pos + len,
                    range: pos..nl,
                });
                open = true;
            }
            last_content_end = nl;
        } else if !is_blank && !trimmed.trim_start().starts_with('#') {
            last_content_end = nl;
        }
        pos = nl;
    }
    if open {
        if let Some(e) = out.last_mut() {
            e.range.end = last_content_end;
        }
    }
    // Entries were pushed with range.end = nl and extended at the next top-level line;
    // make sure no entry ends before its own first line.
    for e in &mut out {
        if e.range.end < e.key_range.end {
            e.range.end = text[e.key_range.end..yaml.end]
                .find('\n')
                .map(|i| e.key_range.end + i + 1)
                .unwrap_or(yaml.end);
        }
    }
    out
}

fn find_entry<'a>(list: &'a [Entry], key: &str) -> Result<Option<&'a Entry>, Error> {
    let exact: Vec<&Entry> = list.iter().filter(|e| e.key == key).collect();
    if exact.len() > 1 {
        return Err(Error::Other(format!(
            "the property \"{key}\" appears twice; fix it by hand first"
        )));
    }
    if let Some(e) = exact.first() {
        return Ok(Some(e));
    }
    let lower = key.to_lowercase();
    let ci: Vec<&Entry> = list
        .iter()
        .filter(|e| e.key.to_lowercase() == lower)
        .collect();
    match ci.len() {
        0 => Ok(None),
        1 => Ok(Some(ci[0])),
        _ => Err(Error::Other(format!(
            "several properties are named like \"{key}\""
        ))),
    }
}

fn key_text(key: &str) -> String {
    let plain = !key.is_empty()
        && !key.starts_with(|c: char| "!&*-?:,[]{}#|>@`\"'% ".contains(c))
        && !key.contains(": ")
        && !key.contains(" #")
        && !key.ends_with([' ', ':'])
        && !key.contains(['\n', '\r', '\t']);
    if plain {
        key.to_string()
    } else {
        format!("\"{}\"", key.replace('\\', "\\\\").replace('"', "\\\""))
    }
}

fn entry_text(key_written: &str, v: &PropValue, nl: &str) -> String {
    let frag = to_yaml_fragment(v);
    let body = if frag.is_empty() {
        format!("{key_written}:")
    } else if frag.starts_with('\n') {
        format!("{key_written}:{frag}")
    } else {
        format!("{key_written}: {frag}")
    };
    format!("{}{nl}", body.replace('\n', nl))
}

fn same_value(a: &PropValue, b: &PropValue) -> bool {
    match (a, b) {
        (PropValue::Number(x), PropValue::Number(y)) => {
            x == y || (x - y).abs() <= f64::EPSILON * x.abs().max(1.0)
        }
        (PropValue::List(x), PropValue::List(y)) => {
            x.len() == y.len() && x.iter().zip(y).all(|(a, b)| same_value(a, b))
        }
        _ => a == b,
    }
}

fn verify(
    text: &str,
    key: &str,
    want: Option<&PropValue>,
    others: &[(String, PropValue)],
) -> Result<(), Error> {
    let props = match find_frontmatter(text) {
        Some((_, y)) => {
            let (props, err) = parse_yaml(&text[y]);
            if let Some(e) = err {
                return Err(Error::Other(format!(
                    "edit refused, the result would not be valid YAML: {e}"
                )));
            }
            props
        }
        None => Vec::new(),
    };
    let got = props.iter().find(|(k, _)| k == key).map(|(_, v)| v);
    let ok = match (got, want) {
        (Some(g), Some(w)) => same_value(g, w),
        (None, None) => true,
        _ => false,
    };
    let others_ok = others
        .iter()
        .all(|(k, v)| props.iter().any(|(k2, v2)| k2 == k && same_value(v, v2)));
    if ok && others_ok {
        Ok(())
    } else {
        Err(Error::Other(
            "edit refused, the frontmatter would not read back as intended".into(),
        ))
    }
}

type FmRanges = Option<(Range<usize>, Range<usize>)>;

fn existing_props(text: &str) -> Result<(FmRanges, Vec<(String, PropValue)>), Error> {
    match find_frontmatter(text) {
        None => Ok((None, Vec::new())),
        Some((whole, yaml)) => {
            let (props, err) = parse_yaml(&text[yaml.clone()]);
            if let Some(e) = err {
                return Err(Error::Other(format!(
                    "the frontmatter is not valid YAML ({e}); fix it by hand first"
                )));
            }
            Ok((Some((whole, yaml)), props))
        }
    }
}

/// Set (`Some`) or remove (`None`) a property. Returns the new text; the
/// input is returned unchanged when there is nothing to do.
pub fn set_property(text: &str, key: &str, value: Option<&PropValue>) -> Result<String, Error> {
    if key.trim().is_empty() {
        return Err(Error::Other("a property needs a name".into()));
    }
    let nl = line_ending(text);
    let (fm, props) = existing_props(text)?;
    let new_text = match fm {
        None => {
            let Some(v) = value else {
                return Ok(text.to_string());
            };
            let bom = if text.starts_with('\u{feff}') {
                "\u{feff}"
            } else {
                ""
            };
            format!(
                "{bom}---{nl}{}---{nl}{}",
                entry_text(&key_text(key), v, nl),
                &text[bom.len()..]
            )
        }
        Some((_, yaml)) => {
            let list = entries(text, yaml.clone());
            let found = find_entry(&list, key)?;
            match (found, value) {
                (None, None) => return Ok(text.to_string()),
                (Some(e), None) => format!("{}{}", &text[..e.range.start], &text[e.range.end..]),
                (Some(e), Some(v)) => {
                    let written = &text[e.key_range.clone()];
                    format!(
                        "{}{}{}",
                        &text[..e.range.start],
                        entry_text(written, v, nl),
                        &text[e.range.end..]
                    )
                }
                (None, Some(v)) => {
                    // Append after the last entry's content, before trailing blank lines/comments.
                    let at = list
                        .last()
                        .map(|e| e.range.end)
                        .unwrap_or(yaml.start)
                        .max(yaml.start);
                    let at = if list.is_empty() { yaml.end } else { at };
                    let needs_nl = at > 0 && !text[..at].ends_with('\n');
                    format!(
                        "{}{}{}{}",
                        &text[..at],
                        if needs_nl { nl } else { "" },
                        entry_text(&key_text(key), v, nl),
                        &text[at..]
                    )
                }
            }
        }
    };
    // The real key as stored (an existing case-insensitive match keeps its spelling).
    let real_key = match find_frontmatter(text) {
        Some((_, y)) => find_entry(&entries(text, y), key)?
            .map(|e| e.key.clone())
            .unwrap_or_else(|| key.to_string()),
        None => key.to_string(),
    };
    let others: Vec<(String, PropValue)> =
        props.into_iter().filter(|(k, _)| *k != real_key).collect();
    verify(&new_text, &real_key, value, &others)?;
    Ok(new_text)
}

/// Rename a property key in place, keeping its value lines untouched.
pub fn rename_property(text: &str, old: &str, new: &str) -> Result<String, Error> {
    if new.trim().is_empty() {
        return Err(Error::Other("a property needs a name".into()));
    }
    let (fm, props) = existing_props(text)?;
    let Some((_, yaml)) = fm else {
        return Ok(text.to_string());
    };
    let list = entries(text, yaml);
    let Some(e) = find_entry(&list, old)? else {
        return Ok(text.to_string());
    };
    if e.key != new && list.iter().any(|o| o.key == new) {
        return Err(Error::Exists(new.to_string()));
    }
    let new_text = format!(
        "{}{}{}",
        &text[..e.key_range.start],
        key_text(new),
        &text[e.key_range.end..]
    );
    let value = props
        .iter()
        .find(|(k, _)| *k == e.key)
        .map(|(_, v)| v.clone());
    let others: Vec<(String, PropValue)> = props.into_iter().filter(|(k, _)| *k != e.key).collect();
    verify(&new_text, new, value.as_ref(), &others)?;
    Ok(new_text)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn t(s: &str) -> PropValue {
        PropValue::Text(s.into())
    }

    #[test]
    fn replace_keeps_everything_else() {
        let src = "---\n# a comment\ntitle: 'My: note'   # keep\nstatus: draft\ntags:\n  - a\n  - b\n\nscore: 3\n---\nbody [[x]]\n";
        let out = set_property(src, "status", Some(&t("done"))).unwrap();
        assert_eq!(out, src.replace("status: draft\n", "status: done\n"));
        let out = set_property(src, "tags", Some(&PropValue::List(vec![t("c")]))).unwrap();
        assert_eq!(out, src.replace("tags:\n  - a\n  - b\n", "tags:\n  - c\n"));
        let out = set_property(src, "Score", Some(&PropValue::Number(4.5))).unwrap();
        assert!(out.contains("\nscore: 4.5\n"), "{out}");
    }

    #[test]
    fn add_and_remove() {
        let src = "---\na: 1\n---\nbody\n";
        let out = set_property(src, "b", Some(&t("x y"))).unwrap();
        assert_eq!(out, "---\na: 1\nb: x y\n---\nbody\n");
        assert_eq!(set_property(&out, "b", None).unwrap(), src);
        assert_eq!(set_property(src, "missing", None).unwrap(), src);
        let none = "body only\n";
        let added = set_property(none, "due date", Some(&t("2026-12-24"))).unwrap();
        assert_eq!(added, "---\ndue date: 2026-12-24\n---\nbody only\n");
        let crlf = "\u{feff}line\r\nnext\r\n";
        assert_eq!(
            set_property(crlf, "k", Some(&PropValue::Bool(true))).unwrap(),
            "\u{feff}---\r\nk: true\r\n---\r\nline\r\nnext\r\n"
        );
        let empty_fm = "---\n---\nx";
        assert_eq!(
            set_property(empty_fm, "a", Some(&t("v"))).unwrap(),
            "---\na: v\n---\nx"
        );
        let no_trailing = "---\na: 1\n# end\n---\n";
        assert_eq!(
            set_property(no_trailing, "b", Some(&PropValue::Null)).unwrap(),
            "---\na: 1\nb:\n# end\n---\n"
        );
    }

    #[test]
    fn tricky_values_are_quoted_and_verified() {
        let src = "---\nx: 1\n---\n";
        for v in [
            "yes",
            "12",
            "a: b",
            "#tag",
            "- dash",
            "line\nbreak",
            "\"q\"",
            "",
            "2026-01-01",
        ] {
            let out = set_property(src, "x", Some(&t(v))).unwrap();
            let (_, y) = find_frontmatter(&out).unwrap();
            let (p, e) = parse_yaml(&out[y]);
            assert!(e.is_none());
            assert_eq!(p[0].1, t(v), "{v} -> {out}");
        }
        let out = set_property(src, "weird: key", Some(&t("v"))).unwrap();
        assert!(out.contains("\"weird: key\": v"));
        assert_eq!(set_property(&out, "weird: key", None).unwrap(), src);
    }

    #[test]
    fn refuses_broken_or_ambiguous_yaml() {
        assert!(set_property("---\na: [1\n---\n", "a", Some(&t("x"))).is_err());
        assert!(set_property("---\na: 1\na: 2\n---\n", "a", Some(&t("x"))).is_err());
        assert!(set_property("---\nA: 1\na: 2\n---\n", "a", Some(&t("x"))).is_ok());
    }

    #[test]
    fn rename_key_only() {
        let src = "---\n\"old key\": [1, 2]   # c\nother: x\n---\n";
        let out = rename_property(src, "old key", "new").unwrap();
        assert_eq!(out, "---\nnew: [1, 2]   # c\nother: x\n---\n");
        assert!(matches!(
            rename_property(src, "old key", "other"),
            Err(Error::Exists(_))
        ));
        assert_eq!(rename_property(src, "nope", "x").unwrap(), src);
    }

    #[test]
    fn key_tokens() {
        assert_eq!(key_token("a: 1"), Some(("a".into(), 1)));
        assert_eq!(key_token("url: http://x"), Some(("url".into(), 3)));
        assert_eq!(key_token("'it''s': 1"), Some(("it's".into(), 7)));
        assert_eq!(key_token("\"a\\\"b\" : 1"), Some(("a\"b".into(), 6)));
        assert_eq!(key_token("- item"), None);
        assert_eq!(key_token("http://x"), None);
    }
}
