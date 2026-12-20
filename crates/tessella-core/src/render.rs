//! Markdown to HTML for the reading view, embeds, hover previews and the
//! static-site export. The output is sanitized: notes may contain raw HTML,
//! but scripts, event handlers and unknown URL schemes never get through.

use std::borrow::Cow;
use std::collections::{HashMap, HashSet};
use std::fmt::Write as _;
use std::ops::Range;
use std::sync::OnceLock;

use pulldown_cmark::{
    CodeBlockKind, CowStr, Event, LinkType, Options, Parser, Tag, TagEnd, TextMergeWithOffset,
};
use regex::Regex;

use crate::parse::{self, LineIndex};

/// How the renderer finds and addresses other files of the vault.
pub trait Resolver {
    /// Resolve a link target written in `from` (`markdown` = `[t](dest)` style).
    fn resolve(&self, target: &str, from: &str, markdown: bool) -> Option<String>;
    /// Text of a note, for embeds.
    fn read(&self, path: &str) -> Option<String>;
    /// URL under which a vault file (image, PDF...) is served.
    fn file_url(&self, path: &str) -> String;
    /// URL of an internal link to a note (with an optional `#heading`/`#^block`).
    fn note_url(&self, path: &str, subpath: Option<&str>) -> String;
    /// True when several files share the name a link uses: the link then shows
    /// the path written in it, not the bare name.
    fn name_is_shared(&self, _target: &str) -> bool {
        false
    }
}

#[derive(Debug, Clone)]
pub struct RenderOptions {
    /// How many levels of `![[note]]` are rendered inside each other.
    pub embed_depth: u8,
    /// Put `data-line` on blocks (for scroll sync and task toggling).
    pub line_attrs: bool,
    /// URL prefixes allowed in `src` of embedded frames (PDF viewer).
    pub frame_prefixes: Vec<String>,
    /// Load images, audio and video from web servers. When false, an
    /// external image becomes a link and no `src` points outside.
    pub remote_media: bool,
}

impl Default for RenderOptions {
    fn default() -> Self {
        RenderOptions {
            embed_depth: 3,
            line_attrs: true,
            frame_prefixes: Vec::new(),
            remote_media: true,
        }
    }
}

const IMAGE_EXT: &[&str] = &[
    "png", "jpg", "jpeg", "gif", "svg", "webp", "bmp", "avif", "ico",
];
const AUDIO_EXT: &[&str] = &["mp3", "wav", "m4a", "ogg", "flac", "opus", "3gp"];
const VIDEO_EXT: &[&str] = &["mp4", "webm", "ogv", "mov", "mkv"];

fn ext_of(path: &str) -> String {
    let name = path.rsplit('/').next().unwrap_or(path);
    match name.rfind('.') {
        Some(i) if i > 0 => name[i + 1..].to_ascii_lowercase(),
        _ => String::new(),
    }
}

pub fn escape(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for c in s.chars() {
        match c {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&#39;"),
            c => out.push(c),
        }
    }
    out
}

fn any_task_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"^(?:[-*+]|\d+[.)])[ \t]+\[[^\s\[\]xX]\][ \t]+").unwrap())
}

/// A list item marked with any other character than a space or x
/// (`- [/] doing`, `- [-] dropped`) is a done task, as Obsidian counts it.
/// The parser only knows `[ ]` and `[x]`, so such an item gets its box here
/// and its text loses the raw `[/] `.
fn any_mark_tasks<'a>(
    body: &str,
    events: Vec<(Event<'a>, Range<usize>)>,
) -> Vec<(Event<'a>, Range<usize>)> {
    if !body.contains("] ") && !body.contains("]\t") {
        return events;
    }
    let mut out = Vec::with_capacity(events.len());
    let mut task_end: Option<usize> = None;
    for (ev, r) in events {
        match &ev {
            Event::Start(Tag::Item) => {
                task_end = any_task_re()
                    .find(&body[r.start..r.end.min(body.len())])
                    .map(|m| r.start + m.end());
            }
            Event::Text(t) if task_end.is_some_and(|end| r.start < end) => {
                let end = task_end.take().unwrap();
                out.push((Event::TaskListMarker(true), r.start..r.start));
                let cut = (end - r.start).min(t.len());
                if cut < t.len() && t.is_char_boundary(cut) {
                    out.push((
                        Event::Text(t[cut..].to_string().into()),
                        r.start + cut..r.end,
                    ));
                }
                continue;
            }
            Event::End(TagEnd::Item) | Event::TaskListMarker(_) => task_end = None,
            _ => {}
        }
        out.push((ev, r));
    }
    out
}

fn render_options() -> Options {
    Options::ENABLE_TABLES
        | Options::ENABLE_FOOTNOTES
        | Options::ENABLE_STRIKETHROUGH
        | Options::ENABLE_TASKLISTS
        | Options::ENABLE_MATH
        | Options::ENABLE_WIKILINKS
}

/// Replace `%%comments%%` outside code with spaces (line breaks kept, so
/// offsets and line numbers stay valid).
pub fn blank_comments(text: &str) -> Cow<'_, str> {
    if !text.contains("%%") {
        return Cow::Borrowed(text);
    }
    let mut code: Vec<Range<usize>> = Vec::new();
    for (ev, r) in Parser::new_ext(text, render_options()).into_offset_iter() {
        match ev {
            Event::Code(_)
            | Event::InlineMath(_)
            | Event::DisplayMath(_)
            | Event::Start(Tag::CodeBlock(_)) => code.push(r),
            _ => {}
        }
    }
    let in_code = |i: usize| code.iter().any(|r| r.contains(&i));
    let mut marks = Vec::new();
    let b = text.as_bytes();
    let mut i = 0;
    while i + 1 < b.len() {
        if b[i] == b'%' && b[i + 1] == b'%' && !in_code(i) {
            marks.push(i);
            i += 2;
        } else {
            i += 1;
        }
    }
    if marks.len() < 2 {
        return Cow::Borrowed(text);
    }
    let mut out = text.as_bytes().to_vec();
    for pair in marks.as_chunks::<2>().0 {
        for byte in &mut out[pair[0]..pair[1] + 2] {
            if *byte != b'\n' && *byte != b'\r' {
                *byte = b' ';
            }
        }
    }
    // Only whole UTF-8 sequences between markers were replaced, so this is valid.
    Cow::Owned(
        String::from_utf8(out)
            .unwrap_or_else(|e| String::from_utf8_lossy(e.as_bytes()).into_owned()),
    )
}

