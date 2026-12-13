//! Saved views: a `.tql` file holds one or more TQL queries, each shown as a
//! table, cards, a list, a kanban board or a calendar.
//!
//! ```text
//! // view: kanban
//! // name: Projets
//! // columns: à faire, en cours, fini
//! TABLE échéance FROM #projet GROUP BY statut
//! ---
//! // view: cards
//! TABLE couverture, auteur FROM "Lectures"
//! ```
//!
//! Options are TQL comments (`// clé: valeur`) placed before the query, so a
//! view's text is still a query that runs as is in a ```` ```tql ```` block.
//! Views are separated by a line holding only `---`.

use serde::Serialize;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum ViewKind {
    Table,
    Cards,
    List,
    Kanban,
    Calendar,
}

impl ViewKind {
    pub fn from_name(s: &str) -> Option<ViewKind> {
        Some(match s.trim().to_lowercase().as_str() {
            "table" | "tableau" => ViewKind::Table,
            "cards" | "cartes" | "card" | "carte" => ViewKind::Cards,
            "list" | "liste" => ViewKind::List,
            "kanban" | "board" | "tableau kanban" => ViewKind::Kanban,
            "calendar" | "calendrier" => ViewKind::Calendar,
            _ => return None,
        })
    }
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct View {
    pub name: String,
    /// `None`: shown the way the query asks (table, list or tasks).
    pub kind: Option<ViewKind>,
    /// TQL text, options included. Empty when `error` is set.
    pub query: String,
    /// Kanban: column order, a column being shown even when empty. An empty
    /// string stands for notes without a value.
    pub columns: Vec<String>,
    /// Calendar: the column holding each row's date.
    pub date: Option<String>,
    /// Cards: the column holding a cover picture.
    pub cover: Option<String>,
    /// Things the view could not use, said in plain words.
    pub warnings: Vec<String>,
    /// Set when the view cannot be shown at all.
    pub error: Option<String>,
}

impl View {
    pub fn new(name: impl Into<String>, query: impl Into<String>) -> View {
        View {
            name: name.into(),
            kind: None,
            query: query.into(),
            columns: Vec::new(),
            date: None,
            cover: None,
            warnings: Vec::new(),
            error: None,
        }
    }
}

/// Reads the `// key: value` lines before a query.
pub fn parse_view(src: &str, default_name: &str) -> View {
    let mut v = View::new(default_name, src.trim());
    for line in src.lines() {
        let t = line.trim();
        if t.is_empty() {
            continue;
        }
        let Some(c) = t.strip_prefix("//") else {
            break;
        };
        let Some((key, value)) = c.split_once(':') else {
            continue;
        };
        let value = value.trim();
        match key.trim().to_lowercase().as_str() {
            "view" | "vue" => match ViewKind::from_name(value) {
                Some(k) => v.kind = Some(k),
                None => v
                    .warnings
                    .push(format!("unknown view “{value}”, shown as the query asks")),
            },
            "name" | "nom" => v.name = value.to_string(),
            "columns" | "colonnes" => {
                v.columns = value
                    .split(',')
                    .map(|c| {
                        let c = c.trim();
                        if c == "-"
                            || c.eq_ignore_ascii_case("(none)")
                            || c.eq_ignore_ascii_case("(vide)")
                        {
                            String::new()
                        } else {
                            c.to_string()
                        }
                    })
                    .collect();
                v.columns.dedup();
            }
            "date" => v.date = Some(value.to_string()),
            "cover" | "image" | "couverture" => v.cover = Some(value.to_string()),
            // A comment, not an option.
            _ => {}
        }
    }
    v
}

/// Splits a `.tql` file into its views (a line holding only `---` separates
/// them). An empty file gives no view.
pub fn parse_views(src: &str, file_name: &str) -> Vec<View> {
    let mut parts: Vec<String> = vec![String::new()];
    for line in src.lines() {
        if line.trim() == "---" {
            parts.push(String::new());
        } else {
            let last = parts.last_mut().expect("never empty");
            last.push_str(line);
            last.push('\n');
        }
    }
    let parts: Vec<String> = parts.into_iter().filter(|p| !p.trim().is_empty()).collect();
    let many = parts.len() > 1;
    parts
        .iter()
        .enumerate()
        .map(|(i, p)| {
            let name = if many {
                format!("{file_name} {}", i + 1)
            } else {
                file_name.to_string()
            };
            parse_view(p, &name)
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn options_and_several_views() {
        let src = "// view: kanban\n// name: Projets\n// columns: à faire, en cours, -, fini\n// a plain comment\nTABLE échéance FROM #projet GROUP BY statut\n---\n\n// vue : cartes\n// couverture: image\nTABLE image\n---\n";
        let v = parse_views(src, "Suivi");
        assert_eq!(v.len(), 2);
        assert_eq!(v[0].name, "Projets");
        assert_eq!(v[0].kind, Some(ViewKind::Kanban));
        assert_eq!(v[0].columns, vec!["à faire", "en cours", "", "fini"]);
        assert!(v[0].query.ends_with("GROUP BY statut"));
        assert!(v[0].warnings.is_empty());
        assert_eq!(v[1].name, "Suivi 2");
        assert_eq!(v[1].kind, Some(ViewKind::Cards));
        assert_eq!(v[1].cover.as_deref(), Some("image"));
        // Options stop at the query; a later comment is part of it.
        let one = parse_view("TABLE a\n// view: cards\n", "x");
        assert_eq!(one.kind, None);
        let bad = parse_view("// view: mosaic\nLIST", "x");
        assert_eq!(bad.kind, None);
        assert_eq!(bad.warnings.len(), 1);
        assert!(parse_views("  \n---\n", "x").is_empty());
        assert_eq!(parse_views("LIST", "Seul")[0].name, "Seul");
    }
}
