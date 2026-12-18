//! Talking to a server or a peer.

use std::sync::atomic::{AtomicI64, Ordering};
use std::sync::Arc;
use std::time::Duration;

use ed25519_dalek::SigningKey;

use crate::entry::EntryId;
use crate::keys::{Keys, VaultInfo};
use crate::wire;
use crate::{now_ms, Error};

/// Entries pulled from a remote, with their sequence numbers there.
pub type Pulled = Vec<(u64, EntryId, Vec<u8>)>;

/// Largest batch a client pushes at once.
pub const PUSH_BYTES: usize = 8 * 1024 * 1024;

/// Anything entries can be exchanged with.
pub trait Remote {
    /// A name for messages, such as the server's address.
    fn name(&self) -> String;
    /// Entries after `after`, about `max` bytes, and how many entries the
    /// remote holds in all.
    fn pull(&self, after: u64, max: u64) -> Result<(Pulled, u64), Error>;
    /// Store entries; returns how many the remote holds in all.
    fn push(&self, items: &[(EntryId, Vec<u8>)]) -> Result<u64, Error>;
    /// Drop entries this device compacted away. `Err(NotFound)` when the
    /// remote does not compact (an older server, or a peer).
    fn forget(&self, _ids: &[EntryId]) -> Result<(), Error> {
        Err(Error::NotFound)
    }
}

// ring rather than aws-lc: aws-lc-sys carries the OpenSSL licence, which is
// not compatible with GPL-3.0. rustls marks ring's provider deprecated only
// because it lacks post-quantum key exchange.
/// TLS through rustls with ring and the system's certificate authorities.
#[allow(deprecated)]
pub fn tls_config() -> ureq::tls::TlsConfig {
    ureq::tls::TlsConfig::builder()
        .provider(ureq::tls::TlsProvider::Rustls)
        .root_certs(ureq::tls::RootCerts::PlatformVerifier)
        .unversioned_rustls_crypto_provider(Arc::new(rustls::crypto::ring::default_provider()))
        .build()
}

fn agent(timeout: Duration) -> ureq::Agent {
    agent_with(timeout, ureq::Proxy::try_from_env())
}

/// `proxy` is the system's for a server, and none for a peer on the local
/// network: a proxy cannot reach it (and must not see it).
fn agent_with(timeout: Duration, proxy: Option<ureq::Proxy>) -> ureq::Agent {
    let tls = tls_config();
    ureq::Agent::config_builder()
        .proxy(proxy)
        .timeout_global(Some(timeout))
        .http_status_as_error(false)
        .tls_config(tls)
        .user_agent("tessella-sync/1")
        .build()
        .into()
}

/// Server addresses are written by people: add the scheme, drop the slash.
pub fn normalize_url(url: &str) -> Result<String, Error> {
    let u = url.trim().trim_end_matches('/');
    let u = if u.contains("://") {
        u.to_string()
    } else {
        format!("https://{u}")
    };
    if !(u.starts_with("https://") || u.starts_with("http://"))
        || u.len() < 10
        || u.contains(char::is_whitespace)
    {
        return Err(Error::Protocol("not a server address".into()));
    }
    Ok(u)
}

fn read(
    resp: ureq::http::Response<ureq::Body>,
    limit: u64,
) -> Result<(u16, Option<u64>, Vec<u8>), Error> {
    let status = resp.status().as_u16();
    let count = resp
        .headers()
        .get("X-Tessella-Count")
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.parse().ok());
    let body = resp
        .into_body()
        .with_config()
        .limit(limit)
        .read_to_vec()
        .map_err(net)?;
    Ok((status, count, body))
}

fn net(e: ureq::Error) -> Error {
    Error::Network(e.to_string())
}

fn status_error(status: u16, body: &[u8]) -> Error {
    let code = serde_json::from_slice::<serde_json::Value>(body)
        .ok()
        .and_then(|v| v.get("code").and_then(|c| c.as_str()).map(String::from));
    match (status, code.as_deref()) {
        (404, _) => Error::NotFound,
        (401, Some("clock_skew")) => Error::ClockSkew,
        (401, _) => Error::Unauthorized,
        (403, _) => Error::Forbidden,
        (409, _) => Error::Exists,
        (413, _) => Error::TooLarge,
        _ => Error::Network(format!("the server answered {status}")),
    }
}

