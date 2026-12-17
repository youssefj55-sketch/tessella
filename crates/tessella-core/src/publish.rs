//! Static site export: the notes chosen for publication become a folder of
//! plain HTML pages that any web host (or a browser opening the folder) can
//! serve, with resolved links, attachments, backlinks, tag pages, query
//! results, a client-side search and a graph.
//!
//! Privacy comes first: only the chosen notes are rendered, a link or an
//! embed that points to a note that is not published is shown as plain text,
//! only the attachments a published page shows are copied, and nothing is
//! read from outside the vault. The output is the same, byte for byte, for
//! the same vault and options, so a site kept in Git only changes where the
//! notes changed.

use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::fmt::Write as _;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Mutex, OnceLock};

use rayon::prelude::*;
use regex::Regex;
use serde::{Deserialize, Serialize};

use crate::index::{FileId, Index, NoteEntry, NO_FILE};
use crate::normalize::{fold, words as fold_words};
use crate::parse::LinkKind;
use crate::props::PropValue;
use crate::render::{self, escape, RenderOptions, Resolver};
use crate::tql::{self, Env, Kind, TqlResult, Value};
use crate::vault::{self, FileKind};
use crate::{query, views, Error};

/// Which notes are published.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub enum Selection {
    /// Only notes whose `publish` property is true (the default: nothing is
    /// published by mistake).
    #[default]
    Flagged,
    /// Every note, except those whose `publish` property is false.
    All,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct PublishOptions {
    pub selection: Selection,
    /// A search query (same syntax as the search panel) the notes must also match.
    pub filter: String,
    /// Site name; the vault's folder name when empty.
    pub title: String,
    /// Note shown as the home page; the list of notes when empty.
    pub home: String,
    /// Language of the generated text: "fr" or "en".
    pub lang: String,
    /// Public address of the site (for `sitemap.xml`); none when empty.
    pub base_url: String,
    pub properties: bool,
    pub backlinks: bool,
    pub graph: bool,
    pub search: bool,
}

impl Default for PublishOptions {
    fn default() -> Self {
        PublishOptions {
            selection: Selection::Flagged,
            filter: String::new(),
            title: String::new(),
            home: String::new(),
            lang: "en".into(),
            base_url: String::new(),
            properties: true,
            backlinks: true,
            graph: true,
            search: true,
        }
    }
}

/// What an export would publish, shown before it runs.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Plan {
    /// Published notes, sorted by path.
    pub notes: Vec<String>,
    /// Notes of the vault left out.
    pub left_out: usize,
}

/// A file of the site's own code (style sheet, scripts, fonts), written under `_site/`.
pub struct Asset {
    pub path: String,
    pub data: Vec<u8>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Report {
    pub notes: usize,
    pub attachments: usize,
    /// Every file written, generated pages and data included.
    pub files: usize,
    pub bytes: u64,
    /// Links and embeds to notes that are not published, shown as text.
    pub private_links: usize,
    /// Links to notes that do not exist.
    pub unresolved_links: usize,
    pub query_blocks: usize,
    pub query_errors: usize,
    /// Notes whose text the search covers only in part (very large sites).
    pub search_cut: usize,
    pub out_dir: String,
}

/// File that marks a folder as a site made by Tessella, so that a later
/// export may replace it. A folder without it is never replaced.
pub const MARKER: &str = ".tessella-site";
const ASSET_DIR: &str = "_site";
const RESERVED_FILES: &[&str] = &[
    "index.html",
    "notes.html",
    "graph.html",
    "404.html",
    "sitemap.xml",
    ".nojekyll",
    MARKER,
];
const RESERVED_DIRS: &[&str] = &["_site/", "tags/"];
/// Characters of plain text kept per note for the search.
const SEARCH_TEXT_MAX: usize = 50_000;
/// Characters of note text in the whole search data. The browser loads it in
/// one piece when the search opens, so past this budget each note keeps only
/// its start (titles and headings are always complete).
const SEARCH_BUDGET: usize = 40_000_000;
/// The least text kept per note when the budget is shared out.
const SEARCH_TEXT_MIN: usize = 400;

/// The start of `text`, at most `max` bytes, cut between words.
fn cut_words(text: &str, max: usize) -> &str {
    if text.len() <= max {
        return text;
    }
    let mut end = max;
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    match text[..end].rfind(' ') {
        Some(i) => &text[..i],
        None => &text[..end],
    }
}

fn flag(idx: &Index, n: &NoteEntry) -> Option<bool> {
    match idx.prop(n, "publish")? {
        PropValue::Bool(b) => Some(*b),
        PropValue::Text(t) => match t.trim().to_lowercase().as_str() {
            "true" | "yes" | "oui" => Some(true),
            "false" | "no" | "non" => Some(false),
            _ => None,
        },
        _ => None,
    }
}

/// The notes an export publishes.
pub fn plan(idx: &Index, opts: &PublishOptions) -> Result<Plan, Error> {
    let filter = match opts.filter.trim() {
        "" => None,
        q => Some(query::parse(q)?),
    };
    let matching: Option<HashSet<u32>> = filter
        .as_ref()
        .map(|q| query::eval_ids(idx, q).into_iter().collect());
    let mut notes = Vec::new();
    let mut total = 0;
    for (fid, path, n) in idx.notes() {
        total += 1;
        let chosen = match (opts.selection, flag(idx, n)) {
            (_, Some(false)) => false,
            (Selection::Flagged, f) => f == Some(true),
            (Selection::All, _) => true,
        };
        let matches = match &matching {
            None => true,
            Some(set) => idx.doc_of(fid).is_some_and(|d| set.contains(&d)),
        };
        if chosen && matches {
            notes.push(path.to_string());
        }
    }
    notes.sort_unstable();
    Ok(Plan {
        left_out: total - notes.len(),
        notes,
    })
}

/// Percent-encode one path segment of a URL.
fn encode_segment(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for b in s.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
            out.push(b as char);
        } else {
            let _ = write!(out, "%{b:02X}");
        }
    }
    out
}

fn encode_path(p: &str) -> String {
    p.split('/')
        .map(encode_segment)
        .collect::<Vec<_>>()
        .join("/")
}

/// URL of site file `to` as seen from page `from` (both site-relative).
pub fn rel_url(from: &str, to: &str) -> String {
    let from_dirs: Vec<&str> = from.split('/').collect();
    let from_dirs = &from_dirs[..from_dirs.len() - 1];
    let to_parts: Vec<&str> = to.split('/').collect();
    let common = from_dirs
        .iter()
        .zip(&to_parts[..to_parts.len() - 1])
        .take_while(|(a, b)| a == b)
        .count();
    let mut out = String::new();
    for _ in common..from_dirs.len() {
        out.push_str("../");
    }
    if out.is_empty() {
        out.push_str("./");
    }
    out.push_str(&encode_path(&to_parts[common..].join("/")));
    out
}

/// Prefix leading from page `from` to the site's root folder.
fn root_of(from: &str) -> String {
    let depth = from.matches('/').count();
    if depth == 0 {
        "./".into()
    } else {
        "../".repeat(depth)
    }
}

fn is_reserved(out: &str) -> bool {
    let l = out.to_lowercase();
    RESERVED_FILES.contains(&l.as_str()) || RESERVED_DIRS.iter().any(|d| l.starts_with(d))
}

/// Gives every vault file its place in the site: notes become `.html`
/// pages, attachments keep their path. A place already taken (names that
/// differ only by case clash on some hosts) or reserved gets a `-2` suffix.
fn allocate(paths: &[(String, bool)]) -> HashMap<String, String> {
    let mut taken: HashSet<String> = HashSet::new();
    let mut out = HashMap::with_capacity(paths.len());
    for (p, note) in paths {
        let (base, ext) = if *note {
            (
                p.strip_suffix(".md")
                    .or_else(|| p.strip_suffix(".MD"))
                    .unwrap_or(p)
                    .to_string(),
                "html".to_string(),
            )
        } else {
            let (b, e) = vault::split_ext(p);
            (b.to_string(), e.trim_start_matches('.').to_string())
        };
        // A vault folder named like one of the site's own folders moves aside.
        let base = match RESERVED_DIRS
            .iter()
            .find(|d| base.to_lowercase().starts_with(*d))
        {
            Some(d) => format!("{}-2/{}", &d[..d.len() - 1], &base[d.len()..]),
            None => base,
        };
        let dot = if ext.is_empty() { "" } else { "." };
        let mut candidate = format!("{base}{dot}{ext}");
        let mut n = 2;
        while is_reserved(&candidate) || taken.contains(&candidate.to_lowercase()) {
            candidate = format!("{base}-{n}{dot}{ext}");
            n += 1;
        }
        taken.insert(candidate.to_lowercase());
        out.insert(p.clone(), candidate);
    }
    out
}

