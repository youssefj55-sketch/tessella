//! Note properties (YAML frontmatter) and their typed values.

use serde::{Deserialize, Serialize};
use yaml_rust2::{Yaml, YamlLoader};

/// A property value. Dates are kept as text; `kind()` reports their type.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "t", content = "v")]
pub enum PropValue {
    Null,
    Bool(bool),
    Number(f64),
    Text(String),
    List(Vec<PropValue>),
    Map(Vec<(String, PropValue)>),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum PropKind {
    Null,
    Checkbox,
    Number,
    Text,
    Date,
    DateTime,
    List,
    Map,
}

pub fn is_date(s: &str) -> bool {
    let b = s.as_bytes();
    b.len() == 10
        && b[4] == b'-'
        && b[7] == b'-'
        && b.iter()
            .enumerate()
            .all(|(i, c)| i == 4 || i == 7 || c.is_ascii_digit())
}

pub fn is_datetime(s: &str) -> bool {
    s.len() >= 16
        && is_date(&s[..10])
        && matches!(s.as_bytes()[10], b'T' | b' ')
        && s.as_bytes()[13] == b':'
}

impl PropValue {
    pub fn kind(&self) -> PropKind {
        match self {
            PropValue::Null => PropKind::Null,
            PropValue::Bool(_) => PropKind::Checkbox,
            PropValue::Number(_) => PropKind::Number,
            PropValue::Text(s) if is_datetime(s) => PropKind::DateTime,
            PropValue::Text(s) if is_date(s) => PropKind::Date,
            PropValue::Text(_) => PropKind::Text,
            PropValue::List(_) => PropKind::List,
            PropValue::Map(_) => PropKind::Map,
        }
    }

    /// Text used for search and display.
    pub fn display(&self) -> String {
        match self {
            PropValue::Null => String::new(),
            PropValue::Bool(b) => b.to_string(),
            PropValue::Number(n) => fmt_num(*n),
            PropValue::Text(s) => s.clone(),
            PropValue::List(v) => v.iter().map(|x| x.display()).collect::<Vec<_>>().join(", "),
            PropValue::Map(m) => m
                .iter()
                .map(|(k, v)| format!("{k}: {}", v.display()))
                .collect::<Vec<_>>()
                .join(", "),
        }
    }

    pub fn as_f64(&self) -> Option<f64> {
        match self {
            PropValue::Number(n) => Some(*n),
            PropValue::Text(s) => s.trim().parse().ok(),
            PropValue::Bool(b) => Some(if *b { 1.0 } else { 0.0 }),
            _ => None,
        }
    }

    pub fn is_empty(&self) -> bool {
        match self {
            PropValue::Null => true,
            PropValue::Text(s) => s.is_empty(),
            PropValue::List(v) => v.is_empty(),
            PropValue::Map(m) => m.is_empty(),
            _ => false,
        }
    }

