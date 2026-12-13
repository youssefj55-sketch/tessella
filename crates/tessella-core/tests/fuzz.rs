//! Property-based fuzzing of the Markdown analysis, the search query parser,
//! property edits and rename planning. Runs in normal `cargo test`; set
//! PROPTEST_CASES to run longer (CI nightly uses 20000).

use std::fs;
use std::ops::Range;

use proptest::prelude::*;
use tessella_core::index::Index;
use tessella_core::parse::{self, LinkKind};
use tessella_core::props::PropValue;
use tessella_core::vault::Vault;
use tessella_core::{propedit, query, refactor, render};

/// Resolves every target to a note whose text is the fuzzed text itself, so
/// embeds recurse as deep as the renderer allows.
struct AnyResolver(String);
impl render::Resolver for AnyResolver {
    fn resolve(&self, target: &str, _from: &str, _md: bool) -> Option<String> {
        (!target.contains('?')).then(|| {
            if target.contains('.') {
                target.to_string()
            } else {
                format!("{target}.md")
            }
        })
    }
    fn read(&self, _path: &str) -> Option<String> {
        Some(self.0.clone())
    }
    fn file_url(&self, path: &str) -> String {
        format!("asset://localhost/{path}")
    }
    fn note_url(&self, path: &str, _sub: Option<&str>) -> String {
        format!("tessella://open/{path}")
    }
}

/// Text made of Markdown-significant fragments, so the parser's tricky paths
/// are hit far more often than with random characters.
fn markdownish() -> impl Strategy<Value = String> {
    let frag = prop_oneof![
        Just("[[".to_string()),
        Just("]]".to_string()),
        Just("![[".to_string()),
        Just("#".to_string()),
        Just("^".to_string()),
        Just("|".to_string()),
        Just("\\".to_string()),
        Just("---\n".to_string()),
        Just("...\n".to_string()),
        Just("`".to_string()),
        Just("```\n".to_string()),
        Just("~~~".to_string()),
        Just("$$".to_string()),
        Just("%%".to_string()),
        Just("\n".to_string()),
        Just("\r\n".to_string()),
        Just("\r".to_string()),
        Just("](".to_string()),
        Just(")".to_string()),
        Just("<".to_string()),
        Just(">".to_string()),
        Just("> ".to_string()),
        Just("- [ ] ".to_string()),
        Just("- [x] ".to_string()),
        Just("1. ".to_string()),
        Just("    ".to_string()),
        Just("\t".to_string()),
        Just("tags: [a, b]\n".to_string()),
        Just("key: value\n".to_string()),
        Just("%20".to_string()),
        Just("%".to_string()),
        Just("é".to_string()),
        Just("🦀".to_string()),
        Just("\u{feff}".to_string()),
        Just("\u{301}".to_string()),
        Just("📅 2026-01-02".to_string()),
        Just("[^1]".to_string()),
        Just("[a]: b.md\n".to_string()),
        "[a-zA-Z0-9 /._-]{0,8}",
    ];
    prop::collection::vec(frag, 0..60).prop_map(|v| v.concat())
}

fn check_range(text: &str, r: &Range<usize>, what: &str) {
    assert!(
        r.start <= r.end && r.end <= text.len(),
        "{what} range {r:?} out of bounds in {text:?}"
    );
    assert!(
        text.is_char_boundary(r.start) && text.is_char_boundary(r.end),
        "{what} range {r:?} splits a character in {text:?}"
    );
}

