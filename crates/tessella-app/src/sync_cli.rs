//! `tessella sync`: sync a vault without opening a window, for a home
//! server, a cron job or a second machine without a screen.

use std::io::BufRead;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use crate::service::Workspace;
use crate::sync::{device_dir, LastRun, SyncService, WorkspaceHooks};

pub const HELP: &str = "Usage: tessella sync COMMAND VAULT [OPTION]...

Sync a vault with its other devices without opening a window. Sync must be
set up first, in the app or with 'join'.

Commands:
  join VAULT --code CODE   join the vault shown by CODE (from the Sync panel of
                           a device that already syncs it). The passphrase is
                           read from TESSELLA_PASSPHRASE or from the first line
                           of standard input.
  now VAULT                run one sync cycle and report what it did
  status VAULT             show whether sync is set up and how it last went
  code VAULT               print the join code for another device

Options:
  --device NAME            name of this device (join; default: the host name)
  --lan SECONDS            also look for devices on the local network for this
                           many seconds before syncing (now)
  --allow-mass-delete      let this cycle delete many files at once (now)
  -h, --help               show this help
";

#[derive(Debug, PartialEq, Eq)]
pub enum Cmd {
    Join {
        vault: PathBuf,
        code: String,
        device: Option<String>,
    },
    Now {
        vault: PathBuf,
        lan_secs: u64,
        allow_mass_delete: bool,
    },
    Status(PathBuf),
    Code(PathBuf),
}

#[derive(Debug, PartialEq, Eq)]
pub enum Parsed {
    Help,
    Error(String),
    Run(Cmd),
}

pub fn parse(words: &[String]) -> Parsed {
    if words.is_empty() || words.iter().any(|w| w == "-h" || w == "--help") {
        return Parsed::Help;
    }
    let mut it = words.iter();
    let cmd = it.next().cloned().unwrap_or_default();
    let mut vault = None;
    let mut code = None;
    let mut device = None;
    let mut lan_secs = 0;
    let mut mass = false;
    while let Some(w) = it.next() {
        match w.as_str() {
            "--code" | "--device" | "--lan" => {
                let Some(v) = it.next() else {
                    return Parsed::Error(format!("{w} needs a value"));
                };
                match w.as_str() {
                    "--code" => code = Some(v.clone()),
                    "--device" => device = Some(v.clone()),
                    _ => match v.parse::<u64>() {
                        Ok(n) if n <= 600 => lan_secs = n,
                        _ => {
                            return Parsed::Error(format!("--lan takes 0 to 600 seconds, not {v}"))
                        }
                    },
                }
            }
            "--allow-mass-delete" => mass = true,
            o if o.starts_with('-') => return Parsed::Error(format!("unknown option '{o}'")),
            v if vault.is_none() => vault = Some(PathBuf::from(v)),
            v => return Parsed::Error(format!("unexpected argument '{v}'")),
        }
    }
    let Some(vault) = vault else {
        return Parsed::Error("the vault folder is missing".into());
    };
    let only = |ok: bool, what: &str| {
        if ok {
            Ok(())
        } else {
            Err(Parsed::Error(format!("{what} does not apply to '{cmd}'")))
        }
    };
    let checks = [
        only(code.is_none() || cmd == "join", "--code"),
        only(device.is_none() || cmd == "join", "--device"),
        only(lan_secs == 0 || cmd == "now", "--lan"),
        only(!mass || cmd == "now", "--allow-mass-delete"),
    ];
    if let Some(Err(e)) = checks.into_iter().find(|c| c.is_err()) {
        return e;
    }
    Parsed::Run(match cmd.as_str() {
        "join" => {
            let Some(code) = code else {
                return Parsed::Error("join needs --code".into());
            };
            Cmd::Join {
                vault,
                code,
                device,
            }
        }
        "now" => Cmd::Now {
            vault,
            lan_secs,
            allow_mass_delete: mass,
        },
        "status" => Cmd::Status(vault),
        "code" => Cmd::Code(vault),
        other => return Parsed::Error(format!("unknown command '{other}'")),
    })
}

fn vault_root(p: &Path) -> Result<PathBuf, String> {
    if !p.is_dir() {
        return Err(format!("not a folder: {}", p.display()));
    }
    p.canonicalize().map_err(|e| e.to_string())
}

fn state_dir(root: &Path) -> Result<PathBuf, String> {
    device_dir(root).ok_or_else(|| "no data directory (set HOME or XDG_DATA_HOME)".into())
}

fn open(root: &Path) -> Result<SyncService, String> {
    SyncService::open(&state_dir(root)?)
        .map_err(|e| e.to_string())?
        .ok_or_else(|| {
            format!(
                "sync is not set up for {}; set it up in the app, or use 'tessella sync join'",
                root.display()
            )
        })
}

fn host_name() -> String {
    std::fs::read_to_string("/proc/sys/kernel/hostname")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "Tessella".into())
}

fn passphrase() -> Result<String, String> {
    if let Ok(p) = std::env::var("TESSELLA_PASSPHRASE") {
        return Ok(p);
    }
    let mut line = String::new();
    std::io::stdin()
        .lock()
        .read_line(&mut line)
        .map_err(|e| e.to_string())?;
    let p = line.trim_end_matches(['\n', '\r']).to_string();
    if p.is_empty() {
        return Err("no passphrase: set TESSELLA_PASSPHRASE or write it on standard input".into());
    }
    Ok(p)
}

