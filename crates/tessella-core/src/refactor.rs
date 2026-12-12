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
    let mut moved: HashMap<String, String> = HashMap::new();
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
        moved.insert(from.clone(), to.clone());
    }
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
            });
        }
    }
    Ok(plan)
}

/// Plan renaming one file (`from` → `to`, both vault paths).
pub fn plan_rename(idx: &Index, from: &str, to: &str) -> Result<Plan, Error> {
    plan_moves(idx, &[(from.to_string(), to.to_string())])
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
            if !sub.split('#').any(matches_old) {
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
            ("m.md", "[[n#Old Part]] [[n#Intro#Old Part|x]] ![[n#^blk1]] [a](n.md#Old%20Part) [[n#Other]]\n"),
        ]);
        let plan = plan_rename_heading(&idx, "n.md", 2, "New Part").unwrap();
        apply(&mut idx, &plan, None, None).unwrap();
        assert_eq!(
            read(&d, "n.md"),
            "# Intro\n\n## New Part\ntext ^blk1\n\n- item ^li\n[[#New Part]]\n"
        );
        assert_eq!(
            read(&d, "m.md"),
            "[[n#New Part]] [[n#Intro#New Part|x]] ![[n#^blk1]] [a](n.md#New%20Part) [[n#Other]]\n"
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
