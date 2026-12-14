//! Keys of a synced vault, all derived from the passphrase and the vault's salt.

use ed25519_dalek::{SigningKey, VerifyingKey};
use rand_core::{OsRng, RngCore};
use serde::{Deserialize, Serialize};
use zeroize::{Zeroize, ZeroizeOnDrop};

use crate::Error;

/// Shortest passphrase the app accepts.
pub const MIN_PASSPHRASE: usize = 12;

/// Argon2id cost, stored with the vault so it can change for new vaults.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct KdfParams {
    /// Memory in KiB.
    pub m: u32,
    pub t: u32,
    pub p: u32,
}

impl Default for KdfParams {
    fn default() -> Self {
        KdfParams {
            m: 64 * 1024,
            t: 3,
            p: 1,
        }
    }
}

impl KdfParams {
    /// Lowest cost accepted from a server or a peer, so that nobody can make a
    /// client derive a key that is cheap to attack.
    pub fn is_acceptable(&self) -> bool {
        self.m >= 19 * 1024
            && self.t >= 2
            && (1..=16).contains(&self.p)
            && self.m <= 4 * 1024 * 1024
    }
}

/// The public part of a vault: what a server or a peer hands out.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct VaultInfo {
    /// Hex, 32 characters.
    pub id: String,
    /// Hex, 32 characters.
    pub salt: String,
    pub kdf: KdfParams,
    /// Hex Ed25519 public key.
    pub public_key: String,
}

/// Every key of one vault. Wiped from memory on drop.
#[derive(Clone, Zeroize, ZeroizeOnDrop)]
pub struct Keys {
    pub(crate) enc: [u8; 32],
    pub(crate) id: [u8; 32],
    pub(crate) sign: [u8; 32],
    pub(crate) lan: [u8; 32],
}

impl std::fmt::Debug for Keys {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Keys(..)")
    }
}

impl Keys {
    /// Derive the keys from a passphrase.
    pub fn derive(passphrase: &str, salt: &[u8], kdf: KdfParams) -> Result<Keys, Error> {
        if !kdf.is_acceptable() {
            return Err(Error::Protocol("key derivation cost is too low".into()));
        }
        let params = argon2::Params::new(kdf.m, kdf.t, kdf.p, Some(32))
            .map_err(|e| Error::Protocol(e.to_string()))?;
        let argon =
            argon2::Argon2::new(argon2::Algorithm::Argon2id, argon2::Version::V0x13, params);
        let mut master = [0u8; 32];
        argon
            .hash_password_into(passphrase.as_bytes(), salt, &mut master)
            .map_err(|e| Error::Protocol(e.to_string()))?;
        let keys = Keys::from_master(&master);
        master.zeroize();
        Ok(keys)
    }

    pub(crate) fn from_master(master: &[u8; 32]) -> Keys {
        let d = |ctx: &str| blake3::derive_key(ctx, master);
        Keys {
            enc: d("tessella sync 2026-12 entry encryption"),
            id: d("tessella sync 2026-12 entry ids"),
            sign: d("tessella sync 2026-12 request signing"),
            lan: d("tessella sync 2026-12 lan tag"),
        }
    }

    pub fn signing_key(&self) -> SigningKey {
        SigningKey::from_bytes(&self.sign)
    }

    pub fn public_key(&self) -> VerifyingKey {
        self.signing_key().verifying_key()
    }

    pub fn public_key_hex(&self) -> String {
        hex(self.public_key().as_bytes())
    }

    /// The tag a LAN peer announces for this vault: derived from the key, so
    /// that only devices of the vault recognise it.
    pub fn lan_tag(&self) -> String {
        hex(&blake3::keyed_hash(&self.lan, b"tag").as_bytes()[..12])
    }

    /// Raw bytes for storage on the device: enc, id, sign, lan.
    pub fn to_bytes(&self) -> Vec<u8> {
        [self.enc, self.id, self.sign, self.lan].concat()
    }

    pub fn from_bytes(b: &[u8]) -> Result<Keys, Error> {
        if b.len() != 128 {
            return Err(Error::Protocol("bad key file".into()));
        }
        let mut k = Keys {
            enc: [0; 32],
            id: [0; 32],
            sign: [0; 32],
            lan: [0; 32],
        };
        k.enc.copy_from_slice(&b[..32]);
        k.id.copy_from_slice(&b[32..64]);
        k.sign.copy_from_slice(&b[64..96]);
        k.lan.copy_from_slice(&b[96..]);
        Ok(k)
    }

    /// Check that these keys belong to the vault described by `info`.
    pub fn check(&self, info: &VaultInfo) -> Result<(), Error> {
        if self.public_key_hex() == info.public_key {
            Ok(())
        } else {
            Err(Error::WrongPassphrase)
        }
    }
}

