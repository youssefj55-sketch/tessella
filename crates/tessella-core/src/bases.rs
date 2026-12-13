//! Reading `.base` files (Obsidian Bases, format described publicly in its
//! help pages) as Tessella views.
//!
//! Each view of the file becomes a TQL query: global and view `filters`
//! (`and`, `or`, `not` and expressions), `order` (columns, with the
//! `displayName` of `properties`), `groupBy`, `sort` and `limit`. Formulas
//! are inlined when their expression can be translated. Anything else is
//! named in the view's warnings, and a filter that cannot be translated
//! stops the view with an error rather than showing wrong rows. The file is
//! only read: Tessella saves its own views as `.tql`.

use std::collections::HashMap;

use yaml_rust2::{Yaml, YamlLoader};

use crate::views::{View, ViewKind};

/// Reads a `.base` file into views. A file that is not valid YAML gives one
/// view holding the error.
pub fn read_base(src: &str, file_name: &str) -> Vec<View> {
    let doc = match YamlLoader::load_from_str(src) {
        Ok(d) => d.into_iter().next().unwrap_or(Yaml::Null),
        Err(e) => {
            let mut v = View::new(file_name, "");
            v.error = Some(format!("not valid YAML: {e}"));
            return vec![v];
        }
    };
    let get = |y: &Yaml, k: &str| -> Yaml { y[k].clone() };
    let mut formulas: HashMap<String, String> = HashMap::new();
    if let Yaml::Hash(h) = get(&doc, "formulas") {
        for (k, v) in h {
            if let (Some(k), Some(v)) = (k.as_str(), scalar(&v)) {
                formulas.insert(k.to_string(), v);
            }
        }
    }
    let mut names: HashMap<String, String> = HashMap::new();
    if let Yaml::Hash(h) = get(&doc, "properties") {
        for (k, v) in h {
            if let (Some(k), Some(n)) = (k.as_str(), v["displayName"].as_str()) {
                names.insert(k.to_string(), n.to_string());
            }
        }
    }
    let tr = Translator {
        formulas: &formulas,
        depth: 0,
    };
    let global = match get(&doc, "filters") {
        Yaml::BadValue | Yaml::Null => Ok(None),
        f => tr.filter(&f).map(Some),
    };
    let views = match get(&doc, "views") {
        Yaml::Array(a) if !a.is_empty() => a,
        _ => vec![Yaml::Hash(Default::default())],
    };
    let many = views.len() > 1;
    views
        .iter()
        .enumerate()
        .map(|(i, y)| {
            let default = if many {
                format!("{file_name} {}", i + 1)
            } else {
                file_name.to_string()
            };
            let name = y["name"].as_str().map(str::to_string).unwrap_or(default);
            let mut v = View::new(name, "");
            match &global {
                Ok(g) => one_view(&tr, y, g.as_deref(), &names, &mut v),
                Err(e) => v.error = Some(e.clone()),
            }
            v
        })
        .collect()
}

fn scalar(y: &Yaml) -> Option<String> {
    match y {
        Yaml::String(s) | Yaml::Real(s) => Some(s.clone()),
        Yaml::Integer(n) => Some(n.to_string()),
        Yaml::Boolean(b) => Some(b.to_string()),
        _ => None,
    }
}

fn quote(s: &str) -> String {
    let mut out = String::from("\"");
    for c in s.chars() {
        if c == '"' || c == '\\' {
            out.push('\\');
        }
        out.push(c);
    }
    out.push('"');
    out
}

