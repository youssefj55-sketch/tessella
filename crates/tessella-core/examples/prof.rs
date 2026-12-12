//! Rough per-stage timing of note analysis on a vault folder (developer tool).
use std::time::Instant;
use tessella_core::{index, normalize, parse};

fn main() {
    let dir = std::env::args().nth(1).expect("vault dir");
    let mut texts = Vec::new();
    for e in walkdir::WalkDir::new(&dir).into_iter().flatten() {
        if e.path().extension().map(|x| x == "md").unwrap_or(false) {
            texts.push(std::fs::read_to_string(e.path()).unwrap());
            if texts.len() == 5000 {
                break;
            }
        }
    }
    let bytes: usize = texts.iter().map(|t| t.len()).sum();
    let t = Instant::now();
    for x in &texts {
        std::hint::black_box(parse::parse(x));
    }
    let p = t.elapsed();
    let t = Instant::now();
    for x in &texts {
        std::hint::black_box(normalize::fold(x));
    }
    let f = t.elapsed();
    let t = Instant::now();
    for x in &texts {
        let fx = normalize::fold(x);
        let mut w: Vec<&str> = normalize::words(&fx).collect();
        w.sort_unstable();
        w.dedup();
        std::hint::black_box(w);
    }
    let w = t.elapsed();
    let t = Instant::now();
    for x in &texts {
        std::hint::black_box(index::analyze(x));
    }
    let a = t.elapsed();
    let mb = bytes as f64 / 1e6;
    println!(
        "{} notes {:.1} MB: parse {:?} ({:.0} MB/s) fold {:?} words {:?} analyze {:?}",
        texts.len(),
        mb,
        p,
        mb / p.as_secs_f64(),
        f,
        w,
        a
    );
}
