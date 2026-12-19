# ADR 0007 — End-to-end encrypted sync
Status: accepted. Vault key derived from a passphrase with Argon2id; each object
(file content) encrypted with XChaCha20-Poly1305 with a random nonce; paths are
encrypted too (the server only sees opaque identifiers and sizes). Server
= append-only object store + version log; it can neither read nor merge.
Merging happens on the client (3-way, with the common ancestor kept in the history).
RustCrypto libraries (MIT/Apache-2.0).
