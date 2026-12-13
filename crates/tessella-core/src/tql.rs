//! TQL, Tessella's query language for notes, properties and tasks.
//!
//! ```text
//! TABLE statut, échéance AS "Pour le", file.mday
//! FROM #projet AND "Travail"
//! WHERE statut != "fini" AND échéance <= today() + 7d
//! SORT échéance ASC
//! GROUP BY statut
//! LIMIT 50
//! ```
//!
//! * `TABLE [WITHOUT ID] expr [AS "name"], …`, `LIST [expr]` or `TASK`.
//! * `FROM` sources: `#tag`, `"folder"`, `[[Note]]` (notes linking to it),
//!   `outgoing([[Note]])`, `search("query")` (the search language), combined
//!   with `AND`, `OR`, `NOT`/`-` and parentheses.
//! * `WHERE`, `SORT expr [ASC|DESC], …`, `GROUP BY expr [ASC|DESC]`, `LIMIT n`, in any order.
//! * Expressions: properties by name (`prop("with spaces")` for any name,
//!   `a.b` into a map), `file.*` fields, `this.*` for the note holding the
//!   query, literals (`"text"`, `12`, `true`, `null`, `2026-12-31`, `7d`,
//!   `[[Note]]`), `+ - * /`, comparisons, `contains`, `AND`/`OR`/`NOT` and
//!   functions (see [`call`]).
//! * In `TASK` queries the task's own fields come first: `text`, `status`,
//!   `completed`, `due`, `scheduled`, `start`, `done`, `priority`, `line`,
//!   `tags` (also as `task.*`).
//!
//! Evaluation never panics and never touches the disk: everything comes from
//! the index. Text comparisons ignore case.

use std::cmp::Ordering;
use std::collections::{HashMap, HashSet};

use serde::Serialize;

use crate::index::FileId;
use crate::index::{Index, NoteEntry};
use crate::normalize::fold;
use crate::parse::{self, LinkKind};
use crate::props::PropValue;
use crate::query;
use crate::Error;

const DAY_MS: i64 = 86_400_000;

// ------------------------------------------------------------------ values

#[derive(Debug, Clone, PartialEq)]
pub enum Value {
    Null,
    Bool(bool),
    Number(f64),
    Text(String),
    /// Milliseconds since 1970-01-01 in local wall-clock time; `time` is
    /// false for a plain date.
    Date {
        ms: i64,
        time: bool,
    },
    Duration(i64),
    List(Vec<Value>),
    Link {
        path: String,
        display: String,
    },
}

impl Serialize for Value {
    fn serialize<S: serde::Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        use serde::ser::SerializeMap;
        let mut m = s.serialize_map(Some(2))?;
        match self {
            Value::Null => m.serialize_entry("t", "Null")?,
            Value::Bool(b) => {
                m.serialize_entry("t", "Bool")?;
                m.serialize_entry("v", b)?;
            }
            Value::Number(n) => {
                m.serialize_entry("t", "Number")?;
                m.serialize_entry("v", &format_number(*n))?;
            }
            Value::Text(t) => {
                m.serialize_entry("t", "Text")?;
                m.serialize_entry("v", t)?;
            }
            Value::Date { .. } => {
                m.serialize_entry("t", "Date")?;
                m.serialize_entry("v", &self.to_text())?;
            }
            Value::Duration(_) => {
                m.serialize_entry("t", "Duration")?;
                m.serialize_entry("v", &self.to_text())?;
            }
            Value::List(l) => {
                m.serialize_entry("t", "List")?;
                m.serialize_entry("v", l)?;
            }
            Value::Link { path, display } => {
                m.serialize_entry("t", "Link")?;
                m.serialize_entry("v", &[path, display])?;
            }
        }
        m.end()
    }
}

fn format_number(n: f64) -> String {
    if n.is_finite() && n.fract() == 0.0 && n.abs() < 1e15 {
        format!("{}", n as i64)
    } else {
        let s = format!("{:.6}", n);
        s.trim_end_matches('0').trim_end_matches('.').to_string()
    }
}

use crate::periodic::{civil_from_days, days_from_civil};

/// Parses `YYYY-MM-DD`, optionally followed by `THH:MM[:SS]` (or a space),
/// with an optional trailing `Z` or offset, which is ignored: wall-clock time.
pub fn parse_date(s: &str) -> Option<Value> {
    let s = s.trim();
    let b = s.as_bytes();
    if b.len() < 10 || b[4] != b'-' || b[7] != b'-' {
        return None;
    }
    let num = |r: std::ops::Range<usize>| -> Option<i64> {
        let t = s.get(r)?;
        t.bytes()
            .all(|c| c.is_ascii_digit())
            .then(|| t.parse().ok())?
    };
    let (y, mo, d) = (num(0..4)?, num(5..7)? as u32, num(8..10)? as u32);
    if !(1..=12).contains(&mo) || d == 0 || d > 31 {
        return None;
    }
    let days = days_from_civil(y, mo, d);
    // Reject 2026-02-31 and the like.
    if civil_from_days(days) != (y, mo, d) {
        return None;
    }
    if b.len() == 10 {
        return Some(Value::Date {
            ms: days * DAY_MS,
            time: false,
        });
    }
    if b[10] != b'T' && b[10] != b' ' {
        return None;
    }
    let h = num(11..13)?;
    if b.get(13) != Some(&b':') {
        return None;
    }
    let mi = num(14..16)?;
    let sec = if b.get(16) == Some(&b':') {
        num(17..19)?
    } else {
        0
    };
    if h > 23 || mi > 59 || sec > 60 {
        return None;
    }
    Some(Value::Date {
        ms: days * DAY_MS + (h * 3600 + mi * 60 + sec) * 1000,
        time: true,
    })
}

fn parse_duration(s: &str) -> Option<i64> {
    let s = s.trim();
    let split = s.find(|c: char| !c.is_ascii_digit() && c != '.')?;
    let n: f64 = s[..split].parse().ok()?;
    let unit = s[split..].trim().to_lowercase();
    let ms = match unit.as_str() {
        "s" | "sec" | "secs" | "second" | "seconds" => 1000.0,
        "min" | "mins" | "minute" | "minutes" => 60_000.0,
        "h" | "hr" | "hrs" | "hour" | "hours" => 3_600_000.0,
        "d" | "day" | "days" | "j" | "jour" | "jours" => DAY_MS as f64,
        "w" | "wk" | "week" | "weeks" | "sem" | "semaine" | "semaines" => 7.0 * DAY_MS as f64,
        "mo" | "month" | "months" | "mois" => 30.0 * DAY_MS as f64,
        "y" | "yr" | "year" | "years" | "an" | "ans" => 365.0 * DAY_MS as f64,
        _ => return None,
    };
    Some((n * ms) as i64)
}

impl Value {
    pub fn to_text(&self) -> String {
        match self {
            Value::Null => String::new(),
            Value::Bool(b) => b.to_string(),
            Value::Number(n) => format_number(*n),
            Value::Text(t) => t.clone(),
            Value::Date { ms, time } => {
                let days = ms.div_euclid(DAY_MS);
                let (y, m, d) = civil_from_days(days);
                if *time {
                    let rem = ms.rem_euclid(DAY_MS) / 1000;
                    format!(
                        "{y:04}-{m:02}-{d:02}T{:02}:{:02}",
                        rem / 3600,
                        rem % 3600 / 60
                    )
                } else {
                    format!("{y:04}-{m:02}-{d:02}")
                }
            }
            Value::Duration(ms) => {
                let neg = *ms < 0;
                let mut left = ms.unsigned_abs() / 1000;
                let mut parts = Vec::new();
                for (unit, secs) in [("d", 86_400u64), ("h", 3600), ("min", 60), ("s", 1)] {
                    if left >= secs {
                        parts.push(format!("{}{unit}", left / secs));
                        left %= secs;
                    }
                }
                if parts.is_empty() {
                    parts.push("0s".into());
                }
                format!("{}{}", if neg { "-" } else { "" }, parts.join(" "))
            }
            Value::List(l) => l.iter().map(Value::to_text).collect::<Vec<_>>().join(", "),
            Value::Link { display, .. } => display.clone(),
        }
    }

    fn truthy(&self) -> bool {
        match self {
            Value::Null => false,
            Value::Bool(b) => *b,
            Value::Number(n) => *n != 0.0 && !n.is_nan(),
            Value::Text(t) => !t.is_empty(),
            Value::List(l) => !l.is_empty(),
            Value::Duration(d) => *d != 0,
            Value::Date { .. } | Value::Link { .. } => true,
        }
    }

    fn as_number(&self) -> Option<f64> {
        match self {
            Value::Number(n) => Some(*n),
            Value::Text(t) => t.trim().parse().ok(),
            Value::Bool(b) => Some(if *b { 1.0 } else { 0.0 }),
            _ => None,
        }
    }

    fn as_date(&self) -> Option<i64> {
        match self {
            Value::Date { ms, .. } => Some(*ms),
            Value::Text(t) => match parse_date(t) {
                Some(Value::Date { ms, .. }) => Some(ms),
                _ => None,
            },
            _ => None,
        }
    }

    fn rank(&self) -> u8 {
        match self {
            Value::Null => 0,
            Value::Bool(_) => 1,
            Value::Number(_) => 2,
            Value::Duration(_) => 3,
            Value::Date { .. } => 4,
            Value::Text(_) | Value::Link { .. } => 5,
            Value::List(_) => 6,
        }
    }
}

