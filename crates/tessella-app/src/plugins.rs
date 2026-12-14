//! Plugins: installed once for the user, turned on per vault with the
//! permissions the user accepted (ADR 0018).
//!
//! A plugin is a folder with `manifest.json` and one JavaScript file. The
//! web view runs that file in a worker with no DOM and no access to the
//! application; everything it does goes through messages that the host checks
//! against the permissions below. This module keeps the files and the grants,
//! and makes the network requests a plugin may make, so the check on the
//! network does not depend on the web view alone.

use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::io::Read;
use std::net::IpAddr;
use std::path::{Path, PathBuf};
use std::time::Duration;

use serde::{Deserialize, Serialize};

/// Version of the plugin API this build provides.
pub const API_VERSION: u32 = 1;
/// Largest plugin script.
pub const MAX_SCRIPT: u64 = 4 * 1024 * 1024;
/// Largest folder a plugin may ship (script, manifest, readme, licence…).
pub const MAX_FOLDER: u64 = 16 * 1024 * 1024;
/// Largest data a plugin may keep for one vault.
pub const MAX_DATA: usize = 1024 * 1024;
/// Largest response body a plugin may fetch.
pub const MAX_FETCH: u64 = 10 * 1024 * 1024;
/// Largest request body a plugin may send.
pub const MAX_FETCH_BODY: usize = 2 * 1024 * 1024;

#[derive(Debug, thiserror::Error)]
pub enum PluginError {
    #[error("{0}")]
    Invalid(String),
    #[error("plugin {0} is not installed")]
    NotInstalled(String),
    #[error("plugin {0} is not turned on for this vault")]
    NotEnabled(String),
    #[error("plugin {0} does not have the permission {1}")]
    Denied(String, String),
    #[error("{0}")]
    Network(String),
    #[error(transparent)]
    Io(#[from] std::io::Error),
}

fn invalid(m: impl Into<String>) -> PluginError {
    PluginError::Invalid(m.into())
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Manifest {
    pub id: String,
    pub name: String,
    pub version: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub author: String,
    /// Plugin API version the plugin was written for.
    pub api: u32,
    #[serde(default = "default_main")]
    pub main: String,
    #[serde(default)]
    pub permissions: Vec<String>,
}

fn default_main() -> String {
    "main.js".into()
}

/// What a permission lets a plugin do.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Permission {
    /// Read notes and other files of the vault, list and search them.
    VaultRead,
    /// Create, change and delete files of the vault.
    VaultWrite,
    /// Read and change the note open in the editor.
    Editor,
    /// HTTPS requests to one host, or to its subdomains with `*.`.
    Network(String),
}

impl Permission {
    pub fn parse(s: &str) -> Result<Permission, PluginError> {
        match s {
            "vault:read" => Ok(Permission::VaultRead),
            "vault:write" => Ok(Permission::VaultWrite),
            "editor" => Ok(Permission::Editor),
            _ => {
                let host = s
                    .strip_prefix("network:")
                    .ok_or_else(|| invalid(format!("unknown permission {s:?}")))?;
                let bare = host.strip_prefix("*.").unwrap_or(host);
                let top = bare.rsplit('.').next().unwrap_or("");
                if !valid_host(bare)
                    || bare.split('.').count() < 2
                    || !top.bytes().any(|b| b.is_ascii_alphabetic())
                {
                    return Err(invalid(format!("not a host name: {host:?}")));
                }
                Ok(Permission::Network(host.to_ascii_lowercase()))
            }
        }
    }

