//! Markdown analysis: extracts the structure Tessella needs (frontmatter,
//! headings, blocks, links, embeds, tags, tasks) with byte ranges into the
//! original text. Parsing never modifies the text.

use std::ops::Range;
use std::sync::OnceLock;

use pulldown_cmark::{Event, HeadingLevel, Options, Parser, Tag, TagEnd};
use regex::Regex;
use serde::{Deserialize, Serialize};

use crate::props::{self, PropValue};

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Default)]
pub struct Document {
    pub frontmatter: Option<Frontmatter>,
    pub headings: Vec<Heading>,
    /// Top-level blocks (paragraphs, lists, code blocks, tables...) and list items.
    pub blocks: Vec<Block>,
    pub links: Vec<Link>,
    pub tags: Vec<TagRef>,
    pub tasks: Vec<Task>,
    pub word_count: usize,
    pub line_count: usize,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Frontmatter {
    /// Whole frontmatter including both `---` fences and the final newline.
    pub range: Range<usize>,
    /// YAML text between the fences.
    pub yaml_range: Range<usize>,
    pub props: Vec<(String, PropValue)>,
    /// Set when the YAML could not be parsed; the note is still indexed.
    pub error: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Heading {
    pub level: u8,
    pub text: String,
    pub range: Range<usize>,
    pub line: usize,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum BlockKind {
    Paragraph,
    Heading,
    List,
    ListItem,
    Code,
    Quote,
    Table,
    Math,
    Html,
    Rule,
    Footnote,
    Other,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Block {
    pub kind: BlockKind,
    pub range: Range<usize>,
    pub id: Option<String>,
    pub line: usize,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum LinkKind {
    Wiki,
    Markdown,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Link {
    pub kind: LinkKind,
    /// Target note or file as written (without `#subpath`), may be empty
    /// for same-note links such as `[[#Heading]]`.
    pub target: String,
    /// Heading path (`A#B`), block reference (`^id`) or heading range (`A..C`).
    pub subpath: Option<String>,
    pub display: Option<String>,
    pub embed: bool,
    pub range: Range<usize>,
    pub line: usize,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct TagRef {
    /// Tag without the leading `#`, original case.
    pub name: String,
    pub range: Range<usize>,
    pub line: usize,
    /// True when the tag comes from the `tags` property.
    pub from_frontmatter: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Task {
    pub status: char,
    pub text: String,
    pub line: usize,
    pub range: Range<usize>,
    pub due: Option<String>,
    pub scheduled: Option<String>,
    pub start: Option<String>,
    pub done_date: Option<String>,
    pub priority: Option<u8>,
    pub recurrence: Option<String>,
    pub tags: Vec<String>,
}

impl Task {
    pub fn is_done(&self) -> bool {
        self.status != ' '
    }
}

/// Byte offsets of line starts, for offset → line lookups.
pub struct LineIndex {
    starts: Vec<usize>,
}

impl LineIndex {
    pub fn new(text: &str) -> Self {
        let mut starts = vec![0];
        for i in memchr::memchr_iter(b'\n', text.as_bytes()) {
            starts.push(i + 1);
        }
        Self { starts }
    }
    pub fn line_of(&self, offset: usize) -> usize {
        match self.starts.binary_search(&offset) {
            Ok(i) => i,
            Err(i) => i - 1,
        }
    }
    pub fn line_start(&self, line: usize) -> usize {
        self.starts[line.min(self.starts.len() - 1)]
    }
    pub fn len(&self) -> usize {
        self.starts.len()
    }
    pub fn is_empty(&self) -> bool {
        self.starts.is_empty()
    }
}

pub fn markdown_options() -> Options {
    Options::ENABLE_TABLES
        | Options::ENABLE_FOOTNOTES
        | Options::ENABLE_STRIKETHROUGH
        | Options::ENABLE_TASKLISTS
        | Options::ENABLE_MATH
        | Options::ENABLE_GFM
}

/// Locate a YAML frontmatter: the file must start with a `---` line and a
/// later line must be exactly `---` (or `...`). Returns (whole range, yaml range).
pub fn find_frontmatter(text: &str) -> Option<(Range<usize>, Range<usize>)> {
    let body = text.strip_prefix('\u{feff}').unwrap_or(text);
    let bom = text.len() - body.len();
    let first_nl = body.find('\n')?;
    let first = body[..first_nl].trim_end_matches('\r');
    if first != "---" {
        return None;
    }
    let yaml_start = bom + first_nl + 1;
    let mut pos = yaml_start;
    while pos <= text.len() {
        let end = text[pos..].find('\n').map(|i| pos + i);
        let line_end = end.unwrap_or(text.len());
        let line = text[pos..line_end].trim_end_matches('\r');
        if line == "---" || line == "..." {
            let whole_end = end.map(|e| e + 1).unwrap_or(text.len());
            return Some((0..whole_end, yaml_start..pos));
        }
        match end {
            Some(e) => pos = e + 1,
            None => break,
        }
    }
    None
}

fn wikilink_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"(!?)\[\[([^\[\]\n]+?)\]\]").unwrap())
}

fn tag_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"(?:^|[\s(\[,;])#([\p{L}\p{N}\p{Emoji_Presentation}_/\-]+)").unwrap()
    })
}

fn block_id_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"(?:^|\s)\^([A-Za-z0-9\-]+)\s*$").unwrap())
}

