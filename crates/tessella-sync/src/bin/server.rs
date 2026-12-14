//! `tessella-sync-server`: the self-hosted sync server.
//!
//! It stores only encrypted entries and each vault's public key. It speaks
//! plain HTTP; put it behind a TLS proxy (see docs/SYNC.md) when it is reached
//! over the internet.

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use tessella_sync::server::{serve, Hub};

const HELP: &str = "\
tessella-sync-server: end-to-end encrypted sync server for Tessella vaults

USAGE:
    tessella-sync-server [--data DIR] [--listen ADDR] [--workers N]

OPTIONS:
    --data DIR       Where vaults are stored (default: /var/lib/tessella-sync)
    --listen ADDR    Address and port to listen on (default: 0.0.0.0:8080)
    --workers N      Request threads (default: 8)
    --ping           Check that a server answers on --listen, then exit
                     (0 if it does); for container health checks
    -h, --help       Show this help
    -V, --version    Show the version

ENVIRONMENT:
    TESSELLA_INVITE  If set, creating a vault needs this invite code. Without it,
                     anyone who can reach the server can create a vault.

The server never sees note contents, file names or passphrases. It speaks plain
HTTP: put it behind a TLS proxy such as Caddy when it is reached over the internet.
";

struct Args {
    data: PathBuf,
    listen: String,
    workers: usize,
    ping: bool,
}

fn parse(mut it: impl Iterator<Item = String>) -> Result<Option<Args>, String> {
    let mut a = Args {
        data: PathBuf::from("/var/lib/tessella-sync"),
        listen: "0.0.0.0:8080".into(),
        workers: 8,
        ping: false,
    };
    while let Some(arg) = it.next() {
        let mut value = |name: &str| it.next().ok_or(format!("{name} needs a value"));
        match arg.as_str() {
            "-h" | "--help" => {
                print!("{HELP}");
                return Ok(None);
            }
            "-V" | "--version" => {
                println!("tessella-sync-server {}", env!("CARGO_PKG_VERSION"));
                return Ok(None);
            }
            "--ping" => a.ping = true,
            "--data" => a.data = PathBuf::from(value("--data")?),
            "--listen" => a.listen = value("--listen")?,
            "--workers" => {
                let v = value("--workers")?;
                a.workers = v
                    .parse()
                    .ok()
                    .filter(|n| (1..=256).contains(n))
                    .ok_or(format!("--workers must be a number from 1 to 256, not {v}"))?;
            }
            other => return Err(format!("unknown argument {other}; see --help")),
        }
    }
    Ok(Some(a))
}

fn main() {
    let args = match parse(std::env::args().skip(1)) {
        Ok(Some(a)) => a,
        Ok(None) => return,
        Err(e) => {
            eprintln!("tessella-sync-server: {e}");
            std::process::exit(2);
        }
    };
    if args.ping {
        std::process::exit(if ping(&args.listen) { 0 } else { 1 });
    }
    let invite = std::env::var("TESSELLA_INVITE")
        .ok()
        .filter(|s| !s.trim().is_empty());
    if invite.is_none() {
        eprintln!("tessella-sync-server: TESSELLA_INVITE is not set, so anyone who can reach this server can create a vault");
    }
    let hub = match Hub::disk(args.data.clone(), invite) {
        Ok(h) => Arc::new(h),
        Err(e) => {
            eprintln!(
                "tessella-sync-server: cannot use {}: {e}",
                args.data.display()
            );
            std::process::exit(1);
        }
    };
    let running = match serve(hub, &args.listen, args.workers) {
        Ok(r) => r,
        Err(e) => {
            eprintln!(
                "tessella-sync-server: cannot listen on {}: {e}",
                args.listen
            );
            std::process::exit(1);
        }
    };
    eprintln!(
        "tessella-sync-server: listening on http://{}, data in {}",
        running.addr,
        args.data.display()
    );
    let stop = Arc::new(AtomicBool::new(false));
    for sig in [signals::SIGINT, signals::SIGTERM] {
        signals::on(sig, stop.clone());
    }
    while !stop.load(Ordering::SeqCst) {
        std::thread::sleep(std::time::Duration::from_millis(200));
    }
    eprintln!("tessella-sync-server: stopping");
    running.stop();
}