fn from_prop(v: &PropValue) -> Value {
    match v {
        PropValue::Null => Value::Null,
        PropValue::Bool(b) => Value::Bool(*b),
        PropValue::Number(n) => Value::Number(*n),
        PropValue::Text(t) => parse_date(t).unwrap_or_else(|| Value::Text(t.clone())),
        PropValue::List(l) => Value::List(l.iter().map(from_prop).collect()),
        PropValue::Map(m) => Value::List(
            m.iter()
                .map(|(k, v)| Value::Text(format!("{k}: {}", from_prop(v).to_text())))
                .collect(),
        ),
    }
}

/// Total order used by comparisons and sorting. Text ignores case; values of
/// different kinds are converted when that makes sense (a date written as
/// text, a number written as text), otherwise ordered by kind.
pub fn compare(a: &Value, b: &Value) -> Ordering {
    use Value::*;
    match (a, b) {
        (Null, Null) => Ordering::Equal,
        (Number(x), Number(y)) => x.partial_cmp(y).unwrap_or(Ordering::Equal),
        (Duration(x), Duration(y)) => x.cmp(y),
        (Date { ms: x, .. }, Date { ms: y, .. }) => x.cmp(y),
        (Bool(x), Bool(y)) => x.cmp(y),
        (List(x), List(y)) => {
            for (p, q) in x.iter().zip(y) {
                let c = compare(p, q);
                if c != Ordering::Equal {
                    return c;
                }
            }
            x.len().cmp(&y.len())
        }
        (Link { path: p, .. }, Link { path: q, .. }) => p.cmp(q),
        (Link { path, display }, Text(t)) => link_vs_text(path, display, t),
        (Text(t), Link { path, display }) => link_vs_text(path, display, t).reverse(),
        (Date { ms, .. }, other) | (other, Date { ms, .. }) if other.as_date().is_some() => {
            let o = other.as_date().unwrap_or_default();
            if matches!(a, Date { .. }) {
                ms.cmp(&o)
            } else {
                o.cmp(ms)
            }
        }
        (Number(n), Text(t)) if t.trim().parse::<f64>().is_ok() => n
            .partial_cmp(&t.trim().parse::<f64>().unwrap_or_default())
            .unwrap_or(Ordering::Equal),
        (Text(t), Number(n)) if t.trim().parse::<f64>().is_ok() => t
            .trim()
            .parse::<f64>()
            .unwrap_or_default()
            .partial_cmp(n)
            .unwrap_or(Ordering::Equal),
        (Text(x), Text(y)) => text_cmp(x, y),
        _ => a.rank().cmp(&b.rank()),
    }
}

fn link_vs_text(path: &str, display: &str, t: &str) -> Ordering {
    let f = fold(t);
    let stem = crate::vault::split_ext(path).0;
    let name = stem.rsplit('/').next().unwrap_or(stem);
    if fold(path) == f || fold(stem) == f || fold(name) == f || fold(display) == f {
        Ordering::Equal
    } else {
        fold(display).cmp(&f)
    }
}

/// Case- and accent-insensitive natural order, without allocating for ASCII.
fn text_cmp(x: &str, y: &str) -> Ordering {
    if x.is_ascii() && y.is_ascii() {
        natural_iter(
            x.chars().map(|c| c.to_ascii_lowercase()),
            y.chars().map(|c| c.to_ascii_lowercase()),
        )
    } else {
        natural_cmp(&fold(x), &fold(y))
    }
}

/// Compares runs of digits by value: "note 2" < "note 10".
fn natural_cmp(a: &str, b: &str) -> Ordering {
    natural_iter(a.chars(), b.chars())
}

fn natural_iter(a: impl Iterator<Item = char>, b: impl Iterator<Item = char>) -> Ordering {
    let (mut x, mut y) = (a.peekable(), b.peekable());
    loop {
        match (x.peek().copied(), y.peek().copied()) {
            (None, None) => return Ordering::Equal,
            (None, _) => return Ordering::Less,
            (_, None) => return Ordering::Greater,
            (Some(p), Some(q)) if p.is_ascii_digit() && q.is_ascii_digit() => {
                let mut n1 = smallnum();
                while let Some(c) = x.peek().copied().filter(char::is_ascii_digit) {
                    n1.push(c);
                    x.next();
                }
                let mut n2 = smallnum();
                while let Some(c) = y.peek().copied().filter(char::is_ascii_digit) {
                    n2.push(c);
                    y.next();
                }
                let c = n1.cmp(&n2);
                if c != Ordering::Equal {
                    return c;
                }
            }
            (Some(p), Some(q)) => {
                if p != q {
                    return p.cmp(&q);
                }
                x.next();
                y.next();
            }
        }
    }
}

/// A run of digits compared by value, with no allocation for the usual
/// short runs: leading zeros are skipped, then length decides, then digits.
#[derive(PartialEq, Eq)]
struct DigitRun {
    len: usize,
    head: [u8; 24],
    rest: Vec<u8>,
}

fn smallnum() -> DigitRun {
    DigitRun {
        len: 0,
        head: [0; 24],
        rest: Vec::new(),
    }
}

impl DigitRun {
    fn push(&mut self, c: char) {
        if self.len == 0 && c == '0' {
            return;
        }
        if self.len < 24 {
            self.head[self.len] = c as u8;
        } else {
            self.rest.push(c as u8);
        }
        self.len += 1;
    }
}

impl Ord for DigitRun {
    fn cmp(&self, o: &Self) -> Ordering {
        self.len
            .cmp(&o.len)
            .then_with(|| self.head.cmp(&o.head))
            .then_with(|| self.rest.cmp(&o.rest))
    }
}

impl PartialOrd for DigitRun {
    fn partial_cmp(&self, o: &Self) -> Option<Ordering> {
        Some(self.cmp(o))
    }
}

// ------------------------------------------------------------------ syntax

#[derive(Debug, Clone, PartialEq)]
enum Tok {
    Ident(String),
    Str(String),
    Num(f64),
    Dur(i64),
    Date(Value),
    Tag(String),
    Wiki(String),
    Sym(&'static str),
}

fn lex(src: &str) -> Result<Vec<(Tok, usize)>, Error> {
    let mut out = Vec::new();
    let chars: Vec<(usize, char)> = src.char_indices().collect();
    let mut i = 0;
    let at = |i: usize| chars.get(i).map(|c| c.1);
    while i < chars.len() {
        let (pos, c) = chars[i];
        if c.is_whitespace() {
            i += 1;
            continue;
        }
        // Comments: `//` to the end of the line.
        if c == '/' && at(i + 1) == Some('/') {
            while i < chars.len() && chars[i].1 != '\n' {
                i += 1;
            }
            continue;
        }
        if c == '"' || c == '\'' {
            let mut s = String::new();
            i += 1;
            loop {
                match at(i) {
                    None => return Err(err(pos, "unterminated text")),
                    Some('\\') => {
                        match at(i + 1) {
                            Some('n') => s.push('\n'),
                            Some('t') => s.push('\t'),
                            Some(o) => s.push(o),
                            None => return Err(err(pos, "unterminated text")),
                        }
                        i += 2;
                    }
                    Some(q) if q == c => {
                        i += 1;
                        break;
                    }
                    Some(o) => {
                        s.push(o);
                        i += 1;
                    }
                }
            }
            out.push((Tok::Str(s), pos));
            continue;
        }
        if c == '[' && at(i + 1) == Some('[') {
            let start = i + 2;
            let mut j = start;
            while j + 1 < chars.len() && !(chars[j].1 == ']' && chars[j + 1].1 == ']') {
                j += 1;
            }
            if j + 1 >= chars.len() {
                return Err(err(pos, "unterminated [[link]]"));
            }
            let inner: String = chars[start..j].iter().map(|c| c.1).collect();
            out.push((Tok::Wiki(inner), pos));
            i = j + 2;
            continue;
        }
        if c == '#' {
            let mut j = i + 1;
            while j < chars.len() && (chars[j].1.is_alphanumeric() || "_-/".contains(chars[j].1)) {
                j += 1;
            }
            let tag: String = chars[i + 1..j].iter().map(|c| c.1).collect();
            if tag.is_empty() {
                return Err(err(pos, "empty #tag"));
            }
            out.push((Tok::Tag(tag), pos));
            i = j;
            continue;
        }
        if c.is_ascii_digit() {
            let mut j = i;
            while j < chars.len()
                && (chars[j].1.is_ascii_alphanumeric() || "-.:T".contains(chars[j].1))
            {
                // A minus only continues a date (2026-12-31).
                if chars[j].1 == '-' && !(j - i == 4 || j - i == 7) {
                    break;
                }
                if chars[j].1 == ':' && j - i != 13 && j - i != 16 {
                    break;
                }
                j += 1;
            }
            let word: String = chars[i..j].iter().map(|c| c.1).collect();
            let tok = if let Some(d) = parse_date(&word) {
                Tok::Date(d)
            } else if let Ok(n) = word.parse::<f64>() {
                Tok::Num(n)
            } else if let Some(d) = parse_duration(&word) {
                Tok::Dur(d)
            } else {
                return Err(err(pos, &format!("cannot read “{word}”")));
            };
            out.push((tok, pos));
            i = j;
            continue;
        }
        if c.is_alphabetic() || c == '_' {
            let mut j = i;
            while j < chars.len() {
                let d = chars[j].1;
                let next_word = at(j + 1).is_some_and(|n| n.is_alphabetic() || n == '_');
                if d.is_alphanumeric() || d == '_' || ((d == '-' || d == '.') && next_word) {
                    j += 1;
                } else {
                    break;
                }
            }
            out.push((Tok::Ident(chars[i..j].iter().map(|c| c.1).collect()), pos));
            i = j;
            continue;
        }
        let two: String = chars[i..(i + 2).min(chars.len())]
            .iter()
            .map(|c| c.1)
            .collect();
        let sym = match two.as_str() {
            "!=" => Some("!="),
            "<=" => Some("<="),
            ">=" => Some(">="),
            "==" => Some("="),
            "&&" => Some("and"),
            "||" => Some("or"),
            _ => None,
        };
        if let Some(s) = sym {
            out.push((Tok::Sym(s), pos));
            i += 2;
            continue;
        }
        let one = match c {
            '(' => "(",
            ')' => ")",
            ',' => ",",
            '+' => "+",
            '-' => "-",
            '*' => "*",
            '/' => "/",
            '=' => "=",
            '<' => "<",
            '>' => ">",
            '!' => "!",
            _ => return Err(err(pos, &format!("unexpected “{c}”"))),
        };
        out.push((Tok::Sym(one), pos));
        i += 1;
    }
    Ok(out)
}

fn err(pos: usize, msg: &str) -> Error {
    Error::Query(format!("{msg} (at {pos})"))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Table,
    List,
    Task,
}

#[derive(Debug, Clone, PartialEq)]
enum Expr {
    Lit(Value),
    /// A dotted name; resolved against task fields, `file.*`, `this.*`, then
    /// properties.
    Name(Vec<String>),
    Prop(String),
    WikiLit(String),
    Neg(Box<Expr>),
    Not(Box<Expr>),
    Bin(&'static str, Box<Expr>, Box<Expr>),
    Call(String, Vec<Expr>),
}

#[derive(Debug, Clone, PartialEq)]
enum Source {
    Tag(String),
    Folder(String),
    LinksTo(String),
    LinkedFrom(String),
    Search(String),
    And(Box<Source>, Box<Source>),
    Or(Box<Source>, Box<Source>),
    Not(Box<Source>),
}

#[derive(Debug, Clone, PartialEq)]
pub struct Tql {
    pub kind: Kind,
    without_id: bool,
    columns: Vec<(Expr, String)>,
    from: Option<Source>,
    filter: Vec<Expr>,
    sort: Vec<(Expr, bool)>,
    group: Option<Expr>,
    group_desc: bool,
    limit: Option<usize>,
}

struct P {
    toks: Vec<(Tok, usize)>,
    i: usize,
    end: usize,
}

const CLAUSES: [&str; 5] = ["from", "where", "sort", "group", "limit"];

impl P {
    fn peek(&self) -> Option<&Tok> {
        self.toks.get(self.i).map(|t| &t.0)
    }
    fn pos(&self) -> usize {
        self.toks.get(self.i).map(|t| t.1).unwrap_or(self.end)
    }
    fn kw(&self, k: &str) -> bool {
        matches!(self.peek(), Some(Tok::Ident(s)) if s.eq_ignore_ascii_case(k))
    }
    fn eat_kw(&mut self, k: &str) -> bool {
        if self.kw(k) {
            self.i += 1;
            true
        } else {
            false
        }
    }
    fn sym(&self, s: &str) -> bool {
        matches!(self.peek(), Some(Tok::Sym(x)) if *x == s)
    }
    fn eat_sym(&mut self, s: &str) -> bool {
        if self.sym(s) {
            self.i += 1;
            true
        } else {
            false
        }
    }
    fn expect_sym(&mut self, s: &str) -> Result<(), Error> {
        if self.eat_sym(s) {
            Ok(())
        } else {
            Err(err(self.pos(), &format!("“{s}” expected")))
        }
    }
    fn at_clause(&self) -> bool {
        CLAUSES.iter().any(|c| self.kw(c))
    }