fn check_document(text: &str) {
    let doc = parse::parse(text);
    let lines = text.split('\n').count();
    if let Some(fm) = &doc.frontmatter {
        check_range(text, &fm.range, "frontmatter");
        check_range(text, &fm.yaml_range, "yaml");
    }
    for h in &doc.headings {
        check_range(text, &h.range, "heading");
        assert!(h.line < lines);
        assert!((1..=6).contains(&h.level));
    }
    for b in &doc.blocks {
        check_range(text, &b.range, "block");
    }
    for l in &doc.links {
        check_range(text, &l.range, "link");
        assert!(l.line < lines);
        assert!(!l.target.contains('\n'));
        let _ = parse::is_external(&l.target);
    }
    for t in &doc.tags {
        check_range(text, &t.range, "tag");
        assert!(parse::valid_tag(&t.name), "invalid tag {:?}", t.name);
    }
    for t in &doc.tasks {
        check_range(text, &t.range, "task");
    }
    assert!(doc.line_count <= lines);
    // Analysis is a pure function of the text.
    assert_eq!(parse::parse(text), doc);
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(std::env::var("PROPTEST_CASES").ok().and_then(|v| v.parse().ok()).unwrap_or(1500)))]

    #[test]
    fn parse_markdownish(text in markdownish()) {
        check_document(&text);
    }

    #[test]
    fn render_never_panics_and_stays_safe(text in markdownish(), extra in "\\PC{0,40}") {
        let text = format!("{text}<script>x</script><img src=a onerror=b>{extra}");
        let html = render::render(&text, "a.md", &AnyResolver(text.clone()), &render::RenderOptions::default());
        prop_assert!(!html.contains("<script"), "{}", html);
        // `onerror` may appear as escaped text or inside a quoted attribute
        // value (where `<`, `>` and `"` are escaped), never as an attribute.
        let quoted = regex::Regex::new(r#""[^"]*""#).unwrap();
        let bare = quoted.replace_all(&html, "\"\"");
        let in_tag = regex::Regex::new(r"<[^>]*\sonerror").unwrap();
        prop_assert!(!in_tag.is_match(&bare), "{}", html);
    }

    #[test]
    fn parse_any_unicode(text in "\\PC{0,200}") {
        check_document(&text);
    }

    #[test]
    fn query_parser_never_panics(q in "[a-z:#\\[\\]()\"'/\\\\<>=*.^$| -]{0,40}") {
        if let Ok(parsed) = query::parse(&q) {
            let _ = query::explain(&parsed, true);
            let _ = query::match_lines(&parsed, "some text with a b c\n# heading\n- [ ] task", 10);
        }
    }

    #[test]
    fn tql_never_panics(
        head in prop::sample::select(vec!["TABLE ", "LIST ", "TASK ", "TABLE WITHOUT ID ", ""]),
        body in "[a-zA-Zé0-9 .,:#\\[\\]()\"'/<>=!+*-]{0,60}",
    ) {
        let idx = tql_vault();
        let env = tessella_core::tql::Env { origin: "a.md".into(), now_ms: 1_800_000_000_000, utc_offset_min: 60, max_rows: 100 };
        let _ = tessella_core::tql::execute(idx, &format!("{head}{body}"), &env);
    }

    #[test]
    fn tql_token_soup_never_panics(
        toks in prop::collection::vec(prop::sample::select(vec![
            "TABLE", "LIST", "TASK", "FROM", "WHERE", "SORT", "GROUP", "BY", "LIMIT", "AS", "DESC",
            "#x", "\"f\"", "[[a]]", "outgoing([[b]])", "search(\"t\")", "AND", "OR", "NOT", "-",
            "n", "d", "m.k", "l", "file.name", "file.inlinks", "file.day", "this.n", "due", "text",
            "completed", "today()", "now()", "date(d)", "max(l)", "sum(l)", "length(l)", "join(l)",
            "round(n, 2)", "default(z, 1)", "1", "0", "2026-01-01", "7d", "\"x\"", "null", "true",
            "+", "*", "/", "=", "!=", "<", ">=", "contains", ",", "(", ")",
        ]), 0..16),
    ) {
        let idx = tql_vault();
        let env = tessella_core::tql::Env { origin: "a.md".into(), now_ms: 1_800_000_000_000, utc_offset_min: -300, max_rows: 100 };
        let _ = tessella_core::tql::execute(idx, &toks.join(" "), &env);
    }

    #[test]
    fn property_edits_touch_only_their_entry(
        before in "[a-z]{1,3}: [a-z0-9]{0,4}\n",
        after in "[a-z]{1,3}: [a-z0-9]{0,4}\n",
        value in "\\PC{0,12}",
        body in markdownish(),
    ) {
        let text = format!("---\n{before}target: old\n{after}---\n{body}");
        let (_, y) = parse::find_frontmatter(&text).unwrap();
        let (props, err) = tessella_core::props::parse_yaml(&text[y]);
        prop_assume!(err.is_none() && props.iter().filter(|(k, _)| k == "target").count() == 1);
        let out = propedit::set_property(&text, "target", Some(&PropValue::Text(value.clone()))).unwrap();
        // Everything before and after the entry is byte-identical.
        let head = format!("---\n{before}");
        let tail = format!("{after}---\n{body}");
        prop_assert!(out.starts_with(&head));
        prop_assert!(out.ends_with(&tail));
        let back = propedit::set_property(&out, "target", Some(&PropValue::Text("old".into()))).unwrap();
        prop_assert_eq!(back, text);
    }
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(std::env::var("PROPTEST_CASES").ok().and_then(|v| v.parse().ok()).unwrap_or(1500)))]

    /// Any format string formats and parses without panicking, and a date
    /// that formats to text which parses back gives the same text again.
    #[test]
    fn periodic_formats_never_panic(
        fmt in "([YMDdgGwWQHhmsAaEXo\\[\\]/ -]|\\PC){0,24}",
        days in -719_000i64..2_900_000,
        sunday in prop::bool::ANY,
        fr in prop::bool::ANY,
        text in "\\PC{0,24}",
    ) {
        use tessella_core::periodic::{format, parse, Date, Lang, Locale, Time, WeekStart};
        let loc = Locale {
            week_start: if sunday { WeekStart::Sunday } else { WeekStart::Monday },
            lang: if fr { Lang::Fr } else { Lang::En },
        };
        let d = Date::from_days(days);
        let out = format(&fmt, d, Time { h: 13, m: 5, s: 9 }, loc);
        if let Some(back) = parse(&fmt, &out, loc) {
            prop_assert_eq!(format(&fmt, back, Time { h: 13, m: 5, s: 9 }, loc), out);
        }
        let _ = parse(&fmt, &text, loc);
    }

    /// Templates render and insert anywhere in any note without panicking,
    /// and the cursor stays inside the result.
    #[test]
    fn templates_never_panic(
        tpl in "(\\{\\{|\\}\\}|title|date|time|now|cursor|prompt:|choice:|previous|next|[:|+-]|[0-9]|[dwmy]|---\n|\\PC){0,40}",
        note in "(---\n|[a-z]+: [a-z]*\n|\\PC){0,30}",
        at in 0usize..80,
    ) {
        use std::collections::HashMap;
        use tessella_core::periodic::{Date, Locale, Time};
        use tessella_core::template::{insert, prompts, render, Context};
        let answers: HashMap<String, String> = prompts(&tpl).into_iter().map(|p| (p.label, "x".to_string())).collect();
        let d = Date::new(2026, 12, 13).unwrap();
        let ctx = Context {
            title: "Note",
            date: d,
            today: d,
            now: Time { h: 8, m: 5, s: 0 },
            locale: Locale::default(),
            date_format: "YYYY-MM-DD",
            time_format: "HH:mm",
            previous: Some("a".into()),
            next: None,
            answers: &answers,
        };
        let r = render(&tpl, &ctx);
        let units = note.encode_utf16().count();
        let (out, cursor) = insert(&note, at.min(units), &r);
        prop_assert!(cursor <= out.encode_utf16().count());
        prop_assert!(out.len() >= note.len().min(1) || note.is_empty());
    }

    /// Any `.base` text, valid YAML or not, reads without panicking, and
    /// every view it gives either carries an error or a query that parses.
    #[test]
    fn bases_never_panic(
        src in "(filters:\n|  and:\n|  or:\n|  not:\n|    - |views:\n|  - type: (table|cards|list|map)\n|    name: [a-z]+\n|    order:\n|    groupBy:\n|      property: [a-z.]+\n|formulas:\n|  [a-z]+: |properties:\n|file\\.(name|tags|inFolder|hasTag|links|mtime)|note\\.|formula\\.|[()\\[\\]\"'.,!<>=&|+*/%-]|today\\(\\)|date\\(|[0-9]+|[a-z]+|\n|\\PC){0,50}",
    ) {
        for v in tessella_core::bases::read_base(&src, "B") {
            if v.error.is_none() {
                prop_assert!(tessella_core::tql::parse_tql(&v.query).is_ok(), "{}", v.query);
            }
        }
    }

    /// Filter and formula expressions made of Bases tokens, inside a valid
    /// file, translate to a query that parses or to a reported error.
    #[test]
    fn bases_expressions_translate_or_report(
        expr in "(file\\.(name|basename|path|folder|ext|size|mtime|tags|links)|file\\.(hasTag|inFolder|hasLink|hasProperty)\\(\"[a-z]+\"\\)|note\\.[a-z]+|formula\\.f|[a-z]+|\"[a-z0-9 ]*\"|[0-9]+|today\\(\\)|now\\(\\)|date\\(|if\\(|\\.(contains|startsWith|isEmpty)\\(|[(),\\[\\]]| (==|!=|<=|>=|<|>|&&|\\|\\||\\+|-|\\*|/) |!){1,14}",
        formula in "(note\\.[a-z]+|[0-9]+|\"[a-z]*\"|formula\\.f| \\+ | \\* |[()]){1,6}",
    ) {
        let src = format!(
            "formulas:\n  f: '{}'\nfilters:\n  and:\n    - '{}'\nviews:\n  - type: table\n    name: T\n    order:\n      - file.name\n      - formula.f\n",
            formula.replace('\'', "''"),
            expr.replace('\'', "''"),
        );
        let views = tessella_core::bases::read_base(&src, "B");
        prop_assert_eq!(views.len(), 1);
        if views[0].error.is_none() {
            prop_assert!(tessella_core::tql::parse_tql(&views[0].query).is_ok(), "{} => {}", expr, views[0].query);
        }
    }
}