/// Check that a server speaks this protocol.
pub fn health(base: &str) -> Result<(), Error> {
    let base = normalize_url(base)?;
    let resp = agent(Duration::from_secs(10))
        .get(&format!("{base}/v1/health"))
        .call()
        .map_err(net)?;
    let (status, _, body) = read(resp, 4096)?;
    let v: serde_json::Value = serde_json::from_slice(&body).unwrap_or_default();
    if status == 200 && v["service"] == "tessella-sync" {
        Ok(())
    } else {
        Err(Error::Protocol(
            "this address is not a Tessella sync server".into(),
        ))
    }
}

/// The public description of a vault on a server or peer.
pub fn fetch_info(base: &str, id: &str) -> Result<VaultInfo, Error> {
    let base = normalize_url(base)?;
    let resp = agent(Duration::from_secs(15))
        .get(&format!("{base}/v1/vaults/{id}"))
        .call()
        .map_err(net)?;
    let (status, _, body) = read(resp, 64 * 1024)?;
    if status != 200 {
        return Err(status_error(status, &body));
    }
    let info: VaultInfo = serde_json::from_slice(&body)
        .map_err(|_| Error::Protocol("bad vault description".into()))?;
    if info.id != id {
        return Err(Error::Protocol("the server sent another vault".into()));
    }
    Ok(info)
}

/// Register a vault on a server. Returns false when it was already there.
pub fn create_vault(
    base: &str,
    info: &VaultInfo,
    keys: &Keys,
    invite: Option<&str>,
) -> Result<bool, Error> {
    let base = normalize_url(base)?;
    let body = serde_json::to_vec(info).map_err(|e| Error::Protocol(e.to_string()))?;
    let auth = wire::sign(&keys.signing_key(), "POST", "/v1/vaults", now_ms(), &body);
    let mut req = agent(Duration::from_secs(30))
        .post(&format!("{base}/v1/vaults"))
        .header("Authorization", &auth)
        .header("Content-Type", "application/json");
    if let Some(i) = invite.filter(|i| !i.is_empty()) {
        req = req.header("X-Tessella-Invite", i);
    }
    let resp = req.send(&body[..]).map_err(net)?;
    let (status, _, body) = read(resp, 64 * 1024)?;
    match status {
        201 => Ok(true),
        200 => Ok(false),
        _ => Err(status_error(status, &body)),
    }
}

/// A server or peer reached over HTTP.
pub struct HttpRemote {
    base: String,
    vault: String,
    key: SigningKey,
    agent: ureq::Agent,
    /// Added to this computer's clock when signing: set from the server's
    /// clock when it answers that ours is too far off, so that a wrong clock
    /// does not stop the sync.
    clock_offset: AtomicI64,
}

impl HttpRemote {
    pub fn new(base: &str, vault: &str, keys: &Keys) -> Result<HttpRemote, Error> {
        HttpRemote::with_agent(base, vault, keys, agent(Duration::from_secs(120)))
    }

    /// A device on the local network, reached without any proxy.
    pub fn new_lan(base: &str, vault: &str, keys: &Keys) -> Result<HttpRemote, Error> {
        HttpRemote::with_agent(
            base,
            vault,
            keys,
            agent_with(Duration::from_secs(120), None),
        )
    }

    fn with_agent(
        base: &str,
        vault: &str,
        keys: &Keys,
        agent: ureq::Agent,
    ) -> Result<HttpRemote, Error> {
        Ok(HttpRemote {
            base: normalize_url(base)?,
            vault: vault.to_string(),
            key: keys.signing_key(),
            agent,
            clock_offset: AtomicI64::new(0),
        })
    }

    /// Milliseconds added to this computer's clock when signing.
    pub fn clock_offset(&self) -> i64 {
        self.clock_offset.load(Ordering::Relaxed)
    }