    /// Whether this permission lets a plugin reach `host`.
    pub fn allows_host(&self, host: &str) -> bool {
        let Permission::Network(p) = self else {
            return false;
        };
        let host = host.to_ascii_lowercase();
        match p.strip_prefix("*.") {
            Some(base) => host.ends_with(&format!(".{base}")),
            None => host == *p,
        }
    }
}

fn valid_host(h: &str) -> bool {
    !h.is_empty()
        && h.len() <= 253
        && h.split('.').all(|l| {
            !l.is_empty()
                && l.len() <= 63
                && !l.starts_with('-')
                && !l.ends_with('-')
                && l.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
        })
}

fn valid_id(id: &str) -> bool {
    (2..=64).contains(&id.len())
        && id.as_bytes()[0].is_ascii_alphanumeric()
        && id
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

impl Manifest {
    pub fn parse(bytes: &[u8]) -> Result<Manifest, PluginError> {
        let m: Manifest =
            serde_json::from_slice(bytes).map_err(|e| invalid(format!("manifest.json: {e}")))?;
        m.check()?;
        Ok(m)
    }

    fn check(&self) -> Result<(), PluginError> {
        if !valid_id(&self.id) {
            return Err(invalid(
                "the id must be 2 to 64 lower-case letters, digits or dashes",
            ));
        }
        let name = self.name.trim();
        if name.is_empty() || name.chars().count() > 80 || name.chars().any(char::is_control) {
            return Err(invalid("the name must be 1 to 80 characters"));
        }
        if self.version.is_empty()
            || self.version.len() > 32
            || !self
                .version
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b".-+".contains(&b))
        {
            return Err(invalid("the version must look like 1.2.0"));
        }
        if self.description.chars().count() > 500 || self.author.chars().count() > 120 {
            return Err(invalid("the description or the author is too long"));
        }
        if self.api != API_VERSION {
            return Err(invalid(format!(
                "this plugin needs plugin API {}, Tessella provides {API_VERSION}",
                self.api
            )));
        }
        let main = Path::new(&self.main);
        if main.components().count() != 1
            || !self.main.ends_with(".js")
            || self.main.starts_with('.')
        {
            return Err(invalid(
                "main must be a .js file at the top of the plugin folder",
            ));
        }
        let mut seen = BTreeSet::new();
        for p in &self.permissions {
            Permission::parse(p)?;
            if !seen.insert(p) {
                return Err(invalid(format!("permission {p:?} is listed twice")));
            }
        }
        if self.permissions.len() > 32 {
            return Err(invalid("too many permissions"));
        }
        Ok(())
    }
}

/// What a vault allows a plugin: the permissions the user accepted.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Grant {
    pub permissions: Vec<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
struct VaultFile {
    #[serde(default)]
    enabled: BTreeMap<String, Grant>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PluginInfo {
    pub manifest: Manifest,
    /// On for this vault.
    pub enabled: bool,
    /// Permissions the manifest asks for that the user has not accepted
    /// (after an update): the plugin stays off until they are.
    pub new_permissions: Vec<String>,
}

/// Plugins installed for the user and the grants of one vault.
pub struct Plugins {
    /// `$XDG_DATA_HOME/tessella/plugins`: one folder per plugin.
    dir: PathBuf,
    /// `$XDG_DATA_HOME/tessella/vaults/<id>/plugins.json`.
    vault_file: PathBuf,
    /// `$XDG_DATA_HOME/tessella/vaults/<id>/plugin-data`.
    data_dir: PathBuf,
}

impl Plugins {
    pub fn new(data_root: &Path, vault_root: &Path) -> Plugins {
        let vault = data_root
            .join("vaults")
            .join(tessella_core::dirs::vault_id(vault_root));
        Plugins {
            dir: data_root.join("plugins"),
            vault_file: vault.join("plugins.json"),
            data_dir: vault.join("plugin-data"),
        }
    }

    fn read_vault(&self) -> VaultFile {
        fs::read(&self.vault_file)
            .ok()
            .and_then(|b| serde_json::from_slice(&b).ok())
            .unwrap_or_default()
    }

    fn write_vault(&self, v: &VaultFile) -> Result<(), PluginError> {
        if let Some(d) = self.vault_file.parent() {
            fs::create_dir_all(d)?;
        }
        let b = serde_json::to_vec_pretty(v).map_err(|e| invalid(e.to_string()))?;
        tessella_core::vault::atomic_write(&self.vault_file, &b).map_err(|e| invalid(e.to_string()))
    }