    /// JSON view used by the UI and query results.
    pub fn to_json(&self) -> serde_json::Value {
        use serde_json::Value as J;
        match self {
            PropValue::Null => J::Null,
            PropValue::Bool(b) => J::Bool(*b),
            PropValue::Number(n) => serde_json::Number::from_f64(*n)
                .map(J::Number)
                .unwrap_or(J::Null),
            PropValue::Text(s) => J::String(s.clone()),
            PropValue::List(v) => J::Array(v.iter().map(|x| x.to_json()).collect()),
            PropValue::Map(m) => {
                J::Object(m.iter().map(|(k, v)| (k.clone(), v.to_json())).collect())
            }
        }
    }
}

pub fn fmt_num(n: f64) -> String {
    if n.fract() == 0.0 && n.abs() < 1e15 {
        format!("{}", n as i64)
    } else {
        format!("{n}")
    }
}

fn from_yaml(y: &Yaml) -> PropValue {
    match y {
        Yaml::Null | Yaml::BadValue => PropValue::Null,
        Yaml::Boolean(b) => PropValue::Bool(*b),
        Yaml::Integer(i) => PropValue::Number(*i as f64),
        Yaml::Real(r) => r
            .parse()
            .map(PropValue::Number)
            .unwrap_or_else(|_| PropValue::Text(r.clone())),
        Yaml::String(s) => PropValue::Text(s.clone()),
        Yaml::Array(a) => PropValue::List(a.iter().map(from_yaml).collect()),
        Yaml::Hash(h) => {
            PropValue::Map(h.iter().map(|(k, v)| (yaml_key(k), from_yaml(v))).collect())
        }
        Yaml::Alias(_) => PropValue::Null,
    }
}

fn yaml_key(k: &Yaml) -> String {
    match k {
        Yaml::String(s) => s.clone(),
        Yaml::Integer(i) => i.to_string(),
        Yaml::Real(r) => r.clone(),
        Yaml::Boolean(b) => b.to_string(),
        _ => String::new(),
    }
}

/// Parse the YAML between the frontmatter fences. On error, returns no
/// properties and the error message (the file is never rewritten).
pub fn parse_yaml(yaml: &str) -> (Vec<(String, PropValue)>, Option<String>) {
    if yaml.trim().is_empty() {
        return (Vec::new(), None);
    }
    match YamlLoader::load_from_str(yaml) {
        Ok(docs) => match docs.into_iter().next() {
            Some(Yaml::Hash(h)) => (
                h.iter().map(|(k, v)| (yaml_key(k), from_yaml(v))).collect(),
                None,
            ),
            Some(Yaml::Null) | None => (Vec::new(), None),
            Some(_) => (Vec::new(), Some("frontmatter is not a mapping".into())),
        },
        Err(e) => (Vec::new(), Some(e.to_string())),
    }
}

/// Interpret a value as a list of strings: `[a, b]`, `"a, b"` or `"a b"` (tags).
pub fn as_string_list(v: &PropValue) -> Vec<String> {
    match v {
        PropValue::List(items) => items
            .iter()
            .filter(|i| !i.is_empty())
            .map(|i| i.display())
            .collect(),
        PropValue::Text(s) => s
            .split(|c: char| c == ',' || c.is_whitespace())
            .filter(|p| !p.is_empty())
            .map(|p| p.to_string())
            .collect(),
        PropValue::Null => Vec::new(),
        other => vec![other.display()],
    }
}

/// Aliases: unlike tags, a plain string is one alias (spaces allowed).
pub fn as_alias_list(v: &PropValue) -> Vec<String> {
    match v {
        PropValue::List(items) => items
            .iter()
            .filter(|i| !i.is_empty())
            .map(|i| i.display())
            .collect(),
        PropValue::Text(s) if !s.trim().is_empty() => vec![s.trim().to_string()],
        _ => Vec::new(),
    }
}

/// Render a value as a YAML scalar/flow fragment for minimal in-place edits.
pub fn to_yaml_fragment(v: &PropValue) -> String {
    match v {
        PropValue::Null => String::new(),
        PropValue::Bool(b) => b.to_string(),
        PropValue::Number(n) => fmt_num(*n),
        PropValue::Text(s) => yaml_quote(s),
        PropValue::List(items) => {
            if items.is_empty() {
                "[]".into()
            } else {
                let mut out = String::new();
                for i in items {
                    out.push_str("\n  - ");
                    out.push_str(&to_yaml_fragment(i));
                }
                out
            }
        }
        PropValue::Map(m) => {
            let inner: Vec<String> = m
                .iter()
                .map(|(k, v)| format!("{}: {}", yaml_quote(k), to_yaml_fragment(v)))
                .collect();
            format!("{{{}}}", inner.join(", "))
        }
    }
}

pub(crate) fn yaml_quote(s: &str) -> String {
    // Plain style only for unambiguous text; everything else is double-quoted.
    let safe_char = |c: char| c.is_alphanumeric() || " .-_/,()+'&@!?".contains(c);
    let plain = !s.is_empty()
        && s.chars().all(safe_char)
        && s.starts_with(char::is_alphanumeric)
        && !s.ends_with(' ')
        && !matches!(
            s.to_ascii_lowercase().as_str(),
            "true"
                | "false"
                | "null"
                | "yes"
                | "no"
                | "~"
                | "on"
                | "off"
                | "y"
                | "n"
                | ".nan"
                | ".inf"
                | "-.inf"
                | "+.inf"
        )
        && s.parse::<f64>().is_err()
        && !s.starts_with(|c: char| c.is_ascii_digit() || c == '.' || c == '+');
    if plain || is_date(s) {
        return s.to_string();
    }
    let mut out = String::with_capacity(s.len() + 2);
    out.push('"');
    for c in s.chars() {
        match c {
            '\\' => out.push_str("\\\\"),
            '"' => out.push_str("\\\""),
            '\n' => out.push_str("\\n"),
            '\t' => out.push_str("\\t"),
            '\r' => out.push_str("\\r"),
            c if c.is_control() || matches!(c, '\u{2028}' | '\u{2029}' | '\u{feff}') => {
                out.push_str(&format!("\\u{:04X}", c as u32));
            }
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_types() {
        let (p, e) =
            parse_yaml("a: 1\nb: true\nc: 2026-01-02\nd: [x, y]\ne:\nf: hi\ng: 1.5\nh: {k: v}");
        assert!(e.is_none());
        let kinds: Vec<_> = p.iter().map(|(_, v)| v.kind()).collect();
        assert_eq!(
            kinds,
            vec![
                PropKind::Number,
                PropKind::Checkbox,
                PropKind::Date,
                PropKind::List,
                PropKind::Null,
                PropKind::Text,
                PropKind::Number,
                PropKind::Map
            ]
        );
        assert_eq!(p[3].1.display(), "x, y");
        assert_eq!(p[7].1.to_json(), serde_json::json!({"k":"v"}));
    }

    #[test]
    fn bad_yaml_reports_error() {
        let (p, e) = parse_yaml("a: [unclosed");
        assert!(p.is_empty());
        assert!(e.is_some());
        let (_, e) = parse_yaml("- just\n- a list");
        assert!(e.is_some());
    }

    #[test]
    fn lists() {
        assert_eq!(
            as_string_list(&PropValue::Text("a, b c".into())),
            vec!["a", "b", "c"]
        );
        assert_eq!(
            as_alias_list(&PropValue::Text("My Alias".into())),
            vec!["My Alias"]
        );
        assert_eq!(as_alias_list(&PropValue::Null), Vec::<String>::new());
    }

    #[test]
    fn yaml_fragments_roundtrip() {
        for v in [
            PropValue::Text("hello world".into()),
            PropValue::Text("true".into()),
            PropValue::Text("a: b".into()),
            PropValue::Text("42".into()),
            PropValue::Text("2026-01-01".into()),
            PropValue::Number(3.5),
            PropValue::Bool(false),
            PropValue::List(vec![PropValue::Text("x".into()), PropValue::Number(2.0)]),
        ] {
            let y = format!("k: {}", to_yaml_fragment(&v));
            let (p, e) = parse_yaml(&y);
            assert!(e.is_none(), "{y}");
            assert_eq!(p[0].1, v, "{y}");
        }
    }

    #[test]
    fn datetime() {
        assert!(is_datetime("2026-01-01T10:00"));
        assert!(!is_datetime("2026-01-01"));
        assert_eq!(
            PropValue::Text("2026-01-01 10:30".into()).kind(),
            PropKind::DateTime
        );
        assert_eq!(fmt_num(2.0), "2");
        assert_eq!(PropValue::Text(" 4 ".into()).as_f64(), Some(4.0));
    }
}