fn task_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"^(?:[ \t]*>[ \t]?)*[ \t]*(?:[-*+]|\d+[.)])[ \t]+\[(.)\][ \t]+(.*)$").unwrap()
    })
}

/// True if a tag body is valid: at least one non-digit and no trailing `/`.
pub fn valid_tag(name: &str) -> bool {
    !name.is_empty()
        && name
            .chars()
            .any(|c| !c.is_ascii_digit() && c != '/' && c != '-' && c != '_')
        && !name.starts_with('/')
}

/// Split the inside of `[[...]]` into (target, subpath, display).
/// Handles the escaped pipe `\|` used inside tables.
pub fn split_wikilink(inner: &str) -> (String, Option<String>, Option<String>) {
    let unescaped = inner.replace("\\|", "|");
    let (left, display) = match unescaped.find('|') {
        Some(i) => (&unescaped[..i], Some(unescaped[i + 1..].trim().to_string())),
        None => (unescaped.as_str(), None),
    };
    let (target, sub) = match left.find('#') {
        Some(i) => (left[..i].trim(), Some(left[i + 1..].trim().to_string())),
        None => (left.trim(), None),
    };
    (
        target.to_string(),
        sub.filter(|s| !s.is_empty()),
        display.filter(|s| !s.is_empty()),
    )
}

pub fn percent_decode(s: &str) -> String {
    let bytes = s.as_bytes();
    let hex = |b: u8| (b as char).to_digit(16).map(|d| d as u8);
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let (Some(h), Some(l)) = (hex(bytes[i + 1]), hex(bytes[i + 2])) {
                out.push(h * 16 + l);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8(out).unwrap_or_else(|_| s.to_string())
}

#[cfg(test)]
#[test]
fn percent_decoding() {
    assert_eq!(percent_decode("a%20b"), "a b");
    assert_eq!(percent_decode("%aé%"), "%aé%");
    assert_eq!(percent_decode("%C3%A9t%C3%A9"), "été");
    assert_eq!(percent_decode("%ff"), "%ff");
    assert_eq!(percent_decode("x%2"), "x%2");
}

/// True for link destinations that point outside the vault.
pub fn is_external(dest: &str) -> bool {
    let d = dest.trim();
    if d.starts_with("//") || d.starts_with("mailto:") || d.starts_with("tel:") {
        return true;
    }
    match d.find(':') {
        Some(i) => {
            let scheme = &d[..i];
            !scheme.is_empty()
                && scheme
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || c == '+' || c == '-' || c == '.')
                && scheme.len() > 1 // avoid Windows drive letters
        }
        None => false,
    }
}

