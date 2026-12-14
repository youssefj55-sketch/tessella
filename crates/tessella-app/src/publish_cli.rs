//! `tessella publish VAULT OUT`: export a site without opening a window,
//! for scripts and continuous integration.

use std::path::{Path, PathBuf};

use tessella_core::publish::{self, Asset, PublishOptions, Report, Selection};
use tessella_core::vault::Vault;
use tessella_core::{cache, history, Error};

pub const HELP: &str = "Usage: tessella publish [OPTION]... VAULT OUT

Export the notes of VAULT chosen for publication as a static web site in
the folder OUT (created, or replaced if an earlier export made it). By
default only notes with the property `publish: true` are exported.

      --all              every note, except those with `publish: false`
      --filter QUERY     only notes matching QUERY (search syntax)
      --title TEXT       name of the site (default: the vault's folder name)
      --home NOTE        note shown as the home page
      --lang fr|en       language of the site's own words (default: en)
      --base-url URL     public address of the site, for sitemap.xml
      --utc-offset MIN   time zone of today() in queries, minutes east of UTC
      --no-search        leave out the search box
      --no-graph         leave out the graph
      --no-backlinks     leave out the links to each note
      --no-properties    leave out the properties of each note
  -h, --help             show this help and exit
";

#[derive(Debug, Clone, PartialEq)]
pub struct Args {
    pub vault: PathBuf,
    pub out: PathBuf,
    pub opts: PublishOptions,
    pub utc_offset_min: i32,
}

#[derive(Debug, PartialEq)]
pub enum Parsed {
    Run(Box<Args>),
    Help,
    Error(String),
}

/// Parses the words after `publish`.
pub fn parse(words: &[String]) -> Parsed {
    let mut opts = PublishOptions::default();
    let mut utc = 0i32;
    let mut pos: Vec<&String> = Vec::new();
    let mut it = words.iter();
    while let Some(w) = it.next() {
        let mut value = |name: &str| -> Result<String, String> {
            it.next()
                .cloned()
                .ok_or_else(|| format!("option '{name}' needs a value"))
        };
        let r: Result<(), String> = match w.as_str() {
            "-h" | "--help" => return Parsed::Help,
            "--all" => {
                opts.selection = Selection::All;
                Ok(())
            }
            "--filter" => value(w).map(|v| opts.filter = v),
            "--title" => value(w).map(|v| opts.title = v),
            "--home" => value(w).map(|v| opts.home = v),
            "--base-url" => value(w).map(|v| opts.base_url = v),
            "--lang" => value(w).and_then(|v| match v.as_str() {
                "fr" | "en" => {
                    opts.lang = v;
                    Ok(())
                }
                _ => Err(format!("unknown language '{v}' (fr or en)")),
            }),
            "--utc-offset" => value(w).and_then(|v| {
                v.parse::<i32>()
                    .ok()
                    .filter(|m| m.abs() <= 16 * 60)
                    .map(|m| utc = m)
                    .ok_or_else(|| format!("bad offset '{v}' (minutes, -960 to 960)"))
            }),
            "--no-search" => {
                opts.search = false;
                Ok(())
            }
            "--no-graph" => {
                opts.graph = false;
                Ok(())
            }
            "--no-backlinks" => {
                opts.backlinks = false;
                Ok(())
            }
            "--no-properties" => {
                opts.properties = false;
                Ok(())
            }
            "--" => {
                pos.extend(it.by_ref());
                Ok(())
            }
            o if o.starts_with('-') && o.len() > 1 => Err(format!("unknown option '{o}'")),
            _ => {
                pos.push(w);
                Ok(())
            }
        };
        if let Err(e) = r {
            return Parsed::Error(e);
        }
    }
    match pos.as_slice() {
        [v, o] => Parsed::Run(Box::new(Args {
            vault: PathBuf::from(v),
            out: PathBuf::from(o),
            opts,
            utc_offset_min: utc,
        })),
        _ => Parsed::Error("expected a vault folder and an output folder".into()),
    }
}

pub fn assets(files: &[(&str, &[u8])]) -> Vec<Asset> {
    files
        .iter()
        .map(|(p, d)| Asset {
            path: (*p).to_string(),
            data: d.to_vec(),
        })
        .collect()
}

/// Opens the vault (without touching its cache) and writes the site.
pub fn run(args: &Args, files: &[(&str, &[u8])]) -> Result<Report, Error> {
    if files.is_empty() {
        return Err(Error::Other(
            "this build of Tessella has no site scripts (ui/dist-site was not built)".into(),
        ));
    }
    let vault = Vault::open(&args.vault)?;
    let (idx, _) = cache::open(vault, None::<&Path>)?;
    publish::export(
        &idx,
        &args.opts,
        &assets(files),
        &args.out,
        history::now_ms() as i64,
        args.utc_offset_min,
    )
}

pub fn describe(r: &Report) -> String {
    let n = |k: usize, one: &str, many: &str| format!("{k} {}", if k == 1 { one } else { many });
    let mut s = format!(
        "Published {} and {} to {} ({}, {:.1} MB).",
        n(r.notes, "note", "notes"),
        n(r.attachments, "attachment", "attachments"),
        r.out_dir,
        n(r.files, "file", "files"),
        r.bytes as f64 / 1e6
    );
    if r.private_links > 0 {
        s.push_str(&format!(
            "\n{} shown as plain text.",
            n(
                r.private_links,
                "link to an unpublished note is",
                "links to unpublished notes are"
            )
        ));
    }
    if r.unresolved_links > 0 {
        s.push_str(&format!(
            "\n{}.",
            n(
                r.unresolved_links,
                "link points to a note that does not exist",
                "links point to notes that do not exist"
            )
        ));
    }
    if r.query_errors > 0 {
        s.push_str(&format!(
            "\n{} of {} query blocks {}.",
            r.query_errors,
            r.query_blocks,
            if r.query_errors == 1 {
                "has an error"
            } else {
                "have errors"
            }
        ));
    }
    if r.search_cut > 0 {
        s.push_str(&format!(
            "\nThe site is large: past the start of {}, the search finds words by their beginning.",
            n(r.search_cut, "note", "notes")
        ));
    }
    s
}

#[cfg(test)]
mod tests {
    use super::*;

    fn w(v: &[&str]) -> Vec<String> {
        v.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn parses_options() {
        let Parsed::Run(a) = parse(&w(&[
            "--all",
            "--filter",
            "tag:#x",
            "--title",
            "My notes",
            "--home",
            "Start",
            "--lang",
            "fr",
            "--base-url",
            "https://e.org",
            "--utc-offset",
            "60",
            "--no-search",
            "--no-graph",
            "--no-backlinks",
            "--no-properties",
            "v",
            "--",
            "-out",
        ])) else {
            panic!("should parse");
        };
        assert_eq!(a.vault, PathBuf::from("v"));
        assert_eq!(a.out, PathBuf::from("-out"));
        assert_eq!(a.opts.selection, Selection::All);
        assert_eq!(a.opts.filter, "tag:#x");
        assert_eq!(a.opts.title, "My notes");
        assert_eq!(a.opts.home, "Start");
        assert_eq!(a.opts.lang, "fr");
        assert_eq!(a.opts.base_url, "https://e.org");
        assert_eq!(a.utc_offset_min, 60);
        assert!(!a.opts.search && !a.opts.graph && !a.opts.backlinks && !a.opts.properties);
        assert_eq!(parse(&w(&["-h"])), Parsed::Help);
        for bad in [
            &["v"][..],
            &["v", "o", "x"],
            &["--lang", "de", "v", "o"],
            &["--utc-offset", "9999", "v", "o"],
            &["--title"],
            &["--wat", "v", "o"],
        ] {
            assert!(matches!(parse(&w(bad)), Parsed::Error(_)), "{bad:?}");
        }
    }

    #[test]
    fn runs_an_export() {
        let d = tempfile::tempdir().unwrap();
        let v = d.path().join("vault");
        std::fs::create_dir_all(&v).unwrap();
        std::fs::write(v.join("A.md"), "---\npublish: true\n---\n# A\n[[B]]").unwrap();
        std::fs::write(v.join("B.md"), "private").unwrap();
        let args = Args {
            vault: v.clone(),
            out: d.path().join("site"),
            opts: PublishOptions::default(),
            utc_offset_min: 0,
        };
        assert!(run(&args, &[]).is_err());
        let r = run(&args, &[("site.js", b"//")]).unwrap();
        assert_eq!(r.notes, 1);
        assert!(d.path().join("site/A.html").exists());
        assert!(d.path().join("site/_site/site.js").exists());
        let text = describe(&r);
        assert!(text.contains("Published 1 note and"));
        assert!(text.contains("1 link to an unpublished note is shown as plain text."));
        // The vault was only read.
        let names: Vec<_> = std::fs::read_dir(&v)
            .unwrap()
            .map(|e| e.unwrap().file_name())
            .collect();
        assert_eq!(names.len(), 2);
    }
}
