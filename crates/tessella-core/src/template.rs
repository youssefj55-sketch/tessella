//! Note templates: `{{title}}`, `{{date}}`, `{{time}}`, `{{date:FORMAT}}`,
//! date offsets (`{{date+1d:dddd}}`), `{{now:FORMAT}}`, the cursor position
//! (`{{cursor}}`), questions asked when the template is used
//! (`{{prompt:Label}}`, `{{prompt:Label|default}}`, `{{choice:Label|a|b}}`),
//! and links to the previous and next periodic note (`{{previous}}`,
//! `{{next}}`). Anything else between braces is left untouched. Nothing is
//! ever executed.
//!
//! Inserting a template into a note merges its properties into the note's
//! frontmatter (keys already there win) and puts the body at the cursor.

use std::collections::HashMap;

use serde::{Deserialize, Serialize};

use crate::periodic::{format, Date, Locale, Time};

/// A question a template asks before it is used.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Prompt {
    pub label: String,
    pub default: String,
    /// Empty for free text.
    pub choices: Vec<String>,
}

/// What the variables stand for.
pub struct Context<'a> {
    /// Name of the note being written, without `.md`.
    pub title: &'a str,
    /// The note's date: its period start for a periodic note, else today.
    pub date: Date,
    pub today: Date,
    pub now: Time,
    pub locale: Locale,
    pub date_format: &'a str,
    pub time_format: &'a str,
    /// Link targets (note names) of the previous and next periodic notes.
    pub previous: Option<String>,
    pub next: Option<String>,
    /// Answers to the prompts, by label.
    pub answers: &'a HashMap<String, String>,
}

/// A filled-in template.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Rendered {
    pub text: String,
    /// Where `{{cursor}}` was, in UTF-16 code units (editor positions).
    pub cursor: Option<usize>,
}

/// `{{ … }}` spans: (start, end, inner text).
fn spans(tpl: &str) -> impl Iterator<Item = (usize, usize, &str)> {
    let mut from = 0;
    std::iter::from_fn(move || loop {
        let open = tpl[from..].find("{{")? + from;
        let close = tpl[open + 2..].find("}}")? + open + 2;
        let inner = &tpl[open + 2..close];
        if inner.contains('\n') || inner.contains("{{") {
            from = open + 2;
            continue;
        }
        from = close + 2;
        return Some((open, close + 2, inner.trim()));
    })
}

fn split_name(inner: &str) -> (String, &str) {
    match inner.find(':') {
        Some(i) => (inner[..i].trim().to_lowercase(), inner[i + 1..].trim()),
        None => (inner.to_lowercase(), ""),
    }
}

fn prompt_of(name: &str, arg: &str) -> Option<Prompt> {
    let mut parts = arg.split('|').map(str::trim);
    let label = parts.next().filter(|l| !l.is_empty())?.to_string();
    match name {
        "prompt" => Some(Prompt {
            label,
            default: parts.collect::<Vec<_>>().join("|"),
            choices: Vec::new(),
        }),
        "choice" => {
            let choices: Vec<String> = parts.filter(|c| !c.is_empty()).map(String::from).collect();
            (!choices.is_empty()).then(|| Prompt {
                label,
                default: choices[0].clone(),
                choices,
            })
        }
        _ => None,
    }
}

/// The questions a template asks, in order, each once.
pub fn prompts(tpl: &str) -> Vec<Prompt> {
    let mut out: Vec<Prompt> = Vec::new();
    for (_, _, inner) in spans(tpl) {
        let (name, arg) = split_name(inner);
        if let Some(p) = prompt_of(&name, arg) {
            if !out.iter().any(|q| q.label == p.label) {
                out.push(p);
            }
        }
    }
    out
}

/// `date`, `date+3d`, `date-1w`… → day offset applied to `base`.
fn offset_date(name: &str, base: Date) -> Option<Date> {
    let rest = name.strip_prefix("date")?;
    if rest.is_empty() {
        return Some(base);
    }
    let (sign, rest) = match rest.as_bytes()[0] {
        b'+' => (1, &rest[1..]),
        b'-' => (-1, &rest[1..]),
        _ => return None,
    };
    let unit_at = rest.find(|c: char| !c.is_ascii_digit())?;
    let n: i64 = rest[..unit_at].parse().ok()?;
    let n = n * sign;
    Some(match &rest[unit_at..] {
        "d" | "j" => base.add_days(n),
        "w" | "sem" => base.add_days(7 * n),
        "m" | "mo" | "mois" => base.add_months(n),
        "y" | "a" | "an" => base.add_months(12 * n),
        _ => return None,
    })
}

fn utf16_len(s: &str) -> usize {
    s.encode_utf16().count()
}