/// Sorted, merged list of byte ranges where links/tags must not be detected.
#[derive(Default)]
struct Exclusions(Vec<Range<usize>>);

impl Exclusions {
    fn push(&mut self, r: Range<usize>) {
        if r.start < r.end {
            self.0.push(r);
        }
    }
    fn finish(&mut self) {
        self.0.sort_by_key(|r| r.start);
        let mut merged: Vec<Range<usize>> = Vec::with_capacity(self.0.len());
        for r in self.0.drain(..) {
            if let Some(last) = merged.last_mut() {
                if r.start <= last.end {
                    last.end = last.end.max(r.end);
                    continue;
                }
            }
            merged.push(r);
        }
        self.0 = merged;
    }
    fn contains(&self, pos: usize) -> bool {
        let i = self.0.partition_point(|r| r.end <= pos);
        i < self.0.len() && self.0[i].start <= pos
    }
}

/// Parse a Markdown note.
pub fn parse(text: &str) -> Document {
    let lines = LineIndex::new(text);
    let mut doc = Document {
        line_count: if text.is_empty() { 0 } else { lines.len() },
        ..Default::default()
    };
    let mut excl = Exclusions::default();

    // 1. Frontmatter
    let mut body_start = 0;
    if let Some((range, yaml_range)) = find_frontmatter(text) {
        let yaml = &text[yaml_range.clone()];
        let (props, error) = props::parse_yaml(yaml);
        body_start = range.end;
        excl.push(range.clone());
        // tags from the `tags` property
        for (k, v) in &props {
            let lk = k.to_lowercase();
            if lk == "tags" || lk == "tag" {
                for t in props::as_string_list(v) {
                    let t = t.trim().trim_start_matches('#').to_string();
                    if valid_tag(&t) {
                        doc.tags.push(TagRef {
                            name: t,
                            range: yaml_range.clone(),
                            line: 0,
                            from_frontmatter: true,
                        });
                    }
                }
            }
        }
        doc.frontmatter = Some(Frontmatter {
            range,
            yaml_range,
            props,
            error,
        });
    }
    let body = &text[body_start..];

    // 2. Structure through pulldown-cmark
    let parser = Parser::new_ext(body, markdown_options()).into_offset_iter();
    let mut depth = 0usize;
    let mut top_start: Option<(usize, BlockKind)> = None;
    let mut heading: Option<(u8, usize, String)> = None;
    let mut words = 0usize;
    for (ev, r) in parser {
        let r = (r.start + body_start)..(r.end + body_start);
        match &ev {
            Event::Start(tag) => {
                let kind = block_kind(tag);
                if depth == 0 {
                    if let Some(k) = kind {
                        top_start = Some((r.start, k));
                    }
                }
                if matches!(tag, Tag::Item) {
                    doc.blocks.push(Block {
                        kind: BlockKind::ListItem,
                        range: r.clone(),
                        id: None,
                        line: lines.line_of(r.start),
                    });
                }
                match tag {
                    Tag::Heading { level, .. } => {
                        heading = Some((heading_level(*level), r.start, String::new()))
                    }
                    Tag::CodeBlock(_) | Tag::HtmlBlock => excl.push(r.clone()),
                    Tag::Link { dest_url, .. } | Tag::Image { dest_url, .. } => {
                        let dest = dest_url.to_string();
                        if !dest.is_empty() && !is_external(&dest) {
                            let decoded = percent_decode(&dest);
                            let (target, sub) = match decoded.find('#') {
                                Some(i) => {
                                    (decoded[..i].to_string(), Some(decoded[i + 1..].to_string()))
                                }
                                None => (decoded, None),
                            };
                            doc.links.push(Link {
                                kind: LinkKind::Markdown,
                                target,
                                subpath: sub.filter(|s| !s.is_empty()),
                                display: None,
                                embed: matches!(tag, Tag::Image { .. }),
                                range: r.clone(),
                                line: lines.line_of(r.start),
                            });
                        }
                    }
                    _ => {}
                }
                if !matches!(
                    tag,
                    Tag::Emphasis
                        | Tag::Strong
                        | Tag::Strikethrough
                        | Tag::Link { .. }
                        | Tag::Image { .. }
                        | Tag::Superscript
                        | Tag::Subscript
                ) {
                    depth += 1;
                }
            }
            Event::End(tag) => {
                if !matches!(
                    tag,
                    TagEnd::Emphasis
                        | TagEnd::Strong
                        | TagEnd::Strikethrough
                        | TagEnd::Link
                        | TagEnd::Image
                        | TagEnd::Superscript
                        | TagEnd::Subscript
                ) {
                    depth = depth.saturating_sub(1);
                }
                if let TagEnd::Heading(_) = tag {
                    if let Some((level, start, t)) = heading.take() {
                        doc.headings.push(Heading {
                            level,
                            text: t.trim().to_string(),
                            range: start..r.end,
                            line: lines.line_of(start),
                        });
                    }
                }
                if depth == 0 {
                    if let Some((s, k)) = top_start.take() {
                        doc.blocks.push(Block {
                            kind: k,
                            range: s..r.end,
                            id: None,
                            line: lines.line_of(s),
                        });
                    }
                }
            }
            Event::Text(t) => {
                words += t.split_whitespace().count();
                if let Some((_, _, h)) = heading.as_mut() {
                    h.push_str(t);
                }
            }
            Event::Code(t) => {
                excl.push(r.clone());
                words += t.split_whitespace().count();
                if let Some((_, _, h)) = heading.as_mut() {
                    h.push_str(t);
                }
            }
            Event::InlineMath(_)
            | Event::DisplayMath(_)
            | Event::Html(_)
            | Event::InlineHtml(_) => {
                excl.push(r.clone());
                if depth == 0 {
                    doc.blocks.push(Block {
                        kind: BlockKind::Math,
                        range: r.clone(),
                        id: None,
                        line: lines.line_of(r.start),
                    });
                }
            }
            Event::Rule if depth == 0 => {
                doc.blocks.push(Block {
                    kind: BlockKind::Rule,
                    range: r.clone(),
                    id: None,
                    line: lines.line_of(r.start),
                });
            }
            _ => {}
        }
    }
    doc.word_count = words;

    // 3. %% comments %% (outside code)
    let mut finder = 0;
    let bytes = text.as_bytes();
    let mut open: Option<usize> = None;
    while let Some(i) = memchr::memmem::find(&bytes[finder..], b"%%") {
        let p = finder + i;
        finder = p + 2;
        if p < body_start || excl.0.iter().any(|r| r.start <= p && p < r.end) {
            continue;
        }
        match open {
            None => open = Some(p),
            Some(s) => {
                excl.push(s..p + 2);
                open = None;
            }
        }
    }
    if let Some(s) = open {
        excl.push(s..text.len());
    }
    excl.finish();

    // 4. Wikilinks and embeds
    for c in wikilink_re().captures_iter(body) {
        let m = c.get(0).unwrap();
        let start = m.start() + body_start;
        if excl.contains(start) {
            continue;
        }
        let (target, subpath, display) = split_wikilink(c.get(2).unwrap().as_str());
        if target.is_empty() && subpath.is_none() {
            continue;
        }
        doc.links.push(Link {
            kind: LinkKind::Wiki,
            target,
            subpath,
            display,
            embed: !c.get(1).unwrap().as_str().is_empty(),
            range: start..m.end() + body_start,
            line: lines.line_of(start),
        });
    }
    // Markdown links detected by pulldown inside excluded zones (e.g. comments) are dropped.
    doc.links.retain(|l| {
        l.kind == LinkKind::Wiki || !excl.contains(l.range.start) || l.range.start < body_start
    });
    doc.links.sort_by_key(|l| l.range.start);

    // 5. Inline tags
    for c in tag_re().captures_iter(body) {
        let g = c.get(1).unwrap();
        let hash = g.start() - 1 + body_start;
        if excl.contains(hash) {
            continue;
        }
        // stop a tag at a trailing slash
        let name = g.as_str().trim_end_matches('/');
        if !valid_tag(name) {
            continue;
        }
        // inside a wikilink or markdown link target? (e.g. [[Note#Heading]])
        if doc
            .links
            .iter()
            .any(|l| l.range.start <= hash && hash < l.range.end)
        {
            continue;
        }
        doc.tags.push(TagRef {
            name: name.to_string(),
            range: hash..hash + 1 + name.len(),
            line: lines.line_of(hash),
            from_frontmatter: false,
        });
    }

    // 6. Block ids, tasks (line based)
    let mut line_no = lines.line_of(body_start);
    let mut pos = body_start;
    while pos < text.len() {
        let end = text[pos..]
            .find('\n')
            .map(|i| pos + i)
            .unwrap_or(text.len());
        let line = text[pos..end].trim_end_matches('\r');
        if let Some(c) = block_id_re().captures(line) {
            let g = c.get(1).unwrap();
            if !excl.contains(pos + g.start() - 1) {
                attach_block_id(&mut doc.blocks, pos, g.as_str().to_string());
            }
        }
        if let Some(c) = task_re().captures(line) {
            if !excl.contains(pos + c.get(1).unwrap().start()) {
                let status = c.get(1).unwrap().as_str().chars().next().unwrap_or(' ');
                let raw = c.get(2).unwrap().as_str();
                doc.tasks
                    .push(make_task(status, raw, line_no, pos..pos + line.len()));
            }
        }
        line_no += 1;
        if end >= text.len() {
            break;
        }
        pos = end + 1;
    }
    doc
}

