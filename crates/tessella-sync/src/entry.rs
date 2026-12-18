//! An entry is one version of one file, sealed so that only devices with the
//! vault's keys can read it or make one that others accept.

use chacha20poly1305::aead::{Aead, KeyInit, Payload};
use chacha20poly1305::{XChaCha20Poly1305, XNonce};
use serde::{Deserialize, Serialize};

use crate::keys::{hex, random, unhex, Keys};
use crate::Error;

/// Opaque entry id, the only thing a server sees besides the sealed bytes.
pub type EntryId = [u8; 16];

/// Largest file content an entry carries.
pub const MAX_CONTENT: u64 = 512 * 1024 * 1024;

const FORMAT: u8 = 1;

/// What an entry says about its version, all of it encrypted.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Header {
    pub path: String,
    #[serde(with = "ids")]
    pub parents: Vec<EntryId>,
    /// One more than the highest parent; 1 for a first version.
    pub gen: u64,
    pub deleted: bool,
    /// blake3 of the content, hex.
    pub hash: String,
    pub size: u64,
    /// Name of the device that made it, for display.
    pub device: String,
    /// Milliseconds since the epoch on that device.
    pub time: u64,
    /// On a deletion made by a rename: the path the file moved to. Absent
    /// otherwise, so versions from before renames existed read the same.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub moved: Option<String>,
}

/// A decrypted entry.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Entry {
    pub id: EntryId,
    pub header: Header,
    pub content: Vec<u8>,
}

impl Entry {
    /// A new version of `path`. `parents` are sorted; the id follows from them.
    pub fn new(
        keys: &Keys,
        path: &str,
        mut parents: Vec<(EntryId, u64)>,
        content: Vec<u8>,
        deleted: bool,
        device: &str,
        time: u64,
    ) -> Entry {
        parents.sort();
        parents.dedup();
        let gen = parents.iter().map(|p| p.1).max().unwrap_or(0) + 1;
        let parents: Vec<EntryId> = parents.into_iter().map(|p| p.0).collect();
        let hash = blake3::hash(&content);
        let header = Header {
            path: path.to_string(),
            parents,
            gen,
            deleted,
            hash: hash.to_hex().to_string(),
            size: content.len() as u64,
            device: device.to_string(),
            time,
            moved: None,
        };
        let id = entry_id(keys, &header);
        Entry {
            id,
            header,
            content,
        }
    }

    /// The same deletion, marked as a move to `to` (its id changes with it).
    pub fn moved_to(mut self, keys: &Keys, to: &str) -> Entry {
        self.header.moved = Some(to.to_string());
        self.id = entry_id(keys, &self.header);
        self
    }

    /// Encrypt for storage and transport.
    pub fn seal(&self, keys: &Keys) -> Result<Vec<u8>, Error> {
        let header =
            serde_json::to_vec(&self.header).map_err(|e| Error::Protocol(e.to_string()))?;
        let body = zstd::bulk::compress(&self.content, 3)?;
        let mut plain = Vec::with_capacity(4 + header.len() + body.len());
        plain.extend_from_slice(&(header.len() as u32).to_le_bytes());
        plain.extend_from_slice(&header);
        plain.extend_from_slice(&body);
        let nonce = random::<24>();
        let cipher = XChaCha20Poly1305::new((&keys.enc).into());
        let sealed = cipher
            .encrypt(
                XNonce::from_slice(&nonce),
                Payload {
                    msg: &plain,
                    aad: &self.id,
                },
            )
            .map_err(|_| Error::Protocol("encryption failed".into()))?;
        let mut out = Vec::with_capacity(1 + 24 + sealed.len());
        out.push(FORMAT);
        out.extend_from_slice(&nonce);
        out.extend_from_slice(&sealed);
        Ok(out)
    }

    /// Decrypt and check an entry. Fails on anything not made with these keys,
    /// on tampering, and on an id that does not match the content.
    pub fn open(keys: &Keys, id: &EntryId, blob: &[u8]) -> Result<Entry, Error> {
        if blob.len() < 1 + 24 + 16 || blob[0] != FORMAT {
            return Err(Error::BadEntry);
        }
        let cipher = XChaCha20Poly1305::new((&keys.enc).into());
        let plain = cipher
            .decrypt(
                XNonce::from_slice(&blob[1..25]),
                Payload {
                    msg: &blob[25..],
                    aad: id,
                },
            )
            .map_err(|_| Error::BadEntry)?;
        if plain.len() < 4 {
            return Err(Error::BadEntry);
        }
        let hlen = u32::from_le_bytes(plain[..4].try_into().unwrap()) as usize;
        let rest = &plain[4..];
        if hlen > rest.len() {
            return Err(Error::BadEntry);
        }
        let header: Header = serde_json::from_slice(&rest[..hlen]).map_err(|_| Error::BadEntry)?;
        if header.size > MAX_CONTENT {
            return Err(Error::BadEntry);
        }
        let content = zstd::bulk::decompress(&rest[hlen..], header.size as usize)
            .map_err(|_| Error::BadEntry)?;
        if content.len() as u64 != header.size
            || blake3::hash(&content).to_hex().as_str() != header.hash
            || &entry_id(keys, &header) != id
        {
            return Err(Error::BadEntry);
        }
        Ok(Entry {
            id: *id,
            header,
            content,
        })
    }
}