fn tag_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"(^|[\s(\[,;])#([\p{L}\p{N}\p{Emoji_Presentation}_/\-]+)").unwrap()
    })
}

fn block_id_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"(^|\s)\^([A-Za-z0-9\-]+)\s*$").unwrap())
}

fn callout_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"^\[!([A-Za-z0-9_\-]+)\]([+-]?)[ \t]*([^\n]*)").unwrap())
}

/// Plain text with `#tags` turned into tag links and `==highlights==` into `<mark>`.
fn decorate_text(s: &str, tags: bool, out: &mut String) {
    let mut marked = false;
    let mut first = true;
    for part in s.split("==") {
        if !first {
            out.push_str(if marked { "</mark>" } else { "<mark>" });
            marked = !marked;
        }
        first = false;
        if !tags {
            out.push_str(&escape(part));
            continue;
        }
        let mut at = 0;
        for c in tag_re().captures_iter(part) {
            let name = c.get(2).unwrap();
            if !parse::valid_tag(name.as_str()) {
                continue;
            }
            let hash = name.start() - 1;
            out.push_str(&escape(&part[at..hash]));
            let _ = write!(
                out,
                "<a class=\"tag\" data-tag=\"{0}\" href=\"#\">#{0}</a>",
                escape(name.as_str())
            );
            at = name.end();
        }
        out.push_str(&escape(&part[at..]));
    }
    if marked {
        // An unmatched `==` is plain text: undo the dangling tag.
        if let Some(pos) = out.rfind("<mark>") {
            out.replace_range(pos..pos + 6, "==");
        }
    }
}

struct Ctx<'r> {
    res: &'r dyn Resolver,
    /// Notes being embedded (cycle guard).
    stack: Vec<String>,
    remote_media: bool,
}

