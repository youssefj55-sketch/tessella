//! The window's title bar follows the app's theme.
//!
//! Tauri gives the window frame the light or dark variant of the desktop's
//! theme. Where GTK draws the title bar itself (GNOME on Wayland), it also
//! gets the panels' background, so the bar and the side panels read as one
//! surface. A frame drawn by the window manager keeps only the variant.

use tauri::{Theme, WebviewWindow};

/// The panels' background and text of each mode, as in the UI's theme.
pub fn colours(dark: bool) -> (&'static str, &'static str) {
    if dark {
        ("#1a1b1e", "#dcdddf")
    } else {
        ("#f5f3ee", "#2b2a28")
    }
}

/// The style GTK applies to its own title bar.
pub fn css(dark: bool) -> String {
    let (bg, fg) = colours(dark);
    format!(
        "window.background > .titlebar, window.background > headerbar, .titlebar:not(.selection-mode) {{ \
         background: {bg}; background-image: none; color: {fg}; border: none; box-shadow: none; }} \
         .titlebar label.title {{ color: {fg}; }}"
    )
}

pub fn apply(window: &WebviewWindow, dark: bool) {
    let _ = window.set_theme(Some(if dark { Theme::Dark } else { Theme::Light }));
    #[cfg(target_os = "linux")]
    {
        let w = window.clone();
        let _ = window.run_on_main_thread(move || gtk_style(&w, dark));
    }
}

#[cfg(target_os = "linux")]
fn gtk_style(window: &WebviewWindow, dark: bool) {
    use gtk::prelude::*;
    thread_local! {
        static PROVIDER: std::cell::OnceCell<gtk::CssProvider> = const { std::cell::OnceCell::new() };
    }
    let Ok(win) = window.gtk_window() else { return };
    let Some(screen) = WidgetExt::screen(&win) else {
        return;
    };
    PROVIDER.with(|cell| {
        let provider = cell.get_or_init(|| {
            let p = gtk::CssProvider::new();
            gtk::StyleContext::add_provider_for_screen(
                &screen,
                &p,
                gtk::STYLE_PROVIDER_PRIORITY_APPLICATION,
            );
            p
        });
        let _ = provider.load_from_data(css(dark).as_bytes());
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn title_bar_uses_the_panels_colours() {
        assert!(css(true).contains("background: #1a1b1e"));
        assert!(css(false).contains("background: #f5f3ee"));
        assert!(css(false).contains("color: #2b2a28"));
    }
}