/// The id of a version: a keyed hash of what makes it that version, so equal
/// versions made on two devices are one entry.
pub fn entry_id(keys: &Keys, h: &Header) -> EntryId {
    let mut hasher = blake3::Hasher::new_keyed(&keys.id);
    hasher.update(b"entry v1\0");
    hasher.update(&(h.path.len() as u64).to_le_bytes());
    hasher.update(h.path.as_bytes());
    let mut parents = h.parents.clone();
    parents.sort();
    hasher.update(&(parents.len() as u64).to_le_bytes());
    for p in &parents {
        hasher.update(p);
    }
    hasher.update(h.hash.as_bytes());
    hasher.update(&[h.deleted as u8]);
    // Only a move adds to the hash, so ids of other versions stay the same.
    if let Some(to) = &h.moved {
        hasher.update(b"moved\0");
        hasher.update(&(to.len() as u64).to_le_bytes());
        hasher.update(to.as_bytes());
    }
    let mut id = [0u8; 16];
    id.copy_from_slice(&hasher.finalize().as_bytes()[..16]);
    id
}

pub fn id_hex(id: &EntryId) -> String {
    hex(id)
}

pub fn id_from_hex(s: &str) -> Option<EntryId> {
    unhex(s)?.try_into().ok()
}

mod ids {
    use super::{id_from_hex, id_hex, EntryId};
    use serde::{Deserialize, Deserializer, Serializer};

    pub fn serialize<S: Serializer>(v: &[EntryId], s: S) -> Result<S::Ok, S::Error> {
        s.collect_seq(v.iter().map(id_hex))
    }

    pub fn deserialize<'de, D: Deserializer<'de>>(d: D) -> Result<Vec<EntryId>, D::Error> {
        let v: Vec<String> = Vec::deserialize(d)?;
        v.iter()
            .map(|s| id_from_hex(s).ok_or_else(|| serde::de::Error::custom("bad id")))
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::keys::test_keys;

    #[test]
    fn seal_open_roundtrip_and_tamper_detection() {
        let k = test_keys();
        let e = Entry::new(
            &k,
            "Notes/Été.md",
            vec![],
            b"# Hi\n".to_vec(),
            false,
            "pc",
            5,
        );
        assert_eq!(e.header.gen, 1);
        let blob = e.seal(&k).unwrap();
        assert!(!blob.windows(4).any(|w| w == b"Note"));
        assert_eq!(Entry::open(&k, &e.id, &blob).unwrap(), e);
        // Another seal of the same version differs but opens to the same entry.
        let blob2 = e.seal(&k).unwrap();
        assert_ne!(blob, blob2);
        assert_eq!(Entry::open(&k, &e.id, &blob2).unwrap(), e);
        // A flipped byte, a wrong id, other keys or junk all fail.
        let mut bad = blob.clone();
        let n = bad.len() - 1;
        bad[n] ^= 1;
        assert!(Entry::open(&k, &e.id, &bad).is_err());
        assert!(Entry::open(&k, &[0; 16], &blob).is_err());
        let other = crate::keys::Keys::from_master(&[9; 32]);
        assert!(Entry::open(&other, &e.id, &blob).is_err());
        assert!(Entry::open(&k, &e.id, &[1, 2, 3]).is_err());
        assert!(Entry::open(&k, &e.id, &[]).is_err());
    }

    #[test]
    fn ids_depend_on_version_not_on_device_or_time() {
        let k = test_keys();
        let a = Entry::new(&k, "a.md", vec![], b"x".to_vec(), false, "pc", 1);
        let b = Entry::new(&k, "a.md", vec![], b"x".to_vec(), false, "phone", 99);
        assert_eq!(a.id, b.id);
        let c = Entry::new(&k, "a.md", vec![(a.id, 1)], b"y".to_vec(), false, "pc", 2);
        assert_eq!(c.header.gen, 2);
        let d = Entry::new(&k, "a.md", vec![(a.id, 1)], b"y".to_vec(), true, "pc", 2);
        assert_ne!(c.id, d.id);
        let e = Entry::new(&k, "b.md", vec![], b"x".to_vec(), false, "pc", 1);
        assert_ne!(a.id, e.id);
        // Parent order does not matter.
        let m1 = Entry::new(
            &k,
            "a.md",
            vec![(c.id, 2), (d.id, 2)],
            b"z".to_vec(),
            false,
            "pc",
            3,
        );
        let m2 = Entry::new(
            &k,
            "a.md",
            vec![(d.id, 2), (c.id, 2)],
            b"z".to_vec(),
            false,
            "pc",
            3,
        );
        assert_eq!(m1.id, m2.id);
        assert_eq!(m1.header.gen, 3);
        assert_eq!(id_from_hex(&id_hex(&m1.id)), Some(m1.id));
        assert_eq!(id_from_hex("00"), None);
    }

    #[test]
    fn a_forged_header_with_a_valid_seal_is_refused() {
        // A key holder could seal a header whose id does not match: the id
        // check catches it.
        let k = test_keys();
        let mut e = Entry::new(&k, "a.md", vec![], b"x".to_vec(), false, "pc", 1);
        e.header.path = "b.md".into();
        let blob = e.seal(&k).unwrap();
        assert!(Entry::open(&k, &e.id, &blob).is_err());
    }
}