    fn expr(&mut self) -> Result<Expr, Error> {
        self.or()
    }
    fn or(&mut self) -> Result<Expr, Error> {
        let mut l = self.and()?;
        while self.eat_kw("or") || self.eat_sym("or") {
            l = Expr::Bin("or", Box::new(l), Box::new(self.and()?));
        }
        Ok(l)
    }
    fn and(&mut self) -> Result<Expr, Error> {
        let mut l = self.not()?;
        while self.eat_kw("and") || self.eat_sym("and") {
            l = Expr::Bin("and", Box::new(l), Box::new(self.not()?));
        }
        Ok(l)
    }
    fn not(&mut self) -> Result<Expr, Error> {
        if self.eat_kw("not") || self.eat_sym("!") {
            return Ok(Expr::Not(Box::new(self.not()?)));
        }
        self.cmp()
    }
    fn cmp(&mut self) -> Result<Expr, Error> {
        let l = self.add()?;
        for op in ["=", "!=", "<=", ">=", "<", ">"] {
            if self.eat_sym(op) {
                return Ok(Expr::Bin(op, Box::new(l), Box::new(self.add()?)));
            }
        }
        if self.eat_kw("contains") {
            return Ok(Expr::Bin("contains", Box::new(l), Box::new(self.add()?)));
        }
        if self.kw("not")
            && matches!(self.toks.get(self.i + 1), Some((Tok::Ident(s), _)) if s.eq_ignore_ascii_case("contains"))
        {
            self.i += 2;
            let r = self.add()?;
            return Ok(Expr::Not(Box::new(Expr::Bin(
                "contains",
                Box::new(l),
                Box::new(r),
            ))));
        }
        Ok(l)
    }
    fn add(&mut self) -> Result<Expr, Error> {
        let mut l = self.mul()?;
        loop {
            if self.eat_sym("+") {
                l = Expr::Bin("+", Box::new(l), Box::new(self.mul()?));
            } else if self.eat_sym("-") {
                l = Expr::Bin("-", Box::new(l), Box::new(self.mul()?));
            } else {
                return Ok(l);
            }
        }
    }
    fn mul(&mut self) -> Result<Expr, Error> {
        let mut l = self.unary()?;
        loop {
            if self.eat_sym("*") {
                l = Expr::Bin("*", Box::new(l), Box::new(self.unary()?));
            } else if self.eat_sym("/") {
                l = Expr::Bin("/", Box::new(l), Box::new(self.unary()?));
            } else {
                return Ok(l);
            }
        }
    }
    fn unary(&mut self) -> Result<Expr, Error> {
        if self.eat_sym("-") {
            return Ok(Expr::Neg(Box::new(self.unary()?)));
        }
        self.atom()
    }
    fn atom(&mut self) -> Result<Expr, Error> {
        let pos = self.pos();
        let Some((tok, _)) = self.toks.get(self.i).cloned() else {
            return Err(err(pos, "a value is missing"));
        };
        self.i += 1;
        Ok(match tok {
            Tok::Str(s) => Expr::Lit(Value::Text(s)),
            Tok::Num(n) => Expr::Lit(Value::Number(n)),
            Tok::Dur(d) => Expr::Lit(Value::Duration(d)),
            Tok::Date(d) => Expr::Lit(d),
            Tok::Wiki(w) => Expr::WikiLit(w),
            Tok::Tag(t) => Expr::Lit(Value::Text(format!("#{t}"))),
            Tok::Sym("(") => {
                let e = self.expr()?;
                self.expect_sym(")")?;
                e
            }
            Tok::Ident(name) => {
                let lower = name.to_lowercase();
                match lower.as_str() {
                    "true" | "vrai" => return Ok(Expr::Lit(Value::Bool(true))),
                    "false" | "faux" => return Ok(Expr::Lit(Value::Bool(false))),
                    "null" => return Ok(Expr::Lit(Value::Null)),
                    _ => {}
                }
                if self.eat_sym("(") {
                    let mut args = Vec::new();
                    if !self.eat_sym(")") {
                        loop {
                            args.push(self.expr()?);
                            if self.eat_sym(")") {
                                break;
                            }
                            self.expect_sym(",")?;
                        }
                    }
                    if lower == "prop" {
                        return match args.as_slice() {
                            [Expr::Lit(Value::Text(t))] => Ok(Expr::Prop(t.clone())),
                            _ => Err(err(pos, "prop(\"name\") takes a name in quotes")),
                        };
                    }
                    if !FUNCTIONS.contains(&lower.as_str()) {
                        return Err(err(pos, &format!("unknown function “{name}”")));
                    }
                    Expr::Call(lower, args)
                } else {
                    Expr::Name(name.split('.').map(str::to_string).collect())
                }
            }
            _ => return Err(err(pos, "a value is expected here")),
        })
    }