/// A new vault: random id and salt, keys from the passphrase.
pub fn new_vault(passphrase: &str, kdf: KdfParams) -> Result<(VaultInfo, Keys), Error> {
    if passphrase.chars().count() < MIN_PASSPHRASE {
        return Err(Error::WeakPassphrase);
    }
    let id = random::<16>();
    let salt = random::<16>();
    let keys = Keys::derive(passphrase, &salt, kdf)?;
    let info = VaultInfo {
        id: hex(&id),
        salt: hex(&salt),
        kdf,
        public_key: keys.public_key_hex(),
    };
    Ok((info, keys))
}

/// Keys for an existing vault, checked against its public key.
pub fn join_vault(passphrase: &str, info: &VaultInfo) -> Result<Keys, Error> {
    let salt = unhex(&info.salt).ok_or_else(|| Error::Protocol("bad salt".into()))?;
    if salt.len() != 16 || !valid_id(&info.id) {
        return Err(Error::Protocol("bad vault description".into()));
    }
    let keys = Keys::derive(passphrase, &salt, info.kdf)?;
    keys.check(info)?;
    Ok(keys)
}

/// A random passphrase of 24 characters from an alphabet without look-alikes,
/// in groups of four: about 120 bits.
pub fn generate_passphrase() -> String {
    const ALPHA: &[u8] = b"abcdefghjkmnpqrstuvwxyz23456789";
    let mut out = String::new();
    let mut i = 0;
    while i < 24 {
        let b = random::<1>()[0];
        // Rejection sampling keeps the choice uniform.
        if (b as usize) >= 256 - 256 % ALPHA.len() {
            continue;
        }
        if i > 0 && i % 4 == 0 {
            out.push('-');
        }
        out.push(ALPHA[b as usize % ALPHA.len()] as char);
        i += 1;
    }
    out
}

pub(crate) fn random<const N: usize>() -> [u8; N] {
    let mut b = [0u8; N];
    OsRng.fill_bytes(&mut b);
    b
}

pub fn hex(b: &[u8]) -> String {
    const H: &[u8] = b"0123456789abcdef";
    let mut s = String::with_capacity(b.len() * 2);
    for x in b {
        s.push(H[(x >> 4) as usize] as char);
        s.push(H[(x & 15) as usize] as char);
    }
    s
}

pub fn unhex(s: &str) -> Option<Vec<u8>> {
    if s.len() % 2 != 0 {
        return None;
    }
    let v = |c: u8| match c {
        b'0'..=b'9' => Some(c - b'0'),
        b'a'..=b'f' => Some(c - b'a' + 10),
        _ => None,
    };
    s.as_bytes()
        .chunks(2)
        .map(|p| Some(v(p[0])? << 4 | v(p[1])?))
        .collect()
}

/// A vault id: 32 lowercase hex characters.
pub fn valid_id(s: &str) -> bool {
    s.len() == 32 && unhex(s).is_some()
}

#[cfg(test)]
pub(crate) fn test_keys() -> Keys {
    Keys::from_master(&[7u8; 32])
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cheap() -> KdfParams {
        KdfParams {
            m: 19 * 1024,
            t: 2,
            p: 1,
        }
    }

    #[test]
    fn same_passphrase_same_keys_and_wrong_one_is_detected() {
        let (info, keys) = new_vault("correct horse battery", cheap()).unwrap();
        assert!(valid_id(&info.id));
        let again = join_vault("correct horse battery", &info).unwrap();
        assert_eq!(again.to_bytes(), keys.to_bytes());
        assert_eq!(again.lan_tag(), keys.lan_tag());
        assert!(matches!(
            join_vault("correct horse batterY", &info),
            Err(Error::WrongPassphrase)
        ));
        assert!(matches!(
            new_vault("short", cheap()),
            Err(Error::WeakPassphrase)
        ));
        let back = Keys::from_bytes(&keys.to_bytes()).unwrap();
        assert_eq!(back.public_key_hex(), info.public_key);
        assert!(Keys::from_bytes(&[0; 3]).is_err());
        assert_eq!(format!("{keys:?}"), "Keys(..)");
    }

    #[test]
    fn weak_kdf_and_bad_descriptions_are_refused() {
        let weak = KdfParams { m: 8, t: 1, p: 1 };
        assert!(Keys::derive("x", b"0123456789abcdef", weak).is_err());
        let (mut info, _) = new_vault("correct horse battery", cheap()).unwrap();
        info.salt = "zz".into();
        assert!(join_vault("correct horse battery", &info).is_err());
        assert!(KdfParams::default().is_acceptable());
    }

    #[test]
    fn generated_passphrases_are_long_and_differ() {
        let a = generate_passphrase();
        let b = generate_passphrase();
        assert_eq!(a.len(), 29);
        assert_ne!(a, b);
        assert!(a.chars().all(|c| c == '-' || c.is_ascii_alphanumeric()));
    }

    #[test]
    fn hex_roundtrip() {
        assert_eq!(hex(&[0, 255, 16]), "00ff10");
        assert_eq!(unhex("00ff10").unwrap(), vec![0, 255, 16]);
        assert!(unhex("0").is_none());
        assert!(unhex("zz").is_none());
        assert!(!valid_id("abc"));
    }
}