    fn plugin_dir(&self, id: &str) -> Result<PathBuf, PluginError> {
        if !valid_id(id) {
            return Err(PluginError::NotInstalled(id.into()));
        }
        Ok(self.dir.join(id))
    }

    pub fn manifest(&self, id: &str) -> Result<Manifest, PluginError> {
        let dir = self.plugin_dir(id)?;
        let bytes = fs::read(dir.join("manifest.json"))
            .map_err(|_| PluginError::NotInstalled(id.into()))?;
        let m = Manifest::parse(&bytes)?;
        if m.id != id {
            return Err(invalid(format!("folder {id} holds plugin {}", m.id)));
        }
        Ok(m)
    }

    /// Installed plugins, by name.
    pub fn list(&self) -> Vec<PluginInfo> {
        let vault = self.read_vault();
        let mut out: Vec<PluginInfo> = fs::read_dir(&self.dir)
            .into_iter()
            .flatten()
            .flatten()
            .filter_map(|e| self.manifest(e.file_name().to_str()?).ok())
            .map(|manifest| {
                let grant = vault.enabled.get(&manifest.id);
                let new_permissions = match grant {
                    Some(g) => manifest
                        .permissions
                        .iter()
                        .filter(|p| !g.permissions.contains(p))
                        .cloned()
                        .collect(),
                    None => Vec::new(),
                };
                PluginInfo {
                    enabled: grant.is_some() && new_permissions.is_empty(),
                    new_permissions,
                    manifest,
                }
            })
            .collect();
        out.sort_by(|a, b| {
            a.manifest
                .name
                .to_lowercase()
                .cmp(&b.manifest.name.to_lowercase())
                .then_with(|| a.manifest.id.cmp(&b.manifest.id))
        });
        out
    }

    /// Copies a plugin folder into place, replacing an older version of the
    /// same plugin. Only regular files are copied; links and sub-folders are
    /// refused so a plugin cannot point outside its folder.
    pub fn install(&self, from: &Path) -> Result<Manifest, PluginError> {
        let manifest = Manifest::parse(
            &fs::read(from.join("manifest.json"))
                .map_err(|_| invalid("this folder has no manifest.json"))?,
        )?;
        let mut files = Vec::new();
        let mut total = 0u64;
        for e in fs::read_dir(from)? {
            let e = e?;
            let ty = e.file_type()?;
            let name = e.file_name();
            let name = name
                .to_str()
                .ok_or_else(|| invalid("a file name is not valid UTF-8"))?
                .to_string();
            if name.starts_with('.') {
                continue;
            }
            if !ty.is_file() {
                return Err(invalid(format!(
                    "{name} is not a regular file: a plugin folder holds files only"
                )));
            }
            total += e.metadata()?.len();
            files.push(name);
        }
        if total > MAX_FOLDER {
            return Err(invalid("the plugin folder is larger than 16 MiB"));
        }
        let script = fs::metadata(from.join(&manifest.main))
            .map_err(|_| invalid(format!("{} is missing", manifest.main)))?;
        if script.len() > MAX_SCRIPT {
            return Err(invalid("the plugin script is larger than 4 MiB"));
        }
        fs::create_dir_all(&self.dir)?;
        let target = self.plugin_dir(&manifest.id)?;
        let staging = self.dir.join(format!(".install-{}", manifest.id));
        let _ = fs::remove_dir_all(&staging);
        fs::create_dir_all(&staging)?;
        let copy = || -> Result<(), PluginError> {
            for name in &files {
                fs::copy(from.join(name), staging.join(name))?;
            }
            Ok(())
        };
        if let Err(e) = copy() {
            let _ = fs::remove_dir_all(&staging);
            return Err(e);
        }
        let old = self.dir.join(format!(".old-{}", manifest.id));
        let _ = fs::remove_dir_all(&old);
        if target.exists() {
            fs::rename(&target, &old)?;
        }
        fs::rename(&staging, &target)?;
        let _ = fs::remove_dir_all(&old);
        Ok(manifest)
    }

