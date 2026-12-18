//! tessella-bench: deterministic synthetic vault generator and core benchmarks.
//!
//!   tessella-bench gen --notes 10000 --seed 42 --out /tmp/vault-10k
//!   tessella-bench index /tmp/vault-10k
//!   tessella-bench search /tmp/vault-10k [--runs 10] [--index-runs 10]
//!   tessella-bench all /tmp/vault-10k
//!   tessella-bench sync /tmp/vault-10k [--runs 5]

use std::fs;
use std::path::{Path, PathBuf};
use std::time::Instant;

use tessella_core::index::Index;
use tessella_core::query;
use tessella_core::vault::Vault;

/// SplitMix64: small, deterministic, good enough for synthetic data.
struct Rng(u64);
impl Rng {
    fn next(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9E3779B97F4A7C15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xBF58476D1CE4E5B9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94D049BB133111EB);
        z ^ (z >> 31)
    }
    fn below(&mut self, n: u64) -> u64 {
        if n == 0 {
            0
        } else {
            self.next() % n
        }
    }
    fn range(&mut self, lo: u64, hi: u64) -> u64 {
        lo + self.below(hi - lo + 1)
    }
    fn unit(&mut self) -> f64 {
        (self.next() >> 11) as f64 / (1u64 << 53) as f64
    }
}

const SYL: [&str; 32] = [
    "ka", "lo", "mi", "ne", "su", "ta", "ri", "po", "ve", "do", "an", "el", "or", "us", "in", "ba",
    "ce", "fi", "gu", "ho", "ja", "ke", "lu", "ma", "ni", "pa", "qu", "ro", "sa", "te", "vi", "zo",
];

fn vocabulary(rng: &mut Rng, n: usize) -> Vec<String> {
    let mut set = std::collections::BTreeSet::new();
    while set.len() < n {
        let k = rng.range(1, 4);
        let w: String = (0..k).map(|_| SYL[rng.below(32) as usize]).collect();
        set.insert(w);
    }
    let mut v: Vec<String> = set.into_iter().collect();
    // deterministic shuffle so frequent words are not alphabetical
    for i in (1..v.len()).rev() {
        let j = rng.below(i as u64 + 1) as usize;
        v.swap(i, j);
    }
    v
}

fn zipf_word<'a>(rng: &mut Rng, vocab: &'a [String]) -> &'a str {
    // skewed: index ~ n * u^2.5
    let u = rng.unit();
    let i = ((vocab.len() as f64) * u.powf(2.5)) as usize;
    &vocab[i.min(vocab.len() - 1)]
}

fn sentence(rng: &mut Rng, vocab: &[String], words: usize) -> String {
    let mut s = String::new();
    for i in 0..words {
        if i > 0 {
            s.push(' ');
        }
        let w = zipf_word(rng, vocab);
        if i == 0 {
            let mut c = w.chars();
            if let Some(f) = c.next() {
                s.extend(f.to_uppercase());
                s.push_str(c.as_str());
            }
        } else {
            s.push_str(w);
        }
    }
    s.push('.');
    s
}

fn note_path(i: usize) -> (String, String) {
    let f = i / 50;
    let dir = format!("d{}/d{}/d{}", f / 100 % 10, f / 10 % 10, f % 10);
    let title = format!("Note {i:06}");
    (format!("{dir}/{title}.md"), title)
}