fn title_of(path: &str) -> &str {
    let name = vault::file_name(path);
    name.strip_suffix(".md").unwrap_or(name)
}

/// Strings of the generated pages.
struct Words {
    skip: &'static str,
    search: &'static str,
    backlinks: &'static str,
    no_backlinks: &'static str,
    on_this_page: &'static str,
    graph: &'static str,
    all_notes: &'static str,
    tag: &'static str,
    tags: &'static str,
    notes_count: &'static str,
    not_found: &'static str,
    not_found_text: &'static str,
    home: &'static str,
    made_with: &'static str,
    properties: &'static str,
    query_error: &'static str,
    nav: &'static str,
    menu: &'static str,
}

const EN: Words = Words {
    skip: "Skip to content",
    search: "Search",
    backlinks: "Linked from",
    no_backlinks: "No published note links here.",
    on_this_page: "On this page",
    graph: "Graph",
    all_notes: "All notes",
    tag: "Tag",
    tags: "Tags",
    notes_count: "notes",
    not_found: "Page not found",
    not_found_text: "This page does not exist or is no longer published.",
    home: "Home",
    made_with: "Published with Tessella",
    properties: "Properties",
    query_error: "Query error:",
    nav: "Notes",
    menu: "Menu",
};

const FR: Words = Words {
    skip: "Aller au contenu",
    search: "Rechercher",
    backlinks: "Liée depuis",
    no_backlinks: "Aucune note publiée ne renvoie ici.",
    on_this_page: "Sur cette page",
    graph: "Graphe",
    all_notes: "Toutes les notes",
    tag: "Étiquette",
    tags: "Étiquettes",
    notes_count: "notes",
    not_found: "Page introuvable",
    not_found_text: "Cette page n'existe pas ou n'est plus publiée.",
    home: "Accueil",
    made_with: "Publié avec Tessella",
    properties: "Propriétés",
    query_error: "Erreur de requête :",
    nav: "Notes",
    menu: "Menu",
};

/// Everything shared by the pages of one export.
struct Site<'a> {
    idx: &'a Index,
    opts: &'a PublishOptions,
    words: &'static Words,
    title: String,
    /// Published note paths.
    published: HashSet<&'a str>,
    /// Vault path -> site path, for every file of the vault.
    place: HashMap<String, String>,
    /// Attachments a page shows (copied at the end).
    used: Mutex<BTreeSet<String>>,
    query_blocks: AtomicUsize,
    query_errors: AtomicUsize,
    now_ms: i64,
    utc_offset_min: i32,
}

/// The resolver for one page: URLs are relative to that page.
struct PageResolver<'s, 'a> {
    site: &'s Site<'a>,
    page: &'s str,
}

impl Site<'_> {
    fn page_of(&self, note: &str) -> Option<&str> {
        self.published
            .contains(note)
            .then(|| self.place.get(note).map(String::as_str))
            .flatten()
    }

    fn note_href(&self, from_page: &str, note: &str, sub: Option<&str>) -> Option<String> {
        let page = self.page_of(note)?;
        let mut u = rel_url(from_page, page);
        if let Some(s) = sub.filter(|s| !s.is_empty()) {
            // `A#B` points to heading B; ids hold the heading text as is.
            let last = s.rsplit('#').next().unwrap_or(s);
            u.push('#');
            u.push_str(&encode_segment(last));
        }
        Some(u)
    }
}

impl Resolver for PageResolver<'_, '_> {
    fn name_is_shared(&self, target: &str) -> bool {
        self.site.idx.name_is_shared(target)
    }
    fn resolve(&self, target: &str, from: &str, markdown: bool) -> Option<String> {
        let kind = if markdown {
            LinkKind::Markdown
        } else {
            LinkKind::Wiki
        };
        let p = self.site.idx.resolve(target, from, kind)?;
        match FileKind::from_path(&p) {
            FileKind::Note => {
                if self.site.published.contains(p.as_str()) {
                    Some(p)
                } else {
                    None
                }
            }
            // Canvases and bases are views of notes, not files to hand out.
            FileKind::Canvas | FileKind::Base => None,
            _ => Some(p),
        }
    }

    fn read(&self, path: &str) -> Option<String> {
        if !self.site.published.contains(path) {
            return None;
        }
        self.site.idx.vault.read_text(path).ok()
    }

    fn file_url(&self, path: &str) -> String {
        let Some(out) = self.site.place.get(path) else {
            return String::new();
        };
        if FileKind::from_path(path) == FileKind::Note {
            return rel_url(self.page, out);
        }
        self.site
            .used
            .lock()
            .expect("attachment list")
            .insert(path.to_string());
        rel_url(self.page, out)
    }

    fn note_url(&self, path: &str, subpath: Option<&str>) -> String {
        if FileKind::from_path(path) != FileKind::Note {
            return self.file_url(path);
        }
        self.site
            .note_href(self.page, path, subpath)
            .unwrap_or_else(|| "#".into())
    }
}

fn re(cell: &'static OnceLock<Regex>, src: &str) -> &'static Regex {
    cell.get_or_init(|| Regex::new(src).expect("valid regex"))
}

fn tag_re() -> &'static Regex {
    static R: OnceLock<Regex> = OnceLock::new();
    re(&R, r##"<a class="tag" data-tag="([^"]*)" href="#">"##)
}

fn heading_re() -> &'static Regex {
    static R: OnceLock<Regex> = OnceLock::new();
    re(&R, r#"<h([1-6])( data-heading="([^"]*)")>"#)
}

/// A link the resolver refused: to an unpublished note or to none. It becomes
/// plain text, so the page keeps no trace of where it pointed.
fn dead_link_re() -> &'static Regex {
    static R: OnceLock<Regex> = OnceLock::new();
    re(
        &R,
        r#"(?s)<a class="internal-link unresolved"[^>]*>(.*?)</a>"#,
    )
}

fn query_re() -> &'static Regex {
    static R: OnceLock<Regex> = OnceLock::new();
    re(
        &R,
        r#"(?s)<div class="tql-block" data-lang="(\w+)"><pre class="tql-src">(.*?)</pre></div>"#,
    )
}

fn unescape(s: &str) -> String {
    s.replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&#x27;", "'")
        .replace("&nbsp;", "\u{a0}")
        .replace("&amp;", "&")
}

/// Plain text of an HTML fragment, for the search.
fn plain_text(html: &str) -> String {
    static R: OnceLock<Regex> = OnceLock::new();
    let r = re(&R, r"<[^>]*>");
    let text = unescape(&r.replace_all(html, " "));
    let mut out = String::with_capacity(text.len().min(SEARCH_TEXT_MAX));
    for w in text.split_whitespace() {
        if out.len() + w.len() + 1 > SEARCH_TEXT_MAX {
            break;
        }
        if !out.is_empty() {
            out.push(' ');
        }
        out.push_str(w);
    }
    out
}

/// Site path of a tag's page; nested tags get nested folders.
fn tag_page(folded: &str) -> String {
    let clean: Vec<String> = folded
        .trim_start_matches('#')
        .split('/')
        .filter(|s| !s.is_empty() && *s != "." && *s != "..")
        .map(str::to_string)
        .collect();
    format!("tags/{}.html", clean.join("/"))
}

fn prop_text(v: &PropValue) -> String {
    match v {
        PropValue::Null => String::new(),
        PropValue::Bool(b) => b.to_string(),
        PropValue::Number(n) => {
            if n.fract() == 0.0 && n.abs() < 1e15 {
                format!("{}", *n as i64)
            } else {
                n.to_string()
            }
        }
        PropValue::Text(t) => t.clone(),
        PropValue::List(l) => l.iter().map(prop_text).collect::<Vec<_>>().join(", "),
        PropValue::Map(m) => m
            .iter()
            .map(|(k, v)| format!("{k}: {}", prop_text(v)))
            .collect::<Vec<_>>()
            .join(", "),
    }
}