fn one_view(
    tr: &Translator,
    y: &Yaml,
    global: Option<&str>,
    names: &HashMap<String, String>,
    v: &mut View,
) {
    let kind = y["type"].as_str().unwrap_or("table");
    v.kind = Some(match kind {
        "table" => ViewKind::Table,
        "cards" => ViewKind::Cards,
        "list" => ViewKind::List,
        other => {
            v.warnings
                .push(format!("view type “{other}” is shown as a table"));
            ViewKind::Table
        }
    });
    let mut wheres: Vec<String> = global.map(str::to_string).into_iter().collect();
    match &y["filters"] {
        Yaml::BadValue | Yaml::Null => {}
        f => match tr.filter(f) {
            Ok(w) => wheres.push(w),
            Err(e) => {
                v.error = Some(e);
                return;
            }
        },
    }
    let mut columns = Vec::new();
    if let Yaml::Array(order) = &y["order"] {
        for c in order {
            let Some(c) = c.as_str() else { continue };
            if c == "file.name" || c == "file.basename" {
                continue;
            }
            match tr.reference(c) {
                Ok(e) => {
                    let header = names.get(c).cloned().unwrap_or_else(|| {
                        c.strip_prefix("note.")
                            .or_else(|| c.strip_prefix("formula."))
                            .unwrap_or(c)
                            .to_string()
                    });
                    columns.push(format!("{e} AS {}", quote(&header)));
                }
                Err(e) => v.warnings.push(format!("column “{c}” left out: {e}")),
            }
        }
    }
    let mut q = String::from("TABLE");
    if !columns.is_empty() {
        q.push(' ');
        q.push_str(&columns.join(", "));
    }
    for w in &wheres {
        q.push_str("\nWHERE ");
        q.push_str(w);
    }
    let direction = |y: &Yaml| {
        if y["direction"]
            .as_str()
            .is_some_and(|d| d.eq_ignore_ascii_case("desc"))
        {
            " DESC"
        } else {
            " ASC"
        }
    };
    if let Some(p) = y["groupBy"]["property"].as_str() {
        match tr.reference(p) {
            Ok(e) => {
                q.push_str("\nGROUP BY ");
                q.push_str(&e);
                q.push_str(direction(&y["groupBy"]));
            }
            Err(e) => v.warnings.push(format!("grouping by “{p}” left out: {e}")),
        }
    }
    if let Yaml::Array(sorts) = &y["sort"] {
        let mut keys = Vec::new();
        for s in sorts {
            let Some(p) = s["property"].as_str() else {
                continue;
            };
            match tr.reference(p) {
                Ok(e) => keys.push(format!("{e}{}", direction(s))),
                Err(e) => v.warnings.push(format!("sorting by “{p}” left out: {e}")),
            }
        }
        if !keys.is_empty() {
            q.push_str("\nSORT ");
            q.push_str(&keys.join(", "));
        }
    }
    if let Some(n) = y["limit"].as_i64().filter(|n| *n >= 0) {
        q.push_str(&format!("\nLIMIT {n}"));
    }
    for key in ["summaries", "groupOrder"] {
        if !matches!(y[key], Yaml::BadValue | Yaml::Null) {
            v.warnings.push(format!("“{key}” is not used yet"));
        }
    }
    v.query = q;
}

struct Translator<'a> {
    formulas: &'a HashMap<String, String>,
    depth: u32,
}