pub fn describe(r: &LastRun) -> String {
    let mut out = if r.ok {
        format!(
            "Synced: {} received, {} sent, {} file(s) written, {} deleted.",
            r.pulled, r.pushed, r.written, r.deleted
        )
    } else if let Some(e) = &r.error {
        format!("Sync failed: {e}")
    } else {
        format!(
            "Synced with errors: {} received, {} sent.",
            r.pulled, r.pushed
        )
    };
    for (name, why) in &r.remote_errors {
        out.push_str(&format!("\n  {name}: {why}"));
    }
    if !r.merged.is_empty() {
        out.push_str(&format!("\nMerged line by line: {}", r.merged.join(", ")));
    }
    for (note, copy) in &r.conflicts {
        out.push_str(&format!(
            "\nEdited on two devices at once: {note}; the other version is in {copy}"
        ));
    }
    out
}

/// Runs a command; returns what to print, or an error and whether it is a
/// failed sync (exit 1) rather than bad input.
pub fn run(cmd: Cmd) -> Result<String, String> {
    match cmd {
        Cmd::Join {
            vault,
            code,
            device,
        } => {
            let root = vault_root(&vault)?;
            let pass = passphrase()?;
            let s = SyncService::join(
                &state_dir(&root)?,
                &code,
                &pass,
                device.as_deref().unwrap_or(&host_name()),
                false,
            )
            .map_err(|e| e.to_string())?;
            Ok(format!(
                "Joined vault {} as '{}'. Run 'tessella sync now {}' to bring its notes here.",
                s.status(false).vault_id,
                s.status(false).device_name,
                vault.display()
            ))
        }
        Cmd::Now {
            vault,
            lan_secs,
            allow_mass_delete,
        } => {
            let root = vault_root(&vault)?;
            let mut s = open(&root)?;
            if lan_secs > 0 {
                s.config.lan = true;
                s.start_lan().map_err(|e| e.to_string())?;
                std::thread::sleep(std::time::Duration::from_secs(lan_secs));
            } else {
                s.config.lan = false;
            }
            let (ws, _) =
                Workspace::open(&root, None, None, crate::ASSET_BASE).map_err(|e| e.to_string())?;
            let ws = Arc::new(Mutex::new(Some(ws)));
            let mut hooks = WorkspaceHooks::new(ws.clone());
            let r = s.cycle(&root, &mut hooks, allow_mass_delete);
            hooks.apply();
            if let Ok(g) = ws.lock() {
                if let Some(w) = g.as_ref() {
                    let _ = w.save_cache();
                }
            }
            s.stop_lan();
            if r.ok {
                Ok(describe(&r))
            } else {
                Err(describe(&r))
            }
        }
        Cmd::Status(vault) => {
            let root = vault_root(&vault)?;
            let dir = state_dir(&root)?;
            match SyncService::open(&dir).map_err(|e| e.to_string())? {
                None => Ok("Sync is not set up for this vault on this device.".into()),
                Some(s) => {
                    let st = s.status(false);
                    let c = st.config.unwrap_or_default();
                    Ok(format!(
                        "Vault {}\nDevice: {}\nServer: {}\nLocal network: {}\nAutomatic sync in the app: {}\nVersions stored: {}",
                        st.vault_id,
                        st.device_name,
                        c.server.as_deref().unwrap_or("none"),
                        if c.lan { "on" } else { "off" },
                        if c.enabled { "on" } else { "off" },
                        st.entries
                    ))
                }
            }
        }
        Cmd::Code(vault) => {
            let root = vault_root(&vault)?;
            Ok(open(&root)?.join_code())
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn p(v: &[&str]) -> Parsed {
        parse(&v.iter().map(|s| s.to_string()).collect::<Vec<_>>())
    }

    #[test]
    fn parses_commands() {
        assert_eq!(p(&[]), Parsed::Help);
        assert_eq!(p(&["now", "--help"]), Parsed::Help);
        assert_eq!(
            p(&["join", "v", "--code", "TSL1-x", "--device", "pi"]),
            Parsed::Run(Cmd::Join {
                vault: "v".into(),
                code: "TSL1-x".into(),
                device: Some("pi".into())
            })
        );
        assert_eq!(
            p(&["now", "v", "--lan", "5", "--allow-mass-delete"]),
            Parsed::Run(Cmd::Now {
                vault: "v".into(),
                lan_secs: 5,
                allow_mass_delete: true
            })
        );
        assert_eq!(p(&["status", "v"]), Parsed::Run(Cmd::Status("v".into())));
        assert_eq!(p(&["code", "v"]), Parsed::Run(Cmd::Code("v".into())));
        for bad in [
            &["join", "v"][..],
            &["now"],
            &["now", "v", "--code", "x"],
            &["status", "v", "--lan", "3"],
            &["now", "v", "--lan", "x"],
            &["now", "v", "w"],
            &["fly", "v"],
            &["now", "v", "--nope"],
        ] {
            assert!(matches!(p(bad), Parsed::Error(_)), "{bad:?}");
        }
    }

    #[test]
    fn describes_a_run() {
        let r = LastRun {
            ok: true,
            pulled: 2,
            pushed: 1,
            written: 2,
            conflicts: vec![("a.md".into(), "a (conflict x).md".into())],
            ..LastRun::default()
        };
        let d = describe(&r);
        assert!(d.starts_with("Synced: 2 received, 1 sent, 2 file(s) written"));
        assert!(d.contains("a (conflict x).md"));
        let f = LastRun {
            error: Some("boom".into()),
            ..LastRun::default()
        };
        assert_eq!(describe(&f), "Sync failed: boom");
    }
}