fn attach_block_id(blocks: &mut [Block], pos: usize, id: String) {
    // innermost block (smallest range) containing the line
    let mut best: Option<usize> = None;
    for (i, b) in blocks.iter().enumerate() {
        if b.range.start <= pos && pos < b.range.end.max(b.range.start + 1) {
            match best {
                Some(j) if blocks[j].range.len() <= b.range.len() => {}
                _ => best = Some(i),
            }
        }
    }
    if let Some(i) = best {
        blocks[i].id = Some(id);
    }
}

fn date_after(raw: &str, marker: &str) -> Option<String> {
    let i = raw.find(marker)?;
    let rest = raw[i + marker.len()..].trim_start();
    let d: String = rest.chars().take(10).collect();
    if d.len() == 10
        && d.as_bytes()[4] == b'-'
        && d.as_bytes()[7] == b'-'
        && d.chars().filter(|c| c.is_ascii_digit()).count() == 8
    {
        Some(d)
    } else {
        None
    }
}

fn make_task(status: char, raw: &str, line: usize, range: Range<usize>) -> Task {
    let due = date_after(raw, "📅")
        .or_else(|| date_after(raw, "[due::"))
        .or_else(|| date_after(raw, "due::"));
    let scheduled = date_after(raw, "⏳")
        .or_else(|| date_after(raw, "[scheduled::"))
        .or_else(|| date_after(raw, "scheduled::"));
    let start = date_after(raw, "🛫")
        .or_else(|| date_after(raw, "[start::"))
        .or_else(|| date_after(raw, "start::"));
    let done_date = date_after(raw, "✅")
        .or_else(|| date_after(raw, "[completion::"))
        .or_else(|| date_after(raw, "completion::"));
    let priority = if raw.contains("🔺") {
        Some(5)
    } else if raw.contains("⏫") {
        Some(4)
    } else if raw.contains("🔼") {
        Some(3)
    } else if raw.contains("🔽") {
        Some(1)
    } else if raw.contains("⏬") {
        Some(0)
    } else {
        None
    };
    let recurrence = raw.find("🔁").map(|i| {
        let rest = &raw[i + "🔁".len()..];
        let end = rest
            .find(|c: char| {
                matches!(
                    c,
                    '📅' | '⏳' | '🛫' | '✅' | '⏫' | '🔼' | '🔽' | '🔺' | '⏬' | '^'
                )
            })
            .unwrap_or(rest.len());
        rest[..end].trim().to_string()
    });
    let tags = tag_re()
        .captures_iter(raw)
        .filter_map(|c| {
            let n = c.get(1).unwrap().as_str().trim_end_matches('/');
            valid_tag(n).then(|| n.to_string())
        })
        .collect();
    Task {
        status,
        text: raw.trim().to_string(),
        line,
        range,
        due,
        scheduled,
        start,
        done_date,
        priority,
        recurrence,
        tags,
    }
}