fn generate(n: usize, seed: u64, out: &Path) -> std::io::Result<serde_json::Value> {
    let mut rng = Rng(seed);
    let vocab = vocabulary(&mut rng, 5000);
    fs::create_dir_all(out)?;
    let statuses = ["todo", "doing", "done", "draft"];
    let rare: [(usize, &str); 3] = [
        (1, "zxqrareone"),
        (10, "zxqrareten"),
        (100, "zxqrarehundred"),
    ];
    let mut total_links = 0usize;
    let mut total_bytes = 0usize;
    for i in 0..n {
        let (path, title) = note_path(i);
        let mut s = String::new();
        // frontmatter
        let ntags = rng.below(4);
        s.push_str("---\n");
        s.push_str(&format!(
            "created: 2026-{:02}-{:02}\n",
            rng.range(1, 12),
            rng.range(1, 28)
        ));
        s.push_str(&format!("status: {}\n", statuses[rng.below(4) as usize]));
        s.push_str(&format!("score: {}\n", rng.below(100)));
        if ntags > 0 {
            let tags: Vec<String> = (0..ntags).map(|_| format!("t{}", rng.below(40))).collect();
            s.push_str(&format!("tags: [{}]\n", tags.join(", ")));
        }
        s.push_str("---\n");
        s.push_str(&format!("# {title}\n\n"));
        let headings = rng.range(2, 6);
        let paras = rng.range(5, 40) as usize;
        let per = paras / headings as usize + 1;
        let nlinks = rng.below(13);
        let mut link_slots: Vec<usize> = (0..nlinks)
            .map(|_| rng.below(paras as u64) as usize)
            .collect();
        link_slots.sort();
        let mut p_idx = 0;
        for h in 0..headings {
            s.push_str(&format!("## {} {}\n\n", zipf_word(&mut rng, &vocab), h));
            for _ in 0..per {
                if p_idx >= paras {
                    break;
                }
                let nw = rng.range(8, 30) as usize;
                let mut para = sentence(&mut rng, &vocab, nw);
                while link_slots.first() == Some(&p_idx) {
                    link_slots.remove(0);
                    let target = ((n as f64) * rng.unit().powi(3)) as usize;
                    let (_, t) = note_path(target.min(n - 1));
                    para.push_str(&format!(" See [[{t}]]."));
                    total_links += 1;
                }
                if rng.below(6) == 0 {
                    para.push_str(&format!(" #t{}", rng.below(40)));
                    if rng.below(3) == 0 {
                        para.push_str(&format!(" #area/sub{}", rng.below(8)));
                    }
                }
                s.push_str(&para);
                s.push_str("\n\n");
                p_idx += 1;
            }
            if rng.below(4) == 0 {
                for _ in 0..rng.range(1, 6) {
                    let done = if rng.below(3) == 0 { "x" } else { " " };
                    s.push_str(&format!(
                        "- [{done}] {} 📅 2027-01-{:02}\n",
                        sentence(&mut rng, &vocab, 5),
                        rng.range(1, 28)
                    ));
                }
                s.push('\n');
            }
            if rng.below(10) == 0 {
                s.push_str("```rust\nfn main() { println!(\"hello\"); }\n```\n\n");
            }
            if rng.below(12) == 0 {
                s.push_str(&format!(
                    "> [!note] {}\n> {}\n\n",
                    zipf_word(&mut rng, &vocab),
                    sentence(&mut rng, &vocab, 10)
                ));
            }
        }
        for (count, word) in rare {
            if count > 0 && i % (n / count).max(1) == 0 && i / (n / count).max(1) < count {
                s.push_str(&format!("Rare marker {word}.\n"));
            }
        }
        let full = out.join(&path);
        fs::create_dir_all(full.parent().unwrap())?;
        total_bytes += s.len();
        fs::write(full, s)?;
    }
    let manifest = serde_json::json!({
        "generator": "tessella-bench 1",
        "notes": n, "seed": seed, "links": total_links, "bytes": total_bytes,
        "rare_words": {"zxqrareone": 1, "zxqrareten": 10, "zxqrarehundred": 100},
    });
    fs::write(
        out.join("manifest.json"),
        serde_json::to_string_pretty(&manifest).unwrap(),
    )?;
    Ok(manifest)
}

fn rss_kb() -> u64 {
    fs::read_to_string("/proc/self/status")
        .ok()
        .and_then(|s| {
            s.lines()
                .find(|l| l.starts_with("VmRSS:"))
                .and_then(|l| l.split_whitespace().nth(1))
                .and_then(|v| v.parse().ok())
        })
        .unwrap_or(0)
}

fn median(v: &mut [f64]) -> f64 {
    v.sort_by(|a, b| a.partial_cmp(b).unwrap());
    match v.len() {
        0 => 0.0,
        n if n % 2 == 1 => v[n / 2],
        n => (v[n / 2 - 1] + v[n / 2]) / 2.0,
    }
}

/// The 95th percentile by nearest rank: with 10 runs, the slowest one.
fn p95(v: &mut [f64]) -> f64 {
    v.sort_by(|a, b| a.partial_cmp(b).unwrap());
    if v.is_empty() {
        return 0.0;
    }
    let rank = ((v.len() as f64) * 0.95).ceil() as usize;
    v[rank.clamp(1, v.len()) - 1]
}

/// Median, 95th percentile, extremes and every raw time of one test.
fn stats(mut times: Vec<f64>) -> serde_json::Value {
    let raw = times.clone();
    let min = times.iter().cloned().fold(f64::INFINITY, f64::min);
    let max = times.iter().cloned().fold(0.0, f64::max);
    serde_json::json!({"n": times.len(), "median_ms": median(&mut times), "p95_ms": p95(&mut times), "min_ms": min, "max_ms": max, "raw_ms": raw})
}

