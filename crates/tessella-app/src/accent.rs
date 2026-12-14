//! The desktop's accent colour, used when the user has not picked one.
//!
//! GNOME 47 and later store a named accent in
//! `org.gnome.desktop.interface accent-color`; the values below are the
//! colours libadwaita documents for those names. Ubuntu 24.04 (GNOME 46)
//! has no such key: its Yaru themes carry the accent in the GTK theme's
//! name (`Yaru-blue-dark`), which is mapped to the nearest named colour.
//! Nothing is read when `gsettings` is missing; the app then keeps its
//! default.

use std::process::Command;

/// libadwaita's accent colours, by GNOME's names.
const NAMED: [(&str, &str); 9] = [
    ("blue", "#3584e4"),
    ("teal", "#2190a4"),
    ("green", "#3a944a"),
    ("yellow", "#c88800"),
    ("orange", "#ed5b00"),
    ("red", "#e62d42"),
    ("pink", "#d56199"),
    ("purple", "#9141ac"),
    ("slate", "#6f8396"),
];

/// Ubuntu's own orange, the accent of plain `Yaru`.
const UBUNTU_ORANGE: &str = "#e95420";

fn named(name: &str) -> Option<&'static str> {
    NAMED.iter().find(|(n, _)| *n == name).map(|(_, c)| *c)
}

/// The colour for a value of `accent-color`, as `gsettings` prints it.
pub fn from_accent_key(raw: &str) -> Option<&'static str> {
    named(raw.trim().trim_matches('\''))
}

/// The colour for a Yaru theme name such as `'Yaru-sage-dark'`.
pub fn from_gtk_theme(raw: &str) -> Option<&'static str> {
    let theme = raw.trim().trim_matches('\'');
    let rest = theme.strip_prefix("Yaru")?;
    let variant = rest
        .trim_start_matches('-')
        .trim_end_matches("dark")
        .trim_end_matches('-');
    Some(match variant {
        "" => UBUNTU_ORANGE,
        "bark" => named("slate")?,
        "sage" | "olive" => named("green")?,
        "viridian" | "prussiangreen" => named("teal")?,
        "magenta" => named("pink")?,
        other => named(other)?,
    })
}

fn gsettings(key: &str) -> Option<String> {
    let out = Command::new("gsettings")
        .args(["get", "org.gnome.desktop.interface", key])
        .output()
        .ok()?;
    out.status
        .success()
        .then(|| String::from_utf8_lossy(&out.stdout).into_owned())
}

/// The desktop's accent colour as `#rrggbb`, if one can be read.
pub fn system() -> Option<String> {
    if let Some(c) = gsettings("accent-color")
        .as_deref()
        .and_then(from_accent_key)
    {
        return Some(c.to_string());
    }
    gsettings("gtk-theme")
        .as_deref()
        .and_then(from_gtk_theme)
        .map(str::to_string)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn gnome_names_map_to_their_colours() {
        assert_eq!(from_accent_key("'teal'\n"), Some("#2190a4"));
        assert_eq!(from_accent_key("'blue'"), Some("#3584e4"));
        assert_eq!(from_accent_key("'neon'"), None);
        assert_eq!(from_accent_key(""), None);
    }

    #[test]
    fn yaru_themes_map_to_the_nearest_colour() {
        assert_eq!(from_gtk_theme("'Yaru'"), Some(UBUNTU_ORANGE));
        assert_eq!(from_gtk_theme("'Yaru-dark'"), Some(UBUNTU_ORANGE));
        assert_eq!(from_gtk_theme("'Yaru-blue-dark'\n"), Some("#3584e4"));
        assert_eq!(from_gtk_theme("'Yaru-sage'"), Some("#3a944a"));
        assert_eq!(from_gtk_theme("'Yaru-prussiangreen-dark'"), Some("#2190a4"));
        assert_eq!(from_gtk_theme("'Adwaita'"), None);
        assert_eq!(from_gtk_theme("'Yaru-rainbow'"), None);
    }
}
