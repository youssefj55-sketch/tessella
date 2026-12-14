//! Finding the other devices of a vault on the local network (mDNS).
//!
//! A device that turns on LAN sync serves its own log (see `server::Hub::Peer`)
//! and announces `_tessella._tcp` with two TXT values: the protocol version
//! and a tag derived from the vault's key. Only devices of the same vault can
//! compute the tag; the announcement carries no name and no vault id.

use std::collections::HashMap;
use std::net::{IpAddr, SocketAddr};
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;

use mdns_sd::{ServiceDaemon, ServiceEvent, ServiceInfo};

use crate::Error;

pub const SERVICE: &str = "_tessella._tcp.local.";

/// Another device of the vault, as last announced.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Peer {
    /// Its random device id: the stable key for its sync cursors.
    pub id: String,
    pub addrs: Vec<SocketAddr>,
}

impl Peer {
    /// Addresses as URLs, IPv4 first.
    pub fn urls(&self) -> Vec<String> {
        let mut a = self.addrs.clone();
        a.sort_by_key(|s| (s.is_ipv6(), *s));
        a.into_iter()
            .map(|s| match s.ip() {
                IpAddr::V4(ip) => format!("http://{ip}:{}", s.port()),
                IpAddr::V6(ip) => format!("http://[{ip}]:{}", s.port()),
            })
            .collect()
    }
}

pub struct Lan {
    daemon: ServiceDaemon,
    fullname: String,
    peers: Arc<Mutex<HashMap<String, Peer>>>,
    thread: Option<JoinHandle<()>>,
}

fn mdns(e: mdns_sd::Error) -> Error {
    Error::Network(format!("local network discovery: {e}"))
}

impl Lan {
    /// Announce this device (serving on `port`) and look for its peers.
    pub fn start(tag: &str, device_id: &str, port: u16) -> Result<Lan, Error> {
        let daemon = ServiceDaemon::new().map_err(mdns)?;
        let host = format!("tessella-{}.local.", &device_id[..device_id.len().min(12)]);
        let props = [("v", "1"), ("tag", tag)];
        let info = ServiceInfo::new(SERVICE, device_id, &host, "", port, &props[..])
            .map_err(mdns)?
            .enable_addr_auto();
        let fullname = info.get_fullname().to_string();
        daemon.register(info).map_err(mdns)?;
        let rx = daemon.browse(SERVICE).map_err(mdns)?;
        let peers: Arc<Mutex<HashMap<String, Peer>>> = Arc::default();
        let found = peers.clone();
        let me = fullname.clone();
        let tag = tag.to_string();
        let thread = std::thread::spawn(move || {
            while let Ok(event) = rx.recv() {
                match event {
                    ServiceEvent::ServiceResolved(s) => {
                        let full = s.get_fullname().to_string();
                        if full == me || s.get_property_val_str("tag") != Some(tag.as_str()) {
                            continue;
                        }
                        let id = full
                            .trim_end_matches(SERVICE)
                            .trim_end_matches('.')
                            .to_string();
                        let port = s.get_port();
                        let addrs = s
                            .get_addresses()
                            .iter()
                            .map(|a| SocketAddr::new(a.to_ip_addr(), port))
                            .collect();
                        found.lock().unwrap().insert(full, Peer { id, addrs });
                    }
                    ServiceEvent::ServiceRemoved(_, full) => {
                        found.lock().unwrap().remove(&full);
                    }
                    ServiceEvent::SearchStopped(_) => break,
                    _ => {}
                }
            }
        });
        Ok(Lan {
            daemon,
            fullname,
            peers,
            thread: Some(thread),
        })
    }

    pub fn peers(&self) -> Vec<Peer> {
        let mut v: Vec<Peer> = self.peers.lock().unwrap().values().cloned().collect();
        v.sort_by(|a, b| a.id.cmp(&b.id));
        v
    }

    pub fn stop(mut self) {
        self.shutdown();
    }

    fn shutdown(&mut self) {
        let _ = self.daemon.unregister(&self.fullname);
        let _ = self.daemon.stop_browse(SERVICE);
        if let Ok(rx) = self.daemon.shutdown() {
            let _ = rx.recv_timeout(std::time::Duration::from_secs(2));
        }
        if let Some(t) = self.thread.take() {
            let _ = t.join();
        }
    }
}

impl Drop for Lan {
    fn drop(&mut self) {
        if self.thread.is_some() {
            self.shutdown();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn urls_put_ipv4_first() {
        let p = Peer {
            id: "x".into(),
            addrs: vec![
                "[fe80::1]:7000".parse().unwrap(),
                "192.168.1.4:7000".parse().unwrap(),
            ],
        };
        assert_eq!(
            p.urls(),
            vec!["http://192.168.1.4:7000", "http://[fe80::1]:7000"]
        );
    }
}
