//! End-to-end encrypted sync for Tessella (ADR 0007, ADR 0017).
//!
//! Every device and every server keeps a grow-only set of sealed entries; a
//! sync is the union of two sets. Devices turn the entries into files and
//! merge concurrent versions themselves; servers never see a path or a byte of
//! content.

#![forbid(unsafe_code)]

pub mod client;
pub mod device;
pub mod entry;
pub mod keys;
pub mod log;
pub mod server;
pub mod wire;

#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("{0}")]
    Io(#[from] std::io::Error),
    #[error("{0}")]
    Network(String),
    #[error("{0}")]
    Protocol(String),
    #[error("{0}")]
    Damaged(String),
    #[error("not found")]
    NotFound,
    #[error("the request was not signed with this vault's key")]
    Unauthorized,
    #[error("this device's clock is more than five minutes off")]
    ClockSkew,
    #[error("not allowed")]
    Forbidden,
    #[error("a different vault already uses this id")]
    Exists,
    #[error("too large")]
    TooLarge,
    #[error("an entry could not be read with this vault's key")]
    BadEntry,
    #[error("wrong passphrase")]
    WrongPassphrase,
    #[error("the passphrase is too short")]
    WeakPassphrase,
}

impl Error {
    /// A stable code for the interface and the protocol.
    pub fn code(&self) -> &'static str {
        match self {
            Error::Io(_) => "io",
            Error::Network(_) => "network",
            Error::Protocol(_) => "protocol",
            Error::Damaged(_) => "damaged",
            Error::NotFound => "not_found",
            Error::Unauthorized => "unauthorized",
            Error::ClockSkew => "clock_skew",
            Error::Forbidden => "forbidden",
            Error::Exists => "exists",
            Error::TooLarge => "too_large",
            Error::BadEntry => "bad_entry",
            Error::WrongPassphrase => "wrong_passphrase",
            Error::WeakPassphrase => "weak_passphrase",
        }
    }
}

pub fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}
