//! Search query language (operators modelled on the public search docs:
//! implicit AND, OR, -, quotes, parentheses, file:, path:, content:, tag:,
//! line:, block:, section:, task:, task-todo:, task-done:, match-case:,
//! ignore-case:, [property], [property:value], /regex/) and its evaluator.

use std::collections::HashMap;

use regex::{Regex, RegexBuilder};
use serde::{Deserialize, Serialize};

use crate::bitset::Bitset;
use crate::index::{FileId, Index};
use crate::normalize::{fold, fold_with_map, is_word_char, map_range, words};
use crate::parse::{self, LineIndex};
use crate::props::PropValue;
use crate::vault::{self, FileKind};
use crate::Error;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Field {
    /// Content, plus file name/path of notes and canvases.
    Default,
    Content,
    File,
    Path,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Scope {
    Line,
    Block,
    Section,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TaskFilter {
    All,
    Todo,
    Done,
}

#[derive(Debug, Clone, PartialEq)]
pub enum PropCond {
    Exists,
    Null,
    Less(f64),
    Greater(f64),
    Value(Box<Query>),
}

#[derive(Debug, Clone)]
pub enum Query {
    All,
    And(Vec<Query>),
    Or(Vec<Query>),
    Not(Box<Query>),
    Term {
        text: String,
        folded: String,
        field: Field,
        case: Option<bool>,
        exact: bool,
    },
    Regex {
        re: Regex,
        src: String,
        field: Field,
    },
    Tag(String),
    Scoped(Scope, Box<Query>),
    Task(TaskFilter, Box<Query>),
    Prop {
        name: String,
        cond: PropCond,
    },
    Case(bool, Box<Query>),
}

impl PartialEq for Query {
    fn eq(&self, o: &Self) -> bool {
        format!("{self:?}") == format!("{o:?}")
    }
}

// ---------------------------------------------------------------- parsing

#[derive(Debug, Clone, PartialEq)]
enum Tok {
    LParen,
    RParen,
    Or,
    Minus,
    Op(String),
    Word(String),
    Quoted(String),
    Regex(String),
    Prop(String),
}

fn tokenize(s: &str) -> Result<Vec<Tok>, Error> {
    let cs: Vec<char> = s.chars().collect();
    let mut i = 0;
    let mut out = Vec::new();
    while i < cs.len() {
        let c = cs[i];
        if c.is_whitespace() {
            i += 1;
            continue;
        }
        match c {
            '(' => {
                out.push(Tok::LParen);
                i += 1;
            }
            ')' => {
                out.push(Tok::RParen);
                i += 1;
            }
            '-' if i + 1 < cs.len()
                && !cs[i + 1].is_whitespace()
                && (out.is_empty() || !matches!(out.last(), Some(Tok::Op(_)))) =>
            {
                out.push(Tok::Minus);
                i += 1;
            }
            '"' => {
                let mut buf = String::new();
                i += 1;
                while i < cs.len() && cs[i] != '"' {
                    if cs[i] == '\\' && i + 1 < cs.len() {
                        i += 1;
                    }
                    buf.push(cs[i]);
                    i += 1;
                }
                if i >= cs.len() {
                    return Err(Error::Query("unclosed quote".into()));
                }
                i += 1;
                out.push(Tok::Quoted(buf));
            }
            '/' if out
                .last()
                .map(|t| !matches!(t, Tok::Word(_)))
                .unwrap_or(true) =>
            {
                // regex until the next unescaped '/'
                let mut buf = String::new();
                let mut j = i + 1;
                let mut closed = false;
                while j < cs.len() {
                    if cs[j] == '\\' && j + 1 < cs.len() {
                        buf.push(cs[j]);
                        buf.push(cs[j + 1]);
                        j += 2;
                        continue;
                    }
                    if cs[j] == '/' {
                        closed = true;
                        break;
                    }
                    buf.push(cs[j]);
                    j += 1;
                }
                if closed && !buf.is_empty() {
                    out.push(Tok::Regex(buf));
                    i = j + 1;
                } else {
                    // plain word starting with '/'
                    let mut w = String::new();
                    while i < cs.len() && !cs[i].is_whitespace() && cs[i] != ')' {
                        w.push(cs[i]);
                        i += 1;
                    }
                    out.push(Tok::Word(w));
                }
            }
            '[' => {
                let mut depth = 0;
                let mut buf = String::new();
                let mut j = i;
                let mut in_q = false;
                while j < cs.len() {
                    let ch = cs[j];
                    if ch == '"' {
                        in_q = !in_q;
                    }
                    if !in_q {
                        if ch == '[' {
                            depth += 1;
                        } else if ch == ']' {
                            depth -= 1;
                            if depth == 0 {
                                break;
                            }
                        }
                    }
                    if j > i {
                        buf.push(ch);
                    }
                    j += 1;
                }
                if j >= cs.len() {
                    return Err(Error::Query("unclosed [".into()));
                }
                out.push(Tok::Prop(buf));
                i = j + 1;
            }
            _ => {
                let mut w = String::new();
                while i < cs.len() && !cs[i].is_whitespace() && cs[i] != '(' && cs[i] != ')' {
                    if cs[i] == ':' && is_operator(&w) {
                        break;
                    }
                    if cs[i] == '"' && !w.is_empty() {
                        break;
                    }
                    w.push(cs[i]);
                    i += 1;
                }
                if i < cs.len() && cs[i] == ':' && is_operator(&w) {
                    i += 1;
                    out.push(Tok::Op(w.to_lowercase()));
                } else if w == "OR" {
                    out.push(Tok::Or);
                } else if !w.is_empty() {
                    out.push(Tok::Word(w));
                }
            }
        }
    }
    Ok(out)
}

fn is_operator(w: &str) -> bool {
    matches!(
        w.to_lowercase().as_str(),
        "file"
            | "path"
            | "content"
            | "tag"
            | "line"
            | "block"
            | "section"
            | "task"
            | "task-todo"
            | "task-done"
            | "match-case"
            | "ignore-case"
    )
}

struct P {
    toks: Vec<Tok>,
    pos: usize,
}

impl P {
    fn peek(&self) -> Option<&Tok> {
        self.toks.get(self.pos)
    }
    fn next(&mut self) -> Option<Tok> {
        let t = self.toks.get(self.pos).cloned();
        self.pos += 1;
        t
    }

    // or := and (OR and)*
    fn or(&mut self) -> Result<Query, Error> {
        let mut parts = vec![self.and()?];
        while matches!(self.peek(), Some(Tok::Or)) {
            self.pos += 1;
            parts.push(self.and()?);
        }
        Ok(if parts.len() == 1 {
            parts.pop().unwrap()
        } else {
            Query::Or(parts)
        })
    }

    // and := unary+
    fn and(&mut self) -> Result<Query, Error> {
        let mut parts = Vec::new();
        while let Some(t) = self.peek() {
            if matches!(t, Tok::Or | Tok::RParen) {
                break;
            }
            parts.push(self.unary()?);
        }
        if parts.is_empty() {
            return Err(Error::Query("empty expression".into()));
        }
        Ok(if parts.len() == 1 {
            parts.pop().unwrap()
        } else {
            Query::And(parts)
        })
    }

    fn unary(&mut self) -> Result<Query, Error> {
        if matches!(self.peek(), Some(Tok::Minus)) {
            self.pos += 1;
            return Ok(Query::Not(Box::new(self.unary()?)));
        }
        self.atom(Field::Default)
    }

    fn atom(&mut self, field: Field) -> Result<Query, Error> {
        match self.next() {
            Some(Tok::LParen) => {
                let q = self.or_in_field(field)?;
                match self.next() {
                    Some(Tok::RParen) => Ok(q),
                    _ => Err(Error::Query("missing )".into())),
                }
            }
            Some(Tok::Word(w)) => Ok(term(w, field, false)),
            Some(Tok::Quoted(w)) => Ok(term(w, field, true)),
            Some(Tok::Regex(r)) => Ok(Query::Regex {
                re: build_regex(&r, false)?,
                src: r,
                field,
            }),
            Some(Tok::Prop(p)) => parse_prop(&p),
            Some(Tok::Op(op)) => self.operator(&op),
            Some(Tok::Minus) => Ok(Query::Not(Box::new(self.atom(field)?))),
            Some(Tok::Or) => Ok(term("OR".into(), field, false)),
            Some(Tok::RParen) | None => Err(Error::Query("unexpected end of query".into())),
        }
    }

    fn or_in_field(&mut self, field: Field) -> Result<Query, Error> {
        let q = self.or()?;
        Ok(set_field(q, field))
    }

    fn operator(&mut self, op: &str) -> Result<Query, Error> {
        let sub = |p: &mut P, f: Field| -> Result<Query, Error> {
            if p.peek().is_none() {
                return Err(Error::Query(format!("{op}: needs a value")));
            }
            p.atom(f)
        };
        Ok(match op {
            "file" => sub(self, Field::File)?,
            "path" => sub(self, Field::Path)?,
            "content" => sub(self, Field::Content)?,
            "tag" => match self.next() {
                Some(Tok::Word(w)) | Some(Tok::Quoted(w)) => {
                    Query::Tag(fold(w.trim_start_matches('#')))
                }
                _ => return Err(Error::Query("tag: needs a tag".into())),
            },
            "line" => Query::Scoped(Scope::Line, Box::new(sub(self, Field::Content)?)),
            "block" => Query::Scoped(Scope::Block, Box::new(sub(self, Field::Content)?)),
            "section" => Query::Scoped(Scope::Section, Box::new(sub(self, Field::Content)?)),
            "task" => Query::Task(TaskFilter::All, Box::new(sub(self, Field::Content)?)),
            "task-todo" => Query::Task(TaskFilter::Todo, Box::new(sub(self, Field::Content)?)),
            "task-done" => Query::Task(TaskFilter::Done, Box::new(sub(self, Field::Content)?)),
            "match-case" => Query::Case(true, Box::new(sub(self, Field::Default)?)),
            "ignore-case" => Query::Case(false, Box::new(sub(self, Field::Default)?)),
            _ => return Err(Error::Query(format!("unknown operator {op}"))),
        })
    }
}

fn term(text: String, field: Field, exact: bool) -> Query {
    let folded = fold(&text);
    Query::Term {
        text,
        folded,
        field,
        case: None,
        exact,
    }
}

fn set_field(q: Query, f: Field) -> Query {
    if f == Field::Default {
        return q;
    }
    match q {
        Query::Term {
            text,
            folded,
            case,
            exact,
            ..
        } => Query::Term {
            text,
            folded,
            field: f,
            case,
            exact,
        },
        Query::Regex { re, src, .. } => Query::Regex { re, src, field: f },
        Query::And(v) => Query::And(v.into_iter().map(|x| set_field(x, f)).collect()),
        Query::Or(v) => Query::Or(v.into_iter().map(|x| set_field(x, f)).collect()),
        Query::Not(x) => Query::Not(Box::new(set_field(*x, f))),
        other => other,
    }
}

fn build_regex(src: &str, case_sensitive: bool) -> Result<Regex, Error> {
    RegexBuilder::new(src)
        .case_insensitive(!case_sensitive)
        .multi_line(true)
        .size_limit(1 << 22)
        .build()
        .map_err(|e| Error::Query(format!("invalid regex: {e}")))
}

fn parse_prop(inner: &str) -> Result<Query, Error> {
    let (name, rest) = match inner.find(':') {
        Some(i) => (inner[..i].trim(), Some(inner[i + 1..].trim())),
        None => (inner.trim(), None),
    };
    let name = name.trim_matches('"').to_string();
    if name.is_empty() {
        return Err(Error::Query("empty property name".into()));
    }
    let cond = match rest {
        None => PropCond::Exists,
        Some("null") => PropCond::Null,
        Some(v) if v.starts_with('<') || v.starts_with('>') => {
            let n: f64 = v[1..]
                .trim()
                .trim_matches('"')
                .parse()
                .map_err(|_| Error::Query(format!("not a number: {v}")))?;
            if v.starts_with('<') {
                PropCond::Less(n)
            } else {
                PropCond::Greater(n)
            }
        }
        Some("") => PropCond::Exists,
        Some(v) => PropCond::Value(Box::new(parse(v)?)),
    };
    Ok(Query::Prop { name, cond })
}

/// Parse a query string. An empty string matches everything.
pub fn parse(s: &str) -> Result<Query, Error> {
    let toks = tokenize(s)?;
    if toks.is_empty() {
        return Ok(Query::All);
    }
    let mut p = P { toks, pos: 0 };
    let q = p.or()?;
    if p.pos < p.toks.len() {
        return Err(Error::Query("unexpected ')'".into()));
    }
    Ok(q)
}

// ---------------------------------------------------------------- explain

/// Human-readable explanation of a query (F80).
pub fn explain(q: &Query, fr: bool) -> String {
    let (and, or, not, all) = if fr {
        ("et", "ou", "pas", "tous les fichiers")
    } else {
        ("and", "or", "not", "all files")
    };
    match q {
        Query::All => all.into(),
        Query::And(v) => v
            .iter()
            .map(|x| explain(x, fr))
            .collect::<Vec<_>>()
            .join(&format!(" {and} ")),
        Query::Or(v) => format!(
            "({})",
            v.iter()
                .map(|x| explain(x, fr))
                .collect::<Vec<_>>()
                .join(&format!(" {or} "))
        ),
        Query::Not(x) => format!("{not} {}", explain(x, fr)),
        Query::Term { text, field, .. } => {
            let w = match (field, fr) {
                (Field::Default, true) => "contenu ou nom contenant",
                (Field::Default, false) => "content or name containing",
                (Field::Content, true) => "contenu contenant",
                (Field::Content, false) => "content containing",
                (Field::File, true) => "nom de fichier contenant",
                (Field::File, false) => "file name containing",
                (Field::Path, true) => "chemin contenant",
                (Field::Path, false) => "path containing",
            };
            format!("{w} \"{text}\"")
        }
        Query::Regex { src, .. } => format!("/{src}/"),
        Query::Tag(t) => format!("tag #{t}"),
        Query::Scoped(s, x) => {
            let w = match (s, fr) {
                (Scope::Line, true) => "une même ligne avec",
                (Scope::Line, false) => "one line with",
                (Scope::Block, true) => "un même bloc avec",
                (Scope::Block, false) => "one block with",
                (Scope::Section, true) => "une même section avec",
                (Scope::Section, false) => "one section with",
            };
            format!("{w} [{}]", explain(x, fr))
        }
        Query::Task(f, x) => {
            let w = match (f, fr) {
                (TaskFilter::All, true) => "une tâche avec",
                (TaskFilter::All, false) => "a task with",
                (TaskFilter::Todo, true) => "une tâche à faire avec",
                (TaskFilter::Todo, false) => "an open task with",
                (TaskFilter::Done, true) => "une tâche faite avec",
                (TaskFilter::Done, false) => "a completed task with",
            };
            format!("{w} [{}]", explain(x, fr))
        }
        Query::Prop { name, cond } => match cond {
            PropCond::Exists => format!("[{name}]"),
            PropCond::Null => format!("[{name}] = ∅"),
            PropCond::Less(n) => format!("[{name}] < {n}"),
            PropCond::Greater(n) => format!("[{name}] > {n}"),
            PropCond::Value(v) => format!("[{name}] : {}", explain(v, fr)),
        },
        Query::Case(true, x) => format!(
            "{} ({})",
            if fr {
                "respecter la casse"
            } else {
                "match case"
            },
            explain(x, fr)
        ),
        Query::Case(false, x) => format!(
            "{} ({})",
            if fr {
                "ignorer la casse"
            } else {
                "ignore case"
            },
            explain(x, fr)
        ),
    }
}

// ---------------------------------------------------------------- evaluation

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct MatchSpan {
    pub line: usize,
    pub text: String,
    /// Byte ranges inside `text`.
    pub spans: Vec<(usize, usize)>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct SearchHit {
    pub path: String,
    pub matches: Vec<MatchSpan>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct SearchResult {
    pub total: usize,
    pub hits: Vec<SearchHit>,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug, Default)]
pub enum SortOrder {
    #[default]
    NameAsc,
    NameDesc,
    ModifiedDesc,
    ModifiedAsc,
}

struct Ctx<'a> {
    idx: &'a Index,
    cap: usize,
    /// file text cache for verification passes
    texts: std::cell::RefCell<HashMap<u32, Option<std::rc::Rc<String>>>>,
    global_case: bool,
}

impl<'a> Ctx<'a> {
    fn text(&self, id: u32) -> Option<std::rc::Rc<String>> {
        if let Some(t) = self.texts.borrow().get(&id) {
            return t.clone();
        }
        let p = self.idx.text.path(id)?;
        let kind = FileKind::from_path(p);
        let t = if matches!(kind, FileKind::Note | FileKind::Canvas) {
            self.idx.vault.read_text(p).ok().map(std::rc::Rc::new)
        } else {
            None
        };
        self.texts.borrow_mut().insert(id, t.clone());
        t
    }

    fn content_docs(&self) -> Bitset {
        self.idx.text.content_set()
    }

    fn path_scan(&self, needle: &str, name_only: bool, notes_only: bool, case: bool) -> Bitset {
        if !case {
            return self
                .idx
                .text
                .path_matches(&fold(needle), name_only, notes_only);
        }
        let mut b = Bitset::new(self.cap);
        for (id, p) in self.idx.text.iter_paths() {
            if notes_only && !matches!(FileKind::from_path(p), FileKind::Note | FileKind::Canvas) {
                continue;
            }
            let hay = if name_only { vault::file_name(p) } else { p };
            if hay.contains(needle) {
                b.set(id as usize);
            }
        }
        b
    }

    fn path_regex(&self, re: &Regex, name_only: bool) -> Bitset {
        let mut b = Bitset::new(self.cap);
        for f in self.idx.files() {
            let p = f.path.as_str();
            let hay = if name_only { vault::file_name(p) } else { p };
            if re.is_match(hay) {
                if let Some(id) = self.idx.doc_id(p) {
                    b.set(id as usize);
                }
            }
        }
        b
    }

    /// Superset of the documents whose content contains `needle` (folded).
    fn content_candidates(&self, needle_folded: &str) -> Bitset {
        let parts: Vec<&str> = words(needle_folded).collect();
        if parts.is_empty() {
            return self.content_docs();
        }
        let single = parts.len() == 1 && needle_folded.chars().all(is_word_char);
        if single {
            return self.idx.text.docs_with_substring(parts[0]);
        }
        // Multi-part: first part may be a word suffix, last a prefix, middle parts exact words.
        let mut b: Option<Bitset> = None;
        let n = parts.len();
        let starts_word = needle_folded.starts_with(|c: char| is_word_char(c));
        let ends_word = needle_folded.ends_with(|c: char| is_word_char(c));
        for (i, p) in parts.iter().enumerate() {
            let s = if (i == 0 && starts_word) || (i == n - 1 && ends_word) {
                if i == n - 1 && ends_word && !(i == 0 && starts_word) {
                    self.idx.text.docs_with_prefix(p)
                } else {
                    self.idx.text.docs_with_substring(p)
                }
            } else {
                self.idx.text.docs_with_word(p)
            };
            match b.as_mut() {
                None => b = Some(s),
                Some(x) => x.and_with(&s),
            }
        }
        b.unwrap_or_else(|| self.content_docs())
    }

    fn eval(&self, q: &Query, case: bool) -> Bitset {
        match q {
            Query::All => self.idx.text.alive_set(),
            Query::And(v) => {
                // evaluate cheap parts first, verify-heavy parts on the reduced set
                let mut acc = self.idx.text.alive_set();
                let mut order: Vec<&Query> = v.iter().collect();
                order.sort_by_key(|x| cost(x));
                for x in order {
                    if acc.is_empty() {
                        break;
                    }
                    let r = self.eval_within(x, case, &acc);
                    acc.and_with(&r);
                }
                acc
            }
            Query::Or(v) => {
                let mut acc = Bitset::new(self.cap);
                for x in v {
                    acc.or_with(&self.eval(x, case));
                }
                acc
            }
            Query::Not(x) => {
                let mut a = self.idx.text.alive_set();
                a.and_not_with(&self.eval(x, case));
                a
            }
            _ => self.eval_within(q, case, &self.idx.text.alive_set()),
        }
    }

    /// Evaluate `q` but only documents in `within` need to be exact.
    fn eval_within(&self, q: &Query, case: bool, within: &Bitset) -> Bitset {
        match q {
            Query::And(_) | Query::Or(_) | Query::Not(_) | Query::All => self.eval(q, case),
            Query::Case(c, x) => self.eval_within(x, *c, within),
            Query::Term {
                text,
                folded: f,
                field,
                case: tcase,
                ..
            } => {
                let case = tcase.unwrap_or(case);
                match field {
                    Field::File => self.path_scan(text, true, false, case),
                    Field::Path => self.path_scan(text, false, false, case),
                    Field::Content | Field::Default => {
                        let mut cand = self.content_candidates(f);
                        cand.and_with(within);
                        let exact_by_index = !case && f.chars().all(is_word_char) && !f.is_empty();
                        if !exact_by_index {
                            let ids: Vec<usize> = cand.iter().collect();
                            for id in ids {
                                let ok = self
                                    .text(id as u32)
                                    .map(|t| {
                                        if case {
                                            t.contains(text.as_str())
                                        } else {
                                            fold(&t).contains(f.as_str())
                                        }
                                    })
                                    .unwrap_or(false);
                                if !ok {
                                    cand.clear(id);
                                }
                            }
                        }
                        if *field == Field::Default {
                            cand.or_with(&self.path_scan(text, false, true, case));
                        }
                        cand
                    }
                }
            }
            Query::Regex { re, src, field } => {
                let re = if case {
                    build_regex(src, true).unwrap_or_else(|_| re.clone())
                } else {
                    re.clone()
                };
                match field {
                    Field::File => self.path_regex(&re, true),
                    Field::Path => self.path_regex(&re, false),
                    _ => {
                        let mut cand = self.regex_candidates(src);
                        cand.and_with(within);
                        let ids: Vec<usize> = cand.iter().collect();
                        for id in ids {
                            if !self
                                .text(id as u32)
                                .map(|t| re.is_match(&t))
                                .unwrap_or(false)
                            {
                                cand.clear(id);
                            }
                        }
                        if *field == Field::Default {
                            let mut paths = self.path_regex(&re, false);
                            let notes = self.content_docs();
                            paths.and_with(&notes);
                            cand.or_with(&paths);
                        }
                        cand
                    }
                }
            }
            Query::Tag(t) => {
                let files = self.idx.facets.tag_files(t, &self.idx.strings);
                self.files_within(&files, within)
            }
            Query::Prop { name, cond } => {
                let items = matches!(cond, PropCond::Value(_));
                let files = self.idx.facets.prop_files(
                    &name.to_lowercase(),
                    &self.idx.strings,
                    items,
                    |v| prop_matches(Some(v), cond, case),
                );
                self.files_within(&files, within)
            }
            Query::Task(filter, sub) => {
                let mut scope = self.prefilter(sub);
                scope.and_with(within);
                let store = &self.idx.facets.tasks;
                let mut b = Bitset::new(self.cap);
                let mut last: Option<(FileId, Option<u32>)> = None;
                for t in store.iter() {
                    let doc = match last {
                        Some((f, d)) if f == t.file => d,
                        _ => {
                            let d = self.idx.doc_of(t.file);
                            last = Some((t.file, d));
                            d
                        }
                    };
                    let Some(doc) = doc else { continue };
                    if !scope.get(doc as usize) || b.get(doc as usize) {
                        continue;
                    }
                    let st = match filter {
                        TaskFilter::All => true,
                        TaskFilter::Todo => !t.is_done(),
                        TaskFilter::Done => t.is_done(),
                    };
                    if st && fragment_matches(sub, store.text(t), store.folded(t), case) {
                        b.set(doc as usize);
                    }
                }
                b
            }
            Query::Scoped(scope, sub) => {
                let mut cand = self.prefilter(sub);
                cand.and_with(within);
                let ids: Vec<usize> = cand.iter().collect();
                for id in ids {
                    let ok = self
                        .text(id as u32)
                        .map(|t| scoped_match(*scope, sub, &t, case))
                        .unwrap_or(false);
                    if !ok {
                        cand.clear(id);
                    }
                }
                cand
            }
        }
    }

    /// Documents of the given files that are in `within`.
    fn files_within(&self, files: &[FileId], within: &Bitset) -> Bitset {
        let mut b = Bitset::new(self.cap);
        for f in files {
            if let Some(d) = self.idx.doc_of(*f) {
                if within.get(d as usize) {
                    b.set(d as usize);
                }
            }
        }
        b
    }

    /// Superset of documents that could contain a match of `q` in their content.
    fn prefilter(&self, q: &Query) -> Bitset {
        match q {
            Query::Term { folded, .. } => self.content_candidates(folded),
            Query::And(v) => {
                let mut acc = self.content_docs();
                for x in v {
                    if !matches!(x, Query::Not(_)) {
                        acc.and_with(&self.prefilter(x));
                    }
                }
                acc
            }
            Query::Or(v) => {
                let mut acc = Bitset::new(self.cap);
                for x in v {
                    acc.or_with(&self.prefilter(x));
                }
                acc
            }
            Query::Case(_, x) => self.prefilter(x),
            Query::Regex { src, .. } => self.regex_candidates(src),
            _ => self.content_docs(),
        }
    }

    /// Use literals that every match of the regex must contain to narrow candidates.
    fn regex_candidates(&self, src: &str) -> Bitset {
        match required_literals(src) {
            Some(lits) if !lits.is_empty() => {
                let mut acc = Bitset::new(self.cap);
                for l in lits {
                    acc.or_with(&self.content_candidates(&l));
                }
                acc
            }
            _ => self.content_docs(),
        }
    }
}

/// Alternatives of literal fragments, one of which every match contains.
/// None if no useful literal could be extracted.
fn required_literals(src: &str) -> Option<Vec<String>> {
    use regex_syntax::hir::literal::Extractor;
    let hir = regex_syntax::ParserBuilder::new().build().parse(src).ok()?;
    let seq = Extractor::new().extract(&hir);
    let lits = seq.literals()?;
    if lits.is_empty() || lits.len() > 64 {
        return None;
    }
    let mut out: Vec<String> = Vec::new();
    for l in lits {
        let s = String::from_utf8_lossy(l.as_bytes()).to_string();
        // longest run of word characters is a necessary substring
        let best = s
            .split(|c: char| !is_word_char(c))
            .max_by_key(|p| p.len())
            .unwrap_or("");
        if best.chars().count() < 2 {
            return None;
        }
        out.push(fold(best));
    }
    out.sort();
    out.dedup();
    Some(out)
}

fn cost(q: &Query) -> u8 {
    match q {
        Query::Tag(_) | Query::Prop { .. } => 0,
        Query::Term {
            text, case: None, ..
        } if text.chars().all(is_word_char) => 1,
        Query::Term { .. } => 2,
        Query::Task(..) => 2,
        Query::Not(_) => 4,
        Query::Regex { .. } => 5,
        Query::Scoped(..) => 6,
        _ => 3,
    }
}

fn prop_matches(v: Option<&PropValue>, cond: &PropCond, case: bool) -> bool {
    let Some(v) = v else { return false };
    match cond {
        PropCond::Exists => true,
        PropCond::Null => v.is_empty(),
        PropCond::Less(n) => v.as_f64().map(|x| x < *n).unwrap_or(false),
        PropCond::Greater(n) => v.as_f64().map(|x| x > *n).unwrap_or(false),
        PropCond::Value(q) => {
            let vals: Vec<String> = match v {
                PropValue::List(items) => items.iter().map(|i| i.display()).collect(),
                other => vec![other.display()],
            };
            vals.iter().any(|s| fragment_matches(q, s, &fold(s), case))
        }
    }
}

/// Evaluate a sub-query against a piece of text (line, block, task text...).
fn fragment_matches(q: &Query, orig: &str, folded: &str, case: bool) -> bool {
    match q {
        Query::All => true,
        Query::And(v) => v.iter().all(|x| fragment_matches(x, orig, folded, case)),
        Query::Or(v) => v.iter().any(|x| fragment_matches(x, orig, folded, case)),
        Query::Not(x) => !fragment_matches(x, orig, folded, case),
        Query::Term {
            text,
            folded: needle,
            case: tc,
            ..
        } => {
            if tc.unwrap_or(case) {
                orig.contains(text.as_str())
            } else {
                folded.contains(needle.as_str())
            }
        }
        Query::Regex { re, src, .. } => {
            if case {
                build_regex(src, true)
                    .map(|r| r.is_match(orig))
                    .unwrap_or(false)
            } else {
                re.is_match(orig)
            }
        }
        Query::Tag(t) => {
            let needle = format!("#{t}");
            folded.match_indices(&needle).any(|(i, _)| {
                let after = folded[i + needle.len()..].chars().next();
                after
                    .map(|c| !(is_word_char(c) || c == '-') || c == '/')
                    .unwrap_or(true)
            })
        }
        Query::Case(c, x) => fragment_matches(x, orig, folded, *c),
        _ => false,
    }
}

fn scoped_match(scope: Scope, sub: &Query, text: &str, case: bool) -> bool {
    match scope {
        Scope::Line => text
            .lines()
            .any(|l| fragment_matches(sub, l, &fold(l), case)),
        Scope::Block | Scope::Section => {
            let doc = parse::parse(text);
            let ranges: Vec<std::ops::Range<usize>> = if scope == Scope::Block {
                doc.blocks
                    .iter()
                    .filter(|b| b.kind != parse::BlockKind::ListItem)
                    .map(|b| b.range.clone())
                    .collect()
            } else {
                parse::flat_sections(&doc, text.len())
            };
            ranges.into_iter().any(|r| {
                let s = &text[r];
                fragment_matches(sub, s, &fold(s), case)
            })
        }
    }
}

/// Positive content terms of a query, for highlighting.
fn highlight_terms(q: &Query, out: &mut Vec<Query>) {
    match q {
        Query::And(v) | Query::Or(v) => v.iter().for_each(|x| highlight_terms(x, out)),
        Query::Term {
            field: Field::Content | Field::Default,
            ..
        }
        | Query::Regex {
            field: Field::Content | Field::Default,
            ..
        } => out.push(q.clone()),
        Query::Scoped(_, x) | Query::Task(_, x) | Query::Case(_, x) => highlight_terms(x, out),
        Query::Tag(t) => out.push(term(format!("#{t}"), Field::Content, true)),
        _ => {}
    }
}

/// Matching lines (with spans) of a text for the given query.
pub fn match_lines(q: &Query, text: &str, max_lines: usize) -> Vec<MatchSpan> {
    let mut terms = Vec::new();
    highlight_terms(q, &mut terms);
    if terms.is_empty() {
        return Vec::new();
    }
    let lines = LineIndex::new(text);
    let mut spans_by_line: std::collections::BTreeMap<usize, Vec<(usize, usize)>> =
        Default::default();
    let (folded, map) = fold_with_map(text);
    for t in &terms {
        match t {
            Query::Term { text: needle, .. } => {
                let _ = needle;
                let Query::Term {
                    folded: fneedle, ..
                } = t
                else {
                    continue;
                };
                if fneedle.is_empty() {
                    continue;
                }
                for (i, _) in folded.match_indices(fneedle.as_str()) {
                    let (s, e) = map_range(&map, i, i + fneedle.len());
                    spans_by_line
                        .entry(lines.line_of(s))
                        .or_default()
                        .push((s, e));
                }
            }
            Query::Regex { re, .. } => {
                for m in re.find_iter(text) {
                    if m.start() < m.end() {
                        spans_by_line
                            .entry(lines.line_of(m.start()))
                            .or_default()
                            .push((m.start(), m.end()));
                    }
                }
            }
            _ => {}
        }
    }
    let mut out = Vec::new();
    for (line, mut spans) in spans_by_line.into_iter().take(max_lines) {
        let ls = lines.line_start(line);
        let le = text[ls..].find('\n').map(|i| ls + i).unwrap_or(text.len());
        let lt = text[ls..le].trim_end_matches('\r');
        spans.sort();
        let spans = spans
            .into_iter()
            .filter(|(s, _)| *s < ls + lt.len())
            .map(|(s, e)| (s - ls, (e - ls).min(lt.len())))
            .collect();
        out.push(MatchSpan {
            line,
            text: lt.to_string(),
            spans,
        });
    }
    out
}

/// Run a query: total count, hits sorted by file name, the first `limit`
/// hits carrying matching lines.
pub fn search(idx: &Index, q: &Query, sort: SortOrder, limit: usize) -> SearchResult {
    let mut ids = eval_ids(idx, q);
    let total = ids.len();
    if limit < ids.len() / 4 {
        // Only the first `limit` results are returned: partial selection, then sort.
        let cmp = sort_cmp(idx, sort);
        ids.select_nth_unstable_by(limit, &cmp);
        ids.truncate(limit);
        ids.sort_unstable_by(&cmp);
    } else {
        sort_ids(idx, &mut ids, sort);
    }
    let hits = ids
        .iter()
        .filter_map(|id| idx.text.path(*id))
        .take(limit)
        .map(|p| {
            let matches = if matches!(FileKind::from_path(p), FileKind::Note | FileKind::Canvas) {
                idx.vault
                    .read_text(p)
                    .map(|t| match_lines(q, &t, 20))
                    .unwrap_or_default()
            } else {
                Vec::new()
            };
            SearchHit {
                path: p.to_string(),
                matches,
            }
        })
        .collect();
    SearchResult { total, hits }
}

/// Matching doc ids (unsorted).
pub fn eval_ids(idx: &Index, q: &Query) -> Vec<u32> {
    let ctx = Ctx {
        idx,
        cap: idx.text.capacity(),
        texts: Default::default(),
        global_case: false,
    };
    let b = ctx.eval(q, ctx.global_case);
    b.iter().map(|i| i as u32).collect()
}

/// Matching paths sorted by name (convenience for tests/TQL).
pub fn search_paths(idx: &Index, query: &str) -> Result<Vec<String>, Error> {
    let q = parse(query)?;
    let mut ids = eval_ids(idx, &q);
    sort_ids(idx, &mut ids, SortOrder::NameAsc);
    Ok(ids
        .into_iter()
        .filter_map(|id| idx.text.path(id))
        .map(|s| s.to_string())
        .collect())
}

pub fn sort_ids(idx: &Index, ids: &mut [u32], sort: SortOrder) {
    let cmp = sort_cmp(idx, sort);
    ids.sort_unstable_by(cmp);
}

/// Total order on doc ids for a sort mode (ties broken by path).
fn sort_cmp(idx: &Index, sort: SortOrder) -> impl Fn(&u32, &u32) -> std::cmp::Ordering + '_ {
    let t = &idx.text;
    let mt = move |id: u32| {
        t.file_of(id)
            .and_then(|f| idx.entry_by_id(f))
            .map(|f| f.mtime)
            .unwrap_or(0)
    };
    move |a: &u32, b: &u32| {
        let by_name = || {
            t.sort_key(*a)
                .cmp(t.sort_key(*b))
                .then_with(|| t.path(*a).cmp(&t.path(*b)))
        };
        match sort {
            SortOrder::NameAsc => by_name(),
            SortOrder::NameDesc => by_name().reverse(),
            SortOrder::ModifiedAsc => mt(*a).cmp(&mt(*b)).then_with(by_name),
            SortOrder::ModifiedDesc => mt(*b).cmp(&mt(*a)).then_with(by_name),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::vault::Vault;
    use std::fs;

    fn setup() -> (tempfile::TempDir, Index) {
        let d = tempfile::tempdir().unwrap();
        let files = [
            ("Meeting work.md", "---\nstatus: done\nduration: 3\ntags: [work]\n---\nWe had a meeting about work.\n\n# Plans\nNext steps: write the Report.\n- [ ] call Bob 📅 2026-12-20\n- [x] email Alice\n"),
            ("personal/Meetup.md", "Personal meetup at the café.\n#hobby/climbing\n\n```\nsecret code word\n```\n"),
            ("Recipes.md", "---\nstatus: draft\nduration: 10\nempty:\n---\nBanana bread. Ananas cake.\nfoo-bar baz\n# Section A\nalpha beta\n# Section B\nalpha\ngamma\n"),
            ("img/Photo.png", "png"),
        ];
        for (p, c) in files {
            let f = d.path().join(p);
            fs::create_dir_all(f.parent().unwrap()).unwrap();
            fs::write(f, c).unwrap();
        }
        let idx = Index::build(Vault::open(d.path()).unwrap()).unwrap();
        (d, idx)
    }

    fn s(idx: &Index, q: &str) -> Vec<String> {
        search_paths(idx, q).unwrap_or_else(|e| panic!("{q}: {e}"))
    }

    #[test]
    fn basic_terms() {
        let (_d, idx) = setup();
        assert_eq!(s(&idx, "meeting"), vec!["Meeting work.md"]);
        assert_eq!(s(&idx, "ana"), vec!["Recipes.md"]); // substring in words
        assert_eq!(s(&idx, "meetup"), vec!["personal/Meetup.md"]);
        assert_eq!(s(&idx, "cafe"), vec!["personal/Meetup.md"]); // accents ignored
        assert_eq!(s(&idx, "\"meeting about\""), vec!["Meeting work.md"]);
        assert_eq!(s(&idx, "\"about meeting\""), Vec::<String>::new());
        assert_eq!(s(&idx, "foo-bar"), vec!["Recipes.md"]);
        assert_eq!(s(&idx, "personal"), vec!["personal/Meetup.md"]);
        assert_eq!(
            s(&idx, ""),
            vec![
                "Meeting work.md",
                "personal/Meetup.md",
                "img/Photo.png",
                "Recipes.md"
            ]
        );
    }

    #[test]
    fn boolean_ops() {
        let (_d, idx) = setup();
        assert_eq!(
            s(&idx, "meeting work OR meetup personal"),
            vec!["Meeting work.md", "personal/Meetup.md"]
        );
        assert_eq!(s(&idx, "alpha -gamma"), Vec::<String>::new());
        assert_eq!(s(&idx, "alpha (gamma OR zzz)"), vec!["Recipes.md"]);
        assert_eq!(s(&idx, "-meeting -banana").len(), 2);
    }

    #[test]
    fn operators() {
        let (_d, idx) = setup();
        assert_eq!(s(&idx, "file:photo"), vec!["img/Photo.png"]);
        assert_eq!(s(&idx, "path:personal"), vec!["personal/Meetup.md"]);
        assert_eq!(s(&idx, "content:personal"), vec!["personal/Meetup.md"]);
        assert_eq!(s(&idx, "content:meetup"), vec!["personal/Meetup.md"]);
        assert_eq!(s(&idx, "tag:#work"), vec!["Meeting work.md"]);
        assert_eq!(s(&idx, "tag:hobby"), vec!["personal/Meetup.md"]);
        assert_eq!(s(&idx, "tag:climbing"), Vec::<String>::new());
        assert_eq!(s(&idx, "line:(alpha gamma)"), Vec::<String>::new());
        assert_eq!(s(&idx, "line:(alpha beta)"), vec!["Recipes.md"]);
        assert_eq!(s(&idx, "section:(alpha gamma)"), vec!["Recipes.md"]);
        assert_eq!(s(&idx, "section:(beta gamma)"), Vec::<String>::new());
        assert_eq!(s(&idx, "block:(banana ananas)"), vec!["Recipes.md"]);
        assert_eq!(s(&idx, "task-todo:bob"), vec!["Meeting work.md"]);
        assert_eq!(s(&idx, "task-done:bob"), Vec::<String>::new());
        assert_eq!(s(&idx, "task-done:alice"), vec!["Meeting work.md"]);
        assert_eq!(s(&idx, "task:email"), vec!["Meeting work.md"]);
        assert_eq!(s(&idx, "match-case:Report"), vec!["Meeting work.md"]);
        assert_eq!(s(&idx, "match-case:report"), Vec::<String>::new());
        assert_eq!(s(&idx, "ignore-case:REPORT"), vec!["Meeting work.md"]);
    }

    #[test]
    fn properties() {
        let (_d, idx) = setup();
        assert_eq!(s(&idx, "[status]"), vec!["Meeting work.md", "Recipes.md"]);
        assert_eq!(s(&idx, "[status:done]"), vec!["Meeting work.md"]);
        assert_eq!(
            s(&idx, "[status:done OR draft]"),
            vec!["Meeting work.md", "Recipes.md"]
        );
        assert_eq!(s(&idx, "[duration:<5]"), vec!["Meeting work.md"]);
        assert_eq!(s(&idx, "[duration:>5]"), vec!["Recipes.md"]);
        assert_eq!(s(&idx, "[empty:null]"), vec!["Recipes.md"]);
        assert_eq!(s(&idx, "[tags:work]"), vec!["Meeting work.md"]);
    }

    #[test]
    fn regex() {
        let (_d, idx) = setup();
        assert_eq!(s(&idx, r"/\d{4}-\d{2}-\d{2}/"), vec!["Meeting work.md"]);
        assert_eq!(s(&idx, "/ban+ana/"), vec!["Recipes.md"]);
        assert_eq!(s(&idx, "path:/^img\\//"), vec!["img/Photo.png"]);
        assert!(required_literals("banana|split")
            .unwrap()
            .contains(&"banana".to_string()));
        assert!(required_literals(r"\d+").is_none());
    }

    #[test]
    fn errors_and_explain() {
        assert!(parse("(a").is_err());
        assert!(parse("\"a").is_err());
        assert!(parse("[a").is_err());
        assert!(parse("a)").is_err());
        assert!(parse("/[/").is_err());
        assert!(parse("[n:<x]").is_err());
        let q = parse("meeting (work OR -meetup) tag:#a [p:1] line:x").unwrap();
        let e = explain(&q, false);
        assert!(e.contains("tag #a") && e.contains("one line with"), "{e}");
        assert!(explain(&q, true).contains("ou"));
    }

    #[test]
    fn hits_with_lines() {
        let (_d, idx) = setup();
        let q = parse("alpha").unwrap();
        let r = search(&idx, &q, SortOrder::NameAsc, 10);
        assert_eq!(r.total, 1);
        let m = &r.hits[0].matches;
        assert_eq!(m.len(), 2);
        assert_eq!(m[0].text, "alpha beta");
        assert_eq!(m[0].spans, vec![(0, 5)]);
        let q = parse("cafe").unwrap();
        let r = search(&idx, &q, SortOrder::NameDesc, 10);
        let m = &r.hits[0].matches[0];
        assert_eq!(&m.text[m.spans[0].0..m.spans[0].1], "café");
    }
}
