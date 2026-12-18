//! The sync server. The same code serves a self-hosted server (many vaults on
//! disk) and a device's own log to its peers on the local network.
//!
//! - `GET  /v1/health`
//! - `POST /v1/vaults` create a vault (body: its public description, signed with its key)
//! - `GET  /v1/vaults/{id}` its public description (salt, cost, public key)
//! - `GET  /v1/vaults/{id}/entries?after=N&max=BYTES` signed: entries after N
//! - `POST /v1/vaults/{id}/entries` signed: add entries
//! - `POST /v1/vaults/{id}/forget` signed: drop entries the vault's devices
//!   compacted away (body: 16-byte ids). Numbers of the others stay.

use std::collections::HashMap;
use std::io::Read;
use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;

use ed25519_dalek::VerifyingKey;
use serde_json::json;

use crate::keys::{unhex, valid_id, VaultInfo};
use crate::log::{Log, MAX_BLOB};
use crate::wire;
use crate::{now_ms, Error};

/// Largest request body.
pub const MAX_BODY: u64 = MAX_BLOB as u64 + 64 * 1024;
/// Default size of a pulled batch.
pub const PULL_BYTES: u64 = 8 * 1024 * 1024;

/// One vault: its description, public key and log.
pub struct VaultStore {
    pub info: VaultInfo,
    public: VerifyingKey,
    pub log: Mutex<Log>,
}

impl VaultStore {
    pub fn open(info: VaultInfo, log: Log) -> Result<VaultStore, Error> {
        let public = parse_public(&info.public_key)?;
        Ok(VaultStore {
            info,
            public,
            log: Mutex::new(log),
        })
    }

    /// Number of entries held (compaction removes some).
    pub fn count(&self) -> u64 {
        self.log.lock().unwrap().count()
    }

    /// The last sequence number given: pull cursors count up to it.
    pub fn last_seq(&self) -> u64 {
        self.log.lock().unwrap().len()
    }
}

fn parse_public(hex: &str) -> Result<VerifyingKey, Error> {
    let b: [u8; 32] = unhex(hex)
        .and_then(|b| b.try_into().ok())
        .ok_or_else(|| Error::Protocol("bad public key".into()))?;
    VerifyingKey::from_bytes(&b).map_err(|_| Error::Protocol("bad public key".into()))
}

/// Where vaults come from.
pub enum Hub {
    /// A server: one folder per vault under `root`.
    Disk {
        root: PathBuf,
        /// When set, creating a vault needs this invitation.
        invite: Option<String>,
        open: Mutex<HashMap<String, Arc<VaultStore>>>,
    },
    /// A device serving its own vault to peers. No vault can be created.
    Peer(Arc<VaultStore>),
}

impl Hub {
    pub fn disk(root: PathBuf, invite: Option<String>) -> Result<Hub, Error> {
        std::fs::create_dir_all(&root)?;
        Ok(Hub::Disk {
            root,
            invite,
            open: Mutex::new(HashMap::new()),
        })
    }

    fn get(&self, id: &str) -> Result<Arc<VaultStore>, Error> {
        match self {
            Hub::Peer(v) => {
                if v.info.id == id {
                    Ok(v.clone())
                } else {
                    Err(Error::NotFound)
                }
            }
            Hub::Disk { root, open, .. } => {
                if !valid_id(id) {
                    return Err(Error::NotFound);
                }
                let mut open = open.lock().unwrap();
                if let Some(v) = open.get(id) {
                    return Ok(v.clone());
                }
                let dir = root.join(id);
                let meta = dir.join("vault.json");
                if !meta.exists() {
                    return Err(Error::NotFound);
                }
                let info: VaultInfo = serde_json::from_slice(&std::fs::read(&meta)?)
                    .map_err(|e| Error::Damaged(format!("{}: {e}", meta.display())))?;
                let log = Log::open(&dir.join("entries.log"))?;
                let v = Arc::new(VaultStore::open(info, log)?);
                open.insert(id.to_string(), v.clone());
                Ok(v)
            }
        }
    }

