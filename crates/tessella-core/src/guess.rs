//! First-open defaults read from how an existing vault is laid out, so that a
//! vault made by another app works at once: its templates folder, the folder
//! and template of its daily notes, and the folder where its pictures go.
//!
//! Only file and folder names are looked at; no app's own settings are read.

use std::collections::HashMap;

/// What the layout of a vault suggests. `None`: nothing clear, keep the default.
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct Guess {
    pub templates_folder: Option<String>,
    pub daily_folder: Option<String>,
    pub daily_template: Option<String>,
    pub attachments_folder: Option<String>,
}

/// Folder names that people give to templates, in a few languages.
const TEMPLATE_NAMES: &[&str] = &[
    "templates",
    "template",
    "_templates",
    "modèles",
    "modeles",
    "modèle",
    "modele",
    "vorlagen",
    "plantillas",
    "modelli",
    "sjablonen",
    "szablony",
];
/// Names of a daily template inside the templates folder.
const DAILY_NAMES: &[&str] = &[
    "daily",
    "daily note",
    "daily notes",
    "daily template",
    "day",
    "journal",
    "quotidien",
    "quotidienne",
    "note quotidienne",
    "jour",
    "journalier",
    "täglich",
    "tagebuch",
    "diario",
];
/// Folder names that people give to attachments.
const ATTACH_NAMES: &[&str] = &[
    "attachments",
    "attachment",
    "assets",
    "images",
    "img",
    "media",
    "files",
    "pièces jointes",
    "pieces jointes",
    "_resources",
    "resources",
];

fn parent(path: &str) -> &str {
    path.rfind('/').map(|i| &path[..i]).unwrap_or("")
}

fn last(path: &str) -> &str {
    path.rsplit('/').next().unwrap_or(path)
}

fn stem(path: &str) -> &str {
    let name = last(path);
    name.rfind('.').map(|i| &name[..i]).unwrap_or(name)
}

fn is_date(s: &str) -> bool {
    let b = s.as_bytes();
    b.len() == 10
        && b[4] == b'-'
        && b[7] == b'-'
        && b.iter()
            .enumerate()
            .all(|(i, c)| i == 4 || i == 7 || c.is_ascii_digit())
}

/// `files`: (vault path, is a note, is a picture); `folders`: every folder.
pub fn guess(files: &[(&str, bool, bool)], folders: &[&str]) -> Guess {
    let mut g = Guess::default();
    // Templates: the shallowest folder with a known name.
    let mut named: Vec<&str> = folders
        .iter()
        .copied()
        .filter(|f| TEMPLATE_NAMES.contains(&last(f).to_lowercase().as_str()))
        .collect();
    named.sort_by_key(|f| (f.matches('/').count(), f.to_string()));
    g.templates_folder = named.first().map(|f| f.to_string());

    // Daily notes: the folder holding most notes named like 2026-12-16.
    let mut days: HashMap<&str, usize> = HashMap::new();
    for (p, note, _) in files {
        if *note && is_date(stem(p)) {
            *days.entry(parent(p)).or_default() += 1;
        }
    }
    let mut best: Vec<(&str, usize)> = days.into_iter().collect();
    best.sort_by(|a, b| b.1.cmp(&a.1).then(a.0.cmp(b.0)));
    if let Some((dir, n)) = best.first() {
        if *n >= 2 || best.len() == 1 {
            g.daily_folder = Some(dir.to_string());
        }
    }
    if let Some(t) = &g.templates_folder {
        let prefix = format!("{t}/");
        g.daily_template = files
            .iter()
            .filter(|(p, note, _)| *note && p.starts_with(&prefix))
            .map(|(p, _, _)| *p)
            .filter(|p| DAILY_NAMES.contains(&stem(p).to_lowercase().as_str()))
            .min_by_key(|p| (p.matches('/').count(), p.to_string()))
            .map(|p| p.to_string());
    }

    // Attachments: a folder with a known name that holds pictures and no notes.
    let mut with_notes: HashMap<&str, bool> = HashMap::new();
    let mut pictures: HashMap<&str, usize> = HashMap::new();
    for (p, note, picture) in files {
        if *note {
            with_notes.insert(parent(p), true);
        }
        if *picture {
            *pictures.entry(parent(p)).or_default() += 1;
        }
    }
    let mut att: Vec<(&str, usize)> = pictures
        .into_iter()
        .filter(|(d, _)| {
            !d.is_empty()
                && !with_notes.contains_key(d)
                && ATTACH_NAMES.contains(&last(d).to_lowercase().as_str())
        })
        .collect();
    att.sort_by(|a, b| b.1.cmp(&a.1).then(a.0.cmp(b.0)));
    g.attachments_folder = att.first().map(|(d, _)| d.to_string());
    g
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_an_obsidian_like_layout() {
        let files = [
            ("Accueil.md", true, false),
            ("Journal/2026-12-14.md", true, false),
            ("Journal/2026-12-15.md", true, false),
            ("Archive/2025-01-01.md", true, false),
            ("Modèles/Quotidien.md", true, false),
            ("Modèles/Réunion.md", true, false),
            ("Images/carte.png", false, true),
            ("Images/plan.jpg", false, true),
            ("Projets/schéma.png", false, true),
        ];
        let folders = ["Archive", "Images", "Journal", "Modèles", "Projets"];
        let g = guess(&files, &folders);
        assert_eq!(g.templates_folder.as_deref(), Some("Modèles"));
        assert_eq!(g.daily_folder.as_deref(), Some("Journal"));
        assert_eq!(g.daily_template.as_deref(), Some("Modèles/Quotidien.md"));
        assert_eq!(g.attachments_folder.as_deref(), Some("Images"));
    }

    #[test]
    fn says_nothing_when_unclear() {
        let files = [
            ("a.md", true, false),
            ("Projets/b.md", true, false),
            ("Projets/c.png", false, true),
            ("2026-01-01 notes.md", true, false),
        ];
        let g = guess(&files, &["Projets"]);
        assert_eq!(g, Guess::default());
    }

    #[test]
    fn daily_notes_at_the_root_and_nested_templates() {
        let files = [
            ("2026-12-14.md", true, false),
            ("2026-12-15.md", true, false),
            ("Système/Templates/Daily.md", true, false),
            ("Images/x.png", false, true),
            ("Images/note.md", true, false),
        ];
        let g = guess(&files, &["Images", "Système", "Système/Templates"]);
        assert_eq!(g.daily_folder.as_deref(), Some(""));
        assert_eq!(g.templates_folder.as_deref(), Some("Système/Templates"));
        assert_eq!(
            g.daily_template.as_deref(),
            Some("Système/Templates/Daily.md")
        );
        assert_eq!(
            g.attachments_folder, None,
            "a folder with notes is not an attachments folder"
        );
    }
}