    fn source(&mut self) -> Result<Source, Error> {
        let mut l = self.source_and()?;
        while self.eat_kw("or") || self.eat_sym("or") {
            l = Source::Or(Box::new(l), Box::new(self.source_and()?));
        }
        Ok(l)
    }
    fn source_and(&mut self) -> Result<Source, Error> {
        let mut l = self.source_atom()?;
        loop {
            if self.eat_kw("and") || self.eat_sym("and") {
                l = Source::And(Box::new(l), Box::new(self.source_atom()?));
            } else {
                return Ok(l);
            }
        }
    }
    fn source_atom(&mut self) -> Result<Source, Error> {
        let pos = self.pos();
        if self.eat_kw("not") || self.eat_sym("-") || self.eat_sym("!") {
            return Ok(Source::Not(Box::new(self.source_atom()?)));
        }
        let Some((tok, _)) = self.toks.get(self.i).cloned() else {
            return Err(err(pos, "a source is missing after FROM"));
        };
        self.i += 1;
        match tok {
            Tok::Tag(t) => Ok(Source::Tag(t)),
            Tok::Str(f) => Ok(Source::Folder(f.trim_matches('/').to_string())),
            Tok::Wiki(w) => Ok(Source::LinksTo(w)),
            Tok::Sym("(") => {
                let s = self.source()?;
                self.expect_sym(")")?;
                Ok(s)
            }
            Tok::Ident(f) if f.eq_ignore_ascii_case("outgoing") => {
                self.expect_sym("(")?;
                let Some((Tok::Wiki(w), _)) = self.toks.get(self.i).cloned() else {
                    return Err(err(self.pos(), "outgoing([[Note]]) expected"));
                };
                self.i += 1;
                self.expect_sym(")")?;
                Ok(Source::LinkedFrom(w))
            }
            Tok::Ident(f) if f.eq_ignore_ascii_case("search") => {
                self.expect_sym("(")?;
                let Some((Tok::Str(q), _)) = self.toks.get(self.i).cloned() else {
                    return Err(err(self.pos(), "search(\"query\") expected"));
                };
                self.i += 1;
                self.expect_sym(")")?;
                query::parse(&q)?;
                Ok(Source::Search(q))
            }
            _ => Err(err(
                pos,
                "FROM takes #tag, \"folder\", [[Note]], outgoing([[Note]]) or search(\"…\")",
            )),
        }
    }
}

const FUNCTIONS: [&str; 26] = [
    "today",
    "now",
    "date",
    "number",
    "string",
    "lower",
    "upper",
    "length",
    "contains",
    "startswith",
    "endswith",
    "default",
    "choice",
    "round",
    "min",
    "max",
    "sum",
    "join",
    "link",
    "year",
    "month",
    "day",
    "dur",
    "replace",
    "list",
    "regextest",
];

/// Parses a TQL query.
pub fn parse_tql(src: &str) -> Result<Tql, Error> {
    let mut p = P {
        toks: lex(src)?,
        i: 0,
        end: src.len(),
    };
    let kind = if p.eat_kw("table") {
        Kind::Table
    } else if p.eat_kw("list") {
        Kind::List
    } else if p.eat_kw("task") || p.eat_kw("tasks") {
        Kind::Task
    } else {
        return Err(err(0, "a query starts with TABLE, LIST or TASK"));
    };
    let mut q = Tql {
        kind,
        without_id: false,
        columns: Vec::new(),
        from: None,
        filter: Vec::new(),
        sort: Vec::new(),
        group: None,
        group_desc: false,
        limit: None,
    };
    if kind == Kind::Table && p.kw("without") {
        p.i += 1;
        if !p.eat_kw("id") {
            return Err(err(p.pos(), "WITHOUT ID expected"));
        }
        q.without_id = true;
    }
    if kind != Kind::Task && p.peek().is_some() && !p.at_clause() {
        loop {
            let start = p.toks.get(p.i).map(|t| t.1).unwrap_or(0);
            let e = p.expr()?;
            let stop = p.toks.get(p.i).map(|t| t.1).unwrap_or(src.len());
            let name = if p.eat_kw("as") {
                match p.toks.get(p.i).cloned() {
                    Some((Tok::Str(s), _)) | Some((Tok::Ident(s), _)) => {
                        p.i += 1;
                        s
                    }
                    _ => return Err(err(p.pos(), "a column name is expected after AS")),
                }
            } else {
                src[start..stop].trim().to_string()
            };
            q.columns.push((e, name));
            if kind == Kind::List || !p.eat_sym(",") {
                break;
            }
        }
    }
    while p.peek().is_some() {
        if p.eat_kw("from") {
            if q.from.is_some() {
                return Err(err(p.pos(), "FROM is given twice"));
            }
            q.from = Some(p.source()?);
        } else if p.eat_kw("where") {
            q.filter.push(p.expr()?);
        } else if p.eat_kw("sort") {
            loop {
                let e = p.expr()?;
                let desc = if p.eat_kw("desc") || p.eat_kw("descending") {
                    true
                } else {
                    let _ = p.eat_kw("asc") || p.eat_kw("ascending");
                    false
                };
                q.sort.push((e, desc));
                if !p.eat_sym(",") {
                    break;
                }
            }
        } else if p.eat_kw("group") {
            if !p.eat_kw("by") {
                return Err(err(p.pos(), "GROUP BY expected"));
            }
            q.group = Some(p.expr()?);
            if p.eat_kw("desc") {
                q.group_desc = true;
            } else {
                p.eat_kw("asc");
            }
        } else if p.eat_kw("limit") {
            match p.toks.get(p.i).cloned() {
                Some((Tok::Num(n), _)) if n >= 0.0 => {
                    p.i += 1;
                    q.limit = Some(n as usize);
                }
                _ => return Err(err(p.pos(), "LIMIT takes a number")),
            }
        } else {
            return Err(err(
                p.pos(),
                "FROM, WHERE, SORT, GROUP BY or LIMIT expected",
            ));
        }
    }
    Ok(q)
}

// ------------------------------------------------------------------ evaluation

/// What evaluation needs besides the index.
#[derive(Debug, Clone)]
pub struct Env {
    /// The note holding the query (for `this` and relative links).
    pub origin: String,
    /// Current time, milliseconds since the epoch (UTC).
    pub now_ms: i64,
    /// Local offset from UTC in minutes (east positive), for `today()`.
    pub utc_offset_min: i32,
    /// Stop after this many rows before grouping (protects the interface).
    pub max_rows: usize,
}

#[derive(Debug, Clone, Serialize)]
pub struct Row {
    pub path: String,
    /// Task rows: 0-based line, status character and text.
    pub line: Option<u32>,
    pub status: Option<char>,
    pub text: Option<String>,
    pub cells: Vec<Value>,
}

#[derive(Debug, Clone, Serialize)]
pub struct Group {
    pub key: Option<Value>,
    pub rows: Vec<Row>,
}

#[derive(Debug, Clone, Serialize)]
pub struct TqlResult {
    pub kind: Kind,
    /// Column names; the first is the note column unless `WITHOUT ID`.
    pub headers: Vec<String>,
    pub id_column: bool,
    /// For each header, the frontmatter property the column shows as is, so
    /// a view can edit it; `None` for computed columns and the note column.
    pub props: Vec<Option<String>>,
    /// The property the rows are grouped by, when `GROUP BY` names one.
    pub group_prop: Option<String>,
    pub groups: Vec<Group>,
    /// Rows matched before `LIMIT`.
    pub total: usize,
    /// True when `max_rows` cut the result.
    pub truncated: bool,
}

struct TaskCtx<'a> {
    status: char,
    raw: &'a str,
    line: u32,
    /// Dates and priority, then tags, read only when a query asks for them.
    parsed: std::cell::OnceCell<parse::Task>,
    tags: std::cell::OnceCell<Vec<String>>,
}

impl TaskCtx<'_> {
    fn parsed(&self) -> &parse::Task {
        self.parsed
            .get_or_init(|| parse::task_meta(self.status, self.raw, self.line as usize))
    }
}

struct Ctx<'a> {
    idx: &'a Index,
    env: &'a Env,
    fid: FileId,
    path: &'a str,
    note: &'a NoteEntry,
    task: Option<TaskCtx<'a>>,
    inlinks: &'a dyn Fn(FileId) -> usize,
}

fn local_now(env: &Env) -> i64 {
    env.now_ms + env.utc_offset_min as i64 * 60_000
}

fn file_name(path: &str) -> &str {
    let stem = crate::vault::split_ext(path).0;
    stem.rsplit('/').next().unwrap_or(stem)
}

fn link_to(path: &str) -> Value {
    Value::Link {
        path: path.to_string(),
        display: file_name(path).to_string(),
    }
}

impl Ctx<'_> {
    fn name(&self, parts: &[String]) -> Value {
        let first = parts[0].to_lowercase();
        if let Some(t) = &self.task {
            let (field, rest) = if first == "task" && parts.len() > 1 {
                (parts[1].to_lowercase(), &parts[2..])
            } else {
                (first.clone(), &parts[1..])
            };
            if rest.is_empty() {
                if let Some(v) = task_field(t, &field) {
                    return v;
                }
            }
        }
        if first == "file" && parts.len() == 2 {
            return self.file_field(self.fid, self.path, self.note, &parts[1].to_lowercase());
        }
        if first == "this" && parts.len() >= 2 {
            let Some(fid) = self.idx.file_id(&self.env.origin) else {
                return Value::Null;
            };
            let Some(note) = self.idx.note_by_id(fid) else {
                return Value::Null;
            };
            if parts[1].eq_ignore_ascii_case("file") && parts.len() == 3 {
                return self.file_field(fid, &self.env.origin, note, &parts[2].to_lowercase());
            }
            return prop_path(self.idx, note, &parts[1..]);
        }
        prop_path(self.idx, self.note, parts)
    }

    fn file_field(&self, fid: FileId, path: &str, note: &NoteEntry, field: &str) -> Value {
        let entry = self.idx.entry_by_id(fid);
        match field {
            "name" => Value::Text(file_name(path).to_string()),
            "path" => Value::Text(path.to_string()),
            "folder" => Value::Text(crate::vault::parent(path).to_string()),
            "ext" => Value::Text(
                crate::vault::split_ext(path)
                    .1
                    .trim_start_matches('.')
                    .to_string(),
            ),
            "link" => link_to(path),
            "size" => entry
                .map(|e| Value::Number(e.size as f64))
                .unwrap_or(Value::Null),
            "mtime" | "mday" => entry
                .map(|e| {
                    let ms = e.mtime as i64 + self.env.utc_offset_min as i64 * 60_000;
                    if field == "mday" {
                        Value::Date {
                            ms: ms.div_euclid(DAY_MS) * DAY_MS,
                            time: false,
                        }
                    } else {
                        Value::Date { ms, time: true }
                    }
                })
                .unwrap_or(Value::Null),
            "tags" => Value::List(
                self.idx
                    .tags_of(note)
                    .map(|t| Value::Text(format!("#{t}")))
                    .collect(),
            ),
            "aliases" => Value::List(
                note.aliases
                    .iter()
                    .map(|a| Value::Text(a.to_string()))
                    .collect(),
            ),
            "words" => Value::Number(note.word_count as f64),
            "lines" => Value::Number(note.line_count as f64),
            "outlinks" => Value::Number(note.links.len() as f64),
            "inlinks" => Value::Number((self.inlinks)(fid) as f64),
            "tasks" => Value::Number(self.idx.facets.tasks.of_file(fid).len() as f64),
            "headings" => Value::List(
                note.headings
                    .iter()
                    .map(|h| Value::Text(h.text.to_string()))
                    .collect(),
            ),
            // A note named like a date (daily notes).
            "day" => parse_date(file_name(path).get(..10).unwrap_or("")).unwrap_or(Value::Null),
            _ => Value::Null,
        }
    }
}