    fn create(&self, info: VaultInfo, invite: Option<&str>) -> Result<bool, Error> {
        let Hub::Disk {
            root,
            invite: needed,
            open,
        } = self
        else {
            return Err(Error::Forbidden);
        };
        if let Some(needed) = needed {
            let ok = invite.is_some_and(|i| {
                // Same time whatever the guess.
                blake3::hash(i.as_bytes()) == blake3::hash(needed.as_bytes())
            });
            if !ok {
                return Err(Error::Forbidden);
            }
        }
        if !valid_id(&info.id)
            || !info.kdf.is_acceptable()
            || unhex(&info.salt).map(|s| s.len()) != Some(16)
        {
            return Err(Error::Protocol("bad vault description".into()));
        }
        parse_public(&info.public_key)?;
        let _guard = open.lock().unwrap();
        let dir = root.join(&info.id);
        let meta = dir.join("vault.json");
        if meta.exists() {
            let have: VaultInfo = serde_json::from_slice(&std::fs::read(&meta)?)
                .map_err(|e| Error::Damaged(e.to_string()))?;
            return if have == info {
                Ok(false)
            } else {
                Err(Error::Exists)
            };
        }
        std::fs::create_dir_all(&dir)?;
        let bytes = serde_json::to_vec_pretty(&info).map_err(|e| Error::Protocol(e.to_string()))?;
        tessella_core::vault::atomic_write(&meta, &bytes)
            .map_err(|e| Error::Io(std::io::Error::other(e.to_string())))?;
        Ok(true)
    }
}

/// A request reduced to what the server looks at.
pub struct Req<'a> {
    pub method: &'a str,
    pub target: &'a str,
    pub auth: Option<&'a str>,
    pub invite: Option<&'a str>,
    pub body: &'a [u8],
}

/// What the server answers.
#[derive(Debug)]
pub struct Resp {
    pub status: u16,
    pub json: bool,
    pub body: Vec<u8>,
    pub count: Option<u64>,
}

impl Resp {
    fn json(status: u16, v: serde_json::Value) -> Resp {
        Resp {
            status,
            json: true,
            body: v.to_string().into_bytes(),
            count: None,
        }
    }

    fn error(e: &Error) -> Resp {
        let status = match e {
            Error::NotFound => 404,
            Error::Unauthorized | Error::ClockSkew => 401,
            Error::Forbidden => 403,
            Error::Exists => 409,
            Error::TooLarge => 413,
            Error::Protocol(_) | Error::BadEntry => 400,
            _ => 500,
        };
        let msg = match e {
            Error::Io(_) | Error::Damaged(_) => "server storage error".to_string(),
            other => other.to_string(),
        };
        Resp::json(status, json!({ "error": msg, "code": e.code() }))
    }
}

/// Answer one request. Pure apart from the vault logs, so it is tested
/// without sockets.
pub fn handle(hub: &Hub, r: &Req) -> Resp {
    match route(hub, r) {
        Ok(resp) => resp,
        Err(e) => Resp::error(&e),
    }
}