impl Site<'_> {
    fn value_html(&self, page: &str, v: &Value) -> String {
        match v {
            Value::Link { path, display } => match self.note_href(page, path, None) {
                Some(u) => format!(
                    "<a class=\"internal-link\" href=\"{}\">{}</a>",
                    escape(&u),
                    escape(display)
                ),
                None => escape(display),
            },
            Value::List(l) => l
                .iter()
                .map(|x| self.value_html(page, x))
                .collect::<Vec<_>>()
                .join(", "),
            other => escape(&other.to_text()),
        }
    }

    fn note_link(&self, page: &str, note: &str) -> String {
        match self.note_href(page, note, None) {
            Some(u) => format!(
                "<a class=\"internal-link\" href=\"{}\">{}</a>",
                escape(&u),
                escape(title_of(note))
            ),
            None => escape(title_of(note)),
        }
    }

    fn tql_html(&self, page: &str, r: &TqlResult) -> String {
        let mut out = String::from("<div class=\"tql-result\">");
        for g in &r.groups {
            let rows: Vec<_> = g
                .rows
                .iter()
                .filter(|row| self.published.contains(row.path.as_str()))
                .collect();
            if rows.is_empty() {
                continue;
            }
            if let Some(k) = &g.key {
                let _ = write!(
                    out,
                    "<h4 class=\"tql-group\">{}</h4>",
                    self.value_html(page, k)
                );
            }
            match r.kind {
                Kind::Table => {
                    out.push_str(
                        "<div class=\"table-wrap\"><table class=\"tql-table\"><thead><tr>",
                    );
                    for h in &r.headers {
                        let _ = write!(out, "<th>{}</th>", escape(h));
                    }
                    out.push_str("</tr></thead><tbody>");
                    for row in rows {
                        out.push_str("<tr>");
                        if r.id_column {
                            let _ = write!(out, "<td>{}</td>", self.note_link(page, &row.path));
                        }
                        for c in &row.cells {
                            let _ = write!(out, "<td>{}</td>", self.value_html(page, c));
                        }
                        out.push_str("</tr>");
                    }
                    out.push_str("</tbody></table></div>");
                }
                Kind::List => {
                    out.push_str("<ul class=\"tql-list\">");
                    for row in rows {
                        out.push_str("<li>");
                        let cells: Vec<String> = row
                            .cells
                            .iter()
                            .map(|c| self.value_html(page, c))
                            .filter(|s| !s.is_empty())
                            .collect();
                        if r.id_column {
                            out.push_str(&self.note_link(page, &row.path));
                            if !cells.is_empty() {
                                out.push_str(" : ");
                            }
                        }
                        out.push_str(&cells.join(", "));
                        out.push_str("</li>");
                    }
                    out.push_str("</ul>");
                }
                Kind::Task => {
                    out.push_str("<ul class=\"tql-tasks\">");
                    for row in rows {
                        let done = row.status.is_some_and(|c| c != ' ');
                        let _ = write!(
                            out,
                            "<li><input type=\"checkbox\" disabled{} aria-label=\"{}\"> {} <span class=\"tql-source\">{}</span></li>",
                            if done { " checked" } else { "" },
                            escape(row.text.as_deref().unwrap_or("")),
                            escape(row.text.as_deref().unwrap_or("")),
                            self.note_link(page, &row.path)
                        );
                    }
                    out.push_str("</ul>");
                }
            }
        }
        out.push_str("</div>");
        out
    }

    /// Runs a query block of `note` at export time; the published page shows its result.
    fn run_query(&self, page: &str, note: &str, lang: &str, src: &str) -> String {
        self.query_blocks.fetch_add(1, Ordering::Relaxed);
        let fail = |msg: String| {
            self.query_errors.fetch_add(1, Ordering::Relaxed);
            format!(
                "<div class=\"tql-error\" role=\"note\"><strong>{}</strong> {}</div>",
                self.words.query_error,
                escape(&msg)
            )
        };
        if lang == "query" {
            return match query::parse(src.trim()) {
                Ok(q) => {
                    let docs: HashSet<u32> = query::eval_ids(self.idx, &q).into_iter().collect();
                    let mut hits: Vec<&str> = self
                        .idx
                        .notes()
                        .filter(|(f, p, _)| {
                            self.published.contains(p)
                                && self.idx.doc_of(*f).is_some_and(|d| docs.contains(&d))
                        })
                        .map(|(_, p, _)| p)
                        .collect();
                    hits.sort_unstable();
                    let mut out = String::from("<div class=\"tql-result\"><ul class=\"tql-list\">");
                    for p in hits {
                        let _ = write!(out, "<li>{}</li>", self.note_link(page, p));
                    }
                    out.push_str("</ul></div>");
                    out
                }
                Err(e) => fail(e.to_string()),
            };
        }
        let text = if src.trim_start().starts_with("//") {
            let v = views::parse_view(src, "query");
            if v.query.is_empty() {
                return fail(v.warnings.join(" "));
            }
            v.query
        } else {
            src.to_string()
        };
        let env = Env {
            origin: note.to_string(),
            now_ms: self.now_ms,
            utc_offset_min: self.utc_offset_min,
            max_rows: 10_000,
        };
        match tql::execute(self.idx, &text, &env) {
            Ok(r) => self.tql_html(page, &r),
            Err(e) => fail(e.to_string()),
        }
    }

    fn render_note(&self, note: &str, page: &str) -> String {
        let text = self.idx.vault.read_text(note).unwrap_or_default();
        let res = PageResolver { site: self, page };
        let html = render::render(
            &text,
            note,
            &res,
            &RenderOptions {
                embed_depth: 3,
                line_attrs: false,
                frame_prefixes: vec!["./".into(), "../".into()],
                remote_media: true,
            },
        );
        let html = tag_re().replace_all(&html, |c: &regex::Captures| {
            let tag = unescape(&c[1]);
            format!(
                "<a class=\"tag\" data-tag=\"{}\" href=\"{}\">",
                &c[1],
                escape(&rel_url(page, &tag_page(&fold(&tag))))
            )
        });
        let html =
            dead_link_re().replace_all(&html, "<span class=\"internal-link unresolved\">$1</span>");
        let html = heading_re().replace_all(&html, |c: &regex::Captures| {
            format!("<h{} id=\"{}\"{}>", &c[1], &c[3], &c[2])
        });
        query_re()
            .replace_all(&html, |c: &regex::Captures| {
                self.run_query(page, note, &c[1], &unescape(&c[2]))
            })
            .into_owned()
    }

    fn head(&self, page: &str, title: &str, out: &mut String) {
        let root = root_of(page);
        let full = if title == self.title {
            escape(title)
        } else {
            format!("{} · {}", escape(title), escape(&self.title))
        };
        let _ = write!(
            out,
            "<!DOCTYPE html>\n<html lang=\"{lang}\">\n<head>\n<meta charset=\"utf-8\">\n\
<meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">\n\
<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self'; frame-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'\">\n\
<meta name=\"referrer\" content=\"no-referrer\">\n\
<meta name=\"generator\" content=\"Tessella\">\n\
<title>{full}</title>\n\
<link rel=\"stylesheet\" href=\"{root}{ASSET_DIR}/site.css\">\n\
<script src=\"{root}{ASSET_DIR}/site.js\" defer></script>\n\
</head>\n<body data-root=\"{root}\" data-page=\"{page_attr}\" data-graph=\"{graph}\" data-search=\"{search}\">\n\
<a class=\"skip-link\" href=\"#content\">{skip}</a>\n\
<header class=\"site-header\"><button class=\"nav-toggle\" type=\"button\" aria-controls=\"site-nav\" aria-expanded=\"false\">{menu}</button>\
<a class=\"site-title\" href=\"{root}index.html\">{site}</a>\
<span class=\"site-search\" data-label=\"{search_label}\"></span></header>\n\
<div class=\"site-body\">\n<nav class=\"site-nav\" id=\"site-nav\" aria-label=\"{nav}\"><a href=\"{root}notes.html\">{all}</a></nav>\n",
            lang = if self.opts.lang == "fr" { "fr" } else { "en" },
            graph = self.opts.graph,
            search = self.opts.search,
            skip = self.words.skip,
            search_label = self.words.search,
            page_attr = escape(page),
            menu = self.words.menu,
            site = escape(&self.title),
            nav = self.words.nav,
            all = self.words.all_notes,
        );
    }

    fn foot(&self, out: &mut String) {
        let _ = write!(
            out,
            "</div>\n<footer class=\"site-footer\">{}</footer>\n</body>\n</html>\n",
            self.words.made_with
        );
    }

    fn note_page(&self, note: &str, page: &str, body: &str) -> String {
        let idx = self.idx;
        let entry = idx.note(note);
        let mut out = String::with_capacity(body.len() + 4096);
        self.head(page, title_of(note), &mut out);
        let classes: Vec<String> = entry
            .and_then(|n| {
                idx.prop(n, "cssclasses")
                    .or_else(|| idx.prop(n, "cssclass"))
            })
            .map(|v| match v {
                PropValue::List(l) => l.iter().map(prop_text).collect::<Vec<_>>(),
                other => prop_text(other)
                    .split_whitespace()
                    .map(str::to_string)
                    .collect::<Vec<_>>(),
            })
            .unwrap_or_default()
            .into_iter()
            .filter(|c| {
                !c.is_empty()
                    && c.chars()
                        .all(|ch| ch.is_ascii_alphanumeric() || ch == '-' || ch == '_')
            })
            .collect();
        let _ = writeln!(
            out,
            "<main id=\"content\" class=\"site-main\"><article class=\"note{}{}\" data-path=\"{}\">",
            if classes.is_empty() { "" } else { " " },
            classes.join(" "),
            escape(note),
        );
        // A note that opens with its own top heading keeps it as the page's
        // title; any other gets its name as one.
        let (lead, body) = match body
            .trim_start()
            .starts_with("<h1")
            .then(|| body.find("</h1>"))
            .flatten()
        {
            Some(i) => body.split_at(i + "</h1>".len()),
            None => ("", body),
        };
        if lead.is_empty() {
            let _ = writeln!(
                out,
                "<h1 class=\"note-title\">{}</h1>",
                escape(title_of(note))
            );
        } else {
            out.push_str(lead.trim_start());
            out.push('\n');
        }
        if let Some(n) = entry {
            let tags: Vec<&str> = idx.tags_of(n).collect();
            if !tags.is_empty() {
                out.push_str("<p class=\"note-tags\">");
                for t in tags {
                    let name = t.trim_start_matches('#');
                    let _ = write!(
                        out,
                        "<a class=\"tag\" href=\"{}\">#{}</a> ",
                        escape(&rel_url(page, &tag_page(&fold(name)))),
                        escape(name)
                    );
                }
                out.push_str("</p>\n");
            }
            if self.opts.properties {
                let props: Vec<(&str, String)> = n
                    .props
                    .iter()
                    .map(|(k, lk, v)| (idx.str(*k), idx.str(*lk), v))
                    .filter(|(_, lk, _)| {
                        !matches!(
                            *lk,
                            "publish"
                                | "tags"
                                | "tag"
                                | "aliases"
                                | "alias"
                                | "cssclasses"
                                | "cssclass"
                        )
                    })
                    .map(|(k, _, v)| (k, prop_text(v)))
                    .filter(|(_, v)| !v.is_empty())
                    .collect();
                if !props.is_empty() {
                    let _ = write!(
                        out,
                        "<dl class=\"note-properties\" aria-label=\"{}\">",
                        self.words.properties
                    );
                    for (k, v) in props {
                        let _ = write!(out, "<dt>{}</dt><dd>{}</dd>", escape(k), escape(&v));
                    }
                    out.push_str("</dl>\n");
                }
            }
        }
        out.push_str(body);
        out.push_str("\n</article></main>\n<aside class=\"site-aside\">\n");
        if let Some(n) = entry {
            let heads: Vec<_> = n.headings.iter().filter(|h| h.level <= 4).collect();
            if heads.len() > 1 {
                let _ = write!(
                    out,
                    "<section class=\"aside-toc\"><h2>{}</h2><ul>",
                    self.words.on_this_page
                );
                for h in heads {
                    let _ = write!(
                        out,
                        "<li class=\"toc-{}\"><a href=\"#{}\">{}</a></li>",
                        h.level,
                        escape(&encode_segment(&h.text)),
                        escape(&h.text)
                    );
                }
                out.push_str("</ul></section>\n");
            }
        }
        if self.opts.backlinks {
            let mut sources: Vec<String> = idx
                .backlinks(note)
                .into_iter()
                .map(|b| b.source)
                .filter(|s| s != note && self.published.contains(s.as_str()))
                .collect();
            sources.sort_unstable();
            sources.dedup();
            let _ = write!(
                out,
                "<section class=\"aside-backlinks\"><h2>{}</h2>",
                self.words.backlinks
            );
            if sources.is_empty() {
                let _ = write!(out, "<p class=\"muted\">{}</p>", self.words.no_backlinks);
            } else {
                out.push_str("<ul>");
                for s in &sources {
                    let _ = write!(out, "<li>{}</li>", self.note_link(page, s));
                }
                out.push_str("</ul>");
            }
            out.push_str("</section>\n");
        }
        if self.opts.graph {
            let _ = writeln!(
                out,
                "<section class=\"aside-graph\" data-page=\"{}\"><h2>{}</h2><p><a href=\"{}graph.html\">{}</a></p></section>",
                escape(page),
                self.words.graph,
                root_of(page),
                self.words.graph
            );
        }
        out.push_str("</aside>\n");
        self.foot(&mut out);
        out
    }

    fn list_page(&self, page: &str, heading: &str, notes: &[&str], intro: &str) -> String {
        let mut out = String::new();
        self.head(page, heading, &mut out);
        let _ = write!(
            out,
            "<main id=\"content\" class=\"site-main\"><article class=\"note note-list\">\n<h1 class=\"note-title\">{}</h1>\n{intro}",
            escape(heading)
        );
        // Grouped by folder, in path order.
        let mut by_folder: BTreeMap<&str, Vec<&str>> = BTreeMap::new();
        for n in notes {
            by_folder.entry(vault::parent(n)).or_default().push(n);
        }
        for (folder, items) in by_folder {
            if !folder.is_empty() {
                let _ = write!(out, "<h2 class=\"folder\">{}</h2>", escape(folder));
            }
            out.push_str("<ul class=\"note-index\">");
            for n in items {
                let _ = write!(out, "<li>{}</li>", self.note_link(page, n));
            }
            out.push_str("</ul>\n");
        }
        out.push_str("</article></main>\n");
        self.foot(&mut out);
        out
    }
}