impl Ctx<'_> {
    fn embed(&mut self, target: &str, label: &str, from: &str, depth: u8, out: &mut String) {
        let (file, sub) = match target.split_once('#') {
            Some((f, s)) => (f, Some(s)),
            None => (target, None),
        };
        let resolved = if file.is_empty() {
            Some(from.to_string())
        } else {
            self.res.resolve(file, from, false)
        };
        let Some(path) = resolved else {
            let _ = write!(
                out,
                "<span class=\"embed missing\" data-href=\"{}\">{}</span>",
                escape(target),
                escape(target)
            );
            return;
        };
        let ext = ext_of(&path);
        let url = escape(&self.res.file_url(&path));
        let size = label.split_once('x').map_or((label, ""), |(w, h)| (w, h));
        let dims = if !label.is_empty()
            && size.0.chars().all(|c| c.is_ascii_digit())
            && size.1.chars().all(|c| c.is_ascii_digit())
        {
            let mut d = format!(" width=\"{}\"", size.0);
            if !size.1.is_empty() {
                let _ = write!(d, " height=\"{}\"", size.1);
            }
            d
        } else {
            String::new()
        };
        if IMAGE_EXT.contains(&ext.as_str()) {
            let alt = if dims.is_empty() { label } else { "" };
            let _ = write!(
                out,
                "<img class=\"embed-image\" src=\"{url}\" alt=\"{}\"{dims}>",
                escape(alt)
            );
        } else if AUDIO_EXT.contains(&ext.as_str()) {
            let _ = write!(
                out,
                "<audio class=\"embed-audio\" controls src=\"{url}\"></audio>"
            );
        } else if VIDEO_EXT.contains(&ext.as_str()) {
            let _ = write!(
                out,
                "<video class=\"embed-video\" controls src=\"{url}\"{dims}></video>"
            );
        } else if ext == "pdf" {
            let _ = write!(
                out,
                "<iframe class=\"embed-pdf\" src=\"{url}\"{dims}></iframe>"
            );
        } else if ext == "md" {
            if depth == 0 || self.stack.contains(&path) {
                let _ = write!(
                    out,
                    "<a class=\"internal-link embed-stop\" data-href=\"{0}\" href=\"{1}\">{0}</a>",
                    escape(target),
                    escape(&self.res.note_url(&path, sub))
                );
                return;
            }
            let Some(text) = self.res.read(&path) else {
                return;
            };
            let body = select_section(&text, sub);
            self.stack.push(path.clone());
            let inner = self.render_body(&body, &path, depth - 1, false);
            self.stack.pop();
            let _ = write!(
                out,
                "<div class=\"embed embed-note\" data-path=\"{}\"{}><div class=\"embed-title\"><a class=\"internal-link\" data-href=\"{}\" href=\"{}\">{}</a></div>{}</div>",
                escape(&path),
                sub.map(|s| format!(" data-sub=\"{}\"", escape(s))).unwrap_or_default(),
                escape(target),
                escape(&self.res.note_url(&path, sub)),
                escape(path.rsplit('/').next().unwrap_or(&path).trim_end_matches(".md")),
                inner
            );
        } else {
            let _ = write!(
                out,
                "<a class=\"internal-link embed-file\" data-href=\"{0}\" href=\"{1}\">{0}</a>",
                escape(target),
                url
            );
        }
    }

    fn render_body(&mut self, text: &str, path: &str, depth: u8, lines: bool) -> String {
        let blanked = blank_comments(text);
        let text: &str = &blanked;
        let li = LineIndex::new(text);
        let doc = parse::parse(text);
        let heading_text: HashMap<usize, &str> = doc
            .headings
            .iter()
            .map(|h| (h.range.start, h.text.as_str()))
            .collect();
        let body_start = doc.frontmatter.as_ref().map_or(0, |f| f.range.end);
        let body = &text[body_start..];

        let events: Vec<(Event, Range<usize>)> =
            TextMergeWithOffset::new(Parser::new_ext(body, render_options()).into_offset_iter())
                .collect();
        let events = any_mark_tasks(body, events);
        let mut out = String::with_capacity(body.len() * 2);
        let mut link_depth = 0usize;
        // For every open blockquote: is it a callout?
        let mut quotes: Vec<bool> = Vec::new();
        // Image alt text is collected instead of rendered.
        let mut relabel: Option<(String, String)> = None; // (raw wikilink text, text shown)
        let mut in_image: Option<(String, String, bool, String)> = None; // (target, label, wiki, title)
        let mut link_stack: Vec<bool> = Vec::new(); // true = our own <a>
        let mut i = 0;
        let line_attr = |r: &Range<usize>| -> String {
            if lines {
                format!(" data-line=\"{}\"", li.line_of(body_start + r.start))
            } else {
                String::new()
            }
        };
        let mut pending: Vec<Event> = Vec::new();
        let mut aligns: Vec<pulldown_cmark::Alignment> = Vec::new();
        let mut in_head = false;
        let mut cell = 0usize;
        let mut footnotes: Vec<String> = Vec::new();
        macro_rules! flush {
            () => {
                if !pending.is_empty() {
                    pulldown_cmark::html::push_html(&mut out, pending.drain(..));
                }
            };
        }
        while i < events.len() {
            let (ev, r) = &events[i];
            if let Some(img) = in_image.as_mut() {
                match ev {
                    Event::End(TagEnd::Image) => {
                        let (target, label, wiki, title) = in_image.take().unwrap();
                        flush!();
                        if wiki {
                            self.embed(&target, label.trim(), path, depth, &mut out);
                        } else {
                            self.markdown_image(&target, &label, &title, path, depth, &mut out);
                        }
                    }
                    Event::Text(t) | Event::Code(t) => img.1.push_str(t),
                    _ => {}
                }
                i += 1;
                continue;
            }
            match ev {
                Event::Start(Tag::Heading { level, .. }) => {
                    flush!();
                    let lvl = *level as u8;
                    let text = heading_text
                        .get(&(body_start + r.start))
                        .copied()
                        .unwrap_or("");
                    let _ = write!(
                        out,
                        "<h{lvl}{} data-heading=\"{}\">",
                        line_attr(r),
                        escape(text)
                    );
                }
                Event::End(TagEnd::Heading(level)) => {
                    flush!();
                    let _ = writeln!(out, "</h{}>", *level as u8);
                }
                Event::Start(Tag::Paragraph) => {
                    flush!();
                    let _ = write!(out, "<p{}>", line_attr(r));
                }
                Event::End(TagEnd::Paragraph) => {
                    flush!();
                    out.push_str("</p>\n");
                }
                Event::Start(Tag::Item) => {
                    flush!();
                    let _ = write!(out, "<li{}>", line_attr(r));
                }
                Event::End(TagEnd::Item) => {
                    flush!();
                    out.push_str("</li>\n");
                }
                Event::TaskListMarker(done) => {
                    flush!();
                    let line = li.line_of(body_start + r.start);
                    let _ = write!(
                        out,
                        "<input type=\"checkbox\" class=\"task-box\" data-task=\"{line}\"{}> ",
                        if *done { " checked" } else { "" }
                    );
                }
                Event::Start(Tag::BlockQuote(_)) => {
                    flush!();
                    // Callout: `> [!type]± title` on the first line.
                    let first = match (events.get(i + 1), events.get(i + 2)) {
                        (Some((Event::Start(Tag::Paragraph), _)), Some((Event::Text(t), _))) => {
                            callout_re().captures(t).map(|c| (c, t.clone()))
                        }
                        _ => None,
                    };
                    if let Some((c, t)) = first {
                        let kind = c[1].to_ascii_lowercase();
                        let fold = &c[2];
                        let title = if c[3].trim().is_empty() {
                            let mut k = kind.clone();
                            if let Some(f) = k.get_mut(0..1) {
                                f.make_ascii_uppercase();
                            }
                            k
                        } else {
                            c[3].trim().to_string()
                        };
                        let _ = write!(
                            out,
                            "<div class=\"callout\" data-callout=\"{}\" data-fold=\"{}\"{}><div class=\"callout-title\">",
                            escape(&kind),
                            escape(fold),
                            line_attr(r)
                        );
                        decorate_text(&title, false, &mut out);
                        out.push_str("</div><div class=\"callout-content\">\n");
                        quotes.push(true);
                        let rest = t[c.get(0).unwrap().end()..]
                            .trim_start_matches(['\r', '\n'])
                            .to_string();
                        // Skip blockquote start, paragraph start and the marker text.
                        let mut j = i + 3;
                        let mut skip_para_end = false;
                        if rest.is_empty() {
                            if let Some((Event::SoftBreak, _)) = events.get(j) {
                                j += 1;
                            }
                            if let Some((Event::End(TagEnd::Paragraph), _)) = events.get(j) {
                                j += 1;
                                skip_para_end = true;
                            }
                        }
                        if !skip_para_end {
                            out.push_str("<p>");
                            decorate_text(&rest, link_depth == 0, &mut out);
                        }
                        i = j;
                        continue;
                    }
                    quotes.push(false);
                    let _ = writeln!(out, "<blockquote{}>", line_attr(r));
                }
                Event::End(TagEnd::BlockQuote(_)) => {
                    flush!();
                    out.push_str(if quotes.pop().unwrap_or(false) {
                        "</div></div>\n"
                    } else {
                        "</blockquote>\n"
                    });
                }
                Event::Start(Tag::CodeBlock(kind)) => {
                    flush!();
                    let lang = match kind {
                        CodeBlockKind::Fenced(l) => {
                            l.split_whitespace().next().unwrap_or("").to_string()
                        }
                        CodeBlockKind::Indented => String::new(),
                    };
                    let mut code = String::new();
                    i += 1;
                    while let Some((e, _)) = events.get(i) {
                        match e {
                            Event::Text(t) => code.push_str(t),
                            Event::End(TagEnd::CodeBlock) => break,
                            _ => {}
                        }
                        i += 1;
                    }
                    if matches!(lang.as_str(), "tql" | "query" | "dataview") {
                        // Run by the interface, which replaces the source.
                        let _ = writeln!(
                            out,
                            "<div class=\"tql-block\" data-lang=\"{}\"{}><pre class=\"tql-src\">{}</pre></div>",
                            lang,
                            line_attr(r),
                            escape(&code)
                        );
                    } else if lang == "mermaid" {
                        let _ = writeln!(
                            out,
                            "<pre class=\"mermaid\"{}>{}</pre>",
                            line_attr(r),
                            escape(&code)
                        );
                    } else if lang.is_empty() {
                        let _ = writeln!(
                            out,
                            "<pre{}><code>{}</code></pre>",
                            line_attr(r),
                            escape(&code)
                        );
                    } else {
                        let _ = writeln!(
                            out,
                            "<pre{}><code class=\"language-{}\">{}</code></pre>",
                            line_attr(r),
                            escape(&lang),
                            escape(&code)
                        );
                    }
                }
                Event::Start(Tag::Table(al)) => {
                    flush!();
                    aligns = al.clone();
                    let _ = write!(out, "<div class=\"table-wrap\"{}><table>", line_attr(r));
                }
                Event::End(TagEnd::Table) => {
                    flush!();
                    out.push_str("</tbody></table></div>\n");
                }
                Event::Start(Tag::TableHead) => {
                    flush!();
                    in_head = true;
                    cell = 0;
                    out.push_str("<thead><tr>");
                }
                Event::End(TagEnd::TableHead) => {
                    flush!();
                    in_head = false;
                    out.push_str("</tr></thead><tbody>\n");
                }
                Event::Start(Tag::TableRow) => {
                    flush!();
                    cell = 0;
                    out.push_str("<tr>");
                }
                Event::End(TagEnd::TableRow) => {
                    flush!();
                    out.push_str("</tr>\n");
                }
                Event::Start(Tag::TableCell) => {
                    flush!();
                    let style = match aligns.get(cell) {
                        Some(pulldown_cmark::Alignment::Left) => " style=\"text-align: left\"",
                        Some(pulldown_cmark::Alignment::Center) => " style=\"text-align: center\"",
                        Some(pulldown_cmark::Alignment::Right) => " style=\"text-align: right\"",
                        _ => "",
                    };
                    let _ = write!(out, "<{}{style}>", if in_head { "th" } else { "td" });
                }
                Event::End(TagEnd::TableCell) => {
                    flush!();
                    let _ = write!(out, "</{}>", if in_head { "th" } else { "td" });
                    cell += 1;
                }
                Event::FootnoteReference(name) => {
                    flush!();
                    let n = footnote_number(&mut footnotes, name);
                    let _ = write!(out, "<sup class=\"footnote-ref\"><a href=\"#fn-{0}\" data-footnote-id=\"{0}\">{n}</a></sup>", escape(name));
                }
                Event::Start(Tag::FootnoteDefinition(name)) => {
                    flush!();
                    let n = footnote_number(&mut footnotes, name);
                    let _ = write!(out, "<div class=\"footnote-definition\" id=\"fn-{}\"{}><sup class=\"footnote-label\">{n}</sup>", escape(name), line_attr(r));
                }
                Event::End(TagEnd::FootnoteDefinition) => {
                    flush!();
                    out.push_str("</div>\n");
                }
                Event::InlineMath(m) => {
                    flush!();
                    let _ = write!(out, "<span class=\"math math-inline\">{}</span>", escape(m));
                }
                Event::DisplayMath(m) => {
                    flush!();
                    let _ = write!(out, "<div class=\"math math-display\">{}</div>", escape(m));
                }
                Event::Start(Tag::Image {
                    link_type,
                    dest_url,
                    title,
                    ..
                }) => {
                    flush!();
                    in_image = Some((
                        dest_url.to_string(),
                        String::new(),
                        matches!(link_type, LinkType::WikiLink { .. }),
                        title.to_string(),
                    ));
                }
                Event::Start(Tag::Link {
                    link_type,
                    dest_url,
                    title,
                    ..
                }) => {
                    flush!();
                    let wiki = matches!(link_type, LinkType::WikiLink { .. });
                    // `[[Note#Heading]]` and `[[Note#^id]]` without an alias read
                    // as "Note › Heading", as in the editor: no raw `#` or `^`.
                    // A link reads as the note's name, not its path ("Plan", not
                    // "Projets/Plan"), unless another file has that name.
                    relabel = match link_type {
                        LinkType::WikiLink { has_pothole: false } => {
                            let (file, sub) = match dest_url.split_once('#') {
                                Some((f, s)) => (f, Some(s.trim_start_matches('^'))),
                                None => (dest_url.as_ref(), None),
                            };
                            let name = self.link_name(file);
                            let shown = match sub {
                                Some(sub) if name.is_empty() => sub.to_string(),
                                Some(sub) => format!("{name} \u{203a} {sub}"),
                                None => name,
                            };
                            (shown != dest_url.as_ref()).then(|| (dest_url.to_string(), shown))
                        }
                        _ => None,
                    };
                    let own = self.open_link(wiki, dest_url, title, path, &mut out);
                    link_stack.push(own);
                    link_depth += 1;
                }
                Event::End(TagEnd::Link) => {
                    flush!();
                    link_depth = link_depth.saturating_sub(1);
                    out.push_str("</a>");
                    link_stack.pop();
                }
                Event::Text(t) if relabel.as_ref().is_some_and(|(raw, _)| raw == t.as_ref()) => {
                    flush!();
                    let (_, shown) = relabel.take().unwrap();
                    out.push_str(&escape(&shown));
                }
                Event::Text(t) => {
                    flush!();
                    // A trailing `^block-id` becomes an invisible anchor.
                    let ends_block = matches!(
                        events.get(i + 1),
                        Some((Event::End(TagEnd::Paragraph | TagEnd::Item), _)) | None
                    );
                    let (main, anchor) = match block_id_re().captures(t) {
                        Some(c) if ends_block => (
                            &t[..c.get(0).unwrap().start() + c[1].len()],
                            Some(c[2].to_string()),
                        ),
                        _ => (&t[..], None),
                    };
                    let main = if anchor.is_some() {
                        main.trim_end_matches([' ', '\t'])
                    } else {
                        main
                    };
                    decorate_text(main, link_depth == 0, &mut out);
                    if let Some(id) = anchor {
                        let _ = write!(
                            out,
                            "<span class=\"block-anchor\" id=\"^{}\"></span>",
                            escape(&id)
                        );
                    }
                }
                Event::Html(h) | Event::InlineHtml(h) => {
                    flush!();
                    out.push_str(h);
                }
                Event::Code(c) => {
                    flush!();
                    let _ = write!(out, "<code>{}</code>", escape(c));
                }
                Event::Start(Tag::MetadataBlock(_)) => {
                    while let Some((e, _)) = events.get(i) {
                        if matches!(e, Event::End(TagEnd::MetadataBlock(_))) {
                            break;
                        }
                        i += 1;
                    }
                }
                other => pending.push(other.clone()),
            }
            i += 1;
        }
        flush!();
        // Embeds are blocks: drop the empty paragraphs the HTML parser would leave.
        out
    }

    /// Name a wikilink shows for `file`: its last part without ".md", or the
    /// path as written when several files share that name.
    fn link_name(&self, file: &str) -> String {
        let t = file.trim().trim_end_matches('/');
        let last = t.rsplit('/').next().unwrap_or(t);
        if last.len() == t.len() || self.res.name_is_shared(t) {
            return t.strip_suffix(".md").unwrap_or(t).to_string();
        }
        last.strip_suffix(".md").unwrap_or(last).to_string()
    }

    /// Writes the opening `<a>`; returns true (always our own tag).
    fn open_link(
        &mut self,
        wiki: bool,
        dest: &CowStr,
        title: &CowStr,
        from: &str,
        out: &mut String,
    ) -> bool {
        let dest = dest.to_string();
        let title_attr = if title.is_empty() {
            String::new()
        } else {
            format!(" title=\"{}\"", escape(title))
        };
        if !wiki && parse::is_external(&dest) {
            let _ = write!(
                out,
                "<a class=\"external-link\" href=\"{}\"{title_attr}>",
                escape(&dest)
            );
            return true;
        }
        let decoded = if wiki {
            dest.clone()
        } else {
            parse::percent_decode(&dest)
        };
        let (file, sub) = match decoded.split_once('#') {
            Some((f, s)) => (f.to_string(), Some(s.to_string())),
            None => (decoded.clone(), None),
        };
        let resolved = if file.is_empty() {
            Some(from.to_string())
        } else {
            self.res.resolve(&file, from, !wiki)
        };
        // The full path of a wikilink's note is its tooltip.
        let title_attr = match (&resolved, wiki && title.is_empty()) {
            (Some(p), true) if p.contains('/') => {
                let shown = p.strip_suffix(".md").unwrap_or(p);
                match &sub {
                    Some(s) => format!(
                        " title=\"{} \u{203a} {}\"",
                        escape(shown),
                        escape(s.trim_start_matches('^'))
                    ),
                    None => format!(" title=\"{}\"", escape(shown)),
                }
            }
            (None, true) if file.contains('/') => format!(" title=\"{}\"", escape(&file)),
            _ => title_attr,
        };
        match resolved {
            Some(p) => {
                let _ = write!(
                    out,
                    "<a class=\"internal-link\" data-href=\"{}\" href=\"{}\"{title_attr}>",
                    escape(&decoded),
                    escape(&self.res.note_url(&p, sub.as_deref()))
                );
            }
            None => {
                let _ = write!(out, "<a class=\"internal-link unresolved\" data-href=\"{}\" href=\"#\"{title_attr}>", escape(&decoded));
            }
        }
        true
    }

    fn markdown_image(
        &mut self,
        dest: &str,
        alt: &str,
        title: &str,
        from: &str,
        depth: u8,
        out: &mut String,
    ) {
        if parse::is_external(dest) && !self.remote_media && is_remote_url(dest) {
            // Shown as a link: nothing is fetched until it is followed.
            let label = if alt.trim().is_empty() { dest } else { alt };
            let _ = write!(
                out,
                "<a class=\"external-link remote-image\" href=\"{}\">{}</a>",
                escape(dest),
                escape(label)
            );
            return;
        }
        if parse::is_external(dest) {
            let _ = write!(
                out,
                "<img src=\"{}\" alt=\"{}\"{}>",
                escape(dest),
                escape(alt),
                if title.is_empty() {
                    String::new()
                } else {
                    format!(" title=\"{}\"", escape(title))
                }
            );
            return;
        }
        let decoded = parse::percent_decode(dest);
        let file = decoded.split('#').next().unwrap_or("");
        match self.res.resolve(file, from, true) {
            Some(p) if IMAGE_EXT.contains(&ext_of(&p).as_str()) => {
                let size = alt.split('|').nth(1).unwrap_or("");
                let alt = alt.split('|').next().unwrap_or("");
                let dims = if !size.is_empty() && size.chars().all(|c| c.is_ascii_digit()) {
                    format!(" width=\"{size}\"")
                } else {
                    String::new()
                };
                let _ = write!(
                    out,
                    "<img src=\"{}\" alt=\"{}\"{dims}>",
                    escape(&self.res.file_url(&p)),
                    escape(alt)
                );
            }
            Some(_) => self.embed(&decoded, alt, from, depth, out),
            None => {
                let _ = write!(
                    out,
                    "<span class=\"embed missing\" data-href=\"{}\">{}</span>",
                    escape(&decoded),
                    escape(alt)
                );
            }
        }
    }
}

