use thiserror::Error;

#[derive(Debug, Error)]
pub enum Error {
    #[error("I/O error: {0}")]
    Io(#[from] std::io::Error),
    #[error("invalid path: {0}")]
    InvalidPath(String),
    #[error("already exists: {0}")]
    Exists(String),
    #[error("not found: {0}")]
    NotFound(String),
    #[error("query error: {0}")]
    Query(String),
    #[error("conflict: {0}")]
    Conflict(String),
    #[error("{0}")]
    Other(String),
}

impl Error {
    /// Why a write failed, in words the interface can explain: `no-space`
    /// (disk or quota full), `read-only` (file system mounted read-only),
    /// `denied` (permission refused), or `other`.
    pub fn write_code(&self) -> &'static str {
        let Error::Io(e) = self else { return "other" };
        match e.raw_os_error() {
            // ENOSPC, EDQUOT
            Some(28) | Some(122) => "no-space",
            // EROFS
            Some(30) => "read-only",
            // EACCES, EPERM
            Some(13) | Some(1) => "denied",
            _ => match e.kind() {
                std::io::ErrorKind::PermissionDenied => "denied",
                _ => "other",
            },
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn write_codes() {
        let os = |n| Error::Io(std::io::Error::from_raw_os_error(n));
        assert_eq!(os(28).write_code(), "no-space");
        assert_eq!(os(122).write_code(), "no-space");
        assert_eq!(os(30).write_code(), "read-only");
        assert_eq!(os(13).write_code(), "denied");
        assert_eq!(os(1).write_code(), "denied");
        assert_eq!(os(5).write_code(), "other");
        assert_eq!(Error::Other("x".into()).write_code(), "other");
    }
}