impl Translator<'_> {
    /// A filter: an expression, or `and` / `or` / `not` holding a list.
    fn filter(&self, y: &Yaml) -> Result<String, String> {
        if let Some(s) = scalar(y) {
            return self.expr(&s);
        }
        let Yaml::Hash(h) = y else {
            return Err("a filter must be an expression or and/or/not".into());
        };
        let mut parts = Vec::new();
        for (k, v) in h {
            let k = k.as_str().unwrap_or("");
            let list: Vec<String> = match v {
                Yaml::Array(a) => a.iter().map(|f| self.filter(f)).collect::<Result<_, _>>()?,
                other => vec![self.filter(other)?],
            };
            let joined = |op: &str| {
                if list.is_empty() {
                    "true".to_string()
                } else {
                    format!("({})", list.join(&format!(" {op} ")))
                }
            };
            parts.push(match k {
                "and" => joined("AND"),
                "or" if list.is_empty() => "false".to_string(),
                "or" => joined("OR"),
                "not" if list.is_empty() => "true".to_string(),
                "not" => format!("(NOT ({}))", list.join(" OR ")),
                other => return Err(format!("unknown filter group “{other}”")),
            });
        }
        Ok(match parts.len() {
            0 => "true".to_string(),
            1 => parts.remove(0),
            _ => format!("({})", parts.join(" AND ")),
        })
    }

    fn expr(&self, src: &str) -> Result<String, String> {
        let toks = lex(src)?;
        let mut p = Parser { toks, i: 0 };
        let e = p.or()?;
        if p.i != p.toks.len() {
            return Err(format!("cannot read “{src}”"));
        }
        self.emit(&e).map_err(|m| format!("{m} in “{src}”"))
    }

    /// A column or grouping: `note.x`, `x`, `file.ext`, `formula.y`.
    fn reference(&self, r: &str) -> Result<String, String> {
        self.expr(r)
    }

    fn emit(&self, e: &E) -> Result<String, String> {
        Ok(match e {
            E::Num(n) => n.clone(),
            E::Str(s) => quote(s),
            E::Bool(b) => b.to_string(),
            E::Null => "null".into(),
            E::Path(p) => self.path(p)?,
            E::Not(x) => format!("(NOT ({}))", self.emit(x)?),
            E::Neg(x) => format!("-({})", self.emit(x)?),
            E::Bin(op, a, b) => {
                let tq = match op.as_str() {
                    "==" => "=",
                    "!=" => "!=",
                    "<" | "<=" | ">" | ">=" | "+" | "-" | "*" | "/" => op.as_str(),
                    "&&" => "AND",
                    "||" => "OR",
                    other => return Err(format!("operator {other} is not supported")),
                };
                let side = |x: &E, other: &E| -> Result<String, String> {
                    // A duration written as text next to + or -: "1 week".
                    if let (E::Str(s), "+" | "-") = (x, op.as_str()) {
                        if !matches!(other, E::Str(_)) {
                            if let Some(d) = duration(s) {
                                return Ok(d);
                            }
                        }
                    }
                    self.emit(x)
                };
                format!("({} {tq} {})", side(a, b)?, side(b, a)?)
            }
            // Calls can become `x contains y`, which TQL only allows at
            // comparison level: parentheses keep any nesting valid.
            E::Call(target, name, args) => {
                let c = self.call(target.as_deref(), name, args)?;
                if top_level_space(&c) {
                    format!("({c})")
                } else {
                    c
                }
            }
        })
    }

    fn path(&self, p: &[String]) -> Result<String, String> {
        let first = p[0].as_str();
        let simple = |s: &str| {
            !s.is_empty()
                && s.chars().all(|c| c.is_alphanumeric() || c == '_')
                && !s.starts_with(|c: char| c.is_ascii_digit())
        };
        let prop = |rest: &[String]| -> Result<String, String> {
            match rest {
                [one]
                    if simple(one)
                        && !matches!(
                            one.to_lowercase().as_str(),
                            "file" | "this" | "true" | "false" | "null" | "and" | "or" | "not"
                        ) =>
                {
                    Ok(one.clone())
                }
                [one] => Ok(format!("prop({})", quote(one))),
                more if more.iter().all(|s| simple(s)) => Ok(more.join(".")),
                _ => Err(format!("property “{}” is not supported", rest.join("."))),
            }
        };
        match first {
            "file" => {
                let Some(f) = p.get(1) else {
                    return Err("“file” alone is not supported".into());
                };
                if p.len() > 2 {
                    return Err(format!("file.{} is not supported", p[1..].join(".")));
                }
                Ok(match f.as_str() {
                    "basename" => "file.name".into(),
                    "name" => "(file.name + \".\" + file.ext)".into(),
                    "path" | "folder" | "ext" | "size" | "mtime" | "tags" => format!("file.{f}"),
                    "links" => "file.outlinks".into(),
                    other => return Err(format!("file.{other} is not supported")),
                })
            }
            "note" if p.len() > 1 => prop(&p[1..]),
            "formula" if p.len() == 2 => {
                let Some(src) = self.formulas.get(&p[1]) else {
                    return Err(format!("formula “{}” is not defined", p[1]));
                };
                if self.depth > 16 {
                    return Err("formulas refer to each other in a loop".into());
                }
                let inner = Translator {
                    formulas: self.formulas,
                    depth: self.depth + 1,
                };
                Ok(format!("({})", inner.expr(src)?))
            }
            "this" if p.len() > 1 => {
                if p[1] == "file" {
                    match p.get(2).map(String::as_str) {
                        Some("name") if p.len() == 3 => {
                            Ok("(this.file.name + \".\" + this.file.ext)".into())
                        }
                        Some("basename") if p.len() == 3 => Ok("this.file.name".into()),
                        Some(f @ ("path" | "folder" | "ext")) if p.len() == 3 => {
                            Ok(format!("this.file.{f}"))
                        }
                        _ => Err(format!("{} is not supported", p.join("."))),
                    }
                } else {
                    let rest = if p[1] == "note" { &p[2..] } else { &p[1..] };
                    if !rest.is_empty() && rest.iter().all(|s| simple(s)) {
                        Ok(format!("this.{}", rest.join(".")))
                    } else {
                        Err(format!("{} is not supported", p.join(".")))
                    }
                }
            }
            _ => prop(p),
        }
    }

    fn call(&self, target: Option<&E>, name: &str, args: &[E]) -> Result<String, String> {
        let a = |i: usize| -> Result<String, String> {
            args.get(i)
                .map(|x| self.emit(x))
                .unwrap_or_else(|| Err(format!("{name}() needs an argument")))
        };
        let text_arg = |i: usize| -> Result<String, String> {
            match args.get(i) {
                Some(E::Str(s)) => Ok(s.clone()),
                _ => Err(format!("{name}() needs text")),
            }
        };
        let is_file = matches!(target, Some(E::Path(p)) if p.len() == 1 && p[0] == "file");
        if is_file {
            return match name {
                "hasTag" => {
                    if args.is_empty() {
                        return Err("hasTag() needs a tag".into());
                    }
                    let tags = (0..args.len())
                        .map(|i| {
                            text_arg(i).map(|t| {
                                format!(
                                    "file.tags contains {}",
                                    quote(&format!("#{}", t.trim_start_matches('#')))
                                )
                            })
                        })
                        .collect::<Result<Vec<_>, _>>()?;
                    Ok(format!("({})", tags.join(" OR ")))
                }
                "inFolder" => {
                    let f = text_arg(0)?;
                    let f = f.trim_matches('/');
                    Ok(format!(
                        "(file.folder = {} OR startswith(file.folder, {}))",
                        quote(f),
                        quote(&format!("{f}/"))
                    ))
                }
                "hasLink" => {
                    let l = text_arg(0)?;
                    let l = l.trim_start_matches("[[").trim_end_matches("]]");
                    if l.contains(']') || l.contains('[') {
                        return Err("hasLink() needs a note name".into());
                    }
                    Ok(format!("file.outlinks contains [[{l}]]"))
                }
                "hasProperty" => Ok(format!(
                    "({} != null)",
                    self.path(&["note".into(), text_arg(0)?])?
                )),
                other => Err(format!("file.{other}() is not supported")),
            };
        }
        if let Some(t) = target {
            let v = self.emit(t)?;
            return match name {
                "contains" => Ok(format!("contains({v}, {})", a(0)?)),
                "containsAny" | "containsAll" => {
                    let parts = (0..args.len())
                        .map(|i| a(i).map(|x| format!("contains({v}, {x})")))
                        .collect::<Result<Vec<_>, _>>()?;
                    if parts.is_empty() {
                        return Err(format!("{name}() needs an argument"));
                    }
                    Ok(format!(
                        "({})",
                        parts.join(if name == "containsAny" {
                            " OR "
                        } else {
                            " AND "
                        })
                    ))
                }
                "startsWith" => Ok(format!("startswith({v}, {})", a(0)?)),
                "endsWith" => Ok(format!("endswith({v}, {})", a(0)?)),
                "isEmpty" => Ok(format!("({v} = null OR {v} = \"\")")),
                other => Err(format!(".{other}() is not supported")),
            };
        }
        match name {
            "today" | "now" if args.is_empty() => Ok(format!("{name}()")),
            "date" => Ok(format!("date({})", a(0)?)),
            "number" => Ok(format!("number({})", a(0)?)),
            "if" => Ok(format!(
                "choice({}, {}, {})",
                a(0)?,
                a(1)?,
                args.get(2)
                    .map(|x| self.emit(x))
                    .transpose()?
                    .unwrap_or_else(|| "null".into())
            )),
            "min" | "max" if !args.is_empty() => {
                let all = (0..args.len()).map(&a).collect::<Result<Vec<_>, _>>()?;
                Ok(format!("{name}({})", all.join(", ")))
            }
            other => Err(format!("{other}() is not supported")),
        }
    }
}