/// Longest word kept in the word index, in bytes.
const WORD_MAX: usize = 48;

/// Word index of a large site: for every word of two characters or more (as
/// folded by the search) the notes that hold it, split into one file per
/// first two characters so the browser loads only what a query needs.
/// Note numbers are positions in the search data, written as base-36
/// differences from the previous one.
fn word_shards(texts: &[&str]) -> Vec<(String, Vec<u8>)> {
    // The distinct words of each note are found in parallel, a few thousand
    // notes at a time so that only the index itself stays in memory. Notes
    // are merged in order, so each list of notes comes out sorted.
    let mut postings: HashMap<String, Vec<u32>> = HashMap::new();
    for (c, chunk) in texts.chunks(4096).enumerate() {
        let per_note: Vec<Vec<String>> = chunk
            .par_iter()
            .map(|text| {
                let folded = fold(text);
                let mut seen: HashSet<&str> = HashSet::new();
                fold_words(&folded)
                    .filter(|w| w.len() <= WORD_MAX && w.chars().nth(1).is_some() && seen.insert(w))
                    .map(str::to_string)
                    .collect()
            })
            .collect();
        for (i, words) in per_note.into_iter().enumerate() {
            let id = (c * 4096 + i) as u32;
            for w in words {
                match postings.get_mut(w.as_str()) {
                    Some(v) => v.push(id),
                    None => {
                        postings.insert(w, vec![id]);
                    }
                }
            }
        }
    }
    let mut words: Vec<(String, Vec<u32>)> = postings.into_iter().collect();
    words.sort_unstable_by(|a, b| a.0.cmp(&b.0));
    // (first two characters, [(word, notes)])
    type Shard = (String, Vec<(String, Vec<u32>)>);
    let mut shards: Vec<Shard> = Vec::new();
    for (w, ids) in words {
        let end = w
            .char_indices()
            .nth(1)
            .map(|(j, c)| j + c.len_utf8())
            .unwrap_or(w.len());
        let key = &w[..end];
        match shards.last_mut() {
            Some((k, list)) if k == key => list.push((w, ids)),
            _ => shards.push((key.to_string(), vec![(w, ids)])),
        }
    }
    shards
        .into_par_iter()
        .map(|(key, words)| {
            let enc: BTreeMap<String, String> = words
                .into_iter()
                .map(|(w, ids)| {
                    let mut out = String::new();
                    let mut prev = 0;
                    for id in ids {
                        if !out.is_empty() {
                            out.push(',');
                        }
                        out.push_str(&base36(id - prev));
                        prev = id;
                    }
                    (w, out)
                })
                .collect();
            let mut data =
                b"window.TESSELLA_WORDS=window.TESSELLA_WORDS||{};window.TESSELLA_WORDS[".to_vec();
            serde_json::to_writer(&mut data, &key).expect("serializable");
            data.extend_from_slice(b"]=");
            serde_json::to_writer(&mut data, &enc).expect("serializable");
            data.extend_from_slice(b";\n");
            (format!("{ASSET_DIR}/words/{}.js", hex(&key)), data)
        })
        .collect()
}

