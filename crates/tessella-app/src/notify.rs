//! Desktop notifications (F113), sent to the freedesktop notification
//! service (`org.freedesktop.Notifications` on the session bus) that GNOME
//! and the other Ubuntu desktops provide. The message stays on the
//! computer; no notification server on the internet is involved.

/// The application's desktop entry, so the shell shows Tessella's name and
/// icon and opens the app when the notification is clicked.
pub const DESKTOP_ENTRY: &str = "org.tessella.Tessella";

/// Shows a notification and returns the id the desktop gave it.
#[cfg(target_os = "linux")]
pub fn send(summary: &str, body: &str) -> Result<u32, String> {
    use std::collections::HashMap;
    use zbus::zvariant::Value;

    let conn = zbus::blocking::Connection::session().map_err(|e| e.to_string())?;
    let hints: HashMap<&str, Value> = HashMap::from([
        ("desktop-entry", Value::from(DESKTOP_ENTRY)),
        // Normal urgency: a failed sync is worth seeing, not an alarm.
        ("urgency", Value::U8(1)),
    ]);
    let actions: Vec<&str> = Vec::new();
    let reply = conn
        .call_method(
            Some("org.freedesktop.Notifications"),
            "/org/freedesktop/Notifications",
            Some("org.freedesktop.Notifications"),
            "Notify",
            &(
                "Tessella",
                0u32,
                DESKTOP_ENTRY,
                summary,
                body,
                actions,
                hints,
                -1i32,
            ),
        )
        .map_err(|e| e.to_string())?;
    reply.body().deserialize::<u32>().map_err(|e| e.to_string())
}

#[cfg(not(target_os = "linux"))]
pub fn send(_summary: &str, _body: &str) -> Result<u32, String> {
    Err("desktop notifications are only implemented on Linux".into())
}

#[cfg(all(test, target_os = "linux"))]
mod tests {
    use super::*;
    use std::collections::HashMap;
    use std::sync::{Arc, Mutex};
    use zbus::zvariant::OwnedValue;

    type Seen = Arc<Mutex<Vec<(String, String, String, String)>>>;

    /// A stand-in notification service on the test's own session bus.
    struct Fake(Seen);

    #[zbus::interface(name = "org.freedesktop.Notifications")]
    impl Fake {
        #[allow(clippy::too_many_arguments)]
        fn notify(
            &self,
            app_name: String,
            _replaces_id: u32,
            _app_icon: String,
            summary: String,
            body: String,
            _actions: Vec<String>,
            hints: HashMap<String, OwnedValue>,
            _expire_timeout: i32,
        ) -> u32 {
            let entry = hints
                .get("desktop-entry")
                .and_then(|v| String::try_from(v.clone()).ok())
                .unwrap_or_default();
            let mut seen = self.0.lock().unwrap();
            seen.push((app_name, summary, body, entry));
            seen.len() as u32
        }
    }

    #[test]
    fn sends_to_the_session_notification_service() {
        // Runs under `dbus-run-session` (as CI does); skipped without a bus.
        if std::env::var_os("DBUS_SESSION_BUS_ADDRESS").is_none() {
            eprintln!("no session bus: skipped");
            return;
        }
        let seen: Seen = Default::default();
        let _server = zbus::blocking::connection::Builder::session()
            .unwrap()
            .name("org.freedesktop.Notifications")
            .unwrap()
            .serve_at("/org/freedesktop/Notifications", Fake(seen.clone()))
            .unwrap()
            .build()
            .unwrap();
        let id = send("Sync failed", "The server could not be reached.").unwrap();
        assert_eq!(id, 1);
        let seen = seen.lock().unwrap();
        assert_eq!(
            seen[0],
            (
                "Tessella".to_string(),
                "Sync failed".to_string(),
                "The server could not be reached.".to_string(),
                DESKTOP_ENTRY.to_string()
            )
        );
    }
}