/// "1 week", "3d", "2M" → a TQL duration literal.
fn duration(s: &str) -> Option<String> {
    let s = s.trim();
    let digits: String = s.chars().take_while(|c| c.is_ascii_digit()).collect();
    if digits.is_empty() {
        return None;
    }
    let unit = s[digits.len()..].trim();
    let u = match unit {
        "y" | "year" | "years" => "y",
        "M" | "month" | "months" => "mo",
        "w" | "week" | "weeks" => "w",
        "d" | "day" | "days" => "d",
        "h" | "hour" | "hours" => "h",
        "m" | "minute" | "minutes" => "min",
        _ => return None,
    };
    Some(format!("{digits}{u}"))
}

#[derive(Debug, Clone, PartialEq)]
enum T {
    Num(String),
    Str(String),
    Ident(String),
    Op(String),
}

fn lex(src: &str) -> Result<Vec<T>, String> {
    let chars: Vec<char> = src.chars().collect();
    let mut out = Vec::new();
    let mut i = 0;
    while i < chars.len() {
        let c = chars[i];
        if c.is_whitespace() {
            i += 1;
        } else if c == '"' || c == '\'' {
            let mut s = String::new();
            i += 1;
            loop {
                match chars.get(i) {
                    None => return Err(format!("unclosed text in “{src}”")),
                    Some('\\') => {
                        if let Some(n) = chars.get(i + 1) {
                            s.push(*n);
                        }
                        i += 2;
                    }
                    Some(q) if *q == c => {
                        i += 1;
                        break;
                    }
                    Some(x) => {
                        s.push(*x);
                        i += 1;
                    }
                }
            }
            out.push(T::Str(s));
        } else if c.is_ascii_digit() {
            let start = i;
            while i < chars.len() && (chars[i].is_ascii_digit() || chars[i] == '.') {
                i += 1;
            }
            out.push(T::Num(chars[start..i].iter().collect()));
        } else if c.is_alphabetic() || c == '_' || c == '$' {
            let start = i;
            while i < chars.len()
                && (chars[i].is_alphanumeric() || chars[i] == '_' || chars[i] == '$')
            {
                i += 1;
            }
            out.push(T::Ident(chars[start..i].iter().collect()));
        } else {
            let two: String = chars[i..chars.len().min(i + 2)].iter().collect();
            if ["==", "!=", "<=", ">=", "&&", "||"].contains(&two.as_str()) {
                out.push(T::Op(two));
                i += 2;
            } else if "()[],.!<>+-*/%".contains(c) {
                out.push(T::Op(c.to_string()));
                i += 1;
            } else {
                return Err(format!("unexpected “{c}” in “{src}”"));
            }
        }
    }
    Ok(out)
}