fn base36(mut n: u32) -> String {
    let mut d = Vec::new();
    loop {
        d.push(b"0123456789abcdefghijklmnopqrstuvwxyz"[(n % 36) as usize]);
        n /= 36;
        if n == 0 {
            break;
        }
    }
    d.reverse();
    String::from_utf8(d).expect("ascii")
}

fn hex(s: &str) -> String {
    s.bytes().map(|b| format!("{b:02x}")).collect()
}

fn js_data(var: &str, value: &impl Serialize) -> Vec<u8> {
    let mut out = format!("window.{var}=").into_bytes();
    serde_json::to_writer(&mut out, value).expect("serializable");
    out.extend_from_slice(b";\n");
    out
}

/// Checks where the site may be written: never inside the vault, never
/// around it, and only over a folder that is empty or an earlier site.
fn check_out_dir(vault_root: &Path, out: &Path) -> Result<PathBuf, Error> {
    let abs = if out.is_absolute() {
        out.to_path_buf()
    } else {
        std::env::current_dir()?.join(out)
    };
    let parent = abs
        .parent()
        .ok_or_else(|| Error::Other("the site needs a folder of its own".into()))?;
    let parent = parent.canonicalize().map_err(|_| {
        Error::Other(format!(
            "the folder {} does not exist",
            parent.to_string_lossy()
        ))
    })?;
    let name = abs
        .file_name()
        .ok_or_else(|| Error::Other("the site needs a folder of its own".into()))?;
    let target = parent.join(name);
    let root = vault_root.canonicalize()?;
    if target.starts_with(&root) {
        return Err(Error::Other(
            "the site cannot be written inside the vault".into(),
        ));
    }
    if root.starts_with(&target) {
        return Err(Error::Other(
            "the site cannot be written around the vault".into(),
        ));
    }
    if target.exists() {
        if !target.is_dir() {
            return Err(Error::Other(format!(
                "{} is a file, not a folder",
                target.to_string_lossy()
            )));
        }
        let empty = fs::read_dir(&target)?.next().is_none();
        if !empty && !target.join(MARKER).is_file() {
            return Err(Error::Other(format!(
                "{} is not empty and was not made by Tessella; choose an empty folder",
                target.to_string_lossy()
            )));
        }
    }
    Ok(target)
}

/// Builds the site described by `opts` into `out`. The folder is replaced
/// in one step at the end, so a failed export leaves the previous site intact.
pub fn export(
    idx: &Index,
    opts: &PublishOptions,
    assets: &[Asset],
    out: &Path,
    now_ms: i64,
    utc_offset_min: i32,
) -> Result<Report, Error> {
    export_with(
        idx,
        opts,
        assets,
        out,
        now_ms,
        utc_offset_min,
        SEARCH_BUDGET,
    )
}