/// Merges the statistics of `times` into a result row.
fn with_stats(mut row: serde_json::Value, times: Vec<f64>) -> serde_json::Value {
    if let (Some(r), serde_json::Value::Object(s)) = (row.as_object_mut(), stats(times)) {
        r.extend(s);
    }
    row
}

const QUERIES: &[&str] = &[
    "zxqrareone",
    "zxqrareten",
    "zxqrarehundred",
    "kalo",
    "ka",
    "\"rare marker\"",
    "tag:#t3",
    "tag:area",
    "[status:done]",
    "[score:<10]",
    "file:000123",
    "path:d1/d2",
    "zxqrarehundred OR zxqrareten",
    "kalo -mine",
    "task-todo:kalo",
    "line:(rare marker)",
    "/zxqrare(one|ten)/",
    "section:(zxqrareten marker)",
];

/// Builds the index once (its memory is measured), then `runs - 1` more
/// times for the timing statistics; the first build reads a colder disk cache.
fn bench_index(dir: &Path, runs: usize) -> (Index, serde_json::Value) {
    let rss0 = rss_kb();
    let t = Instant::now();
    let idx = Index::build(Vault::open(dir).expect("vault")).expect("index");
    let ms = t.elapsed().as_secs_f64() * 1000.0;
    let rss1 = rss_kb();
    let mut times = vec![ms];
    for _ in 1..runs {
        let t = Instant::now();
        let again = Index::build(Vault::open(dir).expect("vault")).expect("index");
        times.push(t.elapsed().as_secs_f64() * 1000.0);
        drop(again);
    }
    let v = serde_json::json!({
        "runs": stats(times),
        "index_ms": ms,
        "notes": idx.note_count(),
        "files": idx.file_count(),
        "vocabulary": idx.text.vocab_len(),
        "text_index_heap_mb": idx.text.heap_bytes() as f64 / 1e6,
        "heap_mb": idx.heap_report().into_iter().map(|(k, v)| (k.to_string(), serde_json::json!(v as f64 / 1e6))).collect::<serde_json::Map<String, serde_json::Value>>(),
        "interned": idx.strings.len(),
        "rss_delta_mb": (rss1.saturating_sub(rss0)) as f64 / 1024.0,
        "rss_mb": rss1 as f64 / 1024.0,
    });
    (idx, v)
}

fn bench_search(idx: &Index, runs: usize) -> serde_json::Value {
    let mut rows = Vec::new();
    for q in QUERIES {
        let parsed = query::parse(q).expect("query");
        let mut times = Vec::new();
        let mut count = 0;
        for _ in 0..runs {
            let t = Instant::now();
            let r = query::search(idx, &parsed, query::SortOrder::NameAsc, 50);
            times.push(t.elapsed().as_secs_f64() * 1000.0);
            count = r.total;
        }
        rows.push(with_stats(
            serde_json::json!({"query": q, "results": count}),
            times,
        ));
    }
    serde_json::Value::Array(rows)
}

/// Quick-switcher queries (F63): a full name, a fuzzy abbreviation, a
/// folder and name, and one that matches nothing.
const SWITCHER_QUERIES: &[&str] = &["note 058346", "nt5834", "d1/d6 note", "zzzq"];

/// The quick switcher over every file and alias, as the app runs it, fuzzy
/// and exact (P18).
fn bench_switcher(idx: &Index, runs: usize) -> serde_json::Value {
    let mut rows = Vec::new();
    for exact in [false, true] {
        for q in SWITCHER_QUERIES {
            let mut times = Vec::new();
            let mut count = 0;
            for _ in 0..runs {
                let t = Instant::now();
                let r = idx.switcher(q, 50, exact);
                times.push(t.elapsed().as_secs_f64() * 1000.0);
                count = r.len();
            }
            rows.push(with_stats(
                serde_json::json!({"query": q, "exact": exact, "results": count}),
                times,
            ));
        }
    }
    serde_json::Value::Array(rows)
}

const TQL_QUERIES: &[&str] = &[
    "LIST FROM #t7 LIMIT 50",
    "TABLE status, score FROM #t3 WHERE score > 50 SORT score DESC LIMIT 50",
    "TABLE length(file.tags) AS n, file.inlinks WHERE status = \"doing\" SORT file.inlinks DESC LIMIT 20",
    "LIST GROUP BY status",
    "TASK WHERE !completed AND due <= 2027-01-07 SORT due LIMIT 100",
];