#[derive(Debug, Clone)]
enum E {
    Num(String),
    Str(String),
    Bool(bool),
    Null,
    Path(Vec<String>),
    Not(Box<E>),
    Neg(Box<E>),
    Bin(String, Box<E>, Box<E>),
    /// A function (`today()`) or a method (`file.hasTag("x")`).
    Call(Option<Box<E>>, String, Vec<E>),
}

struct Parser {
    toks: Vec<T>,
    i: usize,
}

impl Parser {
    fn op(&mut self, o: &str) -> bool {
        if matches!(self.toks.get(self.i), Some(T::Op(x)) if x == o) {
            self.i += 1;
            true
        } else {
            false
        }
    }

    fn binary(
        &mut self,
        ops: &[&str],
        next: fn(&mut Parser) -> Result<E, String>,
    ) -> Result<E, String> {
        let mut l = next(self)?;
        'outer: loop {
            for o in ops {
                if self.op(o) {
                    let r = next(self)?;
                    l = E::Bin(o.to_string(), Box::new(l), Box::new(r));
                    continue 'outer;
                }
            }
            return Ok(l);
        }
    }

    fn or(&mut self) -> Result<E, String> {
        self.binary(&["||"], Parser::and)
    }
    fn and(&mut self) -> Result<E, String> {
        self.binary(&["&&"], Parser::eq)
    }
    fn eq(&mut self) -> Result<E, String> {
        self.binary(&["==", "!="], Parser::cmp)
    }
    fn cmp(&mut self) -> Result<E, String> {
        self.binary(&["<=", ">=", "<", ">"], Parser::add)
    }
    fn add(&mut self) -> Result<E, String> {
        self.binary(&["+", "-"], Parser::mul)
    }
    fn mul(&mut self) -> Result<E, String> {
        self.binary(&["*", "/", "%"], Parser::unary)
    }

    fn unary(&mut self) -> Result<E, String> {
        if self.op("!") {
            return Ok(E::Not(Box::new(self.unary()?)));
        }
        if self.op("-") {
            return Ok(E::Neg(Box::new(self.unary()?)));
        }
        self.postfix()
    }

    fn args(&mut self) -> Result<Vec<E>, String> {
        let mut args = Vec::new();
        if self.op(")") {
            return Ok(args);
        }
        loop {
            args.push(self.or()?);
            if self.op(")") {
                return Ok(args);
            }
            if !self.op(",") {
                return Err("“,” or “)” expected".into());
            }
        }
    }

    fn postfix(&mut self) -> Result<E, String> {
        let mut e = match self.toks.get(self.i).cloned() {
            Some(T::Num(n)) => {
                self.i += 1;
                E::Num(n)
            }
            Some(T::Str(s)) => {
                self.i += 1;
                E::Str(s)
            }
            Some(T::Ident(id)) => {
                self.i += 1;
                match id.as_str() {
                    "true" => E::Bool(true),
                    "false" => E::Bool(false),
                    "null" => E::Null,
                    _ if self.op("(") => E::Call(None, id, self.args()?),
                    _ => E::Path(vec![id]),
                }
            }
            Some(T::Op(o)) if o == "(" => {
                self.i += 1;
                let e = self.or()?;
                if !self.op(")") {
                    return Err("“)” expected".into());
                }
                e
            }
            _ => return Err("value expected".into()),
        };
        loop {
            if self.op(".") {
                let Some(T::Ident(id)) = self.toks.get(self.i).cloned() else {
                    return Err("name expected after “.”".into());
                };
                self.i += 1;
                if self.op("(") {
                    e = E::Call(Some(Box::new(e)), id, self.args()?);
                } else if let E::Path(p) = &mut e {
                    p.push(id);
                } else {
                    return Err(format!(".{id} is not supported"));
                }
            } else if self.op("[") {
                let Some(T::Str(key)) = self.toks.get(self.i).cloned() else {
                    return Err("only [\"name\"] is supported".into());
                };
                self.i += 1;
                if !self.op("]") {
                    return Err("“]” expected".into());
                }
                match &mut e {
                    E::Path(p) => p.push(key),
                    _ => return Err("only [\"name\"] after a property is supported".into()),
                }
            } else {
                return Ok(e);
            }
        }
    }
}