fn route(hub: &Hub, r: &Req) -> Result<Resp, Error> {
    let (path, query) = r.target.split_once('?').unwrap_or((r.target, ""));
    let parts: Vec<&str> = path.trim_matches('/').split('/').collect();
    match (r.method, parts.as_slice()) {
        ("GET", ["v1", "health"]) => Ok(Resp::json(
            200,
            json!({ "service": "tessella-sync", "protocol": 1 }),
        )),
        ("POST", ["v1", "vaults"]) => {
            let info: VaultInfo = serde_json::from_slice(r.body)
                .map_err(|_| Error::Protocol("bad vault description".into()))?;
            // Only the holder of the vault's key can create it.
            let public = parse_public(&info.public_key)?;
            wire::verify(
                &public,
                r.auth.ok_or(Error::Unauthorized)?,
                r.method,
                r.target,
                now_ms(),
                r.body,
            )?;
            let created = hub.create(info, r.invite)?;
            Ok(Resp::json(
                if created { 201 } else { 200 },
                json!({ "created": created }),
            ))
        }
        ("GET", ["v1", "vaults", id]) => {
            let v = hub.get(id)?;
            Ok(Resp::json(200, serde_json::to_value(&v.info).unwrap()))
        }
        ("POST", ["v1", "vaults", id, "forget"]) => {
            // A device serving its own log to peers compacts it itself.
            if matches!(hub, Hub::Peer(_)) {
                return Err(Error::NotFound);
            }
            let v = hub.get(id)?;
            wire::verify(
                &v.public,
                r.auth.ok_or(Error::Unauthorized)?,
                r.method,
                r.target,
                now_ms(),
                r.body,
            )?;
            if r.body.len() % 16 != 0 {
                return Err(Error::Protocol("bad ids".into()));
            }
            let ids: std::collections::HashSet<[u8; 16]> = r
                .body
                .chunks_exact(16)
                .map(|c| c.try_into().unwrap())
                .collect();
            let mut log = v.log.lock().unwrap();
            let removed = log.compact(|i| !ids.contains(i))?;
            let count = log.len();
            drop(log);
            let mut resp = Resp::json(200, json!({ "removed": removed, "count": count }));
            resp.count = Some(count);
            Ok(resp)
        }
        (_, ["v1", "vaults", id, "entries"]) => {
            let v = hub.get(id)?;
            wire::verify(
                &v.public,
                r.auth.ok_or(Error::Unauthorized)?,
                r.method,
                r.target,
                now_ms(),
                r.body,
            )?;
            match r.method {
                "GET" => {
                    let mut after = 0u64;
                    let mut max = PULL_BYTES;
                    for kv in query.split('&') {
                        match kv.split_once('=') {
                            Some(("after", n)) => {
                                after =
                                    n.parse().map_err(|_| Error::Protocol("bad after".into()))?
                            }
                            Some(("max", n)) => {
                                max = n
                                    .parse::<u64>()
                                    .map_err(|_| Error::Protocol("bad max".into()))?
                                    .clamp(1, 64 << 20)
                            }
                            _ => {}
                        }
                    }
                    let log = v.log.lock().unwrap();
                    let items = log.read_after(after, max)?;
                    let count = log.len();
                    drop(log);
                    Ok(Resp {
                        status: 200,
                        json: false,
                        body: wire::encode_pull(&items),
                        count: Some(count),
                    })
                }
                "POST" => {
                    let items = wire::decode_push(r.body)?;
                    let mut log = v.log.lock().unwrap();
                    let added = log.append(items)?;
                    let count = log.len();
                    drop(log);
                    let mut resp = Resp::json(200, json!({ "added": added, "count": count }));
                    resp.count = Some(count);
                    Ok(resp)
                }
                _ => Err(Error::NotFound),
            }
        }
        _ => Err(Error::NotFound),
    }
}

/// A server running on its own threads.
pub struct Running {
    pub addr: SocketAddr,
    server: Arc<tiny_http::Server>,
    stop: Arc<AtomicBool>,
    threads: Vec<JoinHandle<()>>,
}

impl Running {
    pub fn stop(mut self) {
        self.shutdown();
    }

    fn shutdown(&mut self) {
        self.stop.store(true, Ordering::SeqCst);
        for _ in &self.threads {
            self.server.unblock();
        }
        for t in self.threads.drain(..) {
            let _ = t.join();
        }
    }
}

impl Drop for Running {
    fn drop(&mut self) {
        self.shutdown();
    }
}

/// Serve `hub` on `addr` (port 0 picks a free one) with `workers` threads.
pub fn serve(hub: Arc<Hub>, addr: &str, workers: usize) -> Result<Running, Error> {
    let server = tiny_http::Server::http(addr)
        .map_err(|e| Error::Io(std::io::Error::other(e.to_string())))?;
    let local = server
        .server_addr()
        .to_ip()
        .ok_or_else(|| Error::Protocol("not an IP address".into()))?;
    let server = Arc::new(server);
    let stop = Arc::new(AtomicBool::new(false));
    let threads = (0..workers.max(1))
        .map(|_| {
            let server = server.clone();
            let hub = hub.clone();
            let stop = stop.clone();
            std::thread::spawn(move || {
                while !stop.load(Ordering::SeqCst) {
                    let Ok(req) = server.recv() else { break };
                    answer(&hub, req);
                }
            })
        })
        .collect();
    Ok(Running {
        addr: local,
        server,
        stop,
        threads,
    })
}

