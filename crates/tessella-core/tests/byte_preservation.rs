//! Opening, indexing, searching, caching and watching an existing vault must
//! never change a single byte of it; a refactoring changes only the files its
//! plan lists, and only inside the planned ranges.

use std::collections::BTreeMap;
use std::fs;
use std::path::Path;

use tessella_core::index::Index;
use tessella_core::vault::Vault;
use tessella_core::{cache, history::History, query, refactor};

/// Every file under `root` (hidden ones included) with its exact bytes.
fn snapshot(root: &Path) -> BTreeMap<String, Vec<u8>> {
    let mut out = BTreeMap::new();
    for e in walkdir::WalkDir::new(root)
        .into_iter()
        .filter_map(Result::ok)
    {
        if e.file_type().is_file() {
            let rel = e
                .path()
                .strip_prefix(root)
                .unwrap()
                .to_string_lossy()
                .replace('\\', "/");
            out.insert(rel, fs::read(e.path()).unwrap());
        }
    }
    out
}

fn tricky_vault(root: &Path) {
    let files: Vec<(&str, Vec<u8>)> = vec![
        ("Accueil.md", b"---\ntags: [projet, \"#x\"]\naliases: Home\ncustom:   {a: 1}   # comment\n---\n# Accueil\nVoir [[Projets/Plan]] et [[Notes \xc3\xa9t\xc3\xa9#Juin]].\n".to_vec()),
        ("CRLF.md", b"---\r\nstatus: draft\r\n---\r\nline one  \r\n[[Accueil]]\r\n- [ ] task\r\n".to_vec()),
        ("BOM.md", b"\xef\xbb\xbf# With BOM\n[[CRLF]]".to_vec()),
        ("Latin1.md", b"caf\xe9 [[Accueil]] not utf-8\n".to_vec()),
        ("Notes été.md", b"## Juin\n\ttabs\tkept\n\n\n\ntrailing   ".to_vec()),
        ("Projets/Plan.md", b"[up](../Accueil.md) ![[image.png]] %%hidden [[CRLF]]%%\n```\n[[not a link]]\n```\n".to_vec()),
        ("Projets/image.png", vec![0x89, b'P', b'N', b'G', 0, 1, 2, 3, 255]),
        ("board.canvas", br#"{"nodes":[{"id":"a","type":"file","file":"Accueil.md","x":0,"y":0,"width":10,"height":10}],"edges":[]}"#.to_vec()),
        (".obsidian/app.json", br#"{"newLinkFormat":"shortest"}"#.to_vec()),
        (".obsidian/plugins/x/data.json", b"{}".to_vec()),
        ("empty.md", Vec::new()),
        ("only-fm.md", b"---\na: 1\n---".to_vec()),
        ("broken-fm.md", b"---\na: [1\n---\nbody [[Accueil]]".to_vec()),
        ("node_modules/pkg/readme.md", b"ignored".to_vec()),
    ];
    for (p, c) in files {
        let f = root.join(p);
        fs::create_dir_all(f.parent().unwrap()).unwrap();
        fs::write(f, c).unwrap();
    }
}

#[test]
fn reading_a_vault_changes_nothing() {
    let d = tempfile::tempdir().unwrap();
    tricky_vault(d.path());
    let before = snapshot(d.path());

    let idx = Index::build(Vault::open(d.path()).unwrap()).unwrap();
    assert!(idx.note("CRLF.md").is_some() && idx.note("BOM.md").is_some());
    for q in [
        "projet",
        "tag:#projet",
        "[status:draft]",
        "task-todo:task",
        "Juin",
        "/caf.?/",
        "path:Projets",
    ] {
        let parsed = query::parse(q).unwrap();
        let _ = query::search(&idx, &parsed, query::SortOrder::NameAsc, 100);
    }
    let _ = idx.backlinks("Accueil.md");
    let _ = idx.unlinked_mentions("Accueil.md");
    let _ = idx.graph_edges();
    let _ = idx.unresolved();

    let cache_dir = tempfile::tempdir().unwrap();
    let cache_file = cache_dir.path().join("index.bin");
    cache::save(&idx, &cache_file).unwrap();
    let (reopened, stats) = cache::open(Vault::open(d.path()).unwrap(), Some(&cache_file)).unwrap();
    assert!(stats.from_cache);
    assert_eq!(reopened.note_count(), idx.note_count());

    let hist_dir = tempfile::tempdir().unwrap();
    let mut hist = History::open(hist_dir.path()).unwrap();
    hist.record(
        "CRLF.md",
        &fs::read(d.path().join("CRLF.md")).unwrap(),
        tessella_core::history::Reason::External,
    )
    .unwrap();

    // Planning a refactoring is read-only too.
    let plan = refactor::plan_rename(&idx, "Accueil.md", "Home.md").unwrap();
    assert!(!plan.files.is_empty());

    assert_eq!(
        snapshot(d.path()),
        before,
        "the vault was modified by a read-only operation"
    );
}

#[test]
fn a_refactoring_changes_only_planned_bytes() {
    let d = tempfile::tempdir().unwrap();
    tricky_vault(d.path());
    let before = snapshot(d.path());
    let mut idx = Index::build(Vault::open(d.path()).unwrap()).unwrap();
    let plan = refactor::plan_rename(&idx, "Accueil.md", "Start page.md").unwrap();
    let planned: BTreeMap<String, Vec<refactor::TextEdit>> = plan
        .files
        .iter()
        .map(|f| (f.path.clone(), f.edits.clone()))
        .collect();
    // Non-UTF-8 notes are never rewritten (their links are reported, not edited).
    assert!(!planned.contains_key("Latin1.md"));
    assert!(
        plan.skipped.iter().any(|s| s.path == "Latin1.md"),
        "{:?}",
        plan.skipped
    );
    refactor::apply(&mut idx, &plan, None, None).unwrap();
    let after = snapshot(d.path());

    for (path, old) in &before {
        let new_path = if path == "Accueil.md" {
            "Start page.md"
        } else {
            path.as_str()
        };
        let now = after
            .get(new_path)
            .unwrap_or_else(|| panic!("{new_path} disappeared"));
        match planned.get(path) {
            None => assert_eq!(now, old, "{path} changed without being in the plan"),
            Some(edits) => {
                // Rebuild the expected bytes from the planned edits alone.
                let mut sorted = edits.clone();
                sorted.sort_by_key(|e| e.range.start);
                let mut expect = Vec::new();
                let mut at = 0;
                for e in sorted {
                    expect.extend_from_slice(&old[at..e.range.start]);
                    expect.extend_from_slice(e.text.as_bytes());
                    at = e.range.end;
                }
                expect.extend_from_slice(&old[at..]);
                assert_eq!(now, &expect, "{path} has changes outside the plan");
            }
        }
    }
    assert_eq!(after.len(), before.len());
    assert_eq!(
        String::from_utf8_lossy(&after["CRLF.md"]),
        "---\r\nstatus: draft\r\n---\r\nline one  \r\n[[Start page]]\r\n- [ ] task\r\n"
    );
    let sources: Vec<String> = idx
        .backlinks("Start page.md")
        .into_iter()
        .map(|b| b.source)
        .collect();
    for s in ["CRLF.md", "Projets/Plan.md", "broken-fm.md"] {
        assert!(
            sources.iter().any(|x| x == s),
            "{s} no longer links to the renamed note: {sources:?}"
        );
    }
}
