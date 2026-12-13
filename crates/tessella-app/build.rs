use std::fmt::Write as _;
use std::path::{Path, PathBuf};

fn main() {
    site_assets();
    tauri_build::build()
}

/// Embeds the scripts and style of published sites (built by `pnpm build`
/// into ui/dist-site) so that the binary alone can export a site.
fn site_assets() {
    let manifest = PathBuf::from(std::env::var("CARGO_MANIFEST_DIR").expect("cargo sets it"));
    let dir = manifest.join("../../ui/dist-site");
    println!("cargo:rerun-if-changed={}", dir.display());
    let mut files = Vec::new();
    if dir.is_dir() {
        collect(&dir, &dir, &mut files);
    } else {
        println!(
            "cargo:warning=ui/dist-site is missing: run `pnpm build` in ui/ so that exported sites get their scripts"
        );
    }
    files.sort();
    let mut out = String::from("pub static SITE_ASSETS: &[(&str, &[u8])] = &[\n");
    for (rel, abs) in &files {
        println!("cargo:rerun-if-changed={}", abs.display());
        let _ = writeln!(
            out,
            "    ({rel:?}, include_bytes!({:?})),",
            abs.display().to_string()
        );
    }
    out.push_str("];\n");
    let dest =
        PathBuf::from(std::env::var("OUT_DIR").expect("cargo sets it")).join("site_assets.rs");
    std::fs::write(dest, out).expect("write site_assets.rs");
}

fn collect(root: &Path, dir: &Path, out: &mut Vec<(String, PathBuf)>) {
    let Ok(rd) = std::fs::read_dir(dir) else {
        return;
    };
    for e in rd.flatten() {
        let p = e.path();
        if p.is_dir() {
            collect(root, &p, out);
        } else if let Ok(rel) = p.strip_prefix(root) {
            let abs = p.canonicalize().unwrap_or(p.clone());
            out.push((rel.to_string_lossy().replace('\\', "/"), abs));
        }
    }
}