fn bench_tql(idx: &Index, runs: usize) -> serde_json::Value {
    let env = tessella_core::tql::Env {
        origin: String::new(),
        now_ms: 1_797_000_000_000,
        utc_offset_min: 0,
        max_rows: 5000,
    };
    let mut rows = Vec::new();
    for q in TQL_QUERIES {
        let parsed = tessella_core::tql::parse_tql(q).expect("tql");
        let mut times = Vec::new();
        let mut count = 0;
        for _ in 0..runs {
            let t = Instant::now();
            let r = tessella_core::tql::run(idx, &parsed, &env).expect("run");
            times.push(t.elapsed().as_secs_f64() * 1000.0);
            count = r.total;
        }
        rows.push(with_stats(
            serde_json::json!({"query": q, "results": count}),
            times,
        ));
    }
    serde_json::Value::Array(rows)
}

/// `--index-runs N`: how many times the index is built (1 by default).
fn index_runs(args: &[String]) -> usize {
    arg(args, "--index-runs")
        .and_then(|v| v.parse().ok())
        .unwrap_or(1)
        .max(1)
}

fn arg(args: &[String], name: &str) -> Option<String> {
    args.iter()
        .position(|a| a == name)
        .and_then(|i| args.get(i + 1))
        .cloned()
}

/// Sync of a whole vault through a server on this machine: first upload,
/// first download on a new device, a no-change cycle, and how long one edit
/// takes to reach the other device.
fn bench_sync(dir: &Path, runs: usize) -> serde_json::Value {
    use std::sync::Arc;
    use tessella_sync::client::{HttpRemote, Remote};
    use tessella_sync::device::{Device, NoHooks};
    use tessella_sync::keys::{join_vault, new_vault, KdfParams};
    use tessella_sync::server::{serve, Hub};

    let work = std::env::temp_dir().join(format!("tessella-sync-bench-{}", std::process::id()));
    let _ = fs::remove_dir_all(&work);
    fs::create_dir_all(work.join("b-vault")).unwrap();
    let hub = Arc::new(Hub::disk(work.join("server"), None).unwrap());
    let server = serve(hub, "127.0.0.1:0", 4).unwrap();
    let url = format!("http://{}", server.addr);
    let pass = "a passphrase for the benchmark";
    let t = Instant::now();
    let (info, keys) = new_vault(pass, KdfParams::default()).unwrap();
    let kdf_ms = t.elapsed().as_secs_f64() * 1000.0;
    tessella_sync::client::create_vault(&url, &info, &keys, None).unwrap();
    let kb = join_vault(pass, &info).unwrap();
    let mut a = Device::create(&work.join("a"), info.clone(), keys, "a").unwrap();
    let mut b = Device::create(&work.join("b"), info.clone(), kb, "b").unwrap();
    let ra = HttpRemote::new(&url, &info.id, a.keys()).unwrap();
    let rb = HttpRemote::new(&url, &info.id, b.keys()).unwrap();
    let bvault = work.join("b-vault");
    let cycle = |d: &mut Device, root: &Path, r: &HttpRemote| {
        let t = Instant::now();
        let rep = d
            .sync(root, &[("server".into(), r as &dyn Remote)], &mut NoHooks)
            .expect("sync");
        assert!(rep.errors.is_empty(), "{:?}", rep.errors);
        (t.elapsed().as_secs_f64() * 1000.0, rep)
    };
    let rss0 = rss_kb();
    let (upload_ms, up) = cycle(&mut a, dir, &ra);
    let (download_ms, down) = cycle(&mut b, &bvault, &rb);
    let rss1 = rss_kb();
    let mut idle = Vec::new();
    for _ in 0..runs {
        idle.push(cycle(&mut a, dir, &ra).0);
    }
    // One edit, from the save on A to the file on disk at B.
    let note = walk_first_note(dir);
    let original = fs::read(dir.join(&note)).unwrap();
    let mut edit = Vec::new();
    for i in 0..runs {
        let mut text = original.clone();
        text.extend_from_slice(format!("\nedit {i}\n").as_bytes());
        fs::write(dir.join(&note), &text).unwrap();
        let t = Instant::now();
        cycle(&mut a, dir, &ra);
        let (_, rep) = cycle(&mut b, &bvault, &rb);
        edit.push(t.elapsed().as_secs_f64() * 1000.0);
        assert_eq!(rep.written, vec![note.clone()]);
        assert_eq!(fs::read(bvault.join(&note)).unwrap(), text);
    }
    fs::write(dir.join(&note), &original).unwrap();
    cycle(&mut a, dir, &ra);
    let size = |p: PathBuf| fs::metadata(p).map(|m| m.len()).unwrap_or(0) as f64 / 1e6;
    let server_mb = walk_size(&work.join("server")) as f64 / 1e6;
    let v = serde_json::json!({
        "files": up.local_changes,
        "kdf_ms": kdf_ms,
        "first_upload_ms": upload_ms,
        "first_download_ms": download_ms,
        "downloaded_files": down.written.len(),
        "idle_cycle_ms_median": median(&mut idle),
        "edit_to_other_device_ms_median": median(&mut edit),
        "server_mb": server_mb,
        "device_log_mb": size(work.join("a/entries.log")),
        "device_state_mb": size(work.join("a/state.json")),
        "rss_mb_after_first_sync": rss1 as f64 / 1024.0,
        "rss_delta_mb_first_sync": rss1.saturating_sub(rss0) as f64 / 1024.0,
        "runs": runs,
    });
    server.stop();
    let _ = fs::remove_dir_all(&work);
    v
}