fn footnote_number(list: &mut Vec<String>, name: &str) -> usize {
    match list.iter().position(|n| n == name) {
        Some(i) => i + 1,
        None => {
            list.push(name.to_string());
            list.len()
        }
    }
}

fn drop_empty_paragraphs(html: &str) -> String {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r#"<p(?: data-line="\d+")?></p>\n?"#).unwrap())
        .replace_all(html, "")
        .into_owned()
}

/// The part of a note an embed shows: a heading's section, a block, or the
/// whole note without its frontmatter.
pub fn select_section(text: &str, sub: Option<&str>) -> String {
    let doc = parse::parse(text);
    let body_start = doc.frontmatter.as_ref().map_or(0, |f| f.range.end);
    let Some(sub) = sub.filter(|s| !s.is_empty()) else {
        return text[body_start..].to_string();
    };
    if let Some(id) = sub.strip_prefix('^') {
        if let Some(b) = doc
            .blocks
            .iter()
            .rev()
            .find(|b| b.id.as_deref() == Some(id))
        {
            return text[b.range.clone()].to_string();
        }
        return String::new();
    }
    if let Some(k) = heading_path(&doc, sub, 0) {
        return text[parse::heading_section(&doc, k, text.len())].to_string();
    }
    // `A..C`: from heading A to the end of heading C's section, C at or after A.
    // A heading whose own text holds ".." was tried above, as a plain heading.
    if let Some((a, c)) = sub.split_once("..") {
        if let Some(first) = heading_path(&doc, a, 0) {
            let last = heading_path(&doc, c, first)
                .or_else(|| heading_path(&doc, c, 0).filter(|&k| k >= first));
            if let Some(last) = last {
                let start = doc.headings[first].range.start;
                let end = parse::heading_section(&doc, last, text.len()).end;
                return text[start..end.max(start)].to_string();
            }
        }
    }
    String::new()
}