/// Notes whose links point at each other in every supported style.
fn vault_case() -> impl Strategy<Value = (Vec<(String, String)>, usize, String)> {
    let names = prop::sample::subsequence(
        vec![
            "Alpha",
            "beta",
            "Gamma ray",
            "d/Delta",
            "d/e/Eps",
            "Ünï",
            "x (1)",
        ],
        3..7,
    );
    names
        .prop_flat_map(|names| {
            let n = names.len();
            let link = (0..n, 0..6usize, prop::bool::ANY);
            let note = prop::collection::vec((link, "[a-z ]{0,6}"), 0..6);
            (
                Just(names),
                prop::collection::vec(note, n),
                0..n,
                "[A-Za-z]{1,6}( [a-z]{1,4})?",
            )
        })
        .prop_map(|(names, notes, pick, new_name)| {
            let paths: Vec<String> = names.iter().map(|n| format!("{n}.md")).collect();
            let mut files = Vec::new();
            for (i, links) in notes.iter().enumerate() {
                let mut body = String::from("# Head\n");
                for ((t, style, embed), filler) in links {
                    let path = &paths[*t];
                    let stem = path.trim_end_matches(".md");
                    let base = stem.rsplit('/').next().unwrap();
                    let bang = if *embed { "!" } else { "" };
                    let l = match style {
                        0 => format!("{bang}[[{base}]]"),
                        1 => format!("[[{stem}|alias]]"),
                        2 => format!("[[{base}#Head]]"),
                        3 => format!("[t](</{path}>)"),
                        4 => format!(
                            "[t](/{})",
                            path.replace(' ', "%20")
                                .replace('(', "%28")
                                .replace(')', "%29")
                        ),
                        _ => format!("[[{path}]]"),
                    };
                    body.push_str(&format!("{filler} {l} {filler}\n"));
                }
                files.push((paths[i].clone(), body));
            }
            (files, pick, new_name)
        })
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(std::env::var("PROPTEST_CASES").ok().and_then(|v| v.parse::<u32>().ok()).map(|c| c / 10).unwrap_or(120)))]

    #[test]
    fn rename_keeps_every_link_and_every_other_byte((files, pick, new_name) in vault_case(), into_dir in prop::bool::ANY) {
        let d = tempfile::tempdir().unwrap();
        for (p, c) in &files {
            let f = d.path().join(p);
            fs::create_dir_all(f.parent().unwrap()).unwrap();
            fs::write(f, c).unwrap();
        }
        let mut idx = Index::build(Vault::open(d.path()).unwrap()).unwrap();
        let from = files[pick].0.clone();
        let to = if into_dir { format!("moved/{new_name}.md") } else { format!("{new_name}.md") };
        prop_assume!(idx.file(&to).is_none());
        // Resolution of every link before.
        let before: Vec<(String, Vec<Option<String>>)> = files.iter().map(|(p, _)| {
            let (_, doc) = idx.parse_note(p).unwrap();
            (p.clone(), doc.links.iter().map(|l| idx.resolve(&l.target, p, l.kind)).collect())
        }).collect();
        let plan = refactor::plan_rename(&idx, &from, &to).unwrap();
        prop_assert!(plan.skipped.is_empty(), "{:?}", plan.skipped);
        let edited: Vec<String> = plan.files.iter().map(|f| f.new_path.clone()).collect();
        refactor::apply(&mut idx, &plan, None, None).unwrap();
        let moved = |p: &str| if p == from { to.clone() } else { p.to_string() };
        for ((p, original), (_, resolved)) in files.iter().zip(&before) {
            let now = moved(p);
            let text = fs::read_to_string(d.path().join(&now)).unwrap();
            if !edited.contains(&now) {
                prop_assert_eq!(&text, original, "{} changed without being in the plan", now);
            }
            let doc = parse::parse(&text);
            prop_assert_eq!(doc.links.len(), resolved.len(), "link count changed in {}", now);
            for (l, r) in doc.links.iter().zip(resolved) {
                let got = idx.resolve(&l.target, &now, l.kind);
                prop_assert_eq!(got, r.as_deref().map(moved), "{} link {:?} ({:?})", now, l.target, l.kind == LinkKind::Wiki);
                prop_assert_eq!(&l.subpath.is_some(), &text[l.range.clone()].contains('#'));
            }
        }
    }
}