fn heading_level(l: HeadingLevel) -> u8 {
    match l {
        HeadingLevel::H1 => 1,
        HeadingLevel::H2 => 2,
        HeadingLevel::H3 => 3,
        HeadingLevel::H4 => 4,
        HeadingLevel::H5 => 5,
        HeadingLevel::H6 => 6,
    }
}

fn block_kind(tag: &Tag) -> Option<BlockKind> {
    Some(match tag {
        Tag::Paragraph => BlockKind::Paragraph,
        Tag::Heading { .. } => BlockKind::Heading,
        Tag::BlockQuote(_) => BlockKind::Quote,
        Tag::CodeBlock(_) => BlockKind::Code,
        Tag::HtmlBlock => BlockKind::Html,
        Tag::List(_) => BlockKind::List,
        Tag::Table(_) => BlockKind::Table,
        Tag::FootnoteDefinition(_) => BlockKind::Footnote,
        Tag::MetadataBlock(_) => BlockKind::Other,
        Tag::DefinitionList | Tag::DefinitionListTitle | Tag::DefinitionListDefinition => {
            BlockKind::Other
        }
        _ => return None,
    })
}

/// Section boundaries: for each heading, the byte range up to the next heading
/// of the same or higher level (or end of text).
pub fn heading_section(doc: &Document, idx: usize, text_len: usize) -> Range<usize> {
    let h = &doc.headings[idx];
    let end = doc.headings[idx + 1..]
        .iter()
        .find(|o| o.level <= h.level)
        .map(|o| o.range.start)
        .unwrap_or(text_len);
    h.range.start..end
}

