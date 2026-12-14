//! Bytes on the wire: batches of sealed entries and request signatures.

use ed25519_dalek::{Signature, Signer, SigningKey, Verifier, VerifyingKey};

use crate::entry::EntryId;
use crate::keys::{hex, unhex};
use crate::log::MAX_BLOB;
use crate::Error;

/// Requests older or newer than this are refused.
pub const MAX_SKEW_MS: u64 = 5 * 60 * 1000;

/// A pushed batch: id, u32 length, sealed bytes, repeated.
pub fn encode_push(items: &[(EntryId, Vec<u8>)]) -> Vec<u8> {
    let mut out = Vec::with_capacity(items.iter().map(|i| 20 + i.1.len()).sum());
    for (id, blob) in items {
        out.extend_from_slice(id);
        out.extend_from_slice(&(blob.len() as u32).to_le_bytes());
        out.extend_from_slice(blob);
    }
    out
}

pub fn decode_push(mut b: &[u8]) -> Result<Vec<(EntryId, &[u8])>, Error> {
    let mut out = Vec::new();
    while !b.is_empty() {
        if b.len() < 20 {
            return Err(Error::Protocol("truncated batch".into()));
        }
        let id: EntryId = b[..16].try_into().unwrap();
        let len = u32::from_le_bytes(b[16..20].try_into().unwrap());
        if len > MAX_BLOB || b.len() - 20 < len as usize {
            return Err(Error::Protocol("truncated batch".into()));
        }
        out.push((id, &b[20..20 + len as usize]));
        b = &b[20 + len as usize..];
    }
    Ok(out)
}

/// A pulled batch: u64 sequence number, then as in a push.
pub fn encode_pull(items: &[(u64, EntryId, Vec<u8>)]) -> Vec<u8> {
    let mut out = Vec::with_capacity(items.iter().map(|i| 28 + i.2.len()).sum());
    for (seq, id, blob) in items {
        out.extend_from_slice(&seq.to_le_bytes());
        out.extend_from_slice(id);
        out.extend_from_slice(&(blob.len() as u32).to_le_bytes());
        out.extend_from_slice(blob);
    }
    out
}

pub fn decode_pull(mut b: &[u8]) -> Result<Vec<(u64, EntryId, Vec<u8>)>, Error> {
    let mut out = Vec::new();
    while !b.is_empty() {
        if b.len() < 28 {
            return Err(Error::Protocol("truncated batch".into()));
        }
        let seq = u64::from_le_bytes(b[..8].try_into().unwrap());
        let id: EntryId = b[8..24].try_into().unwrap();
        let len = u32::from_le_bytes(b[24..28].try_into().unwrap());
        if len > MAX_BLOB || b.len() - 28 < len as usize {
            return Err(Error::Protocol("truncated batch".into()));
        }
        out.push((seq, id, b[28..28 + len as usize].to_vec()));
        b = &b[28 + len as usize..];
    }
    Ok(out)
}

fn message(method: &str, target: &str, ts: u64, body: &[u8]) -> Vec<u8> {
    format!(
        "tessella-sync v1\n{method}\n{target}\n{ts}\n{}",
        blake3::hash(body).to_hex()
    )
    .into_bytes()
}

/// The `Authorization` header value for a request.
pub fn sign(key: &SigningKey, method: &str, target: &str, ts: u64, body: &[u8]) -> String {
    let sig = key.sign(&message(method, target, ts, body));
    format!("Tessella ts={ts},sig={}", hex(&sig.to_bytes()))
}

/// Check an `Authorization` header against the vault's public key.
pub fn verify(
    public: &VerifyingKey,
    header: &str,
    method: &str,
    target: &str,
    now: u64,
    body: &[u8],
) -> Result<(), Error> {
    let rest = header
        .strip_prefix("Tessella ")
        .ok_or(Error::Unauthorized)?;
    let mut ts = None;
    let mut sig = None;
    for part in rest.split(',') {
        match part.split_once('=') {
            Some(("ts", v)) => ts = v.parse::<u64>().ok(),
            Some(("sig", v)) => sig = unhex(v),
            _ => {}
        }
    }
    let ts = ts.ok_or(Error::Unauthorized)?;
    if ts.abs_diff(now) > MAX_SKEW_MS {
        return Err(Error::ClockSkew);
    }
    let sig: [u8; 64] = sig
        .and_then(|s| s.try_into().ok())
        .ok_or(Error::Unauthorized)?;
    public
        .verify(
            &message(method, target, ts, body),
            &Signature::from_bytes(&sig),
        )
        .map_err(|_| Error::Unauthorized)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::keys::test_keys;

    #[test]
    fn batches_roundtrip_and_truncation_is_caught() {
        let items = vec![([1u8; 16], b"abc".to_vec()), ([2u8; 16], vec![])];
        let b = encode_push(&items);
        let back = decode_push(&b).unwrap();
        assert_eq!(back.len(), 2);
        assert_eq!(back[0].1, b"abc");
        assert!(decode_push(&b[..b.len() - 1]).is_err());
        assert!(decode_push(&b[..10]).is_err());
        assert!(decode_push(&b[..22]).is_err());
        let pulled = vec![(4u64, [3u8; 16], b"xyz".to_vec())];
        let b = encode_pull(&pulled);
        assert_eq!(decode_pull(&b).unwrap(), pulled);
        assert!(decode_pull(&b[..b.len() - 1]).is_err());
        assert!(decode_pull(&b[..5]).is_err());
        assert!(decode_pull(&[]).unwrap().is_empty());
    }

    #[test]
    fn signatures_bind_method_target_time_and_body() {
        let k = test_keys();
        let key = k.signing_key();
        let pk = k.public_key();
        let h = sign(&key, "POST", "/v1/vaults/x/entries", 1_000_000, b"body");
        assert!(verify(&pk, &h, "POST", "/v1/vaults/x/entries", 1_000_000, b"body").is_ok());
        assert!(verify(&pk, &h, "POST", "/v1/vaults/x/entries", 1_100_000, b"body").is_ok());
        assert!(matches!(
            verify(&pk, &h, "POST", "/v1/vaults/x/entries", 2_000_000, b"body"),
            Err(Error::ClockSkew)
        ));
        assert!(verify(&pk, &h, "GET", "/v1/vaults/x/entries", 1_000_000, b"body").is_err());
        assert!(verify(&pk, &h, "POST", "/v1/vaults/y/entries", 1_000_000, b"body").is_err());
        assert!(verify(&pk, &h, "POST", "/v1/vaults/x/entries", 1_000_000, b"bodY").is_err());
        let other = crate::keys::Keys::from_master(&[1; 32]).public_key();
        assert!(verify(
            &other,
            &h,
            "POST",
            "/v1/vaults/x/entries",
            1_000_000,
            b"body"
        )
        .is_err());
        for bad in [
            "",
            "Bearer x",
            "Tessella ts=1",
            "Tessella sig=00,ts=1000000",
            "Tessella ts=x,sig=00",
        ] {
            assert!(verify(&pk, bad, "POST", "/v1/vaults/x/entries", 1_000_000, b"body").is_err());
        }
    }
}