/// Found by the fuzzer: a heading made of a code span holding markup. The
/// heading text goes into an attribute, escaped, and stays harmless.
#[test]
fn heading_attribute_is_escaped() {
    let text = "$$\n#    `<script>x</script><img src=a onerror=b>\" onclick=\"c`";
    let html = render::render(
        text,
        "a.md",
        &AnyResolver(text.to_string()),
        &render::RenderOptions::default(),
    );
    assert!(!html.contains("<script"), "{html}");
    // The quote is escaped inside the attribute; in the code text it is plain text.
    assert!(html.contains("&quot; onclick=&quot;c\"><code>"), "{html}");
    assert!(html.contains("data-heading=\"&lt;script&gt;"), "{html}");
}

fn tql_vault() -> &'static Index {
    use std::sync::OnceLock;
    static IDX: OnceLock<(tempfile::TempDir, Index)> = OnceLock::new();
    &IDX.get_or_init(|| {
        let d = tempfile::tempdir().unwrap();
        fs::write(d.path().join("a.md"), "---\nn: 3\nd: 2026-01-02\nm:\n  k: v\nl: [1, x]\n---\n- [ ] t 📅 2026-01-01 #x\n[[b]]\n").unwrap();
        fs::create_dir(d.path().join("f")).unwrap();
        fs::write(d.path().join("f/b.md"), "#x/y [[a]]\n- [x] done ✅ 2026-01-03\n").unwrap();
        let idx = Index::build(Vault::open(d.path()).unwrap()).unwrap();
        (d, idx)
    })
    .1
}