fn task_field(c: &TaskCtx, field: &str) -> Option<Value> {
    let date = |d: &Option<String>| d.as_deref().and_then(parse_date).unwrap_or(Value::Null);
    Some(match field {
        "text" => Value::Text(c.raw.trim().to_string()),
        "status" => Value::Text(c.status.to_string()),
        "completed" | "done?" => Value::Bool(c.status == 'x' || c.status == 'X'),
        "checked" => Value::Bool(c.status != ' '),
        "line" => Value::Number(c.line as f64 + 1.0),
        "tags" => Value::List(
            c.tags
                .get_or_init(|| parse::task_tags(c.raw))
                .iter()
                .map(|x| Value::Text(format!("#{x}")))
                .collect(),
        ),
        _ => return task_parsed_field(c.parsed(), field, date),
    })
}

fn task_parsed_field(
    t: &parse::Task,
    field: &str,
    date: impl Fn(&Option<String>) -> Value,
) -> Option<Value> {
    Some(match field {
        "due" => date(&t.due),
        "scheduled" => date(&t.scheduled),
        "start" => date(&t.start),
        "done" | "completion" => date(&t.done_date),
        "priority" => t
            .priority
            .map(|p| Value::Number(p as f64))
            .unwrap_or(Value::Null),
        "recurrence" => t.recurrence.clone().map(Value::Text).unwrap_or(Value::Null),
        _ => return None,
    })
}

fn prop_path(idx: &Index, note: &NoteEntry, parts: &[String]) -> Value {
    // The whole dotted name may itself be a property name.
    if let Some(v) = idx.prop(note, &parts.join(".")) {
        return from_prop(v);
    }
    let Some(mut cur) = idx.prop(note, &parts[0]) else {
        return Value::Null;
    };
    for key in &parts[1..] {
        match cur {
            PropValue::Map(m) => match m.iter().find(|(k, _)| k.eq_ignore_ascii_case(key)) {
                Some((_, v)) => cur = v,
                None => return Value::Null,
            },
            _ => return Value::Null,
        }
    }
    from_prop(cur)
}

fn eval(e: &Expr, c: &Ctx) -> Value {
    match e {
        Expr::Lit(v) => v.clone(),
        Expr::Name(parts) => c.name(parts),
        Expr::Prop(name) => c
            .idx
            .prop(c.note, name)
            .map(from_prop)
            .unwrap_or(Value::Null),
        Expr::WikiLit(w) => {
            let target = w.split(['|', '#']).next().unwrap_or("");
            match c.idx.resolve(target, &c.env.origin, LinkKind::Wiki) {
                Some(p) => link_to(&p),
                None => Value::Text(target.to_string()),
            }
        }
        Expr::Neg(x) => match eval(x, c) {
            Value::Number(n) => Value::Number(-n),
            Value::Duration(d) => Value::Duration(-d),
            _ => Value::Null,
        },
        Expr::Not(x) => Value::Bool(!eval(x, c).truthy()),
        Expr::Bin(op, a, b) => {
            if *op == "and" {
                return Value::Bool(eval(a, c).truthy() && eval(b, c).truthy());
            }
            if *op == "or" {
                return Value::Bool(eval(a, c).truthy() || eval(b, c).truthy());
            }
            binary(op, eval(a, c), eval(b, c))
        }
        Expr::Call(f, args) => {
            let vals: Vec<Value> = args.iter().map(|a| eval(a, c)).collect();
            call(f, &vals, c)
        }
    }
}

fn binary(op: &str, a: Value, b: Value) -> Value {
    use Value::*;
    match op {
        "=" => Value::Bool(equal(&a, &b)),
        "!=" => Value::Bool(!equal(&a, &b)),
        "<" | "<=" | ">" | ">=" => {
            // Null compares only for equality: a missing value matches no range.
            if a == Null || b == Null {
                return Bool(false);
            }
            let o = compare(&a, &b);
            Bool(match op {
                "<" => o == Ordering::Less,
                "<=" => o != Ordering::Greater,
                ">" => o == Ordering::Greater,
                _ => o != Ordering::Less,
            })
        }
        "contains" => Bool(contains(&a, &b)),
        "+" => match (&a, &b) {
            (Date { ms, time }, Duration(d)) | (Duration(d), Date { ms, time }) => Date {
                ms: ms + d,
                time: *time,
            },
            (Duration(x), Duration(y)) => Duration(x + y),
            (Text(_), _) | (_, Text(_)) => Text(format!("{}{}", a.to_text(), b.to_text())),
            _ => arith(&a, &b, |x, y| x + y),
        },
        "-" => match (&a, &b) {
            (Date { ms, time }, Duration(d)) => Date {
                ms: ms - d,
                time: *time,
            },
            (Date { ms: x, .. }, Date { ms: y, .. }) => Duration(x - y),
            (Duration(x), Duration(y)) => Duration(x - y),
            _ => match (a.as_date(), b.as_date()) {
                (Some(x), Some(y)) if !matches!(a, Number(_)) => Duration(x - y),
                _ => arith(&a, &b, |x, y| x - y),
            },
        },
        "*" => match (&a, &b) {
            (Duration(d), Number(n)) | (Number(n), Duration(d)) => Duration((*d as f64 * n) as i64),
            _ => arith(&a, &b, |x, y| x * y),
        },
        "/" => match (&a, &b) {
            (Duration(d), Number(n)) if *n != 0.0 => Duration((*d as f64 / n) as i64),
            (Duration(x), Duration(y)) if *y != 0 => Number(*x as f64 / *y as f64),
            _ => arith(&a, &b, |x, y| if y == 0.0 { f64::NAN } else { x / y }),
        },
        _ => Null,
    }
}

fn arith(a: &Value, b: &Value, f: impl Fn(f64, f64) -> f64) -> Value {
    match (a.as_number(), b.as_number()) {
        (Some(x), Some(y)) => {
            let r = f(x, y);
            if r.is_finite() {
                Value::Number(r)
            } else {
                Value::Null
            }
        }
        _ => Value::Null,
    }
}

fn equal(a: &Value, b: &Value) -> bool {
    match (a, b) {
        (Value::Null, Value::Null) => true,
        (Value::Null, _) | (_, Value::Null) => false,
        // A list equals a single value it holds only when it has one item.
        (Value::List(l), x) | (x, Value::List(l)) if !matches!(x, Value::List(_)) => {
            l.len() == 1 && equal(&l[0], x)
        }
        _ => compare(a, b) == Ordering::Equal && (a.rank() == b.rank() || mixed_ok(a, b)),
    }
}

fn mixed_ok(a: &Value, b: &Value) -> bool {
    matches!(
        (a, b),
        (Value::Text(_), Value::Link { .. })
            | (Value::Link { .. }, Value::Text(_))
            | (Value::Text(_), Value::Number(_))
            | (Value::Number(_), Value::Text(_))
            | (Value::Text(_), Value::Date { .. })
            | (Value::Date { .. }, Value::Text(_))
    )
}

fn contains(a: &Value, b: &Value) -> bool {
    match a {
        Value::List(l) => l.iter().any(|x| {
            equal(x, b) || matches!((x, b), (Value::Text(t), Value::Text(u)) if tag_match(t, u))
        }),
        Value::Text(t) => fold(t).contains(&fold(&b.to_text())),
        Value::Link { path, display } => {
            fold(path).contains(&fold(&b.to_text())) || fold(display).contains(&fold(&b.to_text()))
        }
        Value::Null => false,
        other => equal(other, b),
    }
}

/// `#projet` also matches its sub-tags (`#projet/maison`).
fn tag_match(t: &str, wanted: &str) -> bool {
    let (t, w) = (fold(t), fold(wanted));
    w.starts_with('#') && t.starts_with(&w) && t[w.len()..].starts_with('/')
}