    /// Turns a plugin on for this vault. `accepted` must be exactly the
    /// permissions its manifest asks for: the user accepts them all or the
    /// plugin stays off.
    pub fn enable(&self, id: &str, accepted: &[String]) -> Result<(), PluginError> {
        let m = self.manifest(id)?;
        let want: BTreeSet<&String> = m.permissions.iter().collect();
        let got: BTreeSet<&String> = accepted.iter().collect();
        if want != got {
            return Err(invalid(
                "the accepted permissions are not the ones the plugin asks for",
            ));
        }
        let mut v = self.read_vault();
        v.enabled.insert(
            id.into(),
            Grant {
                permissions: m.permissions.clone(),
            },
        );
        self.write_vault(&v)
    }

    pub fn disable(&self, id: &str) -> Result<(), PluginError> {
        let mut v = self.read_vault();
        if v.enabled.remove(id).is_some() {
            self.write_vault(&v)?;
        }
        Ok(())
    }

    /// Removes the plugin for the user. Its grants and data in this vault go
    /// too; other vaults keep theirs, which do nothing without the plugin.
    pub fn uninstall(&self, id: &str) -> Result<(), PluginError> {
        let dir = self.plugin_dir(id)?;
        if !dir.exists() {
            return Err(PluginError::NotInstalled(id.into()));
        }
        self.disable(id)?;
        let _ = fs::remove_file(self.data_dir.join(format!("{id}.json")));
        fs::remove_dir_all(dir)?;
        Ok(())
    }

    /// The permissions a plugin holds in this vault, or an error when it is
    /// not on (or an update asks for more than the user accepted).
    pub fn granted(&self, id: &str) -> Result<Vec<Permission>, PluginError> {
        let m = self.manifest(id)?;
        let v = self.read_vault();
        let g = v
            .enabled
            .get(id)
            .ok_or_else(|| PluginError::NotEnabled(id.into()))?;
        if m.permissions.iter().any(|p| !g.permissions.contains(p)) {
            return Err(PluginError::NotEnabled(id.into()));
        }
        m.permissions.iter().map(|p| Permission::parse(p)).collect()
    }

    /// The script of a plugin that is on.
    pub fn script(&self, id: &str) -> Result<String, PluginError> {
        self.granted(id)?;
        let m = self.manifest(id)?;
        let path = self.plugin_dir(id)?.join(&m.main);
        let md = fs::symlink_metadata(&path)?;
        if !md.is_file() || md.len() > MAX_SCRIPT {
            return Err(invalid("the plugin script is missing or too large"));
        }
        let bytes = fs::read(path)?;
        String::from_utf8(bytes).map_err(|_| invalid("the plugin script is not UTF-8"))
    }