/// Ask the server on `listen` (on this machine) for its health.
fn ping(listen: &str) -> bool {
    use std::io::{Read, Write};
    use std::net::{SocketAddr, TcpStream};
    use std::time::Duration;
    let Ok(mut addr) = listen.parse::<SocketAddr>() else {
        return false;
    };
    if addr.ip().is_unspecified() {
        addr.set_ip(if addr.is_ipv4() {
            std::net::Ipv4Addr::LOCALHOST.into()
        } else {
            std::net::Ipv6Addr::LOCALHOST.into()
        });
    }
    let Ok(mut s) = TcpStream::connect_timeout(&addr, Duration::from_secs(3)) else {
        return false;
    };
    let _ = s.set_read_timeout(Some(Duration::from_secs(3)));
    let req = format!("GET /v1/health HTTP/1.1\r\nHost: {addr}\r\nConnection: close\r\n\r\n");
    if s.write_all(req.as_bytes()).is_err() {
        return false;
    }
    let mut out = String::new();
    let _ = s.read_to_string(&mut out);
    out.starts_with("HTTP/1.1 200") && out.contains("tessella-sync")
}

/// SIGINT and SIGTERM without a dependency: the handler only sets a flag.
mod signals {
    use std::sync::atomic::{AtomicBool, AtomicPtr, Ordering};
    use std::sync::Arc;

    pub const SIGINT: i32 = 2;
    pub const SIGTERM: i32 = 15;

    static FLAG: AtomicPtr<AtomicBool> = AtomicPtr::new(std::ptr::null_mut());

    extern "C" fn handler(_: i32) {
        let p = FLAG.load(Ordering::SeqCst);
        if !p.is_null() {
            // SAFETY: the pointer comes from an Arc that is leaked below and never freed.
            unsafe { (*p).store(true, Ordering::SeqCst) };
        }
    }

    extern "C" {
        fn signal(sig: i32, handler: extern "C" fn(i32)) -> usize;
    }

    pub fn on(sig: i32, flag: Arc<AtomicBool>) {
        if FLAG.load(Ordering::SeqCst).is_null() {
            FLAG.store(Arc::into_raw(flag) as *mut AtomicBool, Ordering::SeqCst);
        }
        // SAFETY: `handler` only does an atomic store, which is signal-safe.
        unsafe {
            signal(sig, handler);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn p(v: &[&str]) -> Result<Option<Args>, String> {
        parse(v.iter().map(|s| s.to_string()))
    }

    #[test]
    fn parses_arguments() {
        let a = p(&[
            "--data",
            "/srv/t",
            "--listen",
            "127.0.0.1:9000",
            "--workers",
            "3",
        ])
        .unwrap()
        .unwrap();
        assert_eq!(a.data, PathBuf::from("/srv/t"));
        assert_eq!(a.listen, "127.0.0.1:9000");
        assert_eq!(a.workers, 3);
        assert!(p(&["--workers", "0"]).is_err());
        assert!(p(&["--data"]).is_err());
        assert!(p(&["--nope"]).is_err());
        assert!(p(&["--help"]).unwrap().is_none());
        assert!(p(&["--ping"]).unwrap().unwrap().ping);
    }

    #[test]
    fn ping_tells_a_running_server_from_none() {
        let dir = tempfile::tempdir().unwrap();
        let hub = Arc::new(Hub::disk(dir.path().to_path_buf(), None).unwrap());
        let running = serve(hub, "127.0.0.1:0", 1).unwrap();
        let port = running.addr.port();
        assert!(ping(&format!("0.0.0.0:{port}")));
        running.stop();
        assert!(!ping(&format!("127.0.0.1:{port}")));
        assert!(!ping("not an address"));
    }
}
