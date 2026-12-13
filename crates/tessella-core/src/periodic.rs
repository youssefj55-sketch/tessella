//! Calendar dates and periodic notes (daily, weekly, monthly, quarterly,
//! yearly): date formats with the usual tokens (`YYYY-MM-DD`, `gggg-[W]ww`…),
//! reading a date back from a note's path, and finding existing period notes.
//!
//! No time zone handling here: the interface passes the local date and time.

use serde::{Deserialize, Serialize};

use crate::index::Index;

/// (year, month, day) → days since 1970-01-01.
pub fn days_from_civil(y: i64, m: u32, d: u32) -> i64 {
    let y = if m <= 2 { y - 1 } else { y };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = y - era * 400;
    let mp = (m as i64 + 9) % 12;
    let doy = (153 * mp + 2) / 5 + d as i64 - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

/// Days since 1970-01-01 → (year, month, day).
pub fn civil_from_days(z: i64) -> (i64, u32, u32) {
    let z = z + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let m = if mp < 10 { mp + 3 } else { mp - 9 } as u32;
    (if m <= 2 { y + 1 } else { y }, m, d)
}

/// A calendar day.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct Date {
    days: i64,
}

impl Date {
    /// A valid date, or None (2026-02-30, month 13…).
    pub fn new(y: i64, m: u32, d: u32) -> Option<Date> {
        if !(1..=12).contains(&m) || d == 0 || d > 31 || !(0..=9999).contains(&y) {
            return None;
        }
        let days = days_from_civil(y, m, d);
        (civil_from_days(days) == (y, m, d)).then_some(Date { days })
    }

    pub fn from_days(days: i64) -> Date {
        Date { days }
    }

    pub fn days(self) -> i64 {
        self.days
    }

    /// Reads `YYYY-MM-DD` (anything after the tenth character is ignored).
    pub fn parse_iso(s: &str) -> Option<Date> {
        let b = s.as_bytes();
        if b.len() < 10 || b[4] != b'-' || b[7] != b'-' {
            return None;
        }
        let num = |r: std::ops::Range<usize>| -> Option<i64> {
            let t = s.get(r)?;
            t.bytes()
                .all(|c| c.is_ascii_digit())
                .then(|| t.parse().ok())?
        };
        Date::new(num(0..4)?, num(5..7)? as u32, num(8..10)? as u32)
    }

    pub fn ymd(self) -> (i64, u32, u32) {
        civil_from_days(self.days)
    }

    pub fn year(self) -> i64 {
        self.ymd().0
    }

    /// 0 = Monday … 6 = Sunday.
    pub fn weekday(self) -> u32 {
        (self.days + 3).rem_euclid(7) as u32
    }

    /// Day of the year, from 1.
    pub fn ordinal(self) -> u32 {
        (self.days - days_from_civil(self.year(), 1, 1) + 1) as u32
    }

    pub fn add_days(self, n: i64) -> Date {
        Date {
            days: self.days + n,
        }
    }

    /// Adds months, keeping the day when it exists (Jan 31 + 1 month = Feb 28/29).
    pub fn add_months(self, n: i64) -> Date {
        let (y, m, d) = self.ymd();
        let total = y * 12 + (m as i64 - 1) + n;
        let (ny, nm) = (total.div_euclid(12), total.rem_euclid(12) as u32 + 1);
        let last = days_in_month(ny, nm);
        Date {
            days: days_from_civil(ny, nm, d.min(last)),
        }
    }

    pub fn iso(self) -> String {
        let (y, m, d) = self.ymd();
        format!("{y:04}-{m:02}-{d:02}")
    }

    /// Week year and week number, for a week starting on `ws`.
    pub fn week(self, ws: WeekStart) -> (i64, u32) {
        // Week 1 is the week holding January 4 (Monday start, ISO 8601) or
        // January 1 (Sunday start). The day `anchor` places the week in a year.
        let start = Period::Week.start(self, ws);
        let anchor = start.add_days(match ws {
            WeekStart::Monday => 3,
            WeekStart::Sunday => 6,
        });
        (anchor.year(), (anchor.ordinal() - 1) / 7 + 1)
    }