/// Fills in a template.
pub fn render(tpl: &str, ctx: &Context) -> Rendered {
    let mut out = String::with_capacity(tpl.len());
    let mut cursor = None;
    let mut last = 0;
    for (start, end, inner) in spans(tpl) {
        let (name, arg) = split_name(inner);
        let value = match name.as_str() {
            "title" => Some(ctx.title.to_string()),
            "time" => Some(format(
                if arg.is_empty() { ctx.time_format } else { arg },
                ctx.today,
                ctx.now,
                ctx.locale,
            )),
            "now" => Some(format(
                if arg.is_empty() {
                    "YYYY-MM-DD HH:mm"
                } else {
                    arg
                },
                ctx.today,
                ctx.now,
                ctx.locale,
            )),
            "cursor" => {
                out.push_str(&tpl[last..start]);
                last = end;
                if cursor.is_none() {
                    cursor = Some(out.len());
                }
                continue;
            }
            "previous" | "next" => {
                let target = if name == "previous" {
                    &ctx.previous
                } else {
                    &ctx.next
                };
                target.as_ref().map(|t| format!("[[{t}]]"))
            }
            "prompt" | "choice" => prompt_of(&name, arg)
                .map(|p| ctx.answers.get(&p.label).cloned().unwrap_or(p.default)),
            _ => offset_date(&name, ctx.date).map(|d| {
                format(
                    if arg.is_empty() { ctx.date_format } else { arg },
                    d,
                    ctx.now,
                    ctx.locale,
                )
            }),
        };
        if let Some(v) = value {
            out.push_str(&tpl[last..start]);
            out.push_str(&v);
            last = end;
        }
    }
    out.push_str(&tpl[last..]);
    let cursor = cursor.map(|c| utf16_len(&out[..c]));
    Rendered { text: out, cursor }
}

/// Byte range of the frontmatter block (`---` … `---` line included) and of
/// its YAML body.
fn frontmatter(text: &str) -> Option<(usize, std::ops::Range<usize>)> {
    let first_end = text.find('\n')?;
    if text[..first_end].trim_end() != "---" {
        return None;
    }
    let body_start = first_end + 1;
    let mut pos = body_start;
    while pos <= text.len() {
        let line_end = text[pos..].find('\n').map_or(text.len(), |i| pos + i);
        let line = text[pos..line_end].trim_end();
        if line == "---" || line == "..." {
            let block_end = (line_end + 1).min(text.len());
            return Some((block_end, body_start..pos));
        }
        if line_end == text.len() {
            break;
        }
        pos = line_end + 1;
    }
    None
}

/// Top-level YAML entries: (key, raw lines including the trailing newline).
fn entries(yaml: &str) -> Vec<(String, String)> {
    let mut out: Vec<(String, String)> = Vec::new();
    for line in yaml.split_inclusive('\n') {
        let starts_entry = !line.starts_with([' ', '\t', '-', '#']) && line.contains(':');
        if starts_entry {
            let key = line[..line.find(':').unwrap()]
                .trim()
                .trim_matches(|c| c == '"' || c == '\'')
                .to_lowercase();
            out.push((key, line.to_string()));
        } else if let Some(last) = out.last_mut() {
            last.1.push_str(line);
        } else if !line.trim().is_empty() {
            out.push((String::new(), line.to_string()));
        }
    }
    out
}

fn utf16_to_byte(s: &str, at: usize) -> usize {
    let mut n = 0;
    for (i, c) in s.char_indices() {
        if n >= at {
            return i;
        }
        n += c.len_utf16();
    }
    s.len()
}

/// Inserts a rendered template into `note` at `at` (UTF-16 offset). The
/// template's properties are added to the note's frontmatter when missing;
/// its body goes at `at`, or just after the frontmatter if `at` is inside
/// it. Returns the new text and the cursor (UTF-16), placed at `{{cursor}}`
/// or after the inserted body.
pub fn insert(note: &str, at: usize, tpl: &Rendered) -> (String, usize) {
    let mut body = tpl.text.as_str();
    let mut cursor_in_body = tpl.cursor.map(|c| utf16_to_byte(&tpl.text, c));
    let mut new_props: Vec<(String, String)> = Vec::new();
    if let Some((end, yaml)) = frontmatter(body) {
        new_props = entries(&body[yaml]);
        cursor_in_body = cursor_in_body.map(|c| c.saturating_sub(end));
        body = &body[end..];
    }
    let mut at = utf16_to_byte(note, at);
    let mut out = String::with_capacity(note.len() + tpl.text.len());
    let mut rest_from = 0;
    match frontmatter(note) {
        Some((end, yaml)) => {
            let have: Vec<String> = entries(&note[yaml.clone()])
                .into_iter()
                .map(|e| e.0)
                .collect();
            out.push_str(&note[..yaml.end]);
            if !out.is_empty() && !out.ends_with('\n') {
                out.push('\n');
            }
            for (k, raw) in &new_props {
                if !k.is_empty() && !have.contains(k) {
                    out.push_str(raw);
                    if !raw.ends_with('\n') {
                        out.push('\n');
                    }
                }
            }
            out.push_str(&note[yaml.end..end]);
            rest_from = end;
            at = at.max(end);
        }
        None if !new_props.is_empty() => {
            out.push_str("---\n");
            for (_, raw) in &new_props {
                out.push_str(raw);
                if !raw.ends_with('\n') {
                    out.push('\n');
                }
            }
            out.push_str("---\n");
        }
        None => {}
    }
    out.push_str(&note[rest_from..at]);
    let body_start = out.len();
    out.push_str(body);
    let cursor = body_start + cursor_in_body.unwrap_or(body.len()).min(body.len());
    out.push_str(&note[at..]);
    let cursor = utf16_len(&out[..cursor]);
    (out, cursor)
}