/// The heading that a path `A#B` names (the last part, each found after the
/// one before it), searching from heading `from`.
fn heading_path(doc: &parse::Document, path: &str, from: usize) -> Option<usize> {
    let mut from = from;
    let mut found = None;
    for part in path.split('#').filter(|p| !p.trim().is_empty()) {
        let want = crate::normalize::fold(part.trim());
        let k = doc
            .headings
            .iter()
            .enumerate()
            .skip(from)
            .find(|(_, h)| crate::normalize::fold(h.text.trim()) == want)
            .map(|(k, _)| k)?;
        from = k + 1;
        found = Some(k);
    }
    found
}

fn sanitizer(opts: &RenderOptions) -> ammonia::Builder<'static> {
    let mut b = ammonia::Builder::default();
    let tags: HashSet<&str> = [
        "input",
        "mark",
        "audio",
        "video",
        "source",
        "iframe",
        "details",
        "summary",
        "figure",
        "figcaption",
        "kbd",
        "sup",
        "sub",
        "section",
        "span",
        "div",
    ]
    .into_iter()
    .collect();
    b.add_tags(tags);
    b.add_generic_attributes([
        "class",
        "id",
        "title",
        "data-line",
        "data-lang",
        "data-href",
        "data-tag",
        "data-callout",
        "data-fold",
        "data-heading",
        "data-path",
        "data-sub",
        "data-task",
        "data-footnote-id",
        "align",
    ]);
    b.add_tag_attributes("input", ["type", "checked", "disabled"]);
    b.add_tag_attributes("img", ["width", "height", "loading"]);
    b.add_tag_attributes("audio", ["controls", "src"]);
    b.add_tag_attributes("video", ["controls", "src", "width", "height"]);
    b.add_tag_attributes("source", ["src", "type"]);
    b.add_tag_attributes("iframe", ["src", "width", "height"]);
    b.add_tag_attributes("a", ["href"]);
    b.add_tag_attributes("details", ["open"]);
    b.add_tag_attributes("ol", ["start"]);
    b.add_tag_attributes("th", ["style"]);
    b.add_tag_attributes("td", ["style"]);
    b.rm_clean_content_tags(["style"]);
    b.add_clean_content_tags(["style"]);
    b.add_url_schemes(["tessella", "asset", "http", "https", "mailto", "tel"]);
    b.url_relative(ammonia::UrlRelative::PassThrough);
    b.link_rel(Some("noopener noreferrer"));
    b.id_prefix(None);
    let frames = opts.frame_prefixes.clone();
    let remote = opts.remote_media;
    b.attribute_filter(move |element, attribute, value| {
        if !remote
            && attribute == "src"
            && matches!(element, "img" | "audio" | "video" | "source")
            && is_remote_url(value)
        {
            return None;
        }
        if element == "iframe"
            && attribute == "src"
            && !frames.iter().any(|p| value.starts_with(p.as_str()))
        {
            return None;
        }
        if attribute == "style" && (element == "th" || element == "td") {
            // Only table alignment survives.
            let v = value.trim().trim_end_matches(';');
            return matches!(
                v,
                "text-align: left" | "text-align: right" | "text-align: center"
            )
            .then(|| value.into());
        }
        Some(value.into())
    });
    b
}

