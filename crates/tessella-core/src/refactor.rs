//! Safe refactorings that keep links working: moving/renaming files and
//! folders, renaming headings and block ids.
//!
//! Every refactoring is a two-step process: `plan_*` computes the exact byte
//! edits (a preview the user can confirm), `apply` performs them. Only the
//! link text that must change is rewritten; every other byte of every file is
//! left as it was. `apply` refuses to run if a file changed since the plan.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::ops::Range;

use serde::Serialize;

use crate::history::{History, Reason};
use crate::index::{better_candidate, name_keys, name_matches, normalize_join, target_key, Index};
use crate::normalize::fold;
use crate::parse::{self, LinkKind};
use crate::props::PropValue;
use crate::vault::{self, FileKind};
use crate::watch::OwnWrites;
use crate::Error;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct TextEdit {
    pub range: Range<usize>,
    pub text: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct FileEdit {
    /// Path before the refactoring.
    pub path: String,
    /// Path after it (differs when the file itself moves).
    pub new_path: String,
    #[serde(skip)]
    expected: [u8; 32],
    pub edits: Vec<TextEdit>,
    /// A few changed lines, before and after, for a preview (vault-wide replace).
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub samples: Vec<ReplaceSample>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ReplaceSample {
    /// 0-based line.
    pub line: usize,
    pub before: String,
    pub after: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct Skipped {
    pub path: String,
    pub line: usize,
    pub reason: String,
}

#[derive(Debug, Clone, Default, Serialize)]
pub struct Plan {
    /// File moves (old, new).
    pub moves: Vec<(String, String)>,
    /// Folder moves done in one rename (old, new).
    pub folder_moves: Vec<(String, String)>,
    pub files: Vec<FileEdit>,
    pub links_updated: usize,
    pub skipped: Vec<Skipped>,
    /// A note merged into another, to delete once the plan is applied. Its
    /// content is checked like the edited files' before anything is written.
    pub merged_away: Option<String>,
    #[serde(skip)]
    merged_expected: [u8; 32],
    /// Set for a vault-wide replace, which can be undone as a whole.
    pub undoable: bool,
}

/// The set of files after the planned moves, able to resolve links like the index.
struct World {
    paths: HashSet<String>,
    by_key: HashMap<String, Vec<String>>,
}

impl World {
    fn new(idx: &Index, moved: &HashMap<String, String>) -> World {
        let mut w = World {
            paths: HashSet::new(),
            by_key: HashMap::new(),
        };
        for f in idx.files() {
            let p = moved
                .get(&f.path)
                .cloned()
                .unwrap_or_else(|| f.path.clone());
            for k in name_keys(&p) {
                w.by_key.entry(k).or_default().push(p.clone());
            }
            w.paths.insert(p);
        }
        w
    }

    fn exists(&self, p: &str) -> Option<String> {
        if self.paths.contains(p) {
            Some(p.to_string())
        } else {
            let md = format!("{p}.md");
            self.paths.contains(&md).then_some(md)
        }
    }

    /// Same rules as `Index::resolve_id`, over this set of paths.
    fn resolve(&self, target: &str, from: &str, kind: LinkKind) -> Option<String> {
        let t = target.trim();
        if t.is_empty() {
            return Some(from.to_string());
        }
        let t = t.trim_start_matches("./");
        let from_dir = vault::parent(from);
        if let Some(abs) = t.strip_prefix('/') {
            if let Some(p) = normalize_join("", abs).and_then(|p| self.exists(&p)) {
                return Some(p);
            }
        }
        if kind == LinkKind::Markdown || t.starts_with("../") {
            if let Some(p) = normalize_join(from_dir, t).and_then(|p| self.exists(&p)) {
                return Some(p);
            }
        }
        if let Some(p) = normalize_join("", t).and_then(|p| self.exists(&p)) {
            return Some(p);
        }
        let cands = self.by_key.get(&target_key(t))?;
        let ft = fold(t.trim_start_matches('/'));
        let ft_md = if ft.ends_with(".md") {
            ft.clone()
        } else {
            format!("{ft}.md")
        };
        let has_dir = ft.contains('/');
        let mut best: Option<&str> = None;
        for c in cands {
            if !name_matches(c, &ft, &ft_md, has_dir) {
                continue;
            }
            best = match best {
                Some(b) if !better_candidate(c, b, from_dir) => Some(b),
                _ => Some(c),
            };
        }
        best.map(|s| s.to_string())
    }
}

/// Byte span of the target inside a wikilink's text (`![[target#sub|alias]]`).
fn wiki_target_span(link_text: &str) -> Option<Range<usize>> {
    let open = link_text.find("[[")? + 2;
    let close = link_text.rfind("]]")?;
    let inner = &link_text[open..close];
    let mut end = inner.len();
    let b = inner.as_bytes();
    for (i, c) in b.iter().enumerate() {
        if *c == b'#' || *c == b'|' {
            end = if *c == b'|' && i > 0 && b[i - 1] == b'\\' {
                i - 1
            } else {
                i
            };
            break;
        }
    }
    let raw = &inner[..end];
    let lead = raw.len() - raw.trim_start().len();
    let trail = raw.len() - raw.trim_end().len();
    Some(open + lead..open + end - trail)
}

/// Byte span of the destination path (before `#`) inside `[text](dest "title")`,
/// and whether it is written between angle brackets.
fn markdown_dest_span(link_text: &str) -> Option<(Range<usize>, bool)> {
    if !link_text.ends_with(')') {
        return None;
    }
    let open = link_text.rfind("](")? + 2;
    let inner_end = link_text.len() - 1;
    let inner = &link_text[open..inner_end];
    let lead = inner.len() - inner.trim_start().len();
    let start = open + lead;
    let rest = &link_text[start..inner_end];
    if let Some(r) = rest.strip_prefix('<') {
        let close = r.find('>')?;
        let dest = &r[..close];
        let end = dest.find('#').unwrap_or(dest.len());
        return Some((start + 1..start + 1 + end, true));
    }
    let dest_len = rest.find(char::is_whitespace).unwrap_or(rest.len());
    let dest = &rest[..dest_len];
    let end = dest.find('#').unwrap_or(dest.len());
    Some((start..start + end, false))
}

/// Encode a path for a Markdown link destination.
fn encode_dest(p: &str) -> String {
    let mut out = String::with_capacity(p.len());
    for c in p.chars() {
        match c {
            ' ' => out.push_str("%20"),
            '(' => out.push_str("%28"),
            ')' => out.push_str("%29"),
            '#' => out.push_str("%23"),
            '%' => out.push_str("%25"),
            '<' => out.push_str("%3C"),
            '>' => out.push_str("%3E"),
            '[' => out.push_str("%5B"),
            ']' => out.push_str("%5D"),
            '\\' => out.push_str("%5C"),
            '\t' => out.push_str("%09"),
            c => out.push(c),
        }
    }
    out
}

/// Relative path from folder `from_dir` to `to`.
fn relative(from_dir: &str, to: &str) -> String {
    let a: Vec<&str> = if from_dir.is_empty() {
        vec![]
    } else {
        from_dir.split('/').collect()
    };
    let b: Vec<&str> = to.split('/').collect();
    let mut i = 0;
    while i < a.len() && i + 1 < b.len() && a[i] == b[i] {
        i += 1;
    }
    let mut parts: Vec<&str> = vec![".."; a.len() - i];
    parts.extend_from_slice(&b[i..]);
    parts.join("/")
}

/// Candidate wikilink targets for `dest`, shortest first.
fn wiki_candidates(dest: &str, keep_ext: bool) -> Vec<String> {
    let is_note = FileKind::from_path(dest) == FileKind::Note;
    let base = if is_note && !keep_ext {
        dest.strip_suffix(".md").unwrap_or(dest)
    } else {
        dest
    };
    let segs: Vec<&str> = base.split('/').collect();
    (0..segs.len()).rev().map(|i| segs[i..].join("/")).collect()
}

/// Read a note for editing: `None` when it is not valid UTF-8 (such files are
/// never rewritten, their links are reported instead).
fn read_editable(
    idx: &Index,
    path: &str,
) -> Result<Option<(String, crate::parse::Document)>, Error> {
    let bytes = idx.vault.read(path)?;
    match String::from_utf8(bytes) {
        Ok(text) => {
            let doc = parse::parse(&text);
            Ok(Some((text, doc)))
        }
        Err(_) => Ok(None),
    }
}

fn not_utf8(path: &str) -> Skipped {
    Skipped {
        path: path.to_string(),
        line: 0,
        reason: "not valid UTF-8 text; its links were left as they are".into(),
    }
}

fn hash(content: &[u8]) -> [u8; 32] {
    *blake3::hash(content).as_bytes()
}

fn check_new_path(idx: &Index, from: &str, to: &str) -> Result<(), Error> {
    vault::normalize_rel(to)?;
    if from == to {
        return Err(Error::Other(
            "the new name is the same as the old one".into(),
        ));
    }
    // A case-only rename of the same file is allowed.
    if let Some(existing) = idx.file(to) {
        if existing.path != from {
            return Err(Error::Exists(to.to_string()));
        }
    }
    if vault::file_name(to).trim().is_empty() || vault::stem(to).trim().is_empty() {
        return Err(Error::InvalidPath(to.to_string()));
    }
    Ok(())
}

/// Plan moving/renaming files. Links pointing at them (and relative links
/// written inside them) are rewritten so they keep pointing at the same files.
pub fn plan_moves(idx: &Index, moves: &[(String, String)]) -> Result<Plan, Error> {
    let mut targets: HashSet<&str> = HashSet::new();
    for (from, to) in moves {
        if idx.file(from).is_none() {
            return Err(Error::NotFound(from.clone()));
        }
        if !targets.insert(to) {
            return Err(Error::Exists(to.clone()));
        }
        if !moves.iter().any(|(f, _)| f == to) {
            check_new_path(idx, from, to)?;
        }
    }
    plan_link_moves(idx, moves)
}

/// Link edits for files taking the places of others; `moves` is checked by the caller.
fn plan_link_moves(idx: &Index, moves: &[(String, String)]) -> Result<Plan, Error> {
    let moved: HashMap<String, String> = moves.iter().cloned().collect();
    let world = World::new(idx, &moved);
    let new_of = |p: &str| moved.get(p).cloned().unwrap_or_else(|| p.to_string());

    // Notes whose links may need rewriting.
    let mut sources: HashSet<String> = HashSet::new();
    let mut keys: HashSet<String> = HashSet::new();
    for (from, to) in moves {
        for b in idx.backlinks(from) {
            sources.insert(b.source);
        }
        if idx.note(from).is_some() {
            sources.insert(from.clone());
        }
        keys.extend(name_keys(to));
    }
    // Links by name to *other* files with a name a moved file now takes.
    for f in idx.files() {
        if name_keys(&f.path).iter().any(|k| keys.contains(k)) {
            for b in idx.backlinks(&f.path) {
                sources.insert(b.source);
            }
        }
    }
    let mut plan = Plan {
        moves: moves.to_vec(),
        ..Default::default()
    };
    let mut sources: Vec<String> = sources.into_iter().collect();
    sources.sort();
    for src in sources {
        let src_new = new_of(&src);
        let Some((text, doc)) = read_editable(idx, &src)? else {
            let (_, doc) = idx.parse_note(&src)?;
            let affected = doc.links.iter().any(|l| {
                idx.resolve(&l.target, &src, l.kind).is_some_and(|r| {
                    world.resolve(&l.target, &src_new, l.kind).as_deref()
                        != Some(new_of(&r).as_str())
                })
            });
            if affected {
                plan.skipped.push(not_utf8(&src));
            }
            continue;
        };
        let mut edits = Vec::new();
        for l in &doc.links {
            let Some(old_target) = idx.resolve(&l.target, &src, l.kind) else {
                continue;
            };
            let want = new_of(&old_target);
            if world.resolve(&l.target, &src_new, l.kind).as_deref() == Some(want.as_str()) {
                continue;
            }
            let link_text = &text[l.range.clone()];
            match l.kind {
                LinkKind::Wiki => {
                    let Some(span) = wiki_target_span(link_text) else {
                        continue;
                    };
                    let keep_ext = fold(&l.target).ends_with(".md");
                    let mut cands = wiki_candidates(&want, keep_ext);
                    // Keep the writer's style: a link written with a folder stays a full path.
                    if l.target.trim_start_matches('/').contains('/') {
                        cands.reverse();
                    }
                    let choice = cands.into_iter().find(|c| {
                        world.resolve(c, &src_new, LinkKind::Wiki).as_deref() == Some(want.as_str())
                    });
                    match choice {
                        Some(c) => {
                            edits.push(TextEdit {
                                range: l.range.start + span.start..l.range.start + span.end,
                                text: c,
                            });
                        }
                        None => plan.skipped.push(Skipped {
                            path: src.clone(),
                            line: l.line,
                            reason: "no unambiguous name for the new location".into(),
                        }),
                    }
                }
                LinkKind::Markdown => {
                    let Some((span, angle)) = markdown_dest_span(link_text) else {
                        plan.skipped.push(Skipped {
                            path: src.clone(),
                            line: l.line,
                            reason: "reference-style link: edit its definition".into(),
                        });
                        continue;
                    };
                    let rel = relative(vault::parent(&src_new), &want);
                    let candidates = [rel, format!("/{want}")];
                    let choice = candidates.into_iter().find(|c| {
                        world.resolve(c, &src_new, LinkKind::Markdown).as_deref()
                            == Some(want.as_str())
                    });
                    match choice {
                        Some(c) => {
                            let written = if angle { c } else { encode_dest(&c) };
                            edits.push(TextEdit {
                                range: l.range.start + span.start..l.range.start + span.end,
                                text: written,
                            });
                        }
                        None => plan.skipped.push(Skipped {
                            path: src.clone(),
                            line: l.line,
                            reason: "cannot express the new location".into(),
                        }),
                    }
                }
            }
        }
        if !edits.is_empty() {
            plan.links_updated += edits.len();
            plan.files.push(FileEdit {
                path: src.clone(),
                new_path: src_new,
                expected: hash(text.as_bytes()),
                edits,
                samples: Vec::new(),
            });
        }
    }
    // Canvas files point at notes and attachments by their vault path.
    for f in idx.files() {
        if f.kind != vault::FileKind::Canvas {
            continue;
        }
        let Ok(text) = String::from_utf8(idx.vault.read(&f.path)?) else {
            continue;
        };
        let edits = canvas_file_edits(&text, &moved);
        if !edits.is_empty() {
            plan.links_updated += edits.len();
            plan.files.push(FileEdit {
                path: f.path.clone(),
                new_path: new_of(&f.path),
                expected: hash(text.as_bytes()),
                edits,
                samples: Vec::new(),
            });
        }
    }
    Ok(plan)
}

/// Edits that point the `"file"` values of a JSON Canvas at the new paths.
/// Only the string itself changes, so the rest of the file stays byte for
/// byte as it was (key order, spacing, unknown keys).
pub fn canvas_file_edits(text: &str, moved: &HashMap<String, String>) -> Vec<TextEdit> {
    let b = text.as_bytes();
    let mut out = Vec::new();
    let mut i = 0;
    // The string token that was just read, if it was the key "file".
    let mut after_file_key = false;
    let mut want_value = false;
    while i < b.len() {
        match b[i] {
            b'"' => {
                let start = i;
                i += 1;
                while i < b.len() && b[i] != b'"' {
                    i += if b[i] == b'\\' { 2 } else { 1 };
                }
                i = (i + 1).min(b.len());
                let token = &text[start..i];
                if want_value {
                    want_value = false;
                    if let Ok(old) = serde_json::from_str::<String>(token) {
                        if let Some(new) = moved.get(&old) {
                            if let Ok(json) = serde_json::to_string(new) {
                                out.push(TextEdit {
                                    range: start..i,
                                    text: json,
                                });
                            }
                        }
                    }
                } else {
                    after_file_key =
                        serde_json::from_str::<String>(token).is_ok_and(|k| k == "file");
                }
                continue;
            }
            b':' if after_file_key => {
                after_file_key = false;
                want_value = true;
            }
            c if c.is_ascii_whitespace() => {}
            _ => {
                after_file_key = false;
                want_value = false;
            }
        }
        i += 1;
    }
    out
}

/// Plan renaming one file (`from` → `to`, both vault paths).
pub fn plan_rename(idx: &Index, from: &str, to: &str) -> Result<Plan, Error> {
    plan_moves(idx, &[(from.to_string(), to.to_string())])
}

/// Plan merging note `from` into note `into` (F53): its body is added at the
/// end of `into`, its properties join those of `into` (lists are combined; a
/// different single value keeps the one of `into` and is reported), links to
/// `from` now point at `into`, and `from` is deleted once the plan is applied.
pub fn plan_merge(idx: &Index, from: &str, into: &str) -> Result<Plan, Error> {
    if from == into {
        return Err(Error::Other("a note cannot be merged into itself".into()));
    }
    for p in [from, into] {
        if idx.note(p).is_none() {
            return Err(Error::NotFound(p.to_string()));
        }
    }
    let src_bytes = idx.vault.read(from)?;
    let src = String::from_utf8(src_bytes.clone())
        .map_err(|_| Error::Other(format!("{from} is not UTF-8")))?;
    let dst = idx.vault.read_text(into)?;
    let mut plan = plan_link_moves(idx, &[(from.to_string(), into.to_string())])?;
    plan.moves.clear();
    // Links written inside `from`, rewritten for the place of `into`.
    let src_edits: Vec<TextEdit> = plan
        .files
        .iter()
        .filter(|f| f.path == from)
        .flat_map(|f| f.edits.clone())
        .collect();
    let src = apply_edits(&src, &src_edits)?;
    let dst_edits: Vec<TextEdit> = plan
        .files
        .iter()
        .filter(|f| f.path == into)
        .flat_map(|f| f.edits.clone())
        .collect();
    plan.files.retain(|f| f.path != from && f.path != into);
    let mut merged = apply_edits(&dst, &dst_edits)?;

    let src_doc = parse::parse(&src);
    let body_start = src_doc.frontmatter.as_ref().map_or(0, |f| f.range.end);
    if let Some(fm) = &src_doc.frontmatter {
        if fm.error.is_some() {
            return Err(Error::Other(format!(
                "the properties of {from} cannot be read; fix them first"
            )));
        }
        for (key, value) in &fm.props {
            let have = parse::parse(&merged).frontmatter.and_then(|f| {
                f.props
                    .into_iter()
                    .find(|(k, _)| k.eq_ignore_ascii_case(key))
            });
            let next = match (have, value) {
                (None, v) => Some(v.clone()),
                (Some((_, PropValue::List(a))), PropValue::List(b)) => {
                    let mut all = a.clone();
                    for v in b {
                        if !all.contains(v) {
                            all.push(v.clone());
                        }
                    }
                    (all != a).then_some(PropValue::List(all))
                }
                (Some((_, PropValue::List(a))), v) if !matches!(v, PropValue::Map(_)) => {
                    (!a.contains(v)).then(|| PropValue::List([a.clone(), vec![v.clone()]].concat()))
                }
                (Some((_, a)), b) if a == *b => None,
                (Some(_), _) => {
                    plan.skipped.push(Skipped {
                        path: from.to_string(),
                        line: 0,
                        reason: format!("property {key:?}: the value of {into} is kept"),
                    });
                    None
                }
            };
            if let Some(v) = next {
                merged = crate::propedit::set_property(&merged, key, Some(&v))?;
            }
        }
    }
    let body = src[body_start..].trim_start_matches(['\n', '\r']);
    if !body.trim().is_empty() {
        let trimmed = merged.trim_end_matches(['\n', '\r']).len();
        merged.truncate(trimmed);
        if !merged.is_empty() {
            merged.push_str("\n\n");
        }
        merged.push_str(body);
        if !merged.ends_with('\n') {
            merged.push('\n');
        }
    }
    let links_inside = src_edits.len() + dst_edits.len();
    plan.links_updated = plan.links_updated.saturating_sub(links_inside);
    plan.files.push(FileEdit {
        path: into.to_string(),
        new_path: into.to_string(),
        expected: hash(dst.as_bytes()),
        edits: vec![minimal_edit(&dst, &merged)],
        samples: Vec::new(),
    });
    plan.files.sort_by(|a, b| a.path.cmp(&b.path));
    plan.merged_away = Some(from.to_string());
    plan.merged_expected = hash(&src_bytes);
    Ok(plan)
}

/// What a vault-wide replace looks for.
#[derive(Debug, Clone, Default)]
pub struct ReplaceQuery {
    pub find: String,
    pub replacement: String,
    /// `find` is a regular expression and `replacement` may use $1, ${name}.
    pub regex: bool,
    pub case_sensitive: bool,
    /// Only notes in this folder (and below); "" for the whole vault.
    pub folder: String,
}

/// Plan replacing text in every note (F81). Each note changed is kept in the
/// history before and after, and the whole replace can be undone.
pub fn plan_replace(idx: &Index, q: &ReplaceQuery) -> Result<Plan, Error> {
    if q.find.is_empty() {
        return Err(Error::Other("type the text to find".into()));
    }
    let pattern = if q.regex {
        q.find.clone()
    } else {
        regex::escape(&q.find)
    };
    let re = regex::RegexBuilder::new(&pattern)
        .case_insensitive(!q.case_sensitive)
        .multi_line(true)
        .size_limit(1 << 22)
        .build()
        .map_err(|e| Error::Other(format!("invalid regular expression: {e}")))?;
    if re.is_match("") {
        return Err(Error::Other(
            "the expression also matches empty text; make it match at least one character".into(),
        ));
    }
    let folder = q.folder.trim_matches('/');
    let prefix = format!("{folder}/");
    let mut paths: Vec<String> = idx
        .files()
        .filter(|f| f.kind == FileKind::Note && (folder.is_empty() || f.path.starts_with(&prefix)))
        .map(|f| f.path.clone())
        .collect();
    paths.sort();
    let mut plan = Plan {
        undoable: true,
        ..Default::default()
    };
    for path in paths {
        let bytes = idx.vault.read(&path)?;
        let text = match String::from_utf8(bytes) {
            Ok(text) => text,
            Err(e) => {
                if re.is_match(&String::from_utf8_lossy(e.as_bytes())) {
                    plan.skipped.push(not_utf8(&path));
                }
                continue;
            }
        };
        let mut edits = Vec::new();
        for caps in re.captures_iter(&text) {
            let m = caps.get(0).expect("group 0");
            let mut out = String::new();
            if q.regex {
                caps.expand(&q.replacement, &mut out);
            } else {
                out.push_str(&q.replacement);
            }
            if out != m.as_str() {
                edits.push(TextEdit {
                    range: m.range(),
                    text: out,
                });
            }
        }
        if edits.is_empty() {
            continue;
        }
        let mut samples: Vec<ReplaceSample> = Vec::new();
        for e in &edits {
            let line = text[..e.range.start].matches('\n').count();
            if samples.iter().any(|s| s.line == line) {
                continue;
            }
            if samples.len() == 3 {
                break;
            }
            let start = text[..e.range.start].rfind('\n').map_or(0, |i| i + 1);
            let end = text[e.range.end..]
                .find('\n')
                .map_or(text.len(), |i| e.range.end + i);
            let local: Vec<TextEdit> = edits
                .iter()
                .filter(|x| x.range.start >= start && x.range.end <= end)
                .map(|x| TextEdit {
                    range: x.range.start - start..x.range.end - start,
                    text: x.text.clone(),
                })
                .collect();
            let before = &text[start..end];
            samples.push(ReplaceSample {
                line,
                before: before.to_string(),
                after: apply_edits(before, &local)?,
            });
        }
        plan.links_updated += edits.len();
        plan.files.push(FileEdit {
            path: path.clone(),
            new_path: path,
            expected: hash(text.as_bytes()),
            edits,
            samples,
        });
    }
    Ok(plan)
}

/// Plan moving a folder with everything in it.
pub fn plan_move_folder(idx: &Index, from: &str, to: &str) -> Result<Plan, Error> {
    let from = from.trim_end_matches('/');
    let to = to.trim_end_matches('/');
    vault::normalize_rel(from)?;
    vault::normalize_rel(to)?;
    if to == from || to.starts_with(&format!("{from}/")) {
        return Err(Error::Other("a folder cannot be moved into itself".into()));
    }
    if idx.vault.exists(to) {
        return Err(Error::Exists(to.to_string()));
    }
    let pre = format!("{from}/");
    let moves: Vec<(String, String)> = idx
        .files()
        .filter(|f| f.path.starts_with(&pre))
        .map(|f| (f.path.clone(), format!("{to}/{}", &f.path[pre.len()..])))
        .collect();
    let mut plan = if moves.is_empty() {
        Plan::default()
    } else {
        plan_moves(idx, &moves)?
    };
    plan.folder_moves.push((from.to_string(), to.to_string()));
    Ok(plan)
}

/// Normalised comparison of heading texts.
fn same_heading(a: &str, b: &str) -> bool {
    let n = |s: &str| fold(&s.split_whitespace().collect::<Vec<_>>().join(" "));
    n(a) == n(b)
}

/// Characters that cannot appear in a heading or block id that links point to.
fn check_link_safe(s: &str, what: &str) -> Result<(), Error> {
    if s.trim().is_empty() || s.contains(['\n', '\r', '#', '|', '[', ']', '^']) {
        return Err(Error::Other(format!(
            "this {what} cannot be used in links (empty, or contains # | [ ] ^ or a line break)"
        )));
    }
    Ok(())
}

/// Rewrite one component of a link subpath (`A#B`) in links pointing at `path`.
fn plan_subpath_rename(
    idx: &Index,
    path: &str,
    matches_old: &dyn Fn(&str) -> bool,
    new: &str,
    plan: &mut Plan,
    own_edits: Vec<TextEdit>,
) -> Result<(), Error> {
    let mut sources: Vec<String> = idx.backlinks(path).into_iter().map(|b| b.source).collect();
    sources.push(path.to_string());
    sources.sort();
    sources.dedup();
    for src in sources {
        let Some((text, doc)) = read_editable(idx, &src)? else {
            plan.skipped.push(not_utf8(&src));
            continue;
        };
        let mut edits = if src == path {
            own_edits.clone()
        } else {
            Vec::new()
        };
        for l in &doc.links {
            let Some(sub) = &l.subpath else { continue };
            if idx.resolve(&l.target, &src, l.kind).as_deref() != Some(path) {
                continue;
            }
            // A range of headings (`A..C`) names two headings in one component.
            let names_old =
                |c: &str| matches_old(c) || (c.contains("..") && c.split("..").any(matches_old));
            if !sub.split('#').any(names_old) {
                continue;
            }
            let link_text = &text[l.range.clone()];
            // Locate the written subpath: after the first '#' following the target.
            let (base, written_end) = match l.kind {
                LinkKind::Wiki => {
                    let Some(t) = wiki_target_span(link_text) else {
                        continue;
                    };
                    let close = link_text.rfind("]]").unwrap_or(link_text.len());
                    let rest = &link_text[t.end..close];
                    let Some(h) = rest.find('#') else { continue };
                    let after = t.end + h + 1;
                    let pipe = link_text[after..close].find('|').map(|i| {
                        let i = after + i;
                        if link_text.as_bytes()[i - 1] == b'\\' {
                            i - 1
                        } else {
                            i
                        }
                    });
                    (after, pipe.unwrap_or(close))
                }
                LinkKind::Markdown => {
                    let Some((span, angle)) = markdown_dest_span(link_text) else {
                        continue;
                    };
                    let close = if angle {
                        link_text[span.end..]
                            .find('>')
                            .map(|i| span.end + i)
                            .unwrap_or(link_text.len())
                    } else {
                        link_text[span.end..]
                            .find(char::is_whitespace)
                            .map(|i| span.end + i)
                            .unwrap_or(link_text.len() - 1)
                    };
                    if !link_text[span.end..].starts_with('#') {
                        continue;
                    }
                    (span.end + 1, close)
                }
            };
            let written = &link_text[base..written_end];
            let encoded = l.kind == LinkKind::Markdown && written.contains("%20");
            let decoded = if l.kind == LinkKind::Markdown {
                parse::percent_decode(written)
            } else {
                written.to_string()
            };
            let replaced: Vec<String> = decoded
                .split('#')
                .map(|c| {
                    if matches_old(c) {
                        new.to_string()
                    } else if c.contains("..") {
                        c.split("..")
                            .map(|p| {
                                if matches_old(p) {
                                    new.to_string()
                                } else {
                                    p.to_string()
                                }
                            })
                            .collect::<Vec<_>>()
                            .join("..")
                    } else {
                        c.to_string()
                    }
                })
                .collect();
            let mut new_written = replaced.join("#");
            if encoded || (l.kind == LinkKind::Markdown && new_written.contains(' ')) {
                new_written = new_written.replace(' ', "%20");
            }
            edits.push(TextEdit {
                range: l.range.start + base..l.range.start + written_end,
                text: new_written,
            });
        }
        if !edits.is_empty() {
            plan.links_updated += edits.len() - if src == path { own_edits.len() } else { 0 };
            plan.files.push(FileEdit {
                path: src.clone(),
                new_path: src.clone(),
                expected: hash(text.as_bytes()),
                edits,
                samples: Vec::new(),
            });
        }
    }
    Ok(())
}

/// Plan renaming the heading on `line` (0-based) of `path`.
pub fn plan_rename_heading(
    idx: &Index,
    path: &str,
    line: usize,
    new_text: &str,
) -> Result<Plan, Error> {
    check_link_safe(new_text, "heading")?;
    let (text, doc) = read_editable(idx, path)?
        .ok_or_else(|| Error::Other(format!("{path} is not valid UTF-8 text")))?;
    let h = doc
        .headings
        .iter()
        .find(|h| h.line == line)
        .ok_or_else(|| Error::NotFound(format!("{path}: no heading on line {}", line + 1)))?;
    let old = h.text.clone();
    // Span of the heading's own text inside its line (ATX: after the #s; setext: the first line).
    let line_start = text[..h.range.start]
        .rfind('\n')
        .map(|i| i + 1)
        .unwrap_or(0)
        .max(h.range.start);
    let line_end = text[line_start..]
        .find('\n')
        .map(|i| line_start + i)
        .unwrap_or(text.len());
    let line_text = &text[line_start..line_end];
    let pos = line_text.find(old.as_str()).ok_or_else(|| {
        Error::Other("the heading text could not be located (formatting inside it?)".into())
    })?;
    let own = vec![TextEdit {
        range: line_start + pos..line_start + pos + old.len(),
        text: new_text.trim().to_string(),
    }];
    let mut plan = Plan::default();
    let new_t = new_text.trim().to_string();
    plan_subpath_rename(
        idx,
        path,
        &|c: &str| !c.starts_with('^') && same_heading(c, &old),
        &new_t,
        &mut plan,
        own,
    )?;
    Ok(plan)
}

/// Plan renaming the block id `^old` of `path` to `^new`.
pub fn plan_rename_block(idx: &Index, path: &str, old: &str, new: &str) -> Result<Plan, Error> {
    let old = old.trim_start_matches('^');
    let new = new.trim_start_matches('^');
    if new.is_empty() || !new.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') {
        return Err(Error::Other(
            "a block id may only contain letters, digits and -".into(),
        ));
    }
    let (text, doc) = read_editable(idx, path)?
        .ok_or_else(|| Error::Other(format!("{path} is not valid UTF-8 text")))?;
    let b = doc
        .blocks
        .iter()
        .find(|b| b.id.as_deref() == Some(old))
        .ok_or_else(|| Error::NotFound(format!("^{old}")))?;
    if doc.blocks.iter().any(|b| b.id.as_deref() == Some(new)) {
        return Err(Error::Exists(format!("^{new}")));
    }
    let marker = format!("^{old}");
    let region = &text[b.range.clone()];
    let pos = region
        .rfind(&marker)
        .ok_or_else(|| Error::Other("block id not found in its block".into()))?;
    let start = b.range.start + pos + 1;
    let own = vec![TextEdit {
        range: start..start + old.len(),
        text: new.to_string(),
    }];
    let mut plan = Plan::default();
    let target = format!("^{old}");
    plan_subpath_rename(
        idx,
        path,
        &|c: &str| c == target,
        &format!("^{new}"),
        &mut plan,
        own,
    )?;
    Ok(plan)
}

/// Smallest single edit turning `old` into `new` (common prefix and suffix kept).
fn minimal_edit(old: &str, new: &str) -> TextEdit {
    let mut start = old
        .bytes()
        .zip(new.bytes())
        .take_while(|(a, b)| a == b)
        .count();
    while !old.is_char_boundary(start) || !new.is_char_boundary(start) {
        start -= 1;
    }
    let max_suffix = old.len().min(new.len()) - start;
    let mut suffix = old
        .bytes()
        .rev()
        .zip(new.bytes().rev())
        .take(max_suffix)
        .take_while(|(a, b)| a == b)
        .count();
    while !old.is_char_boundary(old.len() - suffix) || !new.is_char_boundary(new.len() - suffix) {
        suffix -= 1;
    }
    TextEdit {
        range: start..old.len() - suffix,
        text: new[start..new.len() - suffix].to_string(),
    }
}

/// Plan setting (or removing, with `None`) one property of one note.
pub fn plan_set_property(
    idx: &Index,
    path: &str,
    key: &str,
    value: Option<&crate::props::PropValue>,
) -> Result<Plan, Error> {
    if idx.note(path).is_none() {
        return Err(Error::NotFound(path.to_string()));
    }
    let bytes = idx.vault.read(path)?;
    let text =
        String::from_utf8(bytes).map_err(|_| Error::Other(format!("{path} is not UTF-8")))?;
    let new = crate::propedit::set_property(&text, key, value)?;
    let mut plan = Plan::default();
    if new != text {
        plan.files.push(FileEdit {
            path: path.to_string(),
            new_path: path.to_string(),
            expected: hash(text.as_bytes()),
            edits: vec![minimal_edit(&text, &new)],
            samples: Vec::new(),
        });
    }
    Ok(plan)
}

/// Plan renaming a property key in every note that has it (case-insensitive).
pub fn plan_rename_property(idx: &Index, old: &str, new: &str) -> Result<Plan, Error> {
    let lower = old.to_lowercase();
    let mut plan = Plan::default();
    let mut paths: Vec<String> = idx
        .notes()
        .filter(|(_, _, n)| n.props.iter().any(|(_, l, _)| idx.str(*l) == lower))
        .map(|(_, p, _)| p.to_string())
        .collect();
    paths.sort();
    for path in paths {
        let bytes = idx.vault.read(&path)?;
        let Ok(text) = String::from_utf8(bytes) else {
            continue;
        };
        match crate::propedit::rename_property(&text, old, new) {
            Ok(out) if out != text => plan.files.push(FileEdit {
                path: path.clone(),
                new_path: path.clone(),
                expected: hash(text.as_bytes()),
                edits: vec![minimal_edit(&text, &out)],
                samples: Vec::new(),
            }),
            Ok(_) => {}
            Err(e) => plan.skipped.push(Skipped {
                path,
                line: 0,
                reason: e.to_string(),
            }),
        }
    }
    Ok(plan)
}

#[derive(Debug, Clone, Default, Serialize)]
pub struct ApplyReport {
    pub files_changed: Vec<String>,
    pub moved: Vec<(String, String)>,
}

fn apply_edits(text: &str, edits: &[TextEdit]) -> Result<String, Error> {
    let mut sorted: Vec<&TextEdit> = edits.iter().collect();
    sorted.sort_by_key(|e| e.range.start);
    let mut out = String::with_capacity(text.len() + 64);
    let mut at = 0;
    for e in sorted {
        if e.range.start < at
            || e.range.end > text.len()
            || !text.is_char_boundary(e.range.start)
            || !text.is_char_boundary(e.range.end)
        {
            return Err(Error::Other("overlapping or invalid edits".into()));
        }
        out.push_str(&text[at..e.range.start]);
        out.push_str(&e.text);
        at = e.range.end;
    }
    out.push_str(&text[at..]);
    Ok(out)
}

/// Perform a plan. Fails without changing anything if a file changed since
/// the plan was made. Old contents go to history (when given) first.
pub fn apply(
    idx: &mut Index,
    plan: &Plan,
    mut history: Option<&mut History>,
    own: Option<&OwnWrites>,
) -> Result<ApplyReport, Error> {
    // 1. Verify nothing changed since the preview.
    for f in &plan.files {
        let cur = idx.vault.read(&f.path)?;
        if hash(&cur) != f.expected {
            return Err(Error::Conflict(format!(
                "{} changed since the preview; please try again",
                f.path
            )));
        }
    }
    if let Some(src) = &plan.merged_away {
        if hash(&idx.vault.read(src)?) != plan.merged_expected {
            return Err(Error::Conflict(format!(
                "{src} changed since the preview; please try again"
            )));
        }
    }
    let mut report = ApplyReport::default();
    // 2. Moves (folders in one rename, then single files).
    let in_folder = |p: &str| {
        plan.folder_moves
            .iter()
            .any(|(f, _)| p.starts_with(&format!("{f}/")))
    };
    for (from, to) in &plan.folder_moves {
        idx.vault.rename(from, to)?;
    }
    for (from, to) in &plan.moves {
        if !in_folder(from) {
            idx.vault.rename(from, to)?;
        }
        if let Some(h) = history.as_deref_mut() {
            h.record_rename(from, to)?;
        }
        report.moved.push((from.clone(), to.clone()));
    }
    // 3. Link edits.
    let mut changed: BTreeMap<String, ()> = BTreeMap::new();
    for f in &plan.files {
        let cur = idx.vault.read(&f.new_path)?;
        let text = String::from_utf8(cur.clone())
            .map_err(|_| Error::Other(format!("{} is not UTF-8", f.new_path)))?;
        let new = apply_edits(&text, &f.edits)?;
        if let Some(h) = history.as_deref_mut() {
            h.record(&f.new_path, &cur, Reason::BeforeRefactor)?;
        }
        if let Some(o) = own {
            o.note(&f.new_path, new.as_bytes());
        }
        idx.vault.write_atomic(&f.new_path, new.as_bytes())?;
        if let Some(h) = history.as_deref_mut() {
            h.record(&f.new_path, new.as_bytes(), Reason::Edit)?;
        }
        changed.insert(f.new_path.clone(), ());
    }
    // 4. Index.
    for (from, _) in &plan.moves {
        idx.remove_file(from);
    }
    for (_, to) in &plan.moves {
        idx.upsert_file(to)?;
    }
    for p in changed.keys() {
        idx.upsert_file(p)?;
    }
    report.files_changed = changed.into_keys().collect();
    Ok(report)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::vault::Vault;
    use std::fs;

    fn setup(files: &[(&str, &str)]) -> (tempfile::TempDir, Index) {
        let d = tempfile::tempdir().unwrap();
        for (p, c) in files {
            let f = d.path().join(p);
            fs::create_dir_all(f.parent().unwrap()).unwrap();
            fs::write(f, c).unwrap();
        }
        let idx = Index::build(Vault::open(d.path()).unwrap()).unwrap();
        (d, idx)
    }

    fn read(d: &tempfile::TempDir, p: &str) -> String {
        fs::read_to_string(d.path().join(p)).unwrap()
    }

    #[test]
    fn replace_across_the_vault() {
        let (d, mut idx) = setup(&[
            ("a.md", "Foo and foo.\nNothing\nfoo bar\n"),
            ("sub/b.md", "x foo-1 foo-22\n"),
            ("c.txt", "foo\n"),
            ("latin.md", "foo \u{0}"),
        ]);
        fs::write(d.path().join("bin.md"), b"foo \xff\n").unwrap();
        let idx2 = Index::build(Vault::open(d.path()).unwrap()).unwrap();
        let q = ReplaceQuery {
            find: "foo".into(),
            replacement: "baz".into(),
            ..Default::default()
        };
        let plan = plan_replace(&idx2, &q).unwrap();
        let paths: Vec<_> = plan.files.iter().map(|f| f.path.as_str()).collect();
        assert_eq!(paths, ["a.md", "latin.md", "sub/b.md"]);
        assert_eq!(plan.skipped.len(), 1);
        assert_eq!(plan.skipped[0].path, "bin.md");
        assert_eq!(plan.links_updated, 6);
        let a = &plan.files[0];
        assert_eq!(a.samples.len(), 2);
        assert_eq!(a.samples[0].after, "baz and baz.");
        assert_eq!(a.samples[1].line, 2);

        let cased = ReplaceQuery {
            case_sensitive: true,
            ..q.clone()
        };
        assert_eq!(plan_replace(&idx, &cased).unwrap().links_updated, 5);
        let re = ReplaceQuery {
            find: r"foo-(\d+)".into(),
            replacement: "n=$1".into(),
            regex: true,
            folder: "sub".into(),
            ..Default::default()
        };
        let plan = plan_replace(&idx, &re).unwrap();
        apply(&mut idx, &plan, None, None).unwrap();
        assert_eq!(read(&d, "sub/b.md"), "x n=1 n=22\n");
        assert_eq!(read(&d, "a.md"), "Foo and foo.\nNothing\nfoo bar\n");
        // Literal text is not a pattern.
        let lit = ReplaceQuery {
            find: "n=$1".into(),
            replacement: "$0".into(),
            ..Default::default()
        };
        let plan = plan_replace(&idx, &lit).unwrap();
        assert_eq!(plan.links_updated, 0);
        assert!(plan_replace(
            &idx,
            &ReplaceQuery {
                find: "x*".into(),
                regex: true,
                ..Default::default()
            }
        )
        .is_err());
        assert!(plan_replace(
            &idx,
            &ReplaceQuery {
                find: "(".into(),
                regex: true,
                ..Default::default()
            }
        )
        .is_err());
        assert!(plan_replace(&idx, &ReplaceQuery::default()).is_err());
    }

    #[test]
    fn renaming_updates_canvas_files() {
        let canvas = "{\"nodes\":[{\"id\":\"n\",\"type\":\"file\",\"file\":\"a/Note.md\",\"x\":0,\"y\":0,\"width\":10,\"height\":10,\"custom\":{\"k\":1}}],\"edges\":[],\"extra\":1}";
        let (d, mut idx) = setup(&[("a/Note.md", "hi\n"), ("board.canvas", canvas)]);
        let plan = plan_rename(&idx, "a/Note.md", "b/Renamed.md").unwrap();
        assert!(
            plan.files.iter().any(|f| f.path == "board.canvas"),
            "{:?}",
            plan.files
        );
        apply(&mut idx, &plan, None, None).unwrap();
        assert_eq!(
            read(&d, "board.canvas"),
            canvas.replace("a/Note.md", "b/Renamed.md")
        );
    }

    #[test]
    fn merge_moves_body_properties_and_links() {
        let (d, mut idx) = setup(&[
            (
                "a/Src.md",
                "---\ntags: [x, y]\nstatus: draft\nextra: 1\n---\n# Src\nSee [up](../Top.md) and [[Dst]].\n",
            ),
            ("Dst.md", "---\ntags: [y]\nstatus: done\n---\nDst body, see [[Src]].\n"),
            ("Top.md", "Links: [[Src]], [s](a/Src.md), [[Src#Src]], [[Dst]].\n"),
        ]);
        let plan = plan_merge(&idx, "a/Src.md", "Dst.md").unwrap();
        assert_eq!(plan.merged_away.as_deref(), Some("a/Src.md"));
        assert!(plan.moves.is_empty());
        assert_eq!(plan.skipped.len(), 1, "{:?}", plan.skipped);
        assert!(plan.skipped[0].reason.contains("status"));
        apply(&mut idx, &plan, None, None).unwrap();
        let dst = read(&d, "Dst.md");
        assert!(dst.contains("status: done"), "{dst}");
        assert!(dst.contains("extra: 1"), "{dst}");
        let tags = parse::parse(&dst).frontmatter.unwrap().props;
        let tags = tags.iter().find(|(k, _)| k == "tags").unwrap();
        assert_eq!(
            tags.1,
            PropValue::List(vec![
                PropValue::Text("y".into()),
                PropValue::Text("x".into())
            ])
        );
        assert!(
            dst.ends_with("Dst body, see [[Dst]].\n\n# Src\nSee [up](Top.md) and [[Dst]].\n"),
            "{dst}"
        );
        assert_eq!(
            read(&d, "Top.md"),
            "Links: [[Dst]], [s](Dst.md), [[Dst#Src]], [[Dst]].\n"
        );
        // The source itself is left to the caller to delete, after the edits.
        assert!(d.path().join("a/Src.md").exists());
    }

    #[test]
    fn merge_refuses_a_changed_source_and_itself() {
        let (d, mut idx) = setup(&[("A.md", "a\n"), ("B.md", "b\n")]);
        assert!(plan_merge(&idx, "A.md", "A.md").is_err());
        assert!(plan_merge(&idx, "A.md", "Missing.md").is_err());
        let plan = plan_merge(&idx, "A.md", "B.md").unwrap();
        fs::write(d.path().join("A.md"), "changed\n").unwrap();
        assert!(matches!(
            apply(&mut idx, &plan, None, None),
            Err(Error::Conflict(_))
        ));
        assert_eq!(read(&d, "B.md"), "b\n");
    }

    #[test]
    fn rename_note_updates_every_link_style() {
        let (d, mut idx) = setup(&[
            ("Old Name.md", "# Head\nself [[#Head]] and [[Old Name#Head]]\n"),
            ("a.md", "x [[Old Name]] y ![[Old Name#Head|shown]] [[old name|alias]] [t](Old%20Name.md#Head) [u](<Old Name.md>)\n| [[Old Name\\|cell]] |\n`[[Old Name]]` code stays\n"),
            ("sub/b.md", "[up](../Old%20Name.md) [[Old Name.md]]\n"),
            ("c.md", "untouched [[Other]]\n"),
        ]);
        let c_before = fs::read(d.path().join("c.md")).unwrap();
        let plan = plan_rename(&idx, "Old Name.md", "New (1).md").unwrap();
        assert!(plan.skipped.is_empty(), "{:?}", plan.skipped);
        let r = apply(&mut idx, &plan, None, None).unwrap();
        assert_eq!(r.files_changed, vec!["New (1).md", "a.md", "sub/b.md"]);
        assert_eq!(
            read(&d, "a.md"),
            "x [[New (1)]] y ![[New (1)#Head|shown]] [[New (1)|alias]] [t](New%20%281%29.md#Head) [u](<New (1).md>)\n| [[New (1)\\|cell]] |\n`[[Old Name]]` code stays\n"
        );
        assert_eq!(
            read(&d, "sub/b.md"),
            "[up](../New%20%281%29.md) [[New (1).md]]\n"
        );
        assert_eq!(
            read(&d, "New (1).md"),
            "# Head\nself [[#Head]] and [[New (1)#Head]]\n"
        );
        assert_eq!(fs::read(d.path().join("c.md")).unwrap(), c_before);
        assert!(!d.path().join("Old Name.md").exists());
        assert_eq!(idx.backlink_count("New (1).md"), 2);
        assert!(idx.unresolved().iter().all(|(t, _)| t == "Other"));
    }

    #[test]
    fn moving_keeps_relative_links_and_disambiguates() {
        let (d, mut idx) = setup(&[
            ("notes/Doc.md", "see [img](../img/p.png) and [[Topic]]\n"),
            ("img/p.png", "png"),
            ("Topic.md", "topic"),
            ("x/Other.md", "other"),
            ("x/ref.md", "[[Topic]] [[Other]]\n"),
        ]);
        // moving Doc deeper rewrites its relative Markdown link only
        let plan = plan_rename(&idx, "notes/Doc.md", "deep/er/Doc.md").unwrap();
        apply(&mut idx, &plan, None, None).unwrap();
        assert_eq!(
            read(&d, "deep/er/Doc.md"),
            "see [img](../../img/p.png) and [[Topic]]\n"
        );
        // renaming x/Other.md to Topic.md's name: x/ref.md's [[Topic]] would now
        // prefer the same-folder file, so it is made explicit.
        let plan = plan_rename(&idx, "x/Other.md", "x/Topic.md").unwrap();
        apply(&mut idx, &plan, None, None).unwrap();
        let r = read(&d, "x/ref.md");
        assert!(
            r.starts_with("[[/Topic]] ")
                || r.starts_with("[[Topic.md]]")
                || r.contains("[[x/Topic]]"),
            "{r}"
        );
        assert_eq!(
            idx.outgoing("x/ref.md")
                .iter()
                .map(|(_, t)| t.clone().unwrap())
                .collect::<Vec<_>>(),
            vec!["Topic.md", "x/Topic.md"]
        );
        assert_eq!(
            idx.resolve("Topic", "deep/er/Doc.md", LinkKind::Wiki)
                .as_deref(),
            Some("Topic.md")
        );
    }

    #[test]
    fn folder_move_and_history() {
        let (d, mut idx) = setup(&[
            ("p/a.md", "[[b]] [l](b.md)"),
            ("p/b.md", "b"),
            ("out.md", "[[p/a]] [m](p/a.md)"),
        ]);
        let h = tempfile::tempdir().unwrap();
        let mut hist = History::open(h.path()).unwrap();
        let plan = plan_move_folder(&idx, "p", "q/r").unwrap();
        assert_eq!(plan.moves.len(), 2);
        apply(&mut idx, &plan, Some(&mut hist), None).unwrap();
        assert_eq!(read(&d, "out.md"), "[[q/r/a]] [m](q/r/a.md)");
        assert_eq!(read(&d, "q/r/a.md"), "[[b]] [l](b.md)");
        assert!(!d.path().join("p").exists());
        assert_eq!(hist.versions("out.md").len(), 2);
        assert_eq!(
            hist.read(hist.versions("out.md")[1]).unwrap(),
            b"[[p/a]] [m](p/a.md)"
        );
        assert!(plan_move_folder(&idx, "q", "q/inside").is_err());
    }

    #[test]
    fn stale_plans_and_bad_names_are_refused() {
        let (d, mut idx) = setup(&[("a.md", "[[b]]"), ("b.md", "b"), ("c.md", "c")]);
        assert!(matches!(
            plan_rename(&idx, "b.md", "c.md"),
            Err(Error::Exists(_))
        ));
        assert!(plan_rename(&idx, "b.md", "../x.md").is_err());
        assert!(plan_rename(&idx, "zz.md", "y.md").is_err());
        let plan = plan_rename(&idx, "b.md", "B2.md").unwrap();
        fs::write(d.path().join("a.md"), "[[b]] edited").unwrap();
        assert!(matches!(
            apply(&mut idx, &plan, None, None),
            Err(Error::Conflict(_))
        ));
        assert!(d.path().join("b.md").exists(), "nothing was moved");
    }

    #[test]
    fn heading_and_block_renames() {
        let (d, mut idx) = setup(&[
            ("n.md", "# Intro\n\n## Old Part\ntext ^blk1\n\n- item ^li\n[[#Old Part]]\n"),
            ("m.md", "[[n#Old Part]] [[n#Intro#Old Part|x]] ![[n#^blk1]] [a](n.md#Old%20Part) [[n#Other]] ![[n#Intro..Old Part]]\n"),
        ]);
        let plan = plan_rename_heading(&idx, "n.md", 2, "New Part").unwrap();
        apply(&mut idx, &plan, None, None).unwrap();
        assert_eq!(
            read(&d, "n.md"),
            "# Intro\n\n## New Part\ntext ^blk1\n\n- item ^li\n[[#New Part]]\n"
        );
        assert_eq!(
            read(&d, "m.md"),
            "[[n#New Part]] [[n#Intro#New Part|x]] ![[n#^blk1]] [a](n.md#New%20Part) [[n#Other]] ![[n#Intro..New Part]]\n"
        );
        let plan = plan_rename_block(&idx, "n.md", "blk1", "para").unwrap();
        apply(&mut idx, &plan, None, None).unwrap();
        assert!(read(&d, "n.md").contains("text ^para\n"));
        assert!(read(&d, "m.md").contains("![[n#^para]]"));
        assert!(plan_rename_block(&idx, "n.md", "para", "li").is_err());
        assert!(plan_rename_block(&idx, "n.md", "para", "bad id").is_err());
        assert!(plan_rename_heading(&idx, "n.md", 2, "a # b").is_err());
        assert!(plan_rename_heading(&idx, "n.md", 3, "x").is_err());
    }

    #[test]
    fn property_plans() {
        use crate::props::PropValue;
        let (d, mut idx) = setup(&[
            ("a.md", "---\nStatus: draft # c\nx: 1\n---\nbody"),
            ("b.md", "---\nstatus: [a]\n---\n"),
            ("c.md", "---\nstatus: [\n---\n"),
            ("d.md", "no fm"),
        ]);
        let plan = plan_set_property(
            &idx,
            "a.md",
            "status",
            Some(&PropValue::Text("done".into())),
        )
        .unwrap();
        assert_eq!(
            plan.files[0].edits,
            vec![TextEdit {
                range: 13..21,
                text: "one".into()
            }]
        );
        apply(&mut idx, &plan, None, None).unwrap();
        assert_eq!(read(&d, "a.md"), "---\nStatus: done\nx: 1\n---\nbody");
        assert_eq!(
            idx.prop(idx.note("a.md").unwrap(), "status")
                .map(|v| v.display()),
            Some("done".into())
        );
        let plan = plan_rename_property(&idx, "STATUS", "state").unwrap();
        assert_eq!(plan.files.len(), 2);
        assert!(
            plan.skipped.is_empty(),
            "c.md has broken YAML and is not indexed with the property"
        );
        apply(&mut idx, &plan, None, None).unwrap();
        assert_eq!(read(&d, "b.md"), "---\nstate: [a]\n---\n");
        assert_eq!(read(&d, "c.md"), "---\nstatus: [\n---\n");
        assert_eq!(
            minimal_edit("aéb", "aéc"),
            TextEdit {
                range: 3..4,
                text: "c".into()
            }
        );
        assert_eq!(
            minimal_edit("aa", "aaa"),
            TextEdit {
                range: 2..2,
                text: "a".into()
            }
        );
    }

    #[test]
    fn helpers() {
        assert_eq!(relative("a/b", "a/c/d.md"), "../c/d.md");
        assert_eq!(relative("", "x.md"), "x.md");
        assert_eq!(relative("a", "a/x.md"), "x.md");
        assert_eq!(wiki_target_span("![[ T #s|a]]"), Some(4..5));
        assert_eq!(
            markdown_dest_span("[a](<x y.md#h> \"t\")"),
            Some((5..11, true))
        );
        assert_eq!(markdown_dest_span("[a][ref]"), None);
        assert_eq!(encode_dest("a b(1)#%"), "a%20b%281%29%23%25");
        assert_eq!(
            wiki_candidates("a/b/C.md", false),
            vec!["C", "b/C", "a/b/C"]
        );
        assert!(apply_edits(
            "abc",
            &[
                TextEdit {
                    range: 0..2,
                    text: "x".into()
                },
                TextEdit {
                    range: 1..3,
                    text: "y".into()
                }
            ]
        )
        .is_err());
    }
}

#[cfg(test)]
mod canvas_tests {
    use super::*;

    #[test]
    fn canvas_file_values_follow_a_move() {
        let text = "{\n\t\"nodes\":[\n\t\t{\"id\":\"a\",\"type\":\"file\",\"file\" : \"old/a.md\",\"x\":0,\"y\":0,\"width\":1,\"height\":1,\"zz\":true},\n\t\t{\"id\":\"b\",\"type\":\"text\",\"text\":\"\\\"file\\\": \\\"old/a.md\\\"\",\"x\":0,\"y\":0,\"width\":1,\"height\":1},\n\t\t{\"id\":\"c\",\"type\":\"file\",\"file\":\"other.md\",\"x\":0,\"y\":0,\"width\":1,\"height\":1}\n\t],\n\t\"edges\":[]\n}\n";
        let moved: HashMap<String, String> =
            [("old/a.md".to_string(), "new/é \"q\".md".to_string())].into();
        let edits = canvas_file_edits(text, &moved);
        assert_eq!(edits.len(), 1);
        let mut out = text.to_string();
        out.replace_range(edits[0].range.clone(), &edits[0].text);
        let v: serde_json::Value = serde_json::from_str(&out).unwrap();
        assert_eq!(v["nodes"][0]["file"], "new/é \"q\".md");
        assert_eq!(v["nodes"][1]["text"], "\"file\": \"old/a.md\"");
        assert_eq!(v["nodes"][0]["zz"], true);
        // Everything but the value is as it was.
        assert_eq!(out.replace("\"new/é \\\"q\\\".md\"", "\"old/a.md\""), text);
    }
}