/// Flat sections: text between two consecutive headings (used by `section:`).
pub fn flat_sections(doc: &Document, text_len: usize) -> Vec<Range<usize>> {
    let start = doc.frontmatter.as_ref().map(|f| f.range.end).unwrap_or(0);
    let mut cuts: Vec<usize> = doc.headings.iter().map(|h| h.range.start).collect();
    cuts.push(text_len);
    let mut out = Vec::with_capacity(cuts.len());
    let mut prev = start;
    for c in cuts {
        if c > prev {
            out.push(prev..c);
        }
        prev = prev.max(c);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn frontmatter_and_tags() {
        let t = "---\ntags: [a, b/c]\naliases:\n  - Alt\n---\n# Title #x\nBody #tag/sub and #123 and [[Note#Head|shown]].\n";
        let d = parse(t);
        let fm = d.frontmatter.as_ref().unwrap();
        assert_eq!(
            &t[fm.range.clone()],
            "---\ntags: [a, b/c]\naliases:\n  - Alt\n---\n"
        );
        let names: Vec<_> = d.tags.iter().map(|t| t.name.as_str()).collect();
        assert_eq!(names, vec!["a", "b/c", "x", "tag/sub"]);
        assert_eq!(d.links.len(), 1);
        let l = &d.links[0];
        assert_eq!(l.target, "Note");
        assert_eq!(l.subpath.as_deref(), Some("Head"));
        assert_eq!(l.display.as_deref(), Some("shown"));
        assert_eq!(d.headings[0].text, "Title #x");
    }

    #[test]
    fn code_is_excluded() {
        let t = "```\n[[NotALink]] #nottag\n```\n`[[no]]` $[[no]]$ %% [[hidden]] %% [[yes]]\n";
        let d = parse(t);
        assert_eq!(
            d.links
                .iter()
                .map(|l| l.target.as_str())
                .collect::<Vec<_>>(),
            vec!["yes"]
        );
        assert!(d.tags.is_empty());
    }

    #[test]
    fn embeds_and_block_ids() {
        let t = "![[img.png|300]]\n\nPara one ^abc\n\n- item ^li-1\n- other\n";
        let d = parse(t);
        assert!(d.links[0].embed);
        assert_eq!(d.links[0].display.as_deref(), Some("300"));
        let ids: Vec<_> = d.blocks.iter().filter_map(|b| b.id.clone()).collect();
        assert_eq!(ids, vec!["abc", "li-1"]);
        let li = d
            .blocks
            .iter()
            .find(|b| b.id.as_deref() == Some("li-1"))
            .unwrap();
        assert_eq!(li.kind, BlockKind::ListItem);
    }

    #[test]
    fn markdown_links() {
        let t = "[a](Other%20Note.md#Sec) [ext](https://x.org) ![i](pic.png)";
        let d = parse(t);
        assert_eq!(d.links.len(), 2);
        assert_eq!(d.links[0].target, "Other Note.md");
        assert_eq!(d.links[0].subpath.as_deref(), Some("Sec"));
        assert!(d.links[1].embed);
    }

    #[test]
    fn tasks() {
        let t = "- [ ] todo 📅 2026-12-20 ⏫ #work\n- [x] done ✅ 2026-12-01\n  1. [/] doing 🔁 every week 📅 2027-01-01\n> - [ ] quoted\n```\n- [ ] in code\n```\n";
        let d = parse(t);
        assert_eq!(d.tasks.len(), 4);
        assert_eq!(d.tasks[0].due.as_deref(), Some("2026-12-20"));
        assert_eq!(d.tasks[0].priority, Some(4));
        assert_eq!(d.tasks[0].tags, vec!["work"]);
        assert!(d.tasks[1].is_done());
        assert_eq!(d.tasks[1].done_date.as_deref(), Some("2026-12-01"));
        assert_eq!(d.tasks[2].status, '/');
        assert_eq!(d.tasks[2].recurrence.as_deref(), Some("every week"));
        assert_eq!(d.tasks[3].text, "quoted");
    }

    #[test]
    fn table_escaped_pipe() {
        let t = "| a | b |\n|---|---|\n| [[Note\\|alias]] | x |\n";
        let d = parse(t);
        assert_eq!(d.links[0].target, "Note");
        assert_eq!(d.links[0].display.as_deref(), Some("alias"));
    }

    #[test]
    fn no_frontmatter_without_close() {
        assert!(find_frontmatter("---\nfoo: bar\n").is_none());
        assert!(find_frontmatter("x\n---\n---\n").is_none());
        assert!(find_frontmatter("---\r\na: 1\r\n---\r\nbody").is_some());
        assert!(find_frontmatter("\u{feff}---\na: 1\n---\n").is_some());
    }

    #[test]
    fn sections() {
        let t = "intro\n# A\naaa\n## B\nbbb\n# C\nccc";
        let d = parse(t);
        assert_eq!(&t[heading_section(&d, 0, t.len())], "# A\naaa\n## B\nbbb\n");
        let flat = flat_sections(&d, t.len());
        assert_eq!(flat.len(), 4);
        assert_eq!(&t[flat[0].clone()], "intro\n");
    }

    #[test]
    fn external_detection() {
        assert!(is_external("https://a.b"));
        assert!(is_external("mailto:x@y"));
        assert!(!is_external("Note.md"));
        assert!(!is_external("C:/x"));
        assert!(!is_external("folder/Note.md"));
    }

    #[test]
    fn heading_link_not_tag() {
        let d = parse("See [[Page#Section]] now");
        assert!(d.tags.is_empty());
    }

    #[test]
    fn empty_input() {
        let d = parse("");
        assert_eq!(d.line_count, 0);
        assert!(d.links.is_empty());
    }
}