/// An address that the web view would fetch from a server.
fn is_remote_url(v: &str) -> bool {
    let v = v.trim_start().to_ascii_lowercase();
    v.starts_with("http:") || v.starts_with("https:") || v.starts_with("//")
}

/// Render a note (or any Markdown text located at `path`) to safe HTML.
pub fn render(text: &str, path: &str, res: &dyn Resolver, opts: &RenderOptions) -> String {
    let mut ctx = Ctx {
        res,
        stack: vec![path.to_string()],
        remote_media: opts.remote_media,
    };
    let html = ctx.render_body(text, path, opts.embed_depth, opts.line_attrs);
    drop_empty_paragraphs(&sanitizer(opts).clean(&html).to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Fake;
    impl Resolver for Fake {
        fn resolve(&self, target: &str, _from: &str, _md: bool) -> Option<String> {
            let t = target.trim_end_matches(".md");
            match t {
                "Note" | "Other" | "Loop" | "Sec" => Some(format!("{t}.md")),
                "Projets/Atlas/Plan Atlas" | "A/Twin" | "B/Twin" => Some(format!("{t}.md")),
                "pic.png" | "a b.png" | "doc.pdf" | "song.mp3" | "clip.mp4" | "data.csv" => {
                    Some(format!("files/{target}"))
                }
                _ => None,
            }
        }
        fn read(&self, path: &str) -> Option<String> {
            Some(match path {
                "Other.md" => "---\nx: 1\n---\nOther body #t".into(),
                "Loop.md" => "loop ![[Loop]]".into(),
                "Sec.md" => "# A\na text\n## B\nb text ^blk\n# C\nc text".into(),
                _ => return None,
            })
        }
        fn name_is_shared(&self, target: &str) -> bool {
            target.ends_with("Twin")
        }
        fn file_url(&self, path: &str) -> String {
            format!("asset://localhost/{path}")
        }
        fn note_url(&self, path: &str, sub: Option<&str>) -> String {
            format!(
                "tessella://open/{}{}",
                path,
                sub.map(|s| format!("#{s}")).unwrap_or_default()
            )
        }
    }

    #[test]
    fn wikilinks_show_the_note_name() {
        let h = r("[[Projets/Atlas/Plan Atlas#Jalons]] [[Projets/Atlas/Plan Atlas]] [[A/Twin]] [[Projets/Atlas/Plan Atlas|mine]] [[Gone/Away]]\n");
        // The name, with the full path as tooltip; the file keeps the path.
        assert!(
            h.contains("data-href=\"Projets/Atlas/Plan Atlas#Jalons\""),
            "{h}"
        );
        let tip = " rel=\"noopener noreferrer\">";
        assert!(h.contains(&format!("title=\"Projets/Atlas/Plan Atlas \u{203a} Jalons\"{tip}Plan Atlas \u{203a} Jalons</a>")), "{h}");
        assert!(
            h.contains(&format!(
                "title=\"Projets/Atlas/Plan Atlas\"{tip}Plan Atlas</a>"
            )),
            "{h}"
        );
        // Two notes named Twin: the path stays in the text.
        assert!(h.contains(">A/Twin</a>"), "{h}");
        assert!(h.contains(">mine</a>"), "{h}");
        // A missing note also reads as its name.
        assert!(h.contains("unresolved\" data-href=\"Gone/Away\" href=\"#\" title=\"Gone/Away\" rel=\"noopener noreferrer\">Away</a>"), "{h}");
    }

    fn r(text: &str) -> String {
        render(
            text,
            "Note.md",
            &Fake,
            &RenderOptions {
                frame_prefixes: vec!["asset://".into()],
                ..Default::default()
            },
        )
    }

    #[test]
    fn heading_and_block_links_read_like_the_editor() {
        let h = r("[[Sec#B]] [[Sec#^blk]] [[#Top]] [[Sec#B|my words]]\n");
        assert!(h.contains(">Sec \u{203a} B</a>"), "{h}");
        assert!(h.contains(">Sec \u{203a} blk</a>"), "{h}");
        assert!(h.contains(">Top</a>"), "{h}");
        assert!(h.contains(">my words</a>"), "{h}");
        assert!(!h.contains(">Sec#"), "{h}");
    }

    #[test]
    fn links_tags_and_highlights() {
        let h = r("See [[Other|the other]], [[Missing]] and [md](Other.md#Head) or [web](https://x.org).\n#tag ==hi== `#notag`\n");
        assert!(h.contains(r#"<a class="internal-link" data-href="Other" href="tessella://open/Other.md" rel="noopener noreferrer">the other</a>"#), "{h}");
        assert!(h.contains(r#"class="internal-link unresolved" data-href="Missing""#));
        assert!(h.contains(r#"href="tessella://open/Other.md#Head""#));
        assert!(
            h.contains(
                r#"<a class="external-link" href="https://x.org" rel="noopener noreferrer">web</a>"#
            ),
            "{h}"
        );
        assert!(h.contains("See <a"));
        assert!(h.contains(
            r##"<a class="tag" data-tag="tag" href="#" rel="noopener noreferrer">#tag</a>"##
        ));
        assert!(h.contains("<mark>hi</mark>"));
        assert!(h.contains("<code>#notag</code>"));
        assert!(h.contains(r#"<p data-line="0">"#));
    }

    #[test]
    fn embeds() {
        let h = r("![[pic.png|200]] ![[a b.png]] ![[doc.pdf]] ![[song.mp3]] ![[clip.mp4]] ![[data.csv]] ![[Nope.png]]\n\n![[Other]]\n\n![[Sec#B]]\n\n![[Sec#^blk]]\n\n![[Loop]]\n\n![x](pic.png)\n");
        assert!(h.contains(r#"<img class="embed-image" src="asset://localhost/files/pic.png" alt="" width="200">"#), "{h}");
        assert!(h.contains(r#"src="asset://localhost/files/a b.png""#));
        assert!(h.contains(
            r#"<iframe class="embed-pdf" src="asset://localhost/files/doc.pdf"></iframe>"#
        ));
        assert!(h.contains("<audio") && h.contains("<video"));
        assert!(h.contains(r#"class="internal-link embed-file""#));
        assert!(h.contains(r#"class="embed missing""#));
        assert!(h.contains("Other body") && !h.contains("x: 1"));
        assert!(h.contains("b text") && !h.contains("a text") && !h.contains("c text"));
        assert!(h.contains("embed-stop"), "the embed cycle is cut: {h}");
        assert!(!h.contains("<p></p>"));
        assert!(h.contains(r#"<img src="asset://localhost/files/pic.png" alt="x">"#));
    }

    #[test]
    fn callouts_tasks_math_code_comments() {
        let h = r("> [!warning]- Watch out\n> body *em*\n\n> [!tip]\n> x\n\n> plain\n\n- [ ] todo\n- [x] done ^b1\n\n$e=mc^2$\n\n$$\nx\n$$\n\n```mermaid\ngraph TD\n```\n\n```rust\nlet a = 1 < 2;\n```\n\nvisible %%hidden%% end\n");
        assert!(h.contains(r#"<div class="callout" data-callout="warning" data-fold="-" data-line="0"><div class="callout-title">Watch out</div><div class="callout-content">"#), "{h}");
        assert!(h.contains("<em>em</em>"));
        assert!(h.contains(r#"data-callout="tip""#) && h.contains(">Tip</div>"));
        assert!(h.contains("<blockquote"));
        assert!(
            h.contains(r#"<input type="checkbox" class="task-box" data-task="8">"#),
            "{h}"
        );
        assert!(h.contains(r#"data-task="9" checked"#));
        // Any other mark is done too, and its raw `[/]` goes.
        let t = r("- [/] doing *now*\n- [-] dropped\n- [[Note]] link\n1. [?] ask\n");
        assert!(
            t.contains(r#"data-task="0" checked=""> doing <em>now</em>"#),
            "{t}"
        );
        assert!(t.contains(r#"data-task="1" checked=""> dropped"#), "{t}");
        assert!(t.contains(r#"data-task="3" checked=""> ask"#), "{t}");
        assert!(
            !t.contains("[/]") && !t.contains("[-]") && !t.contains("[?]"),
            "{t}"
        );
        assert!(!t.contains(r#"data-task="2""#), "{t}");
        assert!(h.contains(r#"<span class="block-anchor" id="^b1"></span>"#));
        assert!(!h.contains("^b1<"));
        assert!(h.contains(r#"<span class="math math-inline">e=mc^2</span>"#));
        assert!(h.contains("math-display"));
        assert!(
            h.contains(r#"<pre class="mermaid" data-line="17">graph TD"#),
            "{h}"
        );
        assert!(h.contains(r#"<code class="language-rust">let a = 1 &lt; 2;"#));
        let q = r("```tql\nLIST WHERE a < \"<b>\"\n```\n");
        assert!(
            q.contains(r#"<div class="tql-block" data-lang="tql" data-line="0"><pre class="tql-src">LIST WHERE a &lt; "&lt;b&gt;""#),
            "{q}"
        );
        assert!(h.contains("visible") && !h.contains("hidden"));
    }

    #[test]
    fn remote_media_can_be_kept_out() {
        let src = "![cat](https://x.org/c.png) <img src=\"https://x.org/d.png\"> <video src=\"//x.org/v.mp4\"></video> ![[pic.png]]\n";
        let on = render(src, "a.md", &Fake, &RenderOptions::default());
        assert!(on.contains(r#"<img src="https://x.org/c.png""#));
        let off = render(
            src,
            "a.md",
            &Fake,
            &RenderOptions {
                remote_media: false,
                ..Default::default()
            },
        );
        assert!(!off.contains("src=\"https:"), "{off}");
        assert!(!off.contains("src=\"//"), "{off}");
        assert!(
            off.contains(r#"class="external-link remote-image""#),
            "{off}"
        );
        assert!(off.contains(">cat</a>"), "{off}");
    }

    #[test]
    fn headings_and_sanitizing() {
        let h = r("# Title *x*\n\n<script>alert(1)</script>\n<img src=x onerror=alert(1)>\n<a href=\"javascript:alert(1)\">j</a>\n<iframe src=\"https://evil\"></iframe>\n<details><summary>s</summary>d</details>\n\n| a | b |\n|:-|-:|\n| 1 | 2 |\n");
        assert!(
            h.contains(r#"<h1 data-line="0" data-heading="Title x">Title <em>x</em></h1>"#),
            "{h}"
        );
        assert!(!h.contains("<script") && !h.contains("onerror") && !h.contains("javascript:"));
        assert!(!h.contains("https://evil"));
        assert!(h.contains("<details>"));
        assert!(
            h.contains("table-wrap") && h.contains(r#"<td style="text-align: right">2</td>"#),
            "{h}"
        );
        let f = r("Text[^n] and[^m].\n\n[^m]: Em.\n[^n]: En.\n");
        assert!(
            f.contains(r##"<a href="#fn-n" data-footnote-id="n" rel="noopener noreferrer">1</a>"##),
            "{f}"
        );
        assert!(f.contains(r#"id="fn-m""#) && f.contains(r#"<sup class="footnote-label">2</sup>"#));
    }

    #[test]
    fn comment_blanking() {
        assert_eq!(blank_comments("a %%b%% c"), "a       c");
        assert_eq!(blank_comments("`%%x%%` y"), "`%%x%%` y");
        assert_eq!(blank_comments("a %%b\nc%% d"), "a    \n    d");
        assert_eq!(blank_comments("only %% one"), "only %% one");
        assert_eq!(blank_comments("é%%é%%é"), "é      é");
    }

    #[test]
    fn sections() {
        let t = "---\na: 1\n---\n# A\nx\n## B\ny ^id\n# A\nz";
        assert_eq!(select_section(t, None), "# A\nx\n## B\ny ^id\n# A\nz");
        assert_eq!(select_section(t, Some("A#B")), "## B\ny ^id\n");
        assert!(select_section(t, Some("^id")).starts_with("y ^id"));
        assert_eq!(select_section(t, Some("Nope")), "");
    }

    #[test]
    fn heading_ranges() {
        let t = "# Intro\ni\n## One\na\n## Two\nb\n## Three\nc\n# Next\nn\n## Odd..name\no\n";
        assert_eq!(
            select_section(t, Some("One..Two")),
            "## One\na\n## Two\nb\n"
        );
        assert_eq!(
            select_section(t, Some("Two..Next")),
            "## Two\nb\n## Three\nc\n# Next\nn\n## Odd..name\no\n"
        );
        assert_eq!(select_section(t, Some("Two..Two")), "## Two\nb\n");
        // The end must come after the start, and both must exist.
        assert_eq!(select_section(t, Some("Three..One")), "");
        assert_eq!(select_section(t, Some("One..Nope")), "");
        // A heading whose own text holds ".." is found as itself.
        assert_eq!(select_section(t, Some("Odd..name")), "## Odd..name\no\n");
        // Paths work on either side.
        assert_eq!(
            select_section(t, Some("Intro#One..Intro#Three")),
            "## One\na\n## Two\nb\n## Three\nc\n"
        );
    }
}