/// Settings of the core template feature.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct TemplateSettings {
    /// Folder holding the templates; empty = none chosen yet.
    pub folder: String,
    pub date_format: String,
    pub time_format: String,
}

impl Default for TemplateSettings {
    fn default() -> Self {
        TemplateSettings {
            folder: "Templates".into(),
            date_format: "YYYY-MM-DD".into(),
            time_format: "HH:mm".into(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::periodic::{Lang, WeekStart};

    fn ctx(answers: &HashMap<String, String>) -> Context<'_> {
        Context {
            title: "Réunion",
            date: Date::parse_iso("2026-12-14").unwrap(),
            today: Date::parse_iso("2026-12-13").unwrap(),
            now: Time { h: 9, m: 30, s: 0 },
            locale: Locale {
                week_start: WeekStart::Monday,
                lang: Lang::Fr,
            },
            date_format: "YYYY-MM-DD",
            time_format: "HH:mm",
            previous: Some("Journal/2026-12-13".into()),
            next: None,
            answers,
        }
    }

    #[test]
    fn variables() {
        let mut a = HashMap::default();
        a.insert("Lieu".to_string(), "Rabat".to_string());
        let r = render(
            "# {{title}}\n{{date}} {{ time }} {{date:dddd D MMMM}} {{date+1d:DD}} {{date-1m:MM}} \
             {{now:HH[h]mm}}\nlieu: {{prompt:Lieu}} type: {{choice:Type|réunion|appel}} \
             note: {{prompt:Note|rien}}\n{{previous}} {{next}} {{unknown}} {{date+2x}} <% tp.date %>\n{{cursor}}fin{{cursor}}",
            &ctx(&a),
        );
        assert_eq!(
            r.text,
            "# Réunion\n2026-12-14 09:30 lundi 14 décembre 15 11 09h30\nlieu: Rabat type: réunion \
             note: rien\n[[Journal/2026-12-13]] {{next}} {{unknown}} {{date+2x}} <% tp.date %>\nfin"
        );
        // "é" counts as one UTF-16 unit.
        assert_eq!(r.cursor, Some(r.text.encode_utf16().count() - 3));
        let p = prompts(
            "{{prompt:Lieu}} {{choice:Type|a|b}} {{prompt:Lieu|x}} {{prompt:}} {{choice:Vide}}",
        );
        assert_eq!(
            p,
            vec![
                Prompt {
                    label: "Lieu".into(),
                    default: String::new(),
                    choices: vec![]
                },
                Prompt {
                    label: "Type".into(),
                    default: "a".into(),
                    choices: vec!["a".into(), "b".into()]
                }
            ]
        );
        // Braces spanning lines or nested are not variables.
        assert_eq!(
            render("{{ti\ntle}} {{{{title}}", &ctx(&a)).text,
            "{{ti\ntle}} {{Réunion"
        );
    }

    #[test]
    fn inserting_merges_properties() {
        let tpl = Rendered {
            text: "---\ntags:\n- réunion\nstatut: à faire\n---\n## Notes\n- \n".into(),
            cursor: Some(
                "---\ntags:\n- réunion\nstatut: à faire\n---\n## Notes\n- "
                    .encode_utf16()
                    .count(),
            ),
        };
        // Existing frontmatter: only missing keys are added; body at the cursor.
        let note = "---\nStatut: fait\n---\nIntro\n";
        let at = note.encode_utf16().count();
        let (text, cur) = insert(note, at, &tpl);
        assert_eq!(
            text,
            "---\nStatut: fait\ntags:\n- réunion\n---\nIntro\n## Notes\n- \n"
        );
        assert_eq!(
            &text[..utf16_to_byte(&text, cur)],
            "---\nStatut: fait\ntags:\n- réunion\n---\nIntro\n## Notes\n- "
        );
        // Cursor inside the frontmatter: the body goes after it.
        let (text, _) = insert(note, 2, &tpl);
        assert!(text.ends_with("---\n## Notes\n- \nIntro\n"), "{text}");
        // No frontmatter in the note: the template's is put on top.
        let (text, cur) = insert("Texte", 5, &tpl);
        assert_eq!(
            text,
            "---\ntags:\n- réunion\nstatut: à faire\n---\nTexte## Notes\n- \n"
        );
        assert_eq!(cur, text.encode_utf16().count() - 1);
        // Template without frontmatter and without cursor.
        let plain = Rendered {
            text: "abc".into(),
            cursor: None,
        };
        assert_eq!(insert("é\n", 1, &plain), ("éabc\n".into(), 4));
        // A note whose frontmatter is not closed is treated as text.
        assert_eq!(insert("---\nx: 1", 0, &plain).0, "abc---\nx: 1");
    }
}