/// [`export`] with the search text budget given, so tests can reach the
/// word index of large sites with a small vault.
fn export_with(
    idx: &Index,
    opts: &PublishOptions,
    assets: &[Asset],
    out: &Path,
    now_ms: i64,
    utc_offset_min: i32,
    search_budget: usize,
) -> Result<Report, Error> {
    let target = check_out_dir(idx.vault.root(), out)?;
    let plan = plan(idx, opts)?;
    let title = if opts.title.trim().is_empty() {
        idx.vault
            .root()
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
            .unwrap_or_else(|| "Notes".into())
    } else {
        opts.title.trim().to_string()
    };
    let words: &'static Words = if opts.lang == "fr" { &FR } else { &EN };

    // Places for every file, in path order, notes first so they win clashes.
    let mut all: Vec<(String, bool)> = Vec::new();
    for p in &plan.notes {
        all.push((p.clone(), true));
    }
    for f in idx.files() {
        if !matches!(f.kind, FileKind::Note | FileKind::Canvas | FileKind::Base) {
            all.push((f.path.clone(), false));
        }
    }
    let place = allocate(&all);
    let site = Site {
        idx,
        opts,
        words,
        title,
        published: plan.notes.iter().map(String::as_str).collect(),
        place,
        used: Mutex::new(BTreeSet::new()),
        query_blocks: AtomicUsize::new(0),
        query_errors: AtomicUsize::new(0),
        now_ms,
        utc_offset_min,
    };

    // The site is written beside the target, then swapped in.
    let parent = target.parent().expect("checked").to_path_buf();
    let name = target
        .file_name()
        .expect("checked")
        .to_string_lossy()
        .to_string();
    let pid = std::process::id();
    let tmp = parent.join(format!(".{name}.tessella-new-{pid}"));
    let old = parent.join(format!(".{name}.tessella-old-{pid}"));
    if tmp.exists() {
        fs::remove_dir_all(&tmp)?;
    }
    fs::create_dir_all(&tmp)?;

    // Pages, rendered in parallel and written at once, so a large site is
    // never held in memory; the list is sorted, so the order of work does
    // not matter.
    struct Page {
        note: String,
        out: String,
        len: u64,
        text: String,
    }
    let rendered: Result<Vec<Page>, Error> = plan
        .notes
        .par_iter()
        .map(|note| {
            let out = site.place[note].clone();
            let body = site.render_note(note, &out);
            let text = plain_text(&body);
            let html = site.note_page(note, &out, &body);
            let to = tmp.join(&out);
            if let Some(d) = to.parent() {
                fs::create_dir_all(d)?;
            }
            fs::write(&to, &html)?;
            Ok(Page {
                note: note.clone(),
                out,
                len: html.len() as u64,
                text,
            })
        })
        .collect();
    let mut pages = match rendered {
        Ok(p) => p,
        Err(e) => {
            let _ = fs::remove_dir_all(&tmp);
            return Err(e);
        }
    };
    pages.sort_unstable_by(|a, b| a.note.cmp(&b.note));

    let mut files: Vec<(String, Vec<u8>)> = Vec::new();
    let notes_sorted: Vec<&str> = plan.notes.iter().map(String::as_str).collect();
    let count = |n: usize| format!("<p class=\"muted\">{n} {}</p>\n", words.notes_count);

    // Home page: the chosen note, or the list of notes.
    let home = Some(opts.home.trim())
        .filter(|h| !h.is_empty())
        .map(|h| {
            if h.ends_with(".md") {
                h.to_string()
            } else {
                format!("{h}.md")
            }
        })
        .filter(|h| site.published.contains(h.as_str()));
    let index_html = match &home {
        Some(h) => {
            let body = site.render_note(h, "index.html");
            site.note_page(h, "index.html", &body)
        }
        None => site.list_page(
            "index.html",
            &site.title,
            &notes_sorted,
            &count(notes_sorted.len()),
        ),
    };
    files.push(("index.html".into(), index_html.into_bytes()));
    files.push((
        "notes.html".into(),
        site.list_page(
            "notes.html",
            words.all_notes,
            &notes_sorted,
            &count(notes_sorted.len()),
        )
        .into_bytes(),
    ));

    // Tag pages: a tag lists its notes and those of its nested tags.
    let mut by_tag: BTreeMap<String, (String, BTreeSet<&str>)> = BTreeMap::new();
    for p in &notes_sorted {
        if let Some(n) = idx.note(p) {
            for t in idx.tags_of(n) {
                let name = t.trim_start_matches('#');
                let parts: Vec<&str> = name.split('/').collect();
                for i in 1..=parts.len() {
                    let sub = parts[..i].join("/");
                    by_tag
                        .entry(fold(&sub))
                        .or_insert_with(|| (sub.clone(), BTreeSet::new()))
                        .1
                        .insert(p);
                }
            }
        }
    }
    for (folded, (name, notes)) in &by_tag {
        let page = tag_page(folded);
        let list: Vec<&str> = notes.iter().copied().collect();
        files.push((
            page.clone(),
            site.list_page(
                &page,
                &format!("#{name}"),
                &list,
                &format!(
                    "<p class=\"muted\">{} · {} {}</p>\n",
                    words.tag,
                    list.len(),
                    words.notes_count
                ),
            )
            .into_bytes(),
        ));
    }
    if !by_tag.is_empty() {
        let mut intro = String::from("<ul class=\"tag-index\">");
        for (folded, (name, notes)) in &by_tag {
            let _ = write!(
                intro,
                "<li><a class=\"tag\" href=\"{}\">#{}</a> <span class=\"muted\">{}</span></li>",
                escape(&rel_url("tags/index.html", &tag_page(folded))),
                escape(name),
                notes.len()
            );
        }
        intro.push_str("</ul>");
        files.push((
            "tags/index.html".into(),
            site.list_page("tags/index.html", words.tags, &[], &intro)
                .into_bytes(),
        ));
    }

    // Graph page and data.
    if opts.graph {
        let mut g = String::new();
        site.head("graph.html", words.graph, &mut g);
        let _ = writeln!(
            g,
            "<main id=\"content\" class=\"site-main site-graph\"><h1 class=\"note-title\">{}</h1><div class=\"graph-host\" data-global=\"true\"></div>\
<p><a href=\"notes.html\">{}</a></p></main>",
            words.graph, words.all_notes
        );
        site.foot(&mut g);
        files.push(("graph.html".into(), g.into_bytes()));
        let index_of: HashMap<&str, usize> = pages
            .iter()
            .enumerate()
            .map(|(i, p)| (p.note.as_str(), i))
            .collect();
        let mut edges: Vec<u32> = Vec::new();
        let mut seen: HashSet<(usize, usize)> = HashSet::new();
        for (i, p) in pages.iter().enumerate() {
            let Some(n) = idx.note(&p.note) else { continue };
            for &f in n.resolved.iter() {
                if f == NO_FILE {
                    continue;
                }
                let Some(tp) = idx.path_of(f as FileId) else {
                    continue;
                };
                if let Some(&j) = index_of.get(tp) {
                    let key = (i.min(j), i.max(j));
                    if i != j && seen.insert(key) {
                        edges.push(i as u32);
                        edges.push(j as u32);
                    }
                }
            }
        }
        #[derive(Serialize)]
        struct GraphJs<'a> {
            n: Vec<(&'a str, &'a str)>,
            e: Vec<u32>,
        }
        let data = GraphJs {
            n: pages
                .iter()
                .map(|p| (p.out.as_str(), title_of(&p.note)))
                .collect(),
            e: edges,
        };
        files.push((
            format!("{ASSET_DIR}/graph-data.js"),
            js_data("TESSELLA_GRAPH", &data),
        ));
    }
    let total_text: usize = pages.iter().map(|p| p.text.len()).sum();
    let per_note = if total_text > search_budget {
        (search_budget / pages.len().max(1)).max(SEARCH_TEXT_MIN)
    } else {
        SEARCH_TEXT_MAX
    };
    let mut search_cut = 0;
    if opts.search {
        search_cut = pages.iter().filter(|p| p.text.len() > per_note).count();
        let data: Vec<(&str, &str, String, &str)> = pages
            .iter()
            .map(|p| {
                let heads = idx
                    .note(&p.note)
                    .map(|n| {
                        n.headings
                            .iter()
                            .map(|h| h.text.as_ref())
                            .collect::<Vec<_>>()
                            .join(" · ")
                    })
                    .unwrap_or_default();
                (
                    p.out.as_str(),
                    title_of(&p.note),
                    heads,
                    cut_words(&p.text, per_note),
                )
            })
            .collect();
        let mut js = js_data("TESSELLA_SEARCH", &data);
        if search_cut > 0 {
            // The text past each note's start is found through the word index.
            js.extend_from_slice(b"window.TESSELLA_SEARCH_WORDS=true;\n");
            let texts: Vec<&str> = pages.iter().map(|p| p.text.as_str()).collect();
            files.extend(word_shards(&texts));
        }
        files.push((format!("{ASSET_DIR}/search-data.js"), js));
    }
    let nav: Vec<(&str, &str)> = pages
        .iter()
        .map(|p| {
            (
                p.note.strip_suffix(".md").unwrap_or(&p.note),
                p.out.as_str(),
            )
        })
        .collect();
    files.push((
        format!("{ASSET_DIR}/nav-data.js"),
        js_data("TESSELLA_NAV", &nav),
    ));

    let mut nf = String::new();
    site.head("404.html", words.not_found, &mut nf);
    let _ = writeln!(
        nf,
        "<main id=\"content\" class=\"site-main\"><h1 class=\"note-title\">{}</h1><p>{}</p><p><a href=\"index.html\">{}</a></p></main>",
        words.not_found, words.not_found_text, words.home
    );
    site.foot(&mut nf);
    files.push(("404.html".into(), nf.into_bytes()));

    if !opts.base_url.trim().is_empty() {
        let base = opts.base_url.trim().trim_end_matches('/');
        let mut sm = String::from(
            "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<urlset xmlns=\"http://www.sitemaps.org/schemas/sitemap/0.9\">\n",
        );
        let _ = writeln!(sm, "<url><loc>{}/</loc></url>", escape(base));
        for p in &pages {
            let _ = writeln!(
                sm,
                "<url><loc>{}/{}</loc></url>",
                escape(base),
                escape(&encode_path(&p.out))
            );
        }
        sm.push_str("</urlset>\n");
        files.push(("sitemap.xml".into(), sm.into_bytes()));
    }
    files.push((".nojekyll".into(), Vec::new()));
    files.push((
        MARKER.into(),
        b"Static site made by Tessella. A new export replaces this folder.\n".to_vec(),
    ));
    for a in assets {
        let p = a.path.trim_start_matches('/');
        if p.split('/').any(|s| s == ".." || s.is_empty()) {
            let _ = fs::remove_dir_all(&tmp);
            return Err(Error::Other(format!("bad asset path {}", a.path)));
        }
        files.push((format!("{ASSET_DIR}/{p}"), a.data.clone()));
    }

    let report_notes = pages.len();
    let page_bytes: u64 = pages.iter().map(|p| p.len).sum();
    drop(pages);

    let result = (|| -> Result<(usize, u64, usize), Error> {
        let mut bytes = page_bytes;
        let used: Vec<String> = site
            .used
            .lock()
            .expect("attachment list")
            .iter()
            .cloned()
            .collect();
        let mut attachments = 0;
        for f in &used {
            let Some(dest) = site.place.get(f) else {
                continue;
            };
            let to = tmp.join(dest);
            if let Some(d) = to.parent() {
                fs::create_dir_all(d)?;
            }
            let from = idx.vault.abs(f)?;
            bytes += fs::copy(&from, &to)?;
            attachments += 1;
        }
        let mut dirs: BTreeSet<PathBuf> = BTreeSet::new();
        for (p, _) in &files {
            if let Some(d) = tmp.join(p).parent() {
                dirs.insert(d.to_path_buf());
            }
        }
        for d in &dirs {
            fs::create_dir_all(d)?;
        }
        files
            .par_iter()
            .try_for_each(|(p, data)| fs::write(tmp.join(p), data))?;
        bytes += files.iter().map(|(_, d)| d.len() as u64).sum::<u64>();
        Ok((attachments, bytes, files.len() + attachments + report_notes))
    })();
    let (attachments, bytes, file_count) = match result {
        Ok(v) => v,
        Err(e) => {
            let _ = fs::remove_dir_all(&tmp);
            return Err(e);
        }
    };
    if target.exists() {
        fs::rename(&target, &old)?;
        if let Err(e) = fs::rename(&tmp, &target) {
            let _ = fs::rename(&old, &target);
            let _ = fs::remove_dir_all(&tmp);
            return Err(e.into());
        }
        fs::remove_dir_all(&old)?;
    } else {
        fs::rename(&tmp, &target)?;
    }

    // Counted from the index, once per link written in a published note
    // (rendering may resolve a link more than once).
    let (mut unresolved_links, mut private_links) = (0, 0);
    for n in plan.notes.iter().filter_map(|p| idx.note(p)) {
        for &f in n.resolved.iter() {
            if f == NO_FILE {
                unresolved_links += 1;
            } else if let Some(p) = idx.path_of(f) {
                if FileKind::from_path(p) == FileKind::Note && !site.published.contains(p) {
                    private_links += 1;
                }
            }
        }
    }
    Ok(Report {
        notes: report_notes,
        search_cut,
        attachments,
        files: file_count,
        bytes,
        private_links,
        unresolved_links,
        query_blocks: site.query_blocks.load(Ordering::Relaxed),
        query_errors: site.query_errors.load(Ordering::Relaxed),
        out_dir: target.to_string_lossy().to_string(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::vault::Vault;

    fn vault(files: &[(&str, &str)]) -> (tempfile::TempDir, Index) {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("vault");
        fs::create_dir_all(&root).unwrap();
        for (p, body) in files {
            let f = root.join(p);
            fs::create_dir_all(f.parent().unwrap()).unwrap();
            fs::write(f, body).unwrap();
        }
        let idx = Index::build(Vault::open(&root).unwrap()).unwrap();
        (dir, idx)
    }

    fn read(dir: &Path, p: &str) -> String {
        fs::read_to_string(dir.join(p)).unwrap()
    }

    fn sample() -> (tempfile::TempDir, Index) {
        vault(&[
            (
                "Home.md",
                "---\npublish: true\nauthor: Ada\ncssclasses: [wide, \"bad class\"]\n---\n# Welcome\nSee [[Guide#Install]], [[Secret]], [[Missing]] and ![[pic.png]].\n#topic/sub\n\n```tql\nLIST FROM #topic\n```\n",
            ),
            (
                "docs/Guide.md",
                "---\npublish: yes\ntags: [topic]\n---\n# Intro\ntext\n## Install\nsteps ^step\n\n![[Secret]]\n![[Home#Welcome]]\n[pdf](files/doc.pdf)",
            ),
            ("Secret.md", "---\npublish: false\n---\nmy password is hunter2\n"),
            ("Draft.md", "no flag here [[Home]]"),
            ("pic.png", "PNG"),
            ("unused.png", "PNG2"),
            ("files/doc.pdf", "%PDF"),
            ("index.md", "---\npublish: true\n---\nnamed like the home page"),
        ])
    }

    fn assets() -> Vec<Asset> {
        vec![
            Asset {
                path: "site.css".into(),
                data: b"body{}".to_vec(),
            },
            Asset {
                path: "site.js".into(),
                data: b"//js".to_vec(),
            },
        ]
    }

    #[test]
    fn plan_respects_flags_and_filter() {
        let (_d, idx) = sample();
        let p = plan(&idx, &PublishOptions::default()).unwrap();
        assert_eq!(p.notes, ["Home.md", "docs/Guide.md", "index.md"]);
        assert_eq!(p.left_out, 2);
        let all = PublishOptions {
            selection: Selection::All,
            ..Default::default()
        };
        assert_eq!(
            plan(&idx, &all).unwrap().notes,
            ["Draft.md", "Home.md", "docs/Guide.md", "index.md"]
        );
        let filtered = PublishOptions {
            selection: Selection::All,
            filter: "path:docs".into(),
            ..Default::default()
        };
        assert_eq!(plan(&idx, &filtered).unwrap().notes, ["docs/Guide.md"]);
        let bad = PublishOptions {
            filter: "(".into(),
            ..Default::default()
        };
        assert!(plan(&idx, &bad).is_err());
    }

    #[test]
    fn urls_and_places() {
        assert_eq!(rel_url("a/b/c.html", "a/d.html"), "../d.html");
        assert_eq!(rel_url("x.html", "a b/é.png"), "./a%20b/%C3%A9.png");
        assert_eq!(rel_url("a/x.html", "a/y.html"), "./y.html");
        assert_eq!(root_of("a/b/c.html"), "../../");
        assert_eq!(root_of("c.html"), "./");
        let places = allocate(&[
            ("index.md".into(), true),
            ("Note.md".into(), true),
            ("note.md".into(), true),
            ("tags/x.md".into(), true),
            ("Note.html".into(), false),
            ("README".into(), false),
        ]);
        assert_eq!(places["index.md"], "index-2.html");
        assert_eq!(places["Note.md"], "Note.html");
        assert_eq!(places["note.md"], "note-2.html");
        assert_eq!(places["tags/x.md"], "tags-2/x.html");
        assert_eq!(places["Note.html"], "Note-3.html");
        assert_eq!(places["README"], "README");
        assert_eq!(tag_page("#a/../b"), "tags/a/b.html");
        assert_eq!(plain_text("<p>a &amp; <b>b</b></p>\n<p>c</p>"), "a & b c");
        assert_eq!(cut_words("un deux trois", 9), "un deux");
        assert_eq!(cut_words("été", 4), "ét");
        assert_eq!(cut_words("été", 1), "");
        assert_eq!(cut_words("court", 50), "court");
    }

    #[test]
    fn export_writes_a_private_and_linked_site() {
        let (d, idx) = sample();
        let out = d.path().join("site");
        let opts = PublishOptions {
            lang: "fr".into(),
            base_url: "https://ex.org/notes/".into(),
            ..Default::default()
        };
        let r = export(&idx, &opts, &assets(), &out, 0, 0).unwrap();
        assert_eq!(r.notes, 3);
        assert_eq!(r.attachments, 2, "pic.png and doc.pdf, not unused.png");
        assert!(
            r.private_links == 2,
            "Secret link and embed: {r:?} {}",
            read(&out, "docs/Guide.html")
        );
        assert_eq!(
            r.query_blocks, 2,
            "the block also runs where Home#Welcome is embedded"
        );
        assert_eq!(r.query_errors, 0);
        assert!(out.join("pic.png").exists());
        assert!(out.join("files/doc.pdf").exists());
        assert!(!out.join("unused.png").exists());
        assert!(!out.join("Secret.html").exists());
        assert!(!out.join("Draft.html").exists());
        assert!(out.join(MARKER).exists());
        assert_eq!(read(&out, "_site/site.css"), "body{}");
        // Nothing of the private note anywhere.
        for e in walkdir::WalkDir::new(&out) {
            let e = e.unwrap();
            if e.file_type().is_file() {
                let s = String::from_utf8_lossy(&fs::read(e.path()).unwrap()).to_string();
                assert!(!s.contains("hunter2"), "{}", e.path().display());
            }
        }
        let home = read(&out, "Home.html");
        assert!(home.contains("<html lang=\"fr\">"));
        assert!(
            home.contains("href=\"./docs/Guide.html#Install\""),
            "{home}"
        );
        assert!(home.contains("<span class=\"internal-link unresolved\">"));
        assert!(!home.contains("data-href=\"Secret"), "{home}");
        assert!(
            !home.contains("note-title"),
            "the note's own heading is the title"
        );
        assert!(home.find("<h1 id=\"Welcome\"").unwrap() < home.find("note-properties").unwrap());
        assert!(home.contains("src=\"./pic.png\""));
        assert!(home.contains("<h1 id=\"Welcome\" data-heading=\"Welcome\">"));
        assert!(home.contains("href=\"./tags/topic/sub.html\""));
        assert!(home.contains("class=\"note wide\""), "bad class dropped");
        assert!(home.contains("<dt>author</dt><dd>Ada</dd>"));
        assert!(!home.contains("<dt>publish</dt>"));
        // The query ran at export time and only lists published notes.
        assert!(home.contains("class=\"tql-list\""));
        assert!(home.contains("href=\"./docs/Guide.html\">Guide</a>"));
        assert!(home.contains("Content-Security-Policy"));
        assert!(home.contains("Liée depuis"));
        let guide = read(&out, "docs/Guide.html");
        assert!(guide.contains("../_site/site.js"));
        assert!(guide.contains("href=\"../Home.html#Welcome\""));
        assert!(guide.contains("embed missing"), "private embed: {guide}");
        assert!(guide.contains("href=\"../files/doc.pdf\""));
        assert!(guide.contains("id=\"^step\""));
        // Backlinks list only published sources (Draft links Home but is not published).
        let back = home.split("aside-backlinks").nth(1).unwrap();
        assert!(back.contains("Guide") && !back.contains("Draft"), "{back}");
        // index.md does not take the home page's place.
        assert!(out.join("index-2.html").exists());
        assert!(read(&out, "index.html").contains("Toutes les notes"));
        assert!(read(&out, "tags/topic.html").contains("Guide"));
        assert!(
            read(&out, "tags/topic.html").contains("Home"),
            "nested tag counts for its parent"
        );
        assert!(read(&out, "tags/index.html").contains("#topic/sub"));
        let sm = read(&out, "sitemap.xml");
        assert!(sm.contains("<loc>https://ex.org/notes/docs/Guide.html</loc>"));
        let search = read(&out, "_site/search-data.js");
        assert!(search.starts_with("window.TESSELLA_SEARCH=[["));
        assert!(search.contains("Install"));
        let graph = read(&out, "_site/graph-data.js");
        assert!(graph.contains("\"e\":[0,1]"), "{graph}");
        assert!(read(&out, "_site/nav-data.js").contains("docs/Guide"));
    }

    #[test]
    fn large_sites_search_the_rest_of_each_note_through_a_word_index() {
        let filler = "lorem ipsum ".repeat(60);
        let (d, idx) = vault(&[
            (
                "A.md",
                &format!("---\npublish: true\n---\n# A\n{filler} Éléphant final"),
            ),
            (
                "B.md",
                &format!("---\npublish: true\n---\n{filler} elephants z 日本語"),
            ),
            ("C.md", "---\npublish: true\n---\nshort"),
        ]);
        let out = d.path().join("site");
        let opts = PublishOptions {
            selection: Selection::All,
            ..Default::default()
        };
        let r = export_with(&idx, &opts, &assets(), &out, 0, 0, 100).unwrap();
        assert_eq!(r.search_cut, 2, "A and B are longer than their share");
        let search = read(&out, "_site/search-data.js");
        assert!(search.contains("window.TESSELLA_SEARCH_WORDS=true;"));
        assert!(!search.contains("final"), "past the start of A");
        // "el" holds both spellings; A is note 0 and B note 1 (sorted by path).
        let el = read(&out, &format!("_site/words/{}.js", hex("el")));
        assert!(
            el.starts_with(
                "window.TESSELLA_WORDS=window.TESSELLA_WORDS||{};window.TESSELLA_WORDS[\"el\"]="
            ),
            "{el}"
        );
        assert!(el.contains("\"elephant\":\"0\""), "{el}");
        assert!(el.contains("\"elephants\":\"1\""), "{el}");
        let lo = read(&out, &format!("_site/words/{}.js", hex("lo")));
        assert!(lo.contains("\"lorem\":\"0,1\""), "{lo}");
        assert!(out.join(format!("_site/words/{}.js", hex("日本"))).exists());
        assert!(
            !out.join(format!("_site/words/{}.js", hex("z"))).exists(),
            "one-letter words are left out"
        );
        // A site under the budget has no word index.
        let r = export_with(&idx, &opts, &assets(), &out, 0, 0, 1_000_000).unwrap();
        assert_eq!(r.search_cut, 0);
        assert!(!out.join("_site/words").exists());
        assert_eq!(base36(0), "0");
        assert_eq!(base36(36 * 36 + 35), "10z");
    }

    #[test]
    fn export_is_deterministic_and_replaces_only_its_own_folder() {
        let (d, idx) = sample();
        let out = d.path().join("site");
        let opts = PublishOptions {
            home: "Home".into(),
            ..Default::default()
        };
        export(&idx, &opts, &assets(), &out, 0, 0).unwrap();
        let snap = |p: &Path| -> BTreeMap<String, Vec<u8>> {
            walkdir::WalkDir::new(p)
                .into_iter()
                .filter_map(Result::ok)
                .filter(|e| e.file_type().is_file())
                .map(|e| {
                    (
                        e.path()
                            .strip_prefix(p)
                            .unwrap()
                            .to_string_lossy()
                            .to_string(),
                        fs::read(e.path()).unwrap(),
                    )
                })
                .collect()
        };
        let first = snap(&out);
        assert!(String::from_utf8_lossy(&first["index.html"]).contains("Welcome"));
        fs::write(out.join("stale.html"), "old").unwrap();
        export(&idx, &opts, &assets(), &out, 0, 0).unwrap();
        assert_eq!(snap(&out), first, "same bytes, stale file gone");
        // No leftovers beside the site.
        let names: Vec<String> = fs::read_dir(d.path())
            .unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().to_string())
            .collect();
        assert_eq!(names.len(), 2, "{names:?}");

        let foreign = d.path().join("mine");
        fs::create_dir_all(&foreign).unwrap();
        fs::write(foreign.join("keep.txt"), "x").unwrap();
        let e = export(&idx, &opts, &assets(), &foreign, 0, 0).unwrap_err();
        assert!(e.to_string().contains("not empty"));
        assert!(foreign.join("keep.txt").exists());
        let inside = idx.vault.root().join("site");
        assert!(export(&idx, &opts, &assets(), &inside, 0, 0)
            .unwrap_err()
            .to_string()
            .contains("inside the vault"));
        assert!(export(&idx, &opts, &assets(), d.path(), 0, 0)
            .unwrap_err()
            .to_string()
            .contains("around the vault"));
        assert!(export(&idx, &opts, &assets(), &d.path().join("no/such/site"), 0, 0).is_err());
        let file = d.path().join("file");
        fs::write(&file, "x").unwrap();
        assert!(export(&idx, &opts, &assets(), &file, 0, 0).is_err());
        let bad = vec![Asset {
            path: "../x".into(),
            data: vec![],
        }];
        assert!(export(&idx, &opts, &bad, &d.path().join("s2"), 0, 0).is_err());
        assert!(!d.path().join("s2").exists());
    }

    #[test]
    fn queries_tables_tasks_and_errors() {
        let (d, idx) = vault(&[
            (
                "Q.md",
                "---\npublish: true\n---\n```tql\nTABLE status FROM \"\" SORT file.name\n```\n```tql\nTASK\n```\n```query\ntag:#x\n```\n```tql\nNOT A QUERY (\n```\n",
            ),
            ("A.md", "---\npublish: true\nstatus: \"[[B]]\"\n---\n- [ ] do it #x\n- [x] done"),
            ("B.md", "---\nstatus: hidden\n---\n#x secret"),
        ]);
        let out = d.path().join("site");
        let r = export(&idx, &PublishOptions::default(), &[], &out, 0, 0).unwrap();
        assert_eq!(r.query_blocks, 4);
        assert_eq!(r.query_errors, 1);
        let q = read(&out, "Q.html");
        assert!(q.contains("class=\"tql-table\""), "{q}");
        assert!(q.contains("<td><a class=\"internal-link\" href=\"./A.html\">A</a></td>"));
        assert!(!q.contains("hidden"), "unpublished row left out");
        assert!(q.contains("class=\"tql-tasks\""));
        assert!(q.contains("<input type=\"checkbox\" disabled checked"));
        assert!(q.contains("class=\"tql-error\""));
        assert!(!q.contains("./B.html"), "link to an unpublished note");
        assert_eq!(r.unresolved_links, 0);
    }
}