    /// First day of week `w` of week year `y`.
    pub fn from_week(y: i64, w: u32, ws: WeekStart) -> Option<Date> {
        if w == 0 || w > 53 {
            return None;
        }
        let jan = Date::new(
            y,
            1,
            match ws {
                WeekStart::Monday => 4,
                WeekStart::Sunday => 1,
            },
        )?;
        let first = Period::Week.start(jan, ws);
        let d = first.add_days(7 * (w as i64 - 1));
        (d.week(ws) == (y, w)).then_some(d)
    }
}

pub fn days_in_month(y: i64, m: u32) -> u32 {
    let next = if m == 12 {
        days_from_civil(y + 1, 1, 1)
    } else {
        days_from_civil(y, m + 1, 1)
    };
    (next - days_from_civil(y, m, 1)) as u32
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum WeekStart {
    #[default]
    Monday,
    Sunday,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Period {
    Day,
    Week,
    Month,
    Quarter,
    Year,
}

impl Period {
    pub const ALL: [Period; 5] = [
        Period::Day,
        Period::Week,
        Period::Month,
        Period::Quarter,
        Period::Year,
    ];

    /// First day of the period holding `d`.
    pub fn start(self, d: Date, ws: WeekStart) -> Date {
        let (y, m, _) = d.ymd();
        match self {
            Period::Day => d,
            Period::Week => {
                let back = match ws {
                    WeekStart::Monday => d.weekday(),
                    WeekStart::Sunday => (d.weekday() + 1) % 7,
                };
                d.add_days(-(back as i64))
            }
            Period::Month => Date::from_days(days_from_civil(y, m, 1)),
            Period::Quarter => Date::from_days(days_from_civil(y, (m - 1) / 3 * 3 + 1, 1)),
            Period::Year => Date::from_days(days_from_civil(y, 1, 1)),
        }
    }

    /// Start of the period `n` periods away from the one holding `d`.
    pub fn shift(self, d: Date, n: i64, ws: WeekStart) -> Date {
        let s = self.start(d, ws);
        match self {
            Period::Day => s.add_days(n),
            Period::Week => s.add_days(7 * n),
            Period::Month => s.add_months(n),
            Period::Quarter => s.add_months(3 * n),
            Period::Year => s.add_months(12 * n),
        }
    }

    pub fn default_format(self) -> &'static str {
        match self {
            Period::Day => "YYYY-MM-DD",
            Period::Week => "gggg-[W]ww",
            Period::Month => "YYYY-MM",
            Period::Quarter => "YYYY-[Q]Q",
            Period::Year => "YYYY",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum Lang {
    #[default]
    En,
    Fr,
}

impl Lang {
    pub fn from_code(s: &str) -> Lang {
        if s.to_ascii_lowercase().starts_with("fr") {
            Lang::Fr
        } else {
            Lang::En
        }
    }

    fn months(self) -> [&'static str; 12] {
        match self {
            Lang::En => [
                "January",
                "February",
                "March",
                "April",
                "May",
                "June",
                "July",
                "August",
                "September",
                "October",
                "November",
                "December",
            ],
            Lang::Fr => [
                "janvier",
                "février",
                "mars",
                "avril",
                "mai",
                "juin",
                "juillet",
                "août",
                "septembre",
                "octobre",
                "novembre",
                "décembre",
            ],
        }
    }

    fn months_short(self) -> [&'static str; 12] {
        match self {
            Lang::En => [
                "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
            ],
            Lang::Fr => [
                "janv.", "févr.", "mars", "avr.", "mai", "juin", "juil.", "août", "sept.", "oct.",
                "nov.", "déc.",
            ],
        }
    }

    /// Monday first.
    fn days(self) -> [&'static str; 7] {
        match self {
            Lang::En => [
                "Monday",
                "Tuesday",
                "Wednesday",
                "Thursday",
                "Friday",
                "Saturday",
                "Sunday",
            ],
            Lang::Fr => [
                "lundi", "mardi", "mercredi", "jeudi", "vendredi", "samedi", "dimanche",
            ],
        }
    }

    fn days_short(self) -> [&'static str; 7] {
        match self {
            Lang::En => ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"],
            Lang::Fr => ["lun.", "mar.", "mer.", "jeu.", "ven.", "sam.", "dim."],
        }
    }

    fn days_min(self) -> [&'static str; 7] {
        match self {
            Lang::En => ["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"],
            Lang::Fr => ["lu", "ma", "me", "je", "ve", "sa", "di"],
        }
    }

    fn ordinal(self, n: u32) -> String {
        match self {
            Lang::Fr => {
                if n == 1 {
                    "1er".into()
                } else {
                    n.to_string()
                }
            }
            Lang::En => {
                let suffix = match (n % 10, n % 100) {
                    (_, 11..=13) => "th",
                    (1, _) => "st",
                    (2, _) => "nd",
                    (3, _) => "rd",
                    _ => "th",
                };
                format!("{n}{suffix}")
            }
        }
    }
}

/// Settings of formats: week start and language of names.
#[derive(Debug, Clone, Copy, Default)]
pub struct Locale {
    pub week_start: WeekStart,
    pub lang: Lang,
}

/// A time of day.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Time {
    pub h: u32,
    pub m: u32,
    pub s: u32,
}

impl Time {
    /// Reads `HH:MM[:SS]`.
    pub fn parse(s: &str) -> Option<Time> {
        let mut it = s.split(':');
        let h: u32 = it.next()?.parse().ok()?;
        let m: u32 = it.next()?.parse().ok()?;
        let sec: u32 = it.next().map_or(Some(0), |x| x.parse().ok())?;
        (h < 24 && m < 60 && sec < 60).then_some(Time { h, m, s: sec })
    }
}

#[derive(Debug, Clone, PartialEq)]
enum Tok {
    Lit(String),
    /// A token name such as "YYYY".
    Field(&'static str),
}

const TOKENS: [&str; 37] = [
    "YYYY", "GGGG", "gggg", "MMMM", "DDDD", "dddd", "MMM", "DDD", "ddd", "YY", "MM", "Mo", "Do",
    "DD", "dd", "WW", "Wo", "ww", "wo", "HH", "hh", "mm", "ss", "Qo", "Q", "M", "D", "d", "E", "W",
    "w", "H", "h", "m", "s", "A", "a",
];

fn tokenize(fmt: &str) -> Vec<Tok> {
    let mut out: Vec<Tok> = Vec::new();
    let push_lit = |out: &mut Vec<Tok>, s: &str| {
        if let Some(Tok::Lit(prev)) = out.last_mut() {
            prev.push_str(s);
        } else {
            out.push(Tok::Lit(s.to_string()));
        }
    };
    let mut rest = fmt;
    'outer: while !rest.is_empty() {
        if let Some(r) = rest.strip_prefix('[') {
            if let Some(end) = r.find(']') {
                push_lit(&mut out, &r[..end]);
                rest = &r[end + 1..];
                continue;
            }
        }
        if let Some(r) = rest.strip_prefix('X') {
            out.push(Tok::Field("X"));
            rest = r;
            continue;
        }
        for t in TOKENS {
            if let Some(r) = rest.strip_prefix(t) {
                out.push(Tok::Field(t));
                rest = r;
                continue 'outer;
            }
        }
        let c = rest.chars().next().unwrap();
        push_lit(&mut out, &rest[..c.len_utf8()]);
        rest = &rest[c.len_utf8()..];
    }
    out
}

/// Formats a date (and time) with the usual tokens: `YYYY`, `MM`, `DD`,
/// `MMMM`, `dddd`, `Do`, `Q`, `ww`/`gggg` (weeks of the locale), `WW`/`GGGG`
/// (ISO 8601 weeks), `HH:mm`… Text in `[brackets]` is copied as is.
pub fn format(fmt: &str, date: Date, time: Time, loc: Locale) -> String {
    let (y, m, d) = date.ymd();
    let wd = date.weekday() as usize;
    let mut out = String::with_capacity(fmt.len() + 8);
    for tok in tokenize(fmt) {
        let field = match tok {
            Tok::Lit(s) => {
                out.push_str(&s);
                continue;
            }
            Tok::Field(f) => f,
        };
        let piece = match field {
            "YYYY" => format!("{y:04}"),
            "YY" => format!("{:02}", y.rem_euclid(100)),
            "Q" => ((m - 1) / 3 + 1).to_string(),
            "Qo" => loc.lang.ordinal((m - 1) / 3 + 1),
            "MMMM" => loc.lang.months()[m as usize - 1].to_string(),
            "MMM" => loc.lang.months_short()[m as usize - 1].to_string(),
            "MM" => format!("{m:02}"),
            "Mo" => loc.lang.ordinal(m),
            "M" => m.to_string(),
            "DDDD" => format!("{:03}", date.ordinal()),
            "DDD" => date.ordinal().to_string(),
            "Do" => loc.lang.ordinal(d),
            "DD" => format!("{d:02}"),
            "D" => d.to_string(),
            "dddd" => loc.lang.days()[wd].to_string(),
            "ddd" => loc.lang.days_short()[wd].to_string(),
            "dd" => loc.lang.days_min()[wd].to_string(),
            "d" => ((wd + 1) % 7).to_string(),
            "E" => (wd + 1).to_string(),
            "WW" => format!("{:02}", date.week(WeekStart::Monday).1),
            "Wo" => loc.lang.ordinal(date.week(WeekStart::Monday).1),
            "W" => date.week(WeekStart::Monday).1.to_string(),
            "GGGG" => format!("{:04}", date.week(WeekStart::Monday).0),
            "ww" => format!("{:02}", date.week(loc.week_start).1),
            "wo" => loc.lang.ordinal(date.week(loc.week_start).1),
            "w" => date.week(loc.week_start).1.to_string(),
            "gggg" => format!("{:04}", date.week(loc.week_start).0),
            "HH" => format!("{:02}", time.h),
            "H" => time.h.to_string(),
            "hh" => format!("{:02}", (time.h + 11) % 12 + 1),
            "h" => ((time.h + 11) % 12 + 1).to_string(),
            "mm" => format!("{:02}", time.m),
            "m" => time.m.to_string(),
            "ss" => format!("{:02}", time.s),
            "s" => time.s.to_string(),
            "A" => if time.h < 12 { "AM" } else { "PM" }.to_string(),
            "a" => if time.h < 12 { "am" } else { "pm" }.to_string(),
            "X" => (date.days * 86_400 + (time.h * 3600 + time.m * 60 + time.s) as i64).to_string(),
            _ => String::new(),
        };
        out.push_str(&piece);
    }
    out
}

#[derive(Default)]
struct Fields {
    year: Option<i64>,
    month: Option<u32>,
    day: Option<u32>,
    ordinal: Option<u32>,
    quarter: Option<u32>,
    iso_week: Option<u32>,
    iso_year: Option<i64>,
    week: Option<u32>,
    week_year: Option<i64>,
}

fn digits(s: &str, min: usize, max: usize) -> Option<(u32, usize)> {
    let n = s
        .bytes()
        .take(max)
        .take_while(|b| b.is_ascii_digit())
        .count();
    if n < min {
        return None;
    }
    s[..n].parse().ok().map(|v| (v, n))
}

fn name_at(s: &str, names: &[&str]) -> Option<(u32, usize)> {
    // Longest match first, ignoring case.
    let lower = s.to_lowercase();
    let mut best: Option<(u32, usize)> = None;
    for (i, n) in names.iter().enumerate() {
        let ln = n.to_lowercase();
        if lower.starts_with(&ln) && best.is_none_or(|(_, l)| ln.len() > l) {
            best = Some((i as u32, ln.len()));
        }
    }
    // Byte lengths of `lower` and `s` agree for these names.
    best
}

/// Reads a date written with `fmt`. Only a text that formats back exactly
/// the same is accepted, so `2026-02-30` or `2026-1-5` (for `YYYY-MM-DD`) are
/// refused. Missing parts take their first value (`YYYY-MM` is the 1st).
pub fn parse(fmt: &str, text: &str, loc: Locale) -> Option<Date> {
    let toks = tokenize(fmt);
    let mut f = Fields::default();
    let mut rest = text;
    for tok in &toks {
        match tok {
            Tok::Lit(l) => rest = rest.strip_prefix(l.as_str())?,
            Tok::Field(name) => {
                let (v, n) = match *name {
                    "YYYY" | "GGGG" | "gggg" => digits(rest, 4, 4)?,
                    "YY" => digits(rest, 2, 2).map(|(v, n)| (v + 2000, n))?,
                    "MM" | "DD" | "WW" | "ww" | "HH" | "hh" | "mm" | "ss" => digits(rest, 2, 2)?,
                    "M" | "D" | "W" | "w" | "H" | "h" | "m" | "s" => digits(rest, 1, 2)?,
                    "DDDD" => digits(rest, 3, 3)?,
                    "DDD" => digits(rest, 1, 3)?,
                    "Q" | "d" | "E" => digits(rest, 1, 1)?,
                    "X" => digits(rest, 1, 12)?,
                    "Mo" | "Do" | "Wo" | "wo" | "Qo" => {
                        let (v, n) = digits(rest, 1, 2)?;
                        let suffix = rest[n..]
                            .bytes()
                            .take_while(|b| b.is_ascii_alphabetic())
                            .count();
                        (v, n + suffix)
                    }
                    "MMMM" => name_at(rest, &loc.lang.months()).map(|(i, n)| (i + 1, n))?,
                    "MMM" => name_at(rest, &loc.lang.months_short()).map(|(i, n)| (i + 1, n))?,
                    "dddd" => name_at(rest, &loc.lang.days())?,
                    "ddd" => name_at(rest, &loc.lang.days_short())?,
                    "dd" => name_at(rest, &loc.lang.days_min())?,
                    "A" | "a" => (0, 2.min(rest.len())),
                    _ => return None,
                };
                match *name {
                    "YYYY" | "YY" => f.year = Some(v as i64),
                    "GGGG" => f.iso_year = Some(v as i64),
                    "gggg" => f.week_year = Some(v as i64),
                    "MM" | "M" | "Mo" | "MMMM" | "MMM" => f.month = Some(v),
                    "DD" | "D" | "Do" => f.day = Some(v),
                    "DDDD" | "DDD" => f.ordinal = Some(v),
                    "Q" | "Qo" => f.quarter = Some(v),
                    "WW" | "W" | "Wo" => f.iso_week = Some(v),
                    "ww" | "w" | "wo" => f.week = Some(v),
                    _ => {}
                }
                rest = rest.get(n..)?;
            }
        }
    }
    if !rest.is_empty() {
        return None;
    }
    let date = if let (Some(y), Some(w)) = (f.week_year.or(f.year), f.week) {
        Date::from_week(y, w, loc.week_start)?
    } else if let (Some(y), Some(w)) = (f.iso_year.or(f.year), f.iso_week) {
        Date::from_week(y, w, WeekStart::Monday)?
    } else {
        let y = f.year?;
        if let Some(o) = f.ordinal {
            let d = Date::new(y, 1, 1)?.add_days(o as i64 - 1);
            (d.year() == y).then_some(d)?
        } else if let Some(m) = f.month {
            Date::new(y, m, f.day.unwrap_or(1))?
        } else if let Some(q) = f.quarter {
            (1..=4).contains(&q).then_some(())?;
            Date::new(y, (q - 1) * 3 + 1, 1)?
        } else {
            Date::new(y, 1, 1)?
        }
    };
    (format(fmt, date, Time::default(), loc) == text).then_some(date)
}

/// Where the notes of one period live and what they look like.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct PeriodSettings {
    pub enabled: bool,
    /// Folder relative to the vault root; empty = the root.
    pub folder: String,
    /// Date format of the file name; may hold `/` for sub-folders.
    pub format: String,
    /// Template note path; empty = none.
    pub template: String,
}

impl PeriodSettings {
    fn new(p: Period, enabled: bool) -> Self {
        PeriodSettings {
            enabled,
            folder: String::new(),
            format: p.default_format().to_string(),
            template: String::new(),
        }
    }

    fn format(&self, p: Period) -> &str {
        if self.format.trim().is_empty() {
            p.default_format()
        } else {
            self.format.trim()
        }
    }

    fn folder(&self) -> &str {
        self.folder.trim().trim_matches('/')
    }

    /// Path of the note for the period holding `d`.
    pub fn path(&self, p: Period, d: Date, loc: Locale) -> String {
        let name = format(
            self.format(p),
            p.start(d, loc.week_start),
            Time::default(),
            loc,
        );
        let name = name.trim_matches('/');
        let folder = self.folder();
        if folder.is_empty() {
            format!("{name}.md")
        } else {
            format!("{folder}/{name}.md")
        }
    }

    /// Start of the period a note's path stands for, if it is one.
    pub fn date_of(&self, p: Period, path: &str, loc: Locale) -> Option<Date> {
        let folder = self.folder();
        let rel = if folder.is_empty() {
            path
        } else {
            path.strip_prefix(folder)?.strip_prefix('/')?
        };
        let stem = rel.strip_suffix(".md")?;
        let d = parse(self.format(p), stem, loc)?;
        (p.start(d, loc.week_start) == d).then_some(d)
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct PeriodicSettings {
    pub day: PeriodSettings,
    pub week: PeriodSettings,
    pub month: PeriodSettings,
    pub quarter: PeriodSettings,
    pub year: PeriodSettings,
    pub week_start: WeekStart,
    /// Open today's note when the vault opens.
    pub open_on_start: bool,
}

impl Default for PeriodicSettings {
    fn default() -> Self {
        PeriodicSettings {
            day: PeriodSettings::new(Period::Day, true),
            week: PeriodSettings::new(Period::Week, false),
            month: PeriodSettings::new(Period::Month, false),
            quarter: PeriodSettings::new(Period::Quarter, false),
            year: PeriodSettings::new(Period::Year, false),
            week_start: WeekStart::Monday,
            open_on_start: false,
        }
    }
}

impl Default for PeriodSettings {
    fn default() -> Self {
        PeriodSettings::new(Period::Day, false)
    }
}

impl PeriodicSettings {
    pub fn get(&self, p: Period) -> &PeriodSettings {
        match p {
            Period::Day => &self.day,
            Period::Week => &self.week,
            Period::Month => &self.month,
            Period::Quarter => &self.quarter,
            Period::Year => &self.year,
        }
    }

    pub fn locale(&self, lang: Lang) -> Locale {
        Locale {
            week_start: self.week_start,
            lang,
        }
    }

    /// Existing notes of a period, oldest first.
    pub fn existing<'a>(&self, idx: &'a Index, p: Period, loc: Locale) -> Vec<(Date, &'a str)> {
        let set = self.get(p);
        let folder = set.folder();
        let mut out: Vec<(Date, &str)> = idx
            .notes()
            .filter(|(_, path, _)| folder.is_empty() || path.starts_with(folder))
            .filter_map(|(_, path, _)| set.date_of(p, path, loc).map(|d| (d, path)))
            .collect();
        out.sort();
        out
    }

    /// The existing note of the same period type just before (`dir` < 0) or
    /// after `from`.
    pub fn adjacent<'a>(
        &self,
        idx: &'a Index,
        p: Period,
        from: Date,
        dir: i32,
        loc: Locale,
    ) -> Option<(Date, &'a str)> {
        let from = p.start(from, loc.week_start);
        let all = self.existing(idx, p, loc);
        if dir < 0 {
            all.into_iter().rev().find(|(d, _)| *d < from)
        } else {
            all.into_iter().find(|(d, _)| *d > from)
        }
    }

    /// Which period note a path is, if any (daily first).
    pub fn classify(&self, path: &str, loc: Locale) -> Option<(Period, Date)> {
        Period::ALL.into_iter().find_map(|p| {
            let set = self.get(p);
            if !set.enabled {
                return None;
            }
            set.date_of(p, path, loc).map(|d| (p, d))
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn d(s: &str) -> Date {
        Date::parse_iso(s).unwrap()
    }

    const EN: Locale = Locale {
        week_start: WeekStart::Monday,
        lang: Lang::En,
    };
    const FR: Locale = Locale {
        week_start: WeekStart::Monday,
        lang: Lang::Fr,
    };
    const US: Locale = Locale {
        week_start: WeekStart::Sunday,
        lang: Lang::En,
    };

    #[test]
    fn dates_and_weeks() {
        assert!(Date::new(2026, 2, 29).is_none());
        assert!(Date::new(2028, 2, 29).is_some());
        assert_eq!(d("2026-12-13").weekday(), 6); // a Sunday
        assert_eq!(d("2026-01-31").add_months(1).iso(), "2026-02-28");
        assert_eq!(d("2026-12-31").ordinal(), 365);
        assert_eq!(days_in_month(2024, 2), 29);
        // ISO weeks: 2026-01-01 is a Thursday, so it is in week 1 of 2026.
        assert_eq!(d("2026-01-01").week(WeekStart::Monday), (2026, 1));
        assert_eq!(d("2027-01-01").week(WeekStart::Monday), (2026, 53));
        assert_eq!(d("2024-12-30").week(WeekStart::Monday), (2025, 1));
        // Sunday weeks: the week holding 1 January is week 1.
        assert_eq!(d("2026-12-27").week(WeekStart::Sunday), (2027, 1));
        assert_eq!(d("2026-12-26").week(WeekStart::Sunday), (2026, 52));
        assert_eq!(
            Date::from_week(2026, 53, WeekStart::Monday).unwrap().iso(),
            "2026-12-28"
        );
        assert!(Date::from_week(2025, 53, WeekStart::Monday).is_none());
        assert_eq!(
            Period::Week.start(d("2026-12-13"), WeekStart::Monday).iso(),
            "2026-12-07"
        );
        assert_eq!(
            Period::Week.start(d("2026-12-13"), WeekStart::Sunday).iso(),
            "2026-12-13"
        );
        assert_eq!(
            Period::Quarter
                .shift(d("2026-12-13"), 1, WeekStart::Monday)
                .iso(),
            "2027-01-01"
        );
        assert_eq!(
            Period::Month
                .shift(d("2026-03-31"), -1, WeekStart::Monday)
                .iso(),
            "2026-02-01"
        );
        assert_eq!(Time::parse("09:05"), Some(Time { h: 9, m: 5, s: 0 }));
        assert_eq!(Time::parse("24:00"), None);
    }

    #[test]
    fn formats() {
        let t = Time { h: 14, m: 5, s: 9 };
        let x = d("2026-12-13");
        assert_eq!(format("YYYY-MM-DD", x, t, EN), "2026-12-13");
        assert_eq!(
            format("dddd D MMMM YYYY", x, t, FR),
            "dimanche 13 décembre 2026"
        );
        assert_eq!(format("ddd, MMM Do YY", x, t, EN), "Sun, Dec 13th 26");
        assert_eq!(format("Do MMMM", d("2026-01-01"), t, FR), "1er janvier");
        assert_eq!(format("gggg-[W]ww", x, t, EN), "2026-W50");
        assert_eq!(format("gggg-[W]ww", x, t, US), "2026-W51");
        assert_eq!(format("GGGG-[W]WW E", d("2027-01-01"), t, US), "2026-W53 5");
        assert_eq!(format("YYYY-[Q]Q", x, t, EN), "2026-Q4");
        assert_eq!(
            format("HH:mm:ss h:mm A DDDD", x, t, EN),
            "14:05:09 2:05 PM 347"
        );
        assert_eq!(
            format("YYYY/MM/[Journal] DD", x, t, EN),
            "2026/12/Journal 13"
        );
        assert_eq!(format("[xyz", x, t, EN), "[xyz");
        assert_eq!(format("X", d("1970-01-02"), Time::default(), EN), "86400");
        assert_eq!(Lang::En.ordinal(22), "22nd");
        assert_eq!(Lang::En.ordinal(12), "12th");
    }

    #[test]
    fn parsing_round_trips() {
        for (fmt, text, want, loc) in [
            ("YYYY-MM-DD", "2026-12-13", "2026-12-13", EN),
            ("YYYY-MM", "2026-12", "2026-12-01", EN),
            ("gggg-[W]ww", "2026-W50", "2026-12-07", EN),
            ("gggg-[W]ww", "2026-W51", "2026-12-13", US),
            ("GGGG-[W]WW", "2026-W53", "2026-12-28", EN),
            ("YYYY-[Q]Q", "2026-Q4", "2026-10-01", EN),
            ("YYYY", "2026", "2026-01-01", EN),
            (
                "dddd D MMMM YYYY",
                "dimanche 13 décembre 2026",
                "2026-12-13",
                FR,
            ),
            ("YYYY/MM/DD", "2026/12/13", "2026-12-13", EN),
            ("D.M.YY", "5.1.27", "2027-01-05", EN),
            ("Do MMM YYYY", "1er janv. 2027", "2027-01-01", FR),
            ("YYYY-DDDD", "2026-347", "2026-12-13", EN),
        ] {
            assert_eq!(
                parse(fmt, text, loc).map(Date::iso).as_deref(),
                Some(want),
                "{fmt} {text}"
            );
        }
        for (fmt, text) in [
            ("YYYY-MM-DD", "2026-02-30"),
            ("YYYY-MM-DD", "2026-1-05"),
            ("YYYY-MM-DD", "2026-12-13 copy"),
            ("YYYY-MM-DD", "notes"),
            ("dddd D MMMM YYYY", "lundi 13 décembre 2026"),
            ("gggg-[W]ww", "2025-W53"),
            ("YYYY-[Q]Q", "2026-Q5"),
            ("", "x"),
        ] {
            assert_eq!(parse(fmt, text, EN.with_lang(fmt)), None, "{fmt} {text}");
        }
    }

    impl Locale {
        fn with_lang(self, fmt: &str) -> Locale {
            if fmt.contains("dddd") {
                FR
            } else {
                self
            }
        }
    }

    #[test]
    fn settings_paths() {
        let mut s = PeriodicSettings::default();
        s.day.folder = "/Journal/".into();
        s.week.enabled = true;
        s.week.folder = "Journal/Semaines".into();
        let x = d("2026-12-13");
        assert_eq!(s.day.path(Period::Day, x, EN), "Journal/2026-12-13.md");
        assert_eq!(
            s.week.path(Period::Week, x, EN),
            "Journal/Semaines/2026-W50.md"
        );
        assert_eq!(
            s.day.date_of(Period::Day, "Journal/2026-12-13.md", EN),
            Some(x)
        );
        assert_eq!(s.day.date_of(Period::Day, "Other/2026-12-13.md", EN), None);
        assert_eq!(
            s.day.date_of(Period::Day, "Journal/2026-12-13.txt", EN),
            None
        );
        assert_eq!(
            s.classify("Journal/Semaines/2026-W50.md", EN),
            Some((Period::Week, d("2026-12-07")))
        );
        assert_eq!(
            s.classify("Journal/2026-12-13.md", EN),
            Some((Period::Day, x))
        );
        s.month.format = "YYYY/MM".into();
        // A month note is the first of the month only.
        assert_eq!(s.month.path(Period::Month, x, EN), "2026/12.md");
        assert_eq!(
            s.month.date_of(Period::Month, "2026/12.md", EN),
            Some(d("2026-12-01"))
        );
        s.day.format = "  ".into();
        assert_eq!(s.day.path(Period::Day, x, EN), "Journal/2026-12-13.md");
    }

    #[test]
    fn existing_and_adjacent() {
        let dir = tempfile::tempdir().unwrap();
        for f in [
            "J/2026-12-01.md",
            "J/2026-12-10.md",
            "J/2026-12-13.md",
            "J/nope.md",
            "2026-12-05.md",
        ] {
            let p = dir.path().join(f);
            std::fs::create_dir_all(p.parent().unwrap()).unwrap();
            std::fs::write(p, "x").unwrap();
        }
        let idx = Index::build(crate::vault::Vault::open(dir.path()).unwrap()).unwrap();
        let mut s = PeriodicSettings::default();
        s.day.folder = "J".into();
        let all: Vec<_> = s
            .existing(&idx, Period::Day, EN)
            .into_iter()
            .map(|(d, p)| (d.iso(), p))
            .collect();
        assert_eq!(
            all,
            [
                ("2026-12-01".to_string(), "J/2026-12-01.md"),
                ("2026-12-10".to_string(), "J/2026-12-10.md"),
                ("2026-12-13".to_string(), "J/2026-12-13.md")
            ]
        );
        assert_eq!(
            s.adjacent(&idx, Period::Day, d("2026-12-10"), -1, EN)
                .map(|x| x.1),
            Some("J/2026-12-01.md")
        );
        assert_eq!(
            s.adjacent(&idx, Period::Day, d("2026-12-11"), 1, EN)
                .map(|x| x.1),
            Some("J/2026-12-13.md")
        );
        assert_eq!(s.adjacent(&idx, Period::Day, d("2026-12-13"), 1, EN), None);
    }
}