fn call(f: &str, a: &[Value], c: &Ctx) -> Value {
    let arg = |i: usize| a.get(i).cloned().unwrap_or(Value::Null);
    let text = |i: usize| arg(i).to_text();
    match f {
        "today" => {
            let ms = local_now(c.env);
            Value::Date {
                ms: ms.div_euclid(DAY_MS) * DAY_MS,
                time: false,
            }
        }
        "now" => Value::Date {
            ms: local_now(c.env),
            time: true,
        },
        "date" => match arg(0) {
            v @ Value::Date { .. } => v,
            Value::Link { path, .. } => {
                parse_date(file_name(&path).get(..10).unwrap_or("")).unwrap_or(Value::Null)
            }
            other => match other.to_text().to_lowercase().as_str() {
                "today" | "aujourd'hui" => call("today", &[], c),
                "now" | "maintenant" => call("now", &[], c),
                "tomorrow" | "demain" => {
                    binary("+", call("today", &[], c), Value::Duration(DAY_MS))
                }
                "yesterday" | "hier" => binary("-", call("today", &[], c), Value::Duration(DAY_MS)),
                s => parse_date(s).unwrap_or(Value::Null),
            },
        },
        "dur" => parse_duration(&text(0))
            .map(Value::Duration)
            .unwrap_or(Value::Null),
        "number" => arg(0).as_number().map(Value::Number).unwrap_or(Value::Null),
        "string" => Value::Text(text(0)),
        "lower" => Value::Text(text(0).to_lowercase()),
        "upper" => Value::Text(text(0).to_uppercase()),
        "length" => match arg(0) {
            Value::List(l) => Value::Number(l.len() as f64),
            Value::Null => Value::Number(0.0),
            v => Value::Number(v.to_text().chars().count() as f64),
        },
        "contains" => Value::Bool(contains(&arg(0), &arg(1))),
        "startswith" => Value::Bool(fold(&text(0)).starts_with(&fold(&text(1)))),
        "endswith" => Value::Bool(fold(&text(0)).ends_with(&fold(&text(1)))),
        "replace" => Value::Text(text(0).replace(&text(1), &text(2))),
        "regextest" => Value::Bool(
            regex::RegexBuilder::new(&text(0))
                .size_limit(1 << 20)
                .build()
                .map(|r| r.is_match(&text(1)))
                .unwrap_or(false),
        ),
        "default" => {
            let v = arg(0);
            if v == Value::Null {
                arg(1)
            } else {
                v
            }
        }
        "choice" => {
            if arg(0).truthy() {
                arg(1)
            } else {
                arg(2)
            }
        }
        "round" => match arg(0).as_number() {
            Some(n) => {
                let digits = arg(1).as_number().unwrap_or(0.0).clamp(0.0, 10.0) as i32;
                let m = 10f64.powi(digits);
                Value::Number((n * m).round() / m)
            }
            None => Value::Null,
        },
        "min" | "max" => {
            let items: Vec<Value> = match a {
                [Value::List(l)] => l.clone(),
                _ => a.to_vec(),
            };
            let items = items.into_iter().filter(|v| *v != Value::Null);
            let best = if f == "min" {
                items.min_by(compare)
            } else {
                items.max_by(compare)
            };
            best.unwrap_or(Value::Null)
        }
        "sum" => {
            let items: Vec<Value> = match a {
                [Value::List(l)] => l.clone(),
                _ => a.to_vec(),
            };
            Value::Number(items.iter().filter_map(Value::as_number).sum())
        }
        "join" => match arg(0) {
            Value::List(l) => {
                let sep = if a.len() > 1 { text(1) } else { ", ".into() };
                Value::Text(l.iter().map(Value::to_text).collect::<Vec<_>>().join(&sep))
            }
            v => Value::Text(v.to_text()),
        },
        "list" => Value::List(a.to_vec()),
        "link" => {
            let target = text(0);
            match c.idx.resolve(&target, &c.env.origin, LinkKind::Wiki) {
                Some(p) => {
                    let display = if a.len() > 1 {
                        text(1)
                    } else {
                        file_name(&p).to_string()
                    };
                    Value::Link { path: p, display }
                }
                None => Value::Text(target),
            }
        }
        "year" | "month" | "day" => match arg(0).as_date() {
            Some(ms) => {
                let (y, m, d) = civil_from_days(ms.div_euclid(DAY_MS));
                Value::Number(match f {
                    "year" => y as f64,
                    "month" => m as f64,
                    _ => d as f64,
                })
            }
            None => Value::Null,
        },
        _ => Value::Null,
    }
}

fn source_files(idx: &Index, s: &Source, origin: &str) -> Result<HashSet<FileId>, Error> {
    let all = || idx.notes().map(|(f, _, _)| f).collect::<HashSet<_>>();
    Ok(match s {
        Source::Tag(t) => {
            // Sub-tags count too.
            idx.facets
                .tag_files(&fold(t), &idx.strings)
                .into_iter()
                .collect()
        }
        Source::Folder(f) => {
            let prefix = format!("{f}/");
            idx.notes()
                .filter(|(_, p, _)| {
                    f.is_empty()
                        || p.starts_with(&prefix)
                        || p == f
                        || crate::vault::split_ext(p).0 == f
                })
                .map(|(fid, _, _)| fid)
                .collect()
        }
        Source::LinksTo(w) => {
            let target = w.split(['|', '#']).next().unwrap_or("");
            match idx.resolve_id(target, origin, LinkKind::Wiki) {
                Some(t) => idx
                    .notes()
                    .filter(|(_, _, n)| n.resolved.contains(&t))
                    .map(|(f, _, _)| f)
                    .collect(),
                None => HashSet::new(),
            }
        }
        Source::LinkedFrom(w) => {
            let target = w.split(['|', '#']).next().unwrap_or("");
            match idx
                .resolve_id(target, origin, LinkKind::Wiki)
                .and_then(|f| idx.note_by_id(f))
            {
                Some(n) => n
                    .resolved
                    .iter()
                    .copied()
                    .filter(|f| idx.note_by_id(*f).is_some())
                    .collect(),
                None => HashSet::new(),
            }
        }
        Source::Search(q) => {
            let docs: HashSet<u32> = query::eval_ids(idx, &query::parse(q)?)
                .into_iter()
                .collect();
            idx.notes()
                .filter(|(f, _, _)| idx.doc_of(*f).is_some_and(|d| docs.contains(&d)))
                .map(|(f, _, _)| f)
                .collect()
        }
        Source::And(a, b) => {
            let x = source_files(idx, a, origin)?;
            let y = source_files(idx, b, origin)?;
            x.intersection(&y).copied().collect()
        }
        Source::Or(a, b) => {
            let mut x = source_files(idx, a, origin)?;
            x.extend(source_files(idx, b, origin)?);
            x
        }
        Source::Not(a) => {
            let x = source_files(idx, a, origin)?;
            all().difference(&x).copied().collect()
        }
    })
}

/// Runs a parsed query against the index.
pub fn run(idx: &Index, q: &Tql, env: &Env) -> Result<TqlResult, Error> {
    let files: Vec<(FileId, &str, &NoteEntry)> = match &q.from {
        Some(s) => {
            let set = source_files(idx, s, &env.origin)?;
            idx.notes().filter(|(f, _, _)| set.contains(f)).collect()
        }
        None => idx.notes().collect(),
    };
    // Incoming link counts, computed once if any expression asks for them.
    let counts: std::cell::OnceCell<HashMap<FileId, usize>> = std::cell::OnceCell::new();
    let inlinks = |fid: FileId| -> usize {
        let m = counts.get_or_init(|| {
            let mut m: HashMap<FileId, usize> = HashMap::new();
            for (src, _, n) in idx.notes() {
                let mut seen = HashSet::new();
                for t in n.resolved.iter() {
                    if *t != src && seen.insert(*t) {
                        *m.entry(*t).or_default() += 1;
                    }
                }
            }
            m
        });
        m.get(&fid).copied().unwrap_or(0)
    };

    struct Item<'p> {
        path: &'p str,
        task: Option<(u32, char, &'p str)>,
        cells: Vec<Value>,
        sort_keys: Vec<Value>,
        group: Option<Value>,
    }
    let mut items: Vec<Item> = Vec::new();
    let mut total = 0usize;
    let mut truncated = false;
    fn consider<'a>(q: &Tql, ctx: Ctx<'a>, items: &mut Vec<Item<'a>>, total: &mut usize) {
        if !q.filter.iter().all(|w| eval(w, &ctx).truthy()) {
            return;
        }
        *total += 1;
        let cells = match q.kind {
            Kind::Table | Kind::List => q.columns.iter().map(|(e, _)| eval(e, &ctx)).collect(),
            Kind::Task => Vec::new(),
        };
        items.push(Item {
            sort_keys: q.sort.iter().map(|(e, _)| eval(e, &ctx)).collect(),
            group: q.group.as_ref().map(|g| eval(g, &ctx)),
            path: ctx.path,
            task: ctx.task.as_ref().map(|t| (t.line, t.status, t.raw)),
            cells,
        });
    }
    for (fid, path, note) in files {
        if q.kind == Kind::Task {
            for it in idx.facets.tasks.of_file(fid) {
                let task = TaskCtx {
                    status: it.status,
                    raw: idx.facets.tasks.text(it),
                    line: it.line,
                    parsed: std::cell::OnceCell::new(),
                    tags: std::cell::OnceCell::new(),
                };
                let ctx = Ctx {
                    idx,
                    env,
                    fid,
                    path,
                    note,
                    task: Some(task),
                    inlinks: &inlinks,
                };
                consider(q, ctx, &mut items, &mut total);
            }
        } else {
            let ctx = Ctx {
                idx,
                env,
                fid,
                path,
                note,
                task: None,
                inlinks: &inlinks,
            };
            consider(q, ctx, &mut items, &mut total);
        }
    }
    // Path order first, so results never depend on how the index is laid out.
    items.sort_by(|a, b| {
        a.path
            .cmp(b.path)
            .then_with(|| a.task.map(|t| t.0).cmp(&b.task.map(|t| t.0)))
    });
    if !q.sort.is_empty() {
        items.sort_by(|a, b| {
            for (i, (_, desc)) in q.sort.iter().enumerate() {
                let (x, y) = (&a.sort_keys[i], &b.sort_keys[i]);
                // Missing values go last whatever the direction.
                let o = match (x, y) {
                    (Value::Null, Value::Null) => Ordering::Equal,
                    (Value::Null, _) => Ordering::Greater,
                    (_, Value::Null) => Ordering::Less,
                    _ if *desc => compare(y, x),
                    _ => compare(x, y),
                };
                if o != Ordering::Equal {
                    return o;
                }
            }
            Ordering::Equal
        });
    }
    if let Some(l) = q.limit {
        items.truncate(l);
    }
    if items.len() > env.max_rows {
        items.truncate(env.max_rows);
        truncated = true;
    }
    let to_row = |it: Item| Row {
        path: it.path.to_string(),
        line: it.task.map(|t| t.0),
        status: it.task.map(|t| t.1),
        text: it.task.map(|t| t.2.trim().to_string()),
        cells: it.cells,
    };
    let groups = if q.group.is_some() {
        // Stable: rows keep the SORT order inside their group.
        items.sort_by(|a, b| match (&a.group, &b.group) {
            (Some(Value::Null) | None, Some(Value::Null) | None) => Ordering::Equal,
            (Some(Value::Null) | None, _) => Ordering::Greater,
            (_, Some(Value::Null) | None) => Ordering::Less,
            (Some(x), Some(y)) if q.group_desc => compare(y, x),
            (Some(x), Some(y)) => compare(x, y),
        });
        let mut groups: Vec<Group> = Vec::new();
        for mut it in items {
            let key = it.group.take().unwrap_or(Value::Null);
            match groups.last_mut() {
                Some(g)
                    if g.key.as_ref().is_some_and(|k| {
                        equal(k, &key) || (*k == Value::Null && key == Value::Null)
                    }) =>
                {
                    g.rows.push(to_row(it))
                }
                _ => groups.push(Group {
                    key: Some(key),
                    rows: vec![to_row(it)],
                }),
            }
        }
        groups
    } else {
        vec![Group {
            key: None,
            rows: items.into_iter().map(to_row).collect(),
        }]
    };
    let id_column = !(q.kind == Kind::Table && q.without_id);
    let mut headers = Vec::new();
    if q.kind == Kind::Table {
        if id_column {
            headers.push(String::new());
        }
        headers.extend(q.columns.iter().map(|(_, n)| n.clone()));
    }
    let mut props: Vec<Option<String>> = Vec::new();
    if q.kind == Kind::Table {
        if id_column {
            props.push(None);
        }
        props.extend(q.columns.iter().map(|(e, _)| prop_key(e, q.kind)));
    }
    Ok(TqlResult {
        kind: q.kind,
        headers,
        id_column,
        props,
        group_prop: q.group.as_ref().and_then(|g| prop_key(g, q.kind)),
        groups,
        total,
        truncated,
    })
}