/// Whether `s` has a space outside parentheses, brackets and strings, so
/// that it needs parentheses to sit inside a larger expression.
fn top_level_space(s: &str) -> bool {
    let mut depth = 0i32;
    let mut in_str = false;
    let mut esc = false;
    for c in s.chars() {
        if in_str {
            if esc {
                esc = false;
            } else if c == '\\' {
                esc = true;
            } else if c == '"' {
                in_str = false;
            }
            continue;
        }
        match c {
            '"' => in_str = true,
            '(' | '[' => depth += 1,
            ')' | ']' => depth -= 1,
            ' ' if depth == 0 => return true,
            _ => {}
        }
    }
    false
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::index::Index;
    use crate::tql::{execute, Env, Value};
    use crate::vault::Vault;
    use std::fs;

    const BASE: &str = r#"
filters:
  and:
    - file.hasTag("livre")
    - not:
        - file.inFolder("Archives")
formulas:
  pages_par_jour: "pages / 10"
  grand: "formula.pages_par_jour > 20"
properties:
  auteur:
    displayName: Auteur
  formula.pages_par_jour:
    displayName: "Pages/jour"
views:
  - type: table
    name: "Longs"
    limit: 10
    filters:
      and:
        - 'statut != "fini"'
        - or:
            - "formula.grand"
            - 'note["note perso"] >= 4'
    order:
      - file.name
      - auteur
      - formula.pages_par_jour
      - formula.inconnue
    groupBy:
      property: note.auteur
      direction: DESC
  - type: cards
    sort:
      - property: pages
        direction: ASC
  - type: map
    filters: 'file.ctime > now()'
"#;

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
        Env {
            origin: "Livres.base".into(),
            now_ms: 1_800_000_000_000,
            utc_offset_min: 0,
            max_rows: 1000,
        }
    }

    #[test]
    fn translates_filters_columns_and_views() {
        let v = read_base(BASE, "Livres");
        assert_eq!(v.len(), 3);
        assert_eq!(v[0].name, "Longs");
        assert_eq!(v[0].kind, Some(ViewKind::Table));
        assert!(v[0].error.is_none(), "{:?}", v[0].error);
        assert!(v[0].query.contains("AS \"Auteur\""), "{}", v[0].query);
        assert!(v[0].query.contains("AS \"Pages/jour\""));
        assert!(v[0].query.contains("GROUP BY auteur DESC"));
        assert!(v[0].query.ends_with("LIMIT 10"));
        assert_eq!(v[0].warnings.len(), 1, "{:?}", v[0].warnings);
        assert!(v[0].warnings[0].contains("formula.inconnue"));
        assert_eq!(v[1].name, "Livres 2");
        assert_eq!(v[1].kind, Some(ViewKind::Cards));
        assert!(v[1].query.contains("SORT pages ASC"));
        // An untranslatable filter stops the view instead of showing wrong rows.
        assert!(v[2].error.as_deref().unwrap().contains("file.ctime"));
        assert_eq!(v[2].warnings.len(), 1);

        let (_d, idx) = vault(&[
            ("A.md", "---\ntags: [livre]\nauteur: Zola\npages: 400\nstatut: en cours\n---\n"),
            ("B.md", "---\ntags: [livre/roman]\nauteur: Hugo\npages: 100\nstatut: en cours\nnote perso: 5\n---\n"),
            ("C.md", "---\ntags: [livre]\nauteur: Sand\npages: 900\nstatut: fini\n---\n"),
            ("D.md", "---\ntags: [livre]\nauteur: Hugo\npages: 50\n---\n"),
            ("Archives/E.md", "---\ntags: [livre]\nauteur: Zola\npages: 999\n---\n"),
            ("F.md", "---\nauteur: Zola\npages: 999\n---\n[[A]]\n"),
        ]);
        let r = execute(&idx, &v[0].query, &env()).unwrap();
        let rows: Vec<(Option<Value>, Vec<String>)> = r
            .groups
            .iter()
            .map(|g| {
                (
                    g.key.clone(),
                    g.rows.iter().map(|x| x.path.clone()).collect(),
                )
            })
            .collect();
        assert_eq!(
            rows,
            vec![
                (Some(Value::Text("Zola".into())), vec!["A.md".to_string()]),
                (Some(Value::Text("Hugo".into())), vec!["B.md".to_string()]),
            ]
        );
        let r = execute(&idx, &v[1].query, &env()).unwrap();
        let all: Vec<&str> = r.groups[0].rows.iter().map(|x| x.path.as_str()).collect();
        assert_eq!(all, vec!["D.md", "B.md", "A.md", "C.md"]);
    }

    #[test]
    fn expressions() {
        let tr = Translator {
            formulas: &HashMap::new(),
            depth: 0,
        };
        let ok = |s: &str| tr.expr(s).unwrap();
        assert_eq!(ok("file.hasLink(\"A\")"), "(file.outlinks contains [[A]])");
        assert_eq!(
            ok("échéance < today() + \"1 week\""),
            "(échéance < (today() + 1w))"
        );
        assert_eq!(
            ok("date(fin) - \"2M\" > now()"),
            "((date(fin) - 2mo) > now())"
        );
        assert_eq!(
            ok("titre.contains('x') && !statut.isEmpty()"),
            "(contains(titre, \"x\") AND (NOT ((statut = null OR statut = \"\"))))"
        );
        assert_eq!(
            ok("file.hasProperty(\"note perso\")"),
            "(prop(\"note perso\") != null)"
        );
        assert_eq!(
            ok("this.file.basename == file.basename"),
            "(this.file.name = file.name)"
        );
        assert_eq!(ok("if(a > 1, \"x\")"), "choice((a > 1), \"x\", null)");
        assert_eq!(
            ok("tags.containsAny(\"a\", \"b\")"),
            "(contains(tags, \"a\") OR contains(tags, \"b\"))"
        );
        for bad in [
            "a % 2",
            "x.toFixed(2)",
            "file.backlinks",
            "(a",
            "a ==",
            "\"open",
            "a ~ b",
            "file.hasTag(x)",
        ] {
            assert!(tr.expr(bad).is_err(), "{bad}");
        }
        let looped: HashMap<String, String> =
            [("a".to_string(), "formula.a + 1".to_string())].into();
        assert!(Translator {
            formulas: &looped,
            depth: 0
        }
        .expr("formula.a")
        .unwrap_err()
        .contains("loop"));
        assert_eq!(
            read_base("filters: [", "X")[0]
                .error
                .as_deref()
                .map(|e| e.starts_with("not valid YAML")),
            Some(true)
        );
        let empty = read_base("", "Vide");
        assert_eq!(empty.len(), 1);
        assert_eq!(empty[0].query, "TABLE");
    }
}