/// Size of the sync logs before and after compaction: a copy of the vault is
/// synced, `rounds` times a `share` of its notes get a line, then the logs
/// are compacted as if every replaced version were older than the setting.
fn bench_compact(src: &Path, rounds: usize, share: f64) -> serde_json::Value {
    use std::sync::Arc;
    use tessella_sync::client::{HttpRemote, Remote};
    use tessella_sync::device::{Device, NoHooks};
    use tessella_sync::keys::{join_vault, new_vault, KdfParams};
    use tessella_sync::server::{serve, Hub};

    let work = std::env::temp_dir().join(format!("tessella-compact-bench-{}", std::process::id()));
    let _ = fs::remove_dir_all(&work);
    fs::create_dir_all(&work).unwrap();
    let dir = work.join("a-vault");
    let status = std::process::Command::new("cp")
        .args(["-r", src.to_str().unwrap(), dir.to_str().unwrap()])
        .status()
        .unwrap();
    assert!(status.success());
    fs::create_dir_all(work.join("b-vault")).unwrap();
    let hub = Arc::new(Hub::disk(work.join("server"), None).unwrap());
    let server = serve(hub, "127.0.0.1:0", 4).unwrap();
    let url = format!("http://{}", server.addr);
    let pass = "a passphrase for the benchmark";
    let (info, keys) = new_vault(pass, KdfParams::default()).unwrap();
    tessella_sync::client::create_vault(&url, &info, &keys, None).unwrap();
    let kb = join_vault(pass, &info).unwrap();
    let mut a = Device::create(&work.join("a"), info.clone(), keys, "a").unwrap();
    let mut b = Device::create(&work.join("b"), info.clone(), kb, "b").unwrap();
    let ra = HttpRemote::new(&url, &info.id, a.keys()).unwrap();
    let rb = HttpRemote::new(&url, &info.id, b.keys()).unwrap();
    let bvault = work.join("b-vault");
    let cycle = |d: &mut Device, root: &Path, r: &HttpRemote| {
        let rep = d
            .sync(root, &[("server".into(), r as &dyn Remote)], &mut NoHooks)
            .expect("sync");
        assert!(rep.errors.is_empty(), "{:?}", rep.errors);
        rep
    };
    let notes: Vec<PathBuf> = {
        let mut v = Vec::new();
        let mut stack = vec![dir.clone()];
        while let Some(d) = stack.pop() {
            for e in fs::read_dir(&d).unwrap().flatten() {
                let p = e.path();
                if p.is_dir() {
                    stack.push(p);
                } else if p.extension().is_some_and(|x| x == "md") {
                    v.push(p);
                }
            }
        }
        v.sort();
        v
    };
    let files = cycle(&mut a, &dir, &ra).local_changes;
    cycle(&mut b, &bvault, &rb);
    let step = (1.0 / share).round().max(1.0) as usize;
    let mut edited = 0;
    for round in 0..rounds {
        for (i, p) in notes.iter().enumerate() {
            if (i + round) % step == 0 {
                let mut f = fs::OpenOptions::new().append(true).open(p).unwrap();
                std::io::Write::write_all(&mut f, format!("\nround {round}\n").as_bytes()).unwrap();
                edited += 1;
            }
        }
        cycle(&mut a, &dir, &ra);
        cycle(&mut b, &bvault, &rb);
    }
    let server_log = || walk_size(&work.join("server"));
    let log = |d: &str| {
        fs::metadata(work.join(d).join("entries.log"))
            .map(|m| m.len())
            .unwrap_or(0)
    };
    let before = (
        log("a"),
        log("b"),
        server_log(),
        a.entry_count(),
        b.entry_count(),
    );
    let t = Instant::now();
    let ca = a.compact(0).expect("compact");
    let compact_ms = t.elapsed().as_secs_f64() * 1000.0;
    // The next cycle asks the server to drop the same versions.
    let t = Instant::now();
    cycle(&mut a, &dir, &ra);
    let forget_cycle_ms = t.elapsed().as_secs_f64() * 1000.0;
    let cb = b.compact(0).expect("compact");
    cycle(&mut b, &bvault, &rb);
    // Nothing on disk changed, and both devices still agree.
    let after_a = cycle(&mut a, &dir, &ra);
    let after_b = cycle(&mut b, &bvault, &rb);
    assert_eq!(after_a.local_changes + after_a.written.len(), 0);
    assert_eq!(after_b.local_changes + after_b.written.len(), 0);
    let same = notes.iter().all(|p| {
        let rel = p.strip_prefix(&dir).unwrap();
        fs::read(p).ok() == fs::read(bvault.join(rel)).ok()
    });
    let mb = |b: u64| b as f64 / 1e6;
    let v = serde_json::json!({
        "notes": notes.len(),
        "files_synced": files,
        "rounds": rounds,
        "share_edited_per_round": share,
        "edits": edited,
        "before": {
            "device_a_log_mb": mb(before.0), "device_b_log_mb": mb(before.1),
            "server_mb": mb(before.2), "entries_a": before.3, "entries_b": before.4,
        },
        "after": {
            "device_a_log_mb": mb(log("a")), "device_b_log_mb": mb(log("b")),
            "server_mb": mb(server_log()), "entries_a": a.entry_count(), "entries_b": b.entry_count(),
        },
        "removed_a": ca.removed,
        "removed_b": cb.removed,
        "compact_a_ms": compact_ms,
        "cycle_with_forget_ms": forget_cycle_ms,
        "devices_agree_after": same,
    });
    server.stop();
    let _ = fs::remove_dir_all(&work);
    v
}