fn answer(hub: &Hub, mut req: tiny_http::Request) {
    let header = |name: &'static str| {
        req.headers()
            .iter()
            .find(|h| h.field.equiv(name))
            .map(|h| h.value.as_str().to_string())
    };
    let auth = header("Authorization");
    let invite = header("X-Tessella-Invite");
    let method = req.method().as_str().to_string();
    let target = req.url().to_string();
    let mut body = Vec::new();
    let resp = if req.body_length().is_some_and(|n| n as u64 > MAX_BODY) {
        Resp::error(&Error::TooLarge)
    } else if let Err(e) = req.as_reader().take(MAX_BODY + 1).read_to_end(&mut body) {
        Resp::error(&Error::Io(e))
    } else if body.len() as u64 > MAX_BODY {
        Resp::error(&Error::TooLarge)
    } else {
        handle(
            hub,
            &Req {
                method: &method,
                target: &target,
                auth: auth.as_deref(),
                invite: invite.as_deref(),
                body: &body,
            },
        )
    };
    let ctype = if resp.json {
        "application/json"
    } else {
        "application/octet-stream"
    };
    let mut out = tiny_http::Response::from_data(resp.body)
        .with_status_code(resp.status)
        .with_header(tiny_http::Header::from_bytes("Content-Type", ctype).unwrap());
    if let Some(c) = resp.count {
        out.add_header(tiny_http::Header::from_bytes("X-Tessella-Count", c.to_string()).unwrap());
    }
    // Lets a device whose clock is off sign with this clock instead.
    out.add_header(tiny_http::Header::from_bytes("X-Tessella-Time", now_ms().to_string()).unwrap());
    let _ = req.respond(out);
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::entry::Entry;
    use crate::keys::{test_keys, KdfParams};

    fn info(keys: &crate::keys::Keys) -> VaultInfo {
        VaultInfo {
            id: "0123456789abcdef0123456789abcdef".into(),
            salt: "00112233445566778899aabbccddeeff".into(),
            kdf: KdfParams::default(),
            public_key: keys.public_key_hex(),
        }
    }

    fn req<'a>(method: &'a str, target: &'a str, auth: Option<&'a str>, body: &'a [u8]) -> Req<'a> {
        Req {
            method,
            target,
            auth,
            invite: None,
            body,
        }
    }

    #[test]
    fn create_push_pull_on_a_disk_hub() {
        let d = tempfile::tempdir().unwrap();
        let hub = Hub::disk(d.path().to_path_buf(), Some("letmein".into())).unwrap();
        let k = test_keys();
        let sk = k.signing_key();
        let inf = info(&k);
        let body = serde_json::to_vec(&inf).unwrap();
        let auth = wire::sign(&sk, "POST", "/v1/vaults", now_ms(), &body);
        // Without the invitation: refused.
        assert_eq!(
            handle(&hub, &req("POST", "/v1/vaults", Some(&auth), &body)).status,
            403
        );
        let mut r = req("POST", "/v1/vaults", Some(&auth), &body);
        r.invite = Some("letmein");
        assert_eq!(handle(&hub, &r).status, 201);
        assert_eq!(handle(&hub, &r).status, 200);
        // Another description under the same id: conflict.
        let mut other = inf.clone();
        other.salt = "ffeeddccbbaa99887766554433221100".into();
        let ob = serde_json::to_vec(&other).unwrap();
        let oa = wire::sign(&sk, "POST", "/v1/vaults", now_ms(), &ob);
        let mut r2 = req("POST", "/v1/vaults", Some(&oa), &ob);
        r2.invite = Some("letmein");
        assert_eq!(handle(&hub, &r2).status, 409);
        // Signed by someone else: refused.
        let stranger = crate::keys::Keys::from_master(&[3; 32]).signing_key();
        let sa = wire::sign(&stranger, "POST", "/v1/vaults", now_ms(), &body);
        let mut r3 = req("POST", "/v1/vaults", Some(&sa), &body);
        r3.invite = Some("letmein");
        assert_eq!(handle(&hub, &r3).status, 401);

        let target = format!("/v1/vaults/{}", inf.id);
        let got = handle(&hub, &req("GET", &target, None, b""));
        assert_eq!(got.status, 200);
        assert_eq!(serde_json::from_slice::<VaultInfo>(&got.body).unwrap(), inf);
        assert_eq!(
            handle(&hub, &req("GET", "/v1/vaults/nope", None, b"")).status,
            404
        );

        let e = Entry::new(&k, "a.md", vec![], b"hello".to_vec(), false, "pc", 1);
        let push = wire::encode_push(&[(e.id, e.seal(&k).unwrap())]);
        let et = format!("/v1/vaults/{}/entries", inf.id);
        assert_eq!(handle(&hub, &req("POST", &et, None, &push)).status, 401);
        let a = wire::sign(&sk, "POST", &et, now_ms(), &push);
        let r = handle(&hub, &req("POST", &et, Some(&a), &push));
        assert_eq!(r.status, 200, "{}", String::from_utf8_lossy(&r.body));
        assert_eq!(r.count, Some(1));
        let pt = format!("/v1/vaults/{}/entries?after=0&max=100", inf.id);
        let a = wire::sign(&sk, "GET", &pt, now_ms(), b"");
        let r = handle(&hub, &req("GET", &pt, Some(&a), b""));
        assert_eq!(r.status, 200);
        let items = wire::decode_pull(&r.body).unwrap();
        assert_eq!(items.len(), 1);
        assert_eq!(
            Entry::open(&k, &items[0].1, &items[0].2).unwrap().content,
            b"hello"
        );
        // A stale signature, a bad query and junk bodies.
        let old = wire::sign(&sk, "GET", &pt, now_ms() - 10 * 60 * 1000, b"");
        assert_eq!(handle(&hub, &req("GET", &pt, Some(&old), b"")).status, 401);
        let bq = format!("/v1/vaults/{}/entries?after=x", inf.id);
        let a = wire::sign(&sk, "GET", &bq, now_ms(), b"");
        assert_eq!(handle(&hub, &req("GET", &bq, Some(&a), b"")).status, 400);
        let a = wire::sign(&sk, "POST", &et, now_ms(), b"xx");
        assert_eq!(handle(&hub, &req("POST", &et, Some(&a), b"xx")).status, 400);
        let a = wire::sign(&sk, "PUT", &et, now_ms(), b"");
        assert_eq!(handle(&hub, &req("PUT", &et, Some(&a), b"")).status, 404);
        assert_eq!(
            handle(&hub, &req("POST", "/v1/vaults", None, b"{")).status,
            400
        );
        assert_eq!(
            handle(&hub, &req("GET", "/v1/health", None, b"")).status,
            200
        );
        assert_eq!(handle(&hub, &req("GET", "/", None, b"")).status, 404);

        // The vault survives a restart of the hub.
        drop(hub);
        let hub = Hub::disk(d.path().to_path_buf(), None).unwrap();
        assert_eq!(hub.get(&inf.id).unwrap().count(), 1);
    }

    #[test]
    fn a_peer_hub_serves_one_vault_and_creates_none() {
        let d = tempfile::tempdir().unwrap();
        let k = test_keys();
        let inf = info(&k);
        let log = Log::open(&d.path().join("l")).unwrap();
        let hub = Hub::Peer(Arc::new(VaultStore::open(inf.clone(), log).unwrap()));
        assert!(hub.get(&inf.id).is_ok());
        assert!(hub.get("ffffffffffffffffffffffffffffffff").is_err());
        let body = serde_json::to_vec(&inf).unwrap();
        let auth = wire::sign(&k.signing_key(), "POST", "/v1/vaults", now_ms(), &body);
        assert_eq!(
            handle(&hub, &req("POST", "/v1/vaults", Some(&auth), &body)).status,
            403
        );
    }
}