    /// For tests: pretend this computer's clock is `ms` off.
    pub fn set_clock_offset(&self, ms: i64) {
        self.clock_offset.store(ms, Ordering::Relaxed);
    }

    /// One signed request. When the server says our clock is off and tells
    /// its own, sign again once with the server's time.
    fn signed(
        &self,
        method: &str,
        target: &str,
        body: &[u8],
        limit: u64,
    ) -> Result<(u16, Option<u64>, Vec<u8>), Error> {
        for attempt in 0..2 {
            let ts = now_ms().saturating_add_signed(self.clock_offset());
            let auth = wire::sign(&self.key, method, target, ts, body);
            let url = format!("{}{target}", self.base);
            let resp = if method == "GET" {
                self.agent.get(&url).header("Authorization", &auth).call()
            } else {
                self.agent
                    .post(&url)
                    .header("Authorization", &auth)
                    .header("Content-Type", "application/octet-stream")
                    .send(body)
            }
            .map_err(net)?;
            let server_time: Option<u64> = resp
                .headers()
                .get("X-Tessella-Time")
                .and_then(|v| v.to_str().ok())
                .and_then(|v| v.parse().ok());
            let (status, count, out) = read(resp, limit)?;
            let skew = status == 401 && matches!(status_error(status, &out), Error::ClockSkew);
            if skew && attempt == 0 {
                if let Some(t) = server_time {
                    self.clock_offset
                        .store(t as i64 - now_ms() as i64, Ordering::Relaxed);
                    continue;
                }
            }
            return Ok((status, count, out));
        }
        unreachable!()
    }
}

impl Remote for HttpRemote {
    fn name(&self) -> String {
        self.base.clone()
    }

    fn pull(&self, after: u64, max: u64) -> Result<(Pulled, u64), Error> {
        let target = format!("/v1/vaults/{}/entries?after={after}&max={max}", self.vault);
        let (status, count, body) = self.signed(
            "GET",
            &target,
            b"",
            max + crate::log::MAX_BLOB as u64 + 1024,
        )?;
        if status != 200 {
            return Err(status_error(status, &body));
        }
        Ok((wire::decode_pull(&body)?, count.unwrap_or(0)))
    }

    fn push(&self, items: &[(EntryId, Vec<u8>)]) -> Result<u64, Error> {
        let target = format!("/v1/vaults/{}/entries", self.vault);
        let body = wire::encode_push(items);
        let (status, count, body) = self.signed("POST", &target, &body, 64 * 1024)?;
        if status != 200 {
            return Err(status_error(status, &body));
        }
        Ok(count.unwrap_or(0))
    }

    fn forget(&self, ids: &[EntryId]) -> Result<(), Error> {
        let target = format!("/v1/vaults/{}/forget", self.vault);
        let body: Vec<u8> = ids.iter().flat_map(|i| i.iter().copied()).collect();
        let (status, _, body) = self.signed("POST", &target, &body, 64 * 1024)?;
        match status {
            200 => Ok(()),
            404 => Err(Error::NotFound),
            _ => Err(status_error(status, &body)),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn urls_get_a_scheme_and_lose_the_slash() {
        assert_eq!(
            normalize_url("sync.example.org/").unwrap(),
            "https://sync.example.org"
        );
        assert_eq!(
            normalize_url(" http://192.168.1.5:7878 ").unwrap(),
            "http://192.168.1.5:7878"
        );
        assert!(normalize_url("ftp://x.org").is_err());
        assert!(normalize_url("a b").is_err());
        assert!(normalize_url("").is_err());
    }

    #[test]
    fn status_codes_become_errors() {
        assert!(matches!(status_error(404, b""), Error::NotFound));
        assert!(matches!(
            status_error(401, br#"{"code":"clock_skew"}"#),
            Error::ClockSkew
        ));
        assert!(matches!(status_error(401, b""), Error::Unauthorized));
        assert!(matches!(status_error(403, b""), Error::Forbidden));
        assert!(matches!(status_error(409, b""), Error::Exists));
        assert!(matches!(status_error(413, b""), Error::TooLarge));
        assert!(matches!(status_error(502, b""), Error::Network(_)));
    }
}
