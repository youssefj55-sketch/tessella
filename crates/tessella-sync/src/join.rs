//! The join code: what a second device needs, besides the passphrase, to
//! join a vault. It holds the vault's public parameters (id, salt, key
//! derivation settings, public key) and, if there is one, the server's
//! address. It is not secret: without the passphrase it opens nothing.
//!
//! Format: `TSL1-` then base64url (no padding) of
//! `id[16] salt[16] m:u32 t:u32 p:u32 public_key[32] server(utf-8) check[4]`,
//! where `check` is the start of the BLAKE3 hash of what comes before it, so
//! that a code cut short or mistyped is refused rather than misread.

use crate::keys::{hex, unhex, KdfParams, VaultInfo};
use crate::Error;

const PREFIX: &str = "TSL1-";
const FIXED: usize = 16 + 16 + 12 + 32;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct JoinCode {
    pub info: VaultInfo,
    pub server: Option<String>,
}

fn bad() -> Error {
    Error::Protocol("this join code is not valid; copy it again from the first device".into())
}

impl JoinCode {
    pub fn encode(&self) -> Result<String, Error> {
        let mut b = Vec::with_capacity(FIXED + 64);
        for (h, n) in [(&self.info.id, 16), (&self.info.salt, 16)] {
            let v = unhex(h).filter(|v| v.len() == n).ok_or_else(bad)?;
            b.extend_from_slice(&v);
        }
        for x in [self.info.kdf.m, self.info.kdf.t, self.info.kdf.p] {
            b.extend_from_slice(&x.to_le_bytes());
        }
        let pk = unhex(&self.info.public_key)
            .filter(|v| v.len() == 32)
            .ok_or_else(bad)?;
        b.extend_from_slice(&pk);
        if let Some(s) = &self.server {
            b.extend_from_slice(s.as_bytes());
        }
        let check = blake3::hash(&b);
        b.extend_from_slice(&check.as_bytes()[..4]);
        Ok(format!("{PREFIX}{}", b64_encode(&b)))
    }

    pub fn decode(code: &str) -> Result<JoinCode, Error> {
        // Accept a code wrapped or spaced by a chat app or an e-mail.
        let clean: String = code.chars().filter(|c| !c.is_whitespace()).collect();
        let body = clean.strip_prefix(PREFIX).ok_or_else(bad)?;
        let mut b = b64_decode(body).ok_or_else(bad)?;
        if b.len() < FIXED + 4 {
            return Err(bad());
        }
        let check = b.split_off(b.len() - 4);
        if blake3::hash(&b).as_bytes()[..4] != check[..] {
            return Err(bad());
        }
        let u = |i: usize| u32::from_le_bytes([b[i], b[i + 1], b[i + 2], b[i + 3]]);
        let info = VaultInfo {
            id: hex(&b[0..16]),
            salt: hex(&b[16..32]),
            kdf: KdfParams {
                m: u(32),
                t: u(36),
                p: u(40),
            },
            public_key: hex(&b[44..76]),
        };
        if !info.kdf.is_acceptable() {
            return Err(bad());
        }
        let server = match &b[FIXED..] {
            [] => None,
            s => Some(
                std::str::from_utf8(s)
                    .ok()
                    .filter(|s| !s.chars().any(char::is_control))
                    .ok_or_else(bad)?
                    .to_string(),
            ),
        };
        Ok(JoinCode { info, server })
    }
}

const ALPHABET: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

fn b64_encode(data: &[u8]) -> String {
    let mut out = String::with_capacity(data.len() * 4 / 3 + 3);
    for chunk in data.chunks(3) {
        let n = chunk
            .iter()
            .enumerate()
            .fold(0u32, |acc, (i, &x)| acc | (x as u32) << (16 - 8 * i));
        let chars = chunk.len() + 1;
        for i in 0..chars {
            out.push(ALPHABET[(n >> (18 - 6 * i) & 63) as usize] as char);
        }
    }
    out
}

fn b64_decode(s: &str) -> Option<Vec<u8>> {
    if s.len() % 4 == 1 {
        return None;
    }
    let mut out = Vec::with_capacity(s.len() * 3 / 4);
    for chunk in s.as_bytes().chunks(4) {
        let mut n = 0u32;
        for (i, &c) in chunk.iter().enumerate() {
            let v = ALPHABET.iter().position(|&a| a == c)? as u32;
            n |= v << (18 - 6 * i);
        }
        for i in 0..chunk.len() - 1 {
            out.push((n >> (16 - 8 * i)) as u8);
        }
    }
    Some(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use proptest::prelude::*;

    fn info() -> VaultInfo {
        VaultInfo {
            id: "00112233445566778899aabbccddeeff".into(),
            salt: "ffeeddccbbaa99887766554433221100".into(),
            kdf: KdfParams::default(),
            public_key: "ab".repeat(32),
        }
    }

    #[test]
    fn round_trips_with_and_without_a_server() {
        for server in [None, Some("https://notes.example.org".to_string())] {
            let c = JoinCode {
                info: info(),
                server,
            };
            let s = c.encode().unwrap();
            assert!(s.starts_with("TSL1-"));
            let spaced = format!("  {}\n{} ", &s[..20], &s[20..]);
            assert_eq!(JoinCode::decode(&spaced).unwrap(), c);
        }
    }

    #[test]
    fn rejects_damaged_codes() {
        let s = JoinCode {
            info: info(),
            server: None,
        }
        .encode()
        .unwrap();
        assert!(JoinCode::decode(&s[..s.len() - 10]).is_err());
        let with_server = JoinCode {
            info: info(),
            server: Some("https://notes.example.org".into()),
        }
        .encode()
        .unwrap();
        assert!(JoinCode::decode(&with_server[..with_server.len() - 3]).is_err());
        let typo = with_server.replacen('A', "B", 1);
        assert!(typo == with_server || JoinCode::decode(&typo).is_err());
        assert!(JoinCode::decode(&s.replace("TSL1-", "TSL2-")).is_err());
        assert!(JoinCode::decode(&format!("{s}!")).is_err());
        assert!(JoinCode::decode("").is_err());
        let mut weak = info();
        weak.kdf.m = 1024;
        let w = JoinCode {
            info: weak,
            server: None,
        }
        .encode()
        .unwrap();
        assert!(JoinCode::decode(&w).is_err());
    }

    proptest! {
        #[test]
        fn base64_round_trips(data in proptest::collection::vec(any::<u8>(), 0..200)) {
            prop_assert_eq!(b64_decode(&b64_encode(&data)).unwrap(), data);
        }

        #[test]
        fn decode_never_panics(s in "\\PC{0,200}") {
            let _ = JoinCode::decode(&s);
        }
    }
}