fn walk_first_note(dir: &Path) -> String {
    let mut stack = vec![dir.to_path_buf()];
    let mut best: Option<String> = None;
    while let Some(d) = stack.pop() {
        for e in fs::read_dir(&d).unwrap().flatten() {
            let p = e.path();
            let name = e.file_name().to_string_lossy().to_string();
            if name.starts_with('.') {
                continue;
            }
            if p.is_dir() {
                stack.push(p);
            } else if name.ends_with(".md") {
                let rel = p
                    .strip_prefix(dir)
                    .unwrap()
                    .to_string_lossy()
                    .replace('\\', "/");
                if best.as_ref().is_none_or(|b| rel < *b) {
                    best = Some(rel);
                }
            }
        }
    }
    best.expect("no note in the vault")
}

fn walk_size(dir: &Path) -> u64 {
    let mut total = 0;
    let mut stack = vec![dir.to_path_buf()];
    while let Some(d) = stack.pop() {
        for e in fs::read_dir(&d).into_iter().flatten().flatten() {
            let p = e.path();
            if p.is_dir() {
                stack.push(p);
            } else {
                total += e.metadata().map(|m| m.len()).unwrap_or(0);
            }
        }
    }
    total
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let cmd = args.get(1).map(|s| s.as_str()).unwrap_or("help");
    match cmd {
        "gen" => {
            let n: usize = arg(&args, "--notes")
                .and_then(|v| v.parse().ok())
                .unwrap_or(1000);
            let seed: u64 = arg(&args, "--seed")
                .and_then(|v| v.parse().ok())
                .unwrap_or(42);
            let out =
                PathBuf::from(arg(&args, "--out").unwrap_or_else(|| format!("/tmp/vault-{n}")));
            let t = Instant::now();
            let m = generate(n, seed, &out).expect("generate");
            eprintln!("generated in {:.1}s", t.elapsed().as_secs_f64());
            println!("{}", serde_json::to_string_pretty(&m).unwrap());
        }
        "sync" => {
            let runs: usize = arg(&args, "--runs")
                .and_then(|v| v.parse().ok())
                .unwrap_or(5);
            let v = bench_sync(Path::new(&args[2]), runs);
            println!("{}", serde_json::to_string_pretty(&v).unwrap());
        }
        "compact" => {
            let rounds = arg(&args, "--rounds")
                .and_then(|v| v.parse().ok())
                .unwrap_or(3);
            let share = arg(&args, "--share")
                .and_then(|v| v.parse().ok())
                .unwrap_or(0.2);
            let v = bench_compact(Path::new(&args[2]), rounds, share);
            println!("{}", serde_json::to_string_pretty(&v).unwrap());
        }
        "index" => {
            let (_, v) = bench_index(Path::new(&args[2]), index_runs(&args));
            println!("{}", serde_json::to_string_pretty(&v).unwrap());
        }
        "search" | "all" => {
            let runs: usize = arg(&args, "--runs")
                .and_then(|v| v.parse().ok())
                .unwrap_or(10);
            let (idx, iv) = bench_index(Path::new(&args[2]), index_runs(&args));
            let sv = bench_search(&idx, runs);
            let tv = bench_tql(&idx, runs);
            let wv = bench_switcher(&idx, runs);
            println!(
                "{}",
                serde_json::to_string_pretty(
                    &serde_json::json!({"index": iv, "search": sv, "tql": tv, "switcher": wv})
                )
                .unwrap()
            );
        }
        "tql" => {
            // tessella-bench tql DIR "QUERY" [QUERY…]: times ad-hoc queries.
            let (idx, _) = bench_index(Path::new(&args[2]), 1);
            let env = tessella_core::tql::Env {
                origin: String::new(),
                now_ms: 1_797_000_000_000,
                utc_offset_min: 0,
                max_rows: 5000,
            };
            for q in &args[3..] {
                let parsed = tessella_core::tql::parse_tql(q).expect("tql");
                let mut times = Vec::new();
                let mut total = 0;
                for _ in 0..5 {
                    let t = Instant::now();
                    total = tessella_core::tql::run(&idx, &parsed, &env)
                        .expect("run")
                        .total;
                    times.push(t.elapsed().as_secs_f64() * 1000.0);
                }
                println!("{:8.1} ms {total:>7}  {q}", median(&mut times));
            }
        }
        "graph" => {
            // Building the graph sent to the graph view, global and local.
            let (idx, _) = bench_index(Path::new(&args[2]), 1);
            let mut rows = Vec::new();
            let center = idx
                .note_paths()
                .first()
                .map(|s| s.to_string())
                .unwrap_or_default();
            let cases: Vec<(&str, tessella_core::graph::GraphOptions)> = vec![
                ("global", Default::default()),
                (
                    "global + tags + unresolved",
                    tessella_core::graph::GraphOptions {
                        tags: true,
                        unresolved: true,
                        ..Default::default()
                    },
                ),
                (
                    "local depth 2",
                    tessella_core::graph::GraphOptions {
                        local: Some(tessella_core::graph::LocalOptions {
                            path: center.clone(),
                            depth: 2,
                            ..Default::default()
                        }),
                        ..Default::default()
                    },
                ),
            ];
            for (name, opts) in cases {
                let mut times = Vec::new();
                let mut json_times = Vec::new();
                let (mut nodes, mut edges, mut bytes) = (0, 0, 0);
                for _ in 0..5 {
                    let t = Instant::now();
                    let g = tessella_core::graph::build(&idx, &opts).expect("graph");
                    times.push(t.elapsed().as_secs_f64() * 1000.0);
                    let t = Instant::now();
                    let j = serde_json::to_string(&g).unwrap();
                    json_times.push(t.elapsed().as_secs_f64() * 1000.0);
                    (nodes, edges, bytes) = (g.len(), g.edges.len() / 2, j.len());
                }
                rows.push(serde_json::json!({"case": name, "nodes": nodes, "edges": edges,
                    "build_median_ms": median(&mut times), "json_median_ms": median(&mut json_times), "json_bytes": bytes}));
            }
            println!("{}", serde_json::to_string_pretty(&rows).unwrap());
        }
        "publish" => {
            // Static site export of every note (`--all`), into a fresh folder each
            // run. The site's own scripts are left out: copying them is a constant
            // 7.5 MB that does not depend on the vault.
            let (idx, _) = bench_index(Path::new(&args[2]), 1);
            let runs: usize = arg(&args, "--runs")
                .and_then(|r| r.parse().ok())
                .unwrap_or(3);
            let base =
                std::env::temp_dir().join(format!("tessella-bench-site-{}", std::process::id()));
            let _ = fs::remove_dir_all(&base);
            fs::create_dir_all(&base).unwrap();
            let opts = tessella_core::publish::PublishOptions {
                selection: tessella_core::publish::Selection::All,
                ..Default::default()
            };
            let t = Instant::now();
            let plan = tessella_core::publish::plan(&idx, &opts).expect("plan");
            let plan_ms = t.elapsed().as_secs_f64() * 1000.0;
            let mut times = Vec::new();
            let mut report = None;
            for i in 0..runs {
                let out = base.join(format!("site-{i}"));
                let t = Instant::now();
                let r =
                    tessella_core::publish::export(&idx, &opts, &[], &out, 0, 0).expect("export");
                times.push(t.elapsed().as_secs_f64() * 1000.0);
                report = Some(r);
            }
            let _ = fs::remove_dir_all(&base);
            let r = report.expect("at least one run");
            println!(
                "{}",
                serde_json::to_string_pretty(&serde_json::json!({
                    "notes": r.notes, "planned": plan.notes.len(), "plan_ms": plan_ms,
                    "export_median_ms": median(&mut times), "runs": runs,
                    "files": r.files, "bytes": r.bytes, "attachments": r.attachments,
                    "query_blocks": r.query_blocks, "search_cut": r.search_cut, "rss_mb": rss_kb() as f64 / 1024.0,
                }))
                .unwrap()
            );
        }
        "save-cache" => {
            let (idx, mut iv) = bench_index(Path::new(&args[2]), 1);
            let cf = PathBuf::from(arg(&args, "--cache").expect("--cache FILE"));
            let t = Instant::now();
            tessella_core::cache::save(&idx, &cf).expect("save");
            iv["cache_save_ms"] = serde_json::json!(t.elapsed().as_secs_f64() * 1000.0);
            iv["cache_bytes"] = serde_json::json!(fs::metadata(&cf).map(|m| m.len()).unwrap_or(0));
            println!("{}", serde_json::to_string_pretty(&iv).unwrap());
        }
        "open" => {
            // Startup path: load the cache, check every file on disk, re-read changed ones.
            let rss0 = rss_kb();
            let cf = PathBuf::from(arg(&args, "--cache").expect("--cache FILE"));
            let vault = Vault::open(&args[2]).expect("vault");
            let (idx, st) = tessella_core::cache::open(vault, Some(&cf)).expect("open");
            let rss1 = rss_kb();
            let q = query::parse("zxqrareten").unwrap();
            let t = Instant::now();
            let n = query::search(&idx, &q, query::SortOrder::NameAsc, 50).total;
            println!(
                "{}",
                serde_json::to_string_pretty(&serde_json::json!({
                    "stats": st, "notes": idx.note_count(), "rss_mb": rss1 as f64 / 1024.0,
                    "rss_delta_mb": rss1.saturating_sub(rss0) as f64 / 1024.0,
                    "first_search_ms": t.elapsed().as_secs_f64() * 1000.0, "first_search_results": n,
                }))
                .unwrap()
            );
        }
        _ => {
            eprintln!("usage: tessella-bench gen --notes N [--seed S] [--out DIR] | index DIR | search DIR [--runs N] [--index-runs N] | all DIR | save-cache DIR --cache FILE | open DIR --cache FILE | graph DIR | publish DIR [--runs N]");
            std::process::exit(2);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn generator_is_deterministic_and_rare_words_counted() {
        let a = tempfile_dir("a");
        let b = tempfile_dir("b");
        generate(200, 7, &a).unwrap();
        generate(200, 7, &b).unwrap();
        let fa = fs::read_to_string(a.join("d0/d0/d1/Note 000060.md")).unwrap();
        let fb = fs::read_to_string(b.join("d0/d0/d1/Note 000060.md")).unwrap();
        assert_eq!(fa, fb);
        let idx = Index::build(Vault::open(&a).unwrap()).unwrap();
        assert_eq!(idx.note_count(), 200);
        assert_eq!(query::search_paths(&idx, "zxqrareone").unwrap().len(), 1);
        assert_eq!(query::search_paths(&idx, "zxqrareten").unwrap().len(), 10);
        assert_eq!(
            query::search_paths(&idx, "zxqrarehundred").unwrap().len(),
            100
        );
        let _ = fs::remove_dir_all(&a);
        let _ = fs::remove_dir_all(&b);
    }

    fn tempfile_dir(tag: &str) -> PathBuf {
        let p =
            std::env::temp_dir().join(format!("tessella-gen-test-{tag}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&p);
        p
    }
}