    pub fn data_get(&self, id: &str) -> Result<Option<serde_json::Value>, PluginError> {
        self.granted(id)?;
        match fs::read(self.data_dir.join(format!("{id}.json"))) {
            Ok(b) => Ok(serde_json::from_slice(&b).ok()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(e) => Err(e.into()),
        }
    }

    pub fn data_set(&self, id: &str, value: &serde_json::Value) -> Result<(), PluginError> {
        self.granted(id)?;
        let b = serde_json::to_vec(value).map_err(|e| invalid(e.to_string()))?;
        if b.len() > MAX_DATA {
            return Err(invalid("plugin data is limited to 1 MiB"));
        }
        fs::create_dir_all(&self.data_dir)?;
        tessella_core::vault::atomic_write(&self.data_dir.join(format!("{id}.json")), &b)
            .map_err(|e| invalid(e.to_string()))
    }

    /// Checks that a plugin may reach `url` and returns its host.
    pub fn check_url(&self, id: &str, url: &str) -> Result<String, PluginError> {
        let granted = self.granted(id)?;
        let host = https_host(url)?;
        if !granted.iter().any(|p| p.allows_host(&host)) {
            return Err(PluginError::Denied(id.into(), format!("network:{host}")));
        }
        Ok(host)
    }
}

/// The host of an `https://` address, refusing user names, IP literals and
/// anything but a plain host name with an optional port.
pub fn https_host(url: &str) -> Result<String, PluginError> {
    let rest = url
        .strip_prefix("https://")
        .ok_or_else(|| PluginError::Network("plugins may only fetch https:// addresses".into()))?;
    let authority = rest.split(['/', '?', '#']).next().unwrap_or("");
    if authority.contains('@') || authority.contains('[') {
        return Err(PluginError::Network("not a plain host name".into()));
    }
    let host = match authority.rsplit_once(':') {
        Some((h, port)) if !port.is_empty() && port.bytes().all(|b| b.is_ascii_digit()) => h,
        Some(_) => return Err(PluginError::Network("not a plain host name".into())),
        None => authority,
    };
    let host = host.trim_end_matches('.').to_ascii_lowercase();
    if !valid_host(&host)
        || host.parse::<IpAddr>().is_ok()
        || host.bytes().all(|b| b.is_ascii_digit() || b == b'.')
    {
        return Err(PluginError::Network("not a plain host name".into()));
    }
    Ok(host)
}

/// Addresses a plugin may connect to: the public internet only, never this
/// machine or the local network, whatever a host name resolves to.
pub fn is_public(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => {
            let o = v4.octets();
            !(v4.is_private()
                || v4.is_loopback()
                || v4.is_link_local()
                || v4.is_broadcast()
                || v4.is_documentation()
                || v4.is_unspecified()
                || v4.is_multicast()
                || o[0] == 0
                || (o[0] == 100 && (64..128).contains(&o[1]))
                || (o[0] == 192 && o[1] == 0 && o[2] == 0)
                || (o[0] == 198 && (18..20).contains(&o[1]))
                || o[0] >= 240)
        }
        IpAddr::V6(v6) => {
            if let Some(v4) = v6.to_ipv4_mapped() {
                return is_public(IpAddr::V4(v4));
            }
            let s = v6.segments();
            !(v6.is_loopback()
                || v6.is_unspecified()
                || v6.is_multicast()
                || (s[0] & 0xfe00) == 0xfc00
                || (s[0] & 0xffc0) == 0xfe80
                || (s[0] == 0x2001 && s[1] == 0x0db8)
                || (s[0] == 0x64 && s[1] == 0xff9b))
        }
    }
}

/// Resolves names like the default resolver, then keeps public addresses
/// only (the proxy set in the environment, if any, is let through).
#[derive(Debug)]
struct PublicResolver {
    inner: ureq::unversioned::resolver::DefaultResolver,
    proxy_host: Option<String>,
}

impl ureq::unversioned::resolver::Resolver for PublicResolver {
    fn resolve(
        &self,
        uri: &ureq::http::Uri,
        config: &ureq::config::Config,
        timeout: ureq::unversioned::transport::NextTimeout,
    ) -> Result<ureq::unversioned::resolver::ResolvedSocketAddrs, ureq::Error> {
        let addrs = self.inner.resolve(uri, config, timeout)?;
        let via_proxy = self.proxy_host.is_some() && uri.host() == self.proxy_host.as_deref();
        let mut out = self.empty();
        for a in addrs.iter().filter(|a| via_proxy || is_public(a.ip())) {
            out.push(*a);
        }
        if out.is_empty() {
            return Err(ureq::Error::HostNotFound);
        }
        Ok(out)
    }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FetchRequest {
    pub url: String,
    #[serde(default = "default_method")]
    pub method: String,
    #[serde(default)]
    pub headers: Vec<(String, String)>,
    #[serde(default)]
    pub body: Option<String>,
}

fn default_method() -> String {
    "GET".into()
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FetchResponse {
    pub status: u16,
    pub headers: Vec<(String, String)>,
    pub body: String,
}

/// Headers a plugin may not set: they would let it pass for the user's
/// browser or reach somewhere else than the address checked.
fn forbidden_header(name: &str) -> bool {
    let n = name.to_ascii_lowercase();
    matches!(
        n.as_str(),
        "host"
            | "cookie"
            | "connection"
            | "content-length"
            | "transfer-encoding"
            | "upgrade"
            | "proxy-authorization"
            | "te"
            | "trailer"
    ) || n.starts_with("proxy-")
        || n.is_empty()
        || !n.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
}

/// Makes a plugin's request once `check_url` allowed it. Redirects are not
/// followed: the plugin gets the 3xx answer and may ask for the new address,
/// which is checked again.
pub fn fetch(req: &FetchRequest) -> Result<FetchResponse, PluginError> {
    https_host(&req.url)?;
    let method = req.method.to_ascii_uppercase();
    if !["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD"].contains(&method.as_str()) {
        return Err(PluginError::Network(format!(
            "method {method} is not allowed"
        )));
    }
    if req.body.as_ref().is_some_and(|b| b.len() > MAX_FETCH_BODY) {
        return Err(PluginError::Network(
            "request body larger than 2 MiB".into(),
        ));
    }
    let proxy = ureq::Proxy::try_from_env();
    let config = ureq::Agent::config_builder()
        .timeout_global(Some(Duration::from_secs(30)))
        .http_status_as_error(false)
        .max_redirects(0)
        .tls_config(tessella_sync::client::tls_config())
        .user_agent("Tessella-plugin/1")
        .proxy(proxy.clone())
        .build();
    let agent = ureq::Agent::with_parts(
        config,
        ureq::unversioned::transport::DefaultConnector::new(),
        PublicResolver {
            inner: Default::default(),
            proxy_host: proxy.map(|p| p.host().to_string()),
        },
    );
    let mut builder = ureq::http::Request::builder()
        .method(method.as_str())
        .uri(&req.url);
    for (k, v) in &req.headers {
        if forbidden_header(k) || v.contains(['\r', '\n']) {
            return Err(PluginError::Network(format!("header {k:?} is not allowed")));
        }
        builder = builder.header(k.as_str(), v.as_str());
    }
    let net = |e: &dyn std::fmt::Display| PluginError::Network(e.to_string());
    let resp = match &req.body {
        Some(body) => agent.run(
            builder
                .body(body.clone().into_bytes())
                .map_err(|e| net(&e))?,
        ),
        None => agent.run(builder.body(()).map_err(|e| net(&e))?),
    }
    .map_err(|e| net(&e))?;
    let status = resp.status().as_u16();
    let headers = resp
        .headers()
        .iter()
        .filter(|(k, _)| k.as_str() != "set-cookie")
        .filter_map(|(k, v)| Some((k.to_string(), v.to_str().ok()?.to_string())))
        .collect();
    let mut body = Vec::new();
    resp.into_body()
        .into_reader()
        .take(MAX_FETCH + 1)
        .read_to_end(&mut body)?;
    if body.len() as u64 > MAX_FETCH {
        return Err(PluginError::Network("response larger than 10 MiB".into()));
    }
    Ok(FetchResponse {
        status,
        headers,
        body: String::from_utf8_lossy(&body).into_owned(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn manifest(id: &str, perms: &[&str]) -> String {
        serde_json::json!({
            "id": id, "name": "Word count", "version": "1.0.0", "api": 1,
            "permissions": perms,
        })
        .to_string()
    }

    fn folder(d: &Path, id: &str, perms: &[&str]) -> PathBuf {
        let p = d.join(format!("src-{id}"));
        fs::create_dir_all(&p).unwrap();
        fs::write(p.join("manifest.json"), manifest(id, perms)).unwrap();
        fs::write(p.join("main.js"), "tessella.notice('hi');").unwrap();
        p
    }

    #[test]
    fn manifests_are_checked() {
        assert!(Manifest::parse(manifest("word-count", &["vault:read"]).as_bytes()).is_ok());
        for bad in [
            manifest("Word", &[]),
            manifest("a", &[]),
            manifest("../x", &[]),
            manifest("ok-id", &["disk:all"]),
            manifest("ok-id", &["network:localhost"]),
            manifest("ok-id", &["network:1.2.3.4"]),
            manifest("ok-id", &["network:*"]),
            manifest("ok-id", &["editor", "editor"]),
            r#"{"id":"ok-id","name":"x","version":"1","api":2}"#.into(),
            r#"{"id":"ok-id","name":"x","version":"1","api":1,"main":"../evil.js"}"#.into(),
            r#"{"id":"ok-id","name":"x","version":"1","api":1,"main":"lib/a.js"}"#.into(),
            r#"{"id":"ok-id","name":"","version":"1","api":1}"#.into(),
            r#"{"id":"ok-id","name":"x","version":"1 2","api":1}"#.into(),
            "not json".into(),
        ] {
            assert!(Manifest::parse(bad.as_bytes()).is_err(), "{bad}");
        }
    }

    #[test]
    fn hosts_are_matched_exactly_or_by_subdomain() {
        let exact = Permission::parse("network:api.example.com").unwrap();
        assert!(exact.allows_host("api.example.com"));
        assert!(exact.allows_host("API.example.com"));
        assert!(!exact.allows_host("example.com"));
        assert!(!exact.allows_host("api.example.com.evil.org"));
        let sub = Permission::parse("network:*.example.com").unwrap();
        assert!(sub.allows_host("a.b.example.com"));
        assert!(!sub.allows_host("example.com"));
        assert!(!sub.allows_host("badexample.com"));
        assert!(!Permission::VaultRead.allows_host("example.com"));
    }

    #[test]
    fn only_plain_https_hosts_are_fetched() {
        assert_eq!(
            https_host("https://api.example.com/x?y").unwrap(),
            "api.example.com"
        );
        assert_eq!(
            https_host("https://Api.Example.com:8443").unwrap(),
            "api.example.com"
        );
        for bad in [
            "http://api.example.com/",
            "https://user@api.example.com/",
            "https://127.0.0.1/",
            "https://[::1]/",
            "https://api.example.com:x/",
            "file:///etc/passwd",
            "https:///x",
        ] {
            assert!(https_host(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn local_addresses_are_not_public() {
        for ip in [
            "127.0.0.1",
            "10.1.2.3",
            "172.16.0.1",
            "192.168.1.1",
            "169.254.1.1",
            "0.0.0.0",
            "100.64.0.1",
            "::1",
            "fe80::1",
            "fd00::1",
            "::ffff:192.168.0.1",
            "224.0.0.1",
        ] {
            assert!(!is_public(ip.parse().unwrap()), "{ip}");
        }
        for ip in ["1.1.1.1", "93.184.216.34", "2606:4700::1111"] {
            assert!(is_public(ip.parse().unwrap()), "{ip}");
        }
    }

    #[test]
    fn headers_that_change_the_request_target_are_refused() {
        for h in [
            "Host",
            "cookie",
            "Proxy-Authorization",
            "Transfer-Encoding",
            "bad header",
            "",
        ] {
            assert!(forbidden_header(h), "{h}");
        }
        assert!(!forbidden_header("Authorization"));
        assert!(!forbidden_header("Content-Type"));
    }

    #[test]
    fn install_enable_update_and_uninstall() {
        let d = tempfile::tempdir().unwrap();
        let data = d.path().join("data");
        let vault = d.path().join("vault");
        fs::create_dir_all(&vault).unwrap();
        let p = Plugins::new(&data, &vault);
        let src = folder(d.path(), "word-count", &["vault:read"]);
        fs::write(src.join("README.md"), "# Word count").unwrap();
        fs::write(src.join(".hidden"), "x").unwrap();
        p.install(&src).unwrap();
        assert!(data.join("plugins/word-count/README.md").exists());
        assert!(!data.join("plugins/word-count/.hidden").exists());
        let list = p.list();
        assert_eq!(list.len(), 1);
        assert!(!list[0].enabled);
        // Off: no script, no data, no network.
        assert!(matches!(
            p.script("word-count"),
            Err(PluginError::NotEnabled(_))
        ));
        assert!(p.data_set("word-count", &serde_json::json!(1)).is_err());
        // The user must accept exactly what the manifest asks for.
        assert!(p.enable("word-count", &[]).is_err());
        assert!(p
            .enable("word-count", &["vault:read".into(), "editor".into()])
            .is_err());
        p.enable("word-count", &["vault:read".into()]).unwrap();
        assert!(p.list()[0].enabled);
        assert_eq!(p.script("word-count").unwrap(), "tessella.notice('hi');");
        p.data_set("word-count", &serde_json::json!({"n": 3}))
            .unwrap();
        assert_eq!(
            p.data_get("word-count").unwrap(),
            Some(serde_json::json!({"n": 3}))
        );
        assert!(p
            .data_set("word-count", &serde_json::json!("x".repeat(MAX_DATA)))
            .is_err());
        assert!(matches!(
            p.check_url("word-count", "https://example.com/"),
            Err(PluginError::Denied(..))
        ));
        // An update that asks for more stays off until accepted again.
        let src2 = folder(
            d.path(),
            "word-count",
            &["vault:read", "network:api.example.com"],
        );
        p.install(&src2).unwrap();
        let info = &p.list()[0];
        assert!(!info.enabled);
        assert_eq!(info.new_permissions, ["network:api.example.com"]);
        assert!(p.script("word-count").is_err());
        p.enable(
            "word-count",
            &["vault:read".into(), "network:api.example.com".into()],
        )
        .unwrap();
        assert_eq!(
            p.check_url("word-count", "https://api.example.com/v1")
                .unwrap(),
            "api.example.com"
        );
        assert!(p.check_url("word-count", "https://example.com/").is_err());
        // Another vault does not see the grant.
        let other = Plugins::new(&data, &d.path().join("other"));
        assert!(!other.list()[0].enabled);
        p.disable("word-count").unwrap();
        assert!(p.script("word-count").is_err());
        p.uninstall("word-count").unwrap();
        assert!(p.list().is_empty());
        assert!(p.uninstall("word-count").is_err());
    }

    #[test]
    fn install_refuses_links_folders_and_oversized_scripts() {
        let d = tempfile::tempdir().unwrap();
        let p = Plugins::new(&d.path().join("data"), d.path());
        let src = folder(d.path(), "linky", &[]);
        std::os::unix::fs::symlink("/etc/passwd", src.join("passwd")).unwrap();
        assert!(p.install(&src).is_err());
        let src = folder(d.path(), "nested", &[]);
        fs::create_dir(src.join("lib")).unwrap();
        assert!(p.install(&src).is_err());
        let src = folder(d.path(), "huge", &[]);
        fs::write(src.join("main.js"), vec![b' '; MAX_SCRIPT as usize + 1]).unwrap();
        assert!(p.install(&src).is_err());
        let src = d.path().join("empty");
        fs::create_dir_all(&src).unwrap();
        assert!(p.install(&src).is_err());
        assert!(p.list().is_empty());
        // A folder whose manifest names another plugin is not loaded.
        let wrong = d.path().join("data/plugins/other-id");
        fs::create_dir_all(&wrong).unwrap();
        fs::write(wrong.join("manifest.json"), manifest("word-count", &[])).unwrap();
        assert!(p.list().is_empty());
        assert!(p.manifest("../etc").is_err());
    }

    #[test]
    fn fetch_refuses_local_addresses_and_bad_requests() {
        let local = FetchRequest {
            url: "https://localhost/".into(),
            method: "GET".into(),
            headers: vec![],
            body: None,
        };
        // localhost resolves to 127.0.0.1 or ::1, which plugins never reach.
        if ureq::Proxy::try_from_env().is_none() {
            assert!(fetch(&local).is_err());
        }
        let mut bad = local.clone();
        bad.method = "CONNECT".into();
        assert!(fetch(&bad).is_err());
        let mut bad = local.clone();
        bad.headers = vec![("Host".into(), "x".into())];
        assert!(fetch(&bad).is_err());
        let mut bad = local;
        bad.body = Some("x".repeat(MAX_FETCH_BODY + 1));
        assert!(fetch(&bad).is_err());
    }
}