/// The property an expression reads as is: `statut` or `prop("Mon statut")`.
fn prop_key(e: &Expr, kind: Kind) -> Option<String> {
    match e {
        Expr::Prop(n) => Some(n.clone()),
        Expr::Name(parts) if parts.len() == 1 && kind != Kind::Task => {
            let lower = parts[0].to_lowercase();
            (lower != "file" && lower != "this").then(|| parts[0].clone())
        }
        _ => None,
    }
}

/// Parses and runs a query.
pub fn execute(idx: &Index, src: &str, env: &Env) -> Result<TqlResult, Error> {
    run(idx, &parse_tql(src)?, env)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::vault::Vault;
    use std::fs;

    fn vault(files: &[(&str, &str)]) -> (tempfile::TempDir, Index) {
        let d = tempfile::tempdir().unwrap();
        for (p, s) in files {
            let f = d.path().join(p);
            fs::create_dir_all(f.parent().unwrap()).unwrap();
            fs::write(f, s).unwrap();
        }
        let idx = Index::build(Vault::open(d.path()).unwrap()).unwrap();
        (d, idx)
    }

    fn env() -> Env {
        // 2026-12-13 10:00 UTC, one hour east.
        Env {
            origin: "Tableau.md".into(),
            now_ms: days_from_civil(2026, 12, 13) * DAY_MS + 10 * 3_600_000,
            utc_offset_min: 60,
            max_rows: 10_000,
        }
    }

    fn cells(r: &TqlResult) -> Vec<Vec<String>> {
        r.groups
            .iter()
            .flat_map(|g| &g.rows)
            .map(|row| {
                let mut v = vec![row.path.clone()];
                v.extend(row.cells.iter().map(Value::to_text));
                v
            })
            .collect()
    }

    fn sample() -> (tempfile::TempDir, Index) {
        vault(&[
            ("Projets/Maison.md", "---\nstatut: en cours\npriorité: 2\néchéance: 2026-12-20\ntags: [projet]\n---\nVoir [[Budget]].\n- [ ] peindre 📅 2026-12-14 ⏫\n- [x] acheter ✅ 2026-12-01\n"),
            ("Projets/Livre.md", "---\nstatut: fini\npriorité: 10\néchéance: 2026-11-01\ntags: [projet/écriture]\n---\n- [ ] relire #urgent\n"),
            ("Projets/Jardin.md", "---\nstatut: en cours\npriorité: 1\ntags: [projet]\nauteur:\n  nom: Ada\n---\nVoir [[Budget]] et [[Maison]].\n"),
            ("Budget.md", "# Budget\n- [ ] payer 📅 2026-12-10\n"),
            ("Journal/2026-12-13.md", "Aujourd'hui.\n"),
            ("Tableau.md", "---\ncible: en cours\n---\n"),
        ])
    }

    #[test]
    fn dates_and_durations() {
        assert_eq!(parse_date("2026-12-31").unwrap().to_text(), "2026-12-31");
        assert_eq!(
            parse_date("2026-12-31T08:05:09Z").unwrap().to_text(),
            "2026-12-31T08:05"
        );
        assert!(parse_date("2026-02-30").is_none());
        assert!(parse_date("2026-13-01").is_none());
        assert!(parse_date("2026-12-3").is_none());
        assert_eq!(parse_duration("7d"), Some(7 * DAY_MS));
        assert_eq!(parse_duration("2 semaines"), Some(14 * DAY_MS));
        assert_eq!(
            Value::Duration(DAY_MS + 3_600_000 + 61_000).to_text(),
            "1d 1h 1min 1s"
        );
        assert_eq!(Value::Duration(-DAY_MS).to_text(), "-1d");
        for d in [-800_000, -1, 0, 1, 20_000, 2_000_000] {
            let (y, m, dd) = civil_from_days(d);
            assert_eq!(days_from_civil(y, m, dd), d);
        }
        assert_eq!(natural_cmp("note 2", "note 10"), Ordering::Less);
        assert_eq!(text_cmp("Note 007", "note 7"), Ordering::Equal);
        assert_eq!(text_cmp("v1.10", "V1.9"), Ordering::Greater);
        assert_eq!(
            text_cmp(
                "x 1234567890123456789012345678901",
                "x 1234567890123456789012345678902"
            ),
            Ordering::Less
        );
        assert_eq!(text_cmp("Été 2", "ete 10"), Ordering::Less);
        assert_eq!(text_cmp("a", "ab"), Ordering::Less);
        assert_eq!(
            compare(&Value::Text("Note".into()), &Value::Text("NOTE".into())),
            Ordering::Equal
        );
        assert!(equal(
            &Value::Text("2026-12-01".into()),
            &Value::Date {
                ms: days_from_civil(2026, 12, 1) * DAY_MS,
                time: false
            }
        ));
        assert!(equal(
            &Value::List(vec![Value::Number(3.0)]),
            &Value::Number(3.0)
        ));
        assert!(!equal(&Value::Null, &Value::Number(0.0)));
    }

    #[test]
    fn table_with_where_sort_and_columns() {
        let (_d, idx) = sample();
        let r = execute(
            &idx,
            "TABLE statut, priorité AS \"P\", échéance - today() AS reste\nFROM #projet\nWHERE statut = \"EN COURS\"\nSORT priorité DESC",
            &env(),
        )
        .unwrap();
        assert_eq!(r.headers, vec!["", "statut", "P", "reste"]);
        assert_eq!(
            cells(&r),
            vec![
                vec!["Projets/Maison.md", "en cours", "2", "7d"],
                vec!["Projets/Jardin.md", "en cours", "1", ""],
            ]
        );
        assert_eq!(r.total, 2);
        // Numbers sort as numbers, sub-tags count for their parent.
        let r = execute(
            &idx,
            "TABLE WITHOUT ID file.name, priorité FROM #projet SORT priorité",
            &env(),
        )
        .unwrap();
        assert!(!r.id_column);
        assert_eq!(
            cells(&r).iter().map(|c| c[2].clone()).collect::<Vec<_>>(),
            vec!["1", "2", "10"]
        );
    }

    #[test]
    fn sources_combine() {
        let (_d, idx) = sample();
        let paths = |q: &str| {
            execute(&idx, q, &env()).unwrap().groups[0]
                .rows
                .iter()
                .map(|r| r.path.clone())
                .collect::<Vec<_>>()
        };
        assert_eq!(
            paths("LIST FROM \"Projets\""),
            vec!["Projets/Jardin.md", "Projets/Livre.md", "Projets/Maison.md"]
        );
        assert_eq!(
            paths("LIST FROM [[Budget]]"),
            vec!["Projets/Jardin.md", "Projets/Maison.md"]
        );
        assert_eq!(
            paths("LIST FROM outgoing([[Jardin]])"),
            vec!["Budget.md", "Projets/Maison.md"]
        );
        assert_eq!(
            paths("LIST FROM \"Projets\" AND -#projet/écriture"),
            vec!["Projets/Jardin.md", "Projets/Maison.md"]
        );
        assert_eq!(
            paths("LIST FROM #projet/écriture OR \"Journal\""),
            vec!["Journal/2026-12-13.md", "Projets/Livre.md"]
        );
        assert_eq!(
            paths("LIST FROM search(\"peindre OR relire\")"),
            vec!["Projets/Livre.md", "Projets/Maison.md"]
        );
        assert_eq!(
            paths("LIST WHERE file.day = today()"),
            vec!["Journal/2026-12-13.md"]
        );
        assert_eq!(
            paths("LIST WHERE statut = this.cible SORT file.name"),
            vec!["Projets/Jardin.md", "Projets/Maison.md"]
        );
        assert_eq!(
            paths("LIST WHERE auteur.nom = \"ada\""),
            vec!["Projets/Jardin.md"]
        );
        assert_eq!(
            paths("LIST WHERE file.inlinks >= 1 SORT file.inlinks DESC, file.name"),
            vec!["Budget.md", "Projets/Maison.md"]
        );
        assert_eq!(
            paths("LIST WHERE contains(file.outlinks, 2) OR file.tags contains #projet/écriture"),
            vec!["Projets/Jardin.md", "Projets/Livre.md"]
        );
    }

    #[test]
    fn tasks_with_dates_and_groups() {
        let (_d, idx) = sample();
        let r = execute(
            &idx,
            "TASK WHERE !completed AND due <= today() + 1d SORT due",
            &env(),
        )
        .unwrap();
        let rows: Vec<_> = r.groups[0]
            .rows
            .iter()
            .map(|r| (r.path.as_str(), r.line, r.text.as_deref().unwrap()))
            .collect();
        assert_eq!(
            rows,
            vec![
                ("Budget.md", Some(1), "payer 📅 2026-12-10"),
                ("Projets/Maison.md", Some(7), "peindre 📅 2026-12-14 ⏫")
            ]
        );
        let r = execute(
            &idx,
            "TASK WHERE tags contains #urgent OR priority >= 4",
            &env(),
        )
        .unwrap();
        assert_eq!(r.total, 2);
        let r = execute(&idx, "TASK GROUP BY file.name", &env()).unwrap();
        assert_eq!(
            r.groups
                .iter()
                .map(|g| g.key.as_ref().unwrap().to_text())
                .collect::<Vec<_>>(),
            vec!["Budget", "Livre", "Maison"]
        );
        assert_eq!(r.groups[2].rows.len(), 2);
        assert_eq!(r.groups[2].rows[1].status, Some('x'));
        // Group keys with a missing value come last.
        let r = execute(&idx, "LIST FROM #projet GROUP BY échéance", &env()).unwrap();
        assert_eq!(r.groups.last().unwrap().key, Some(Value::Null));
        assert_eq!(r.group_prop.as_deref(), Some("échéance"));
        // DESC reverses the groups; missing values still come last.
        let asc = execute(&idx, "TABLE statut, prop(\"statut\"), file.name, statut + \"!\" FROM #projet GROUP BY statut ASC", &env()).unwrap();
        let desc = execute(
            &idx,
            "TABLE statut FROM #projet GROUP BY statut DESC",
            &env(),
        )
        .unwrap();
        let keys = |r: &TqlResult| {
            r.groups
                .iter()
                .filter(|g| g.key != Some(Value::Null))
                .map(|g| g.key.clone())
                .collect::<Vec<_>>()
        };
        let mut rev = keys(&asc);
        assert!(rev.len() >= 2);
        rev.reverse();
        assert_eq!(keys(&desc), rev);
        assert_eq!(
            asc.props,
            vec![
                None,
                Some("statut".into()),
                Some("statut".into()),
                None,
                None
            ]
        );
        let task = execute(&idx, "TASK GROUP BY status", &env()).unwrap();
        assert!(task.props.is_empty() && task.group_prop.is_none());
    }

    #[test]
    fn functions_and_operators() {
        let (_d, idx) = sample();
        let one = |e: &str| {
            let r = execute(
                &idx,
                &format!("TABLE {e} WHERE file.name = \"Maison\""),
                &env(),
            )
            .unwrap();
            r.groups[0].rows[0].cells[0].to_text()
        };
        assert_eq!(one("1 + 2 * 3"), "7");
        assert_eq!(one("(1 + 2) * 3"), "9");
        assert_eq!(one("10 / 4"), "2.5");
        assert_eq!(one("1 / 0"), "");
        assert_eq!(one("today()"), "2026-12-13");
        assert_eq!(one("now()"), "2026-12-13T11:00");
        assert_eq!(one("2026-12-31 - 2026-12-01"), "30d");
        assert_eq!(one("date(\"tomorrow\")"), "2026-12-14");
        assert_eq!(one("échéance + 2w"), "2027-01-03");
        assert_eq!(one("year(échéance) * 100 + month(échéance)"), "202612");
        assert_eq!(one("upper(statut) + \"!\""), "EN COURS!");
        assert_eq!(one("length(file.tags)"), "1");
        assert_eq!(one("join(file.tags, \" \")"), "#projet");
        assert_eq!(one("default(inconnu, \"—\")"), "—");
        assert_eq!(one("choice(priorité > 1, \"haute\", \"basse\")"), "haute");
        assert_eq!(one("round(10 / 3, 2)"), "3.33");
        assert_eq!(one("max(3, 9, 4)"), "9");
        assert_eq!(one("sum(list(1, 2, 3))"), "6");
        assert_eq!(one("startswith(statut, \"EN\")"), "true");
        assert_eq!(one("regextest(\"^en\", statut)"), "true");
        assert_eq!(one("replace(statut, \" \", \"_\")"), "en_cours");
        assert_eq!(one("[[Budget]]"), "Budget");
        assert_eq!(one("file.link = [[Maison]]"), "true");
        assert_eq!(one("prop(\"priorité\") = \"2\""), "true");
        assert_eq!(one("dur(\"1 week\")"), "7d");
        assert_eq!(one("-priorité"), "-2");
        assert_eq!(one("not (statut != \"en cours\")"), "true");
        assert_eq!(one("statut not contains \"fini\""), "true");
        assert_eq!(one("file.tasks"), "2");
        assert_eq!(one("file.ext + \" \" + file.folder"), "md Projets");
        // A missing value matches no range.
        let r = execute(&idx, "LIST WHERE inconnu < 5", &env()).unwrap();
        assert_eq!(r.total, 0);
    }

    #[test]
    fn limit_group_and_max_rows() {
        let (_d, idx) = sample();
        let r = execute(&idx, "LIST SORT file.name LIMIT 2", &env()).unwrap();
        assert_eq!(r.total, 6);
        assert_eq!(r.groups[0].rows.len(), 2);
        let mut e = env();
        e.max_rows = 3;
        let r = execute(&idx, "LIST", &e).unwrap();
        assert!(r.truncated);
        assert_eq!(r.groups[0].rows.len(), 3);
        assert_eq!(r.total, 6);
        // SORT and LIMIT see every match, not only the first max_rows.
        let mut e = env();
        e.max_rows = 2;
        let r = execute(&idx, "LIST SORT file.name DESC LIMIT 3", &e).unwrap();
        let names: Vec<_> = r.groups[0].rows.iter().map(|r| r.path.as_str()).collect();
        assert_eq!(names, vec!["Tableau.md", "Projets/Maison.md"]);
        assert!(r.truncated);
        let r = execute(&idx, "LIST GROUP BY file.name", &env()).unwrap();
        assert_eq!(r.groups.len(), 6);
        assert_eq!(r.groups[0].key.as_ref().unwrap().to_text(), "2026-12-13");
        let r = execute(&idx, "LIST file.folder", &env()).unwrap();
        assert_eq!(r.groups[0].rows[0].cells[0].to_text(), "");
    }

    #[test]
    fn errors_are_explained() {
        for (q, msg) in [
            ("", "starts with TABLE"),
            ("SELECT x", "starts with TABLE"),
            ("TABLE a WHERE", "missing"),
            ("TABLE a FROM", "source is missing"),
            ("TABLE a FROM 12", "FROM takes"),
            ("TABLE a LIMIT x", "LIMIT takes"),
            ("TABLE nope(1)", "unknown function"),
            ("TABLE \"open", "unterminated"),
            ("TABLE a GROUP x", "GROUP BY"),
            ("TABLE a FROM #x FROM #y", "twice"),
            ("TABLE (a", "“)” expected"),
            ("TABLE a ; b", "unexpected"),
            ("TABLE a FROM search(\"(\")", ""),
        ] {
            let e = parse_tql(q).unwrap_err().to_string();
            assert!(e.contains(msg), "{q}: {e}");
        }
        assert!(parse_tql(
            "table a, b as \"B\" from \"x\" where a > 1 sort b desc, a limit 3 // fin"
        )
        .is_ok());
    }

    #[test]
    fn value_serialization() {
        let v = Value::List(vec![
            Value::Number(2.0),
            Value::Date { ms: 0, time: false },
            Value::Link {
                path: "a.md".into(),
                display: "a".into(),
            },
            Value::Null,
        ]);
        assert_eq!(
            serde_json::to_string(&v).unwrap(),
            r#"{"t":"List","v":[{"t":"Number","v":"2"},{"t":"Date","v":"1970-01-01"},{"t":"Link","v":["a.md","a"]},{"t":"Null"}]}"#
        );
    }
}
