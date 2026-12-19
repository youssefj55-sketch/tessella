# ADR 0017 — Sync protocol: a set of encrypted entries

Status: accepted (refines ADR 0007).

## Context

Sync must be free, end-to-end encrypted, self-hostable and
also usable between devices on the same local network, without a server. It must
never lose a change, even when two devices edit the same note
offline. The server must be able neither to read, nor to merge, nor to forge.

## Decision

### Data

- An **entry** is a version of a vault file: path, parent versions,
  generation, content hash, deleted yes/no, device, time, then the
  compressed content (zstd).
- Each entry is encrypted with XChaCha20-Poly1305 (random 24-byte nonce),
  with its identifier as associated data.
- The **identifier** of an entry (16 bytes) is a keyed blake3 hash of the path, the
  sorted parents, the content hash and the deletion flag. Two
  devices that produce the same version, for example the same merge, produce the
  same identifier: merges converge instead of answering each other endlessly.
- The server sees only opaque identifiers and sizes. Paths, names and
  contents are encrypted.

### A growing set, without locks

- A server, like a device, keeps an **append-only log** of entries. A
  sync is the union of two sets: each side fetches the entries it is
  missing. No lock and no "compare-and-swap": two devices never block
  each other, and the same protocol serves the server and the local network peer.
- For a path, the **heads** are the versions that no other version descends from. A
  single head: that is the file's content. Several heads: the device merges them.
  - Text: three-way merge (deepest common ancestor). Heads are
    ordered by identifier, so that all devices compute the same merge.
  - Conflicting merge, or binary file: the winning version (largest
    identifier) keeps the path; the other is kept in a **conflict copy**,
    whose name is derived from the identifiers, and is therefore identical on each device.
  - Deletion against edit: the edit wins.
- A version overwritten on disk also goes through the local history (ADR 0005). The
  log only loses versions that were replaced and are older than the setting (addendum
  "Compaction").

### Keys and authentication

- Master key = Argon2id(passphrase, 16-byte salt; 64 MiB, 3 passes). Subkeys
  via blake3 `derive_key`: encryption, identifiers, signing, local network tag.
- A derived Ed25519 key signs each request (method, path, time within ±5 min,
  body hash). The server keeps only the public key: it has no secret to
  lose. Replaying a request achieves nothing (idempotent appends, encrypted reads).
- A wrong passphrase is detected: the derived public key does not match
  the vault's.
- Creating a vault on a server can require an invite token.

### Transport

- Plain HTTP (`tiny_http` on the server side, `ureq` + rustls/ring on the client side, the system's
  certificate authorities). On the Internet, the server sits behind an HTTPS proxy
  (Caddy example provided). The content stays encrypted even over HTTP.
- Local network: each device that turns it on serves its own log with the same
  protocol and announces itself over mDNS (`_tessella._tcp`) with a tag derived from
  the vault identifier. Other vaults ignore it; a peer that does not know the
  key can neither read nor write.

### Storage

- Server: one folder per vault, `vault.json` and `entries.log`. Each record
  carries a checksum; a record end cut off by a crash is
  removed at startup. `fsync` before replying.
- Device: the local log and the state (applied version per path, cursors per
  server) are in `~/.local/share/tessella/vaults/<id>/sync/`, never in the vault (ADR 0008).
  The derived keys are in a file readable by the user only (0600).

## Consequences

- ~~A rename is a deletion followed by a creation.~~ Replaced in December 2026:
  see the addendum "Renames".
- ~~The log grows with the history; no purge is done for now.~~
  Replaced in December 2026: see the addendum "Compaction".
- The server sees the number of entries, their sizes and the time of uploads.
- A weak passphrase remains open to offline attack by anyone who has the log: the interface
  requires at least 12 characters and offers a generated passphrase.

## Addendum (M8, December 2026)

- **Join code**: `TSL1-` followed, in base64url without padding, by
  the vault identifier (16 bytes), the salt (16), the Argon2id costs (3 × u32 LE), the
  public key (32), the server address (UTF-8) and a 4-byte blake3
  checksum. It contains no secret; decoding rejects a wrong checksum, costs
  out of bounds and control characters.
- **Devices on the local network**: each device has a random 8-byte
  identifier, kept in its state. It serves its log on a port chosen by the system and
  announces itself over mDNS (instance = identifier, TXT `v=1` and the vault tag). Each
  peer found becomes a remote `lan:<id>` with its own cursor.
- **Mass deletions**: a dedicated error (`mass_delete`, with the number of
  missing files and the total); it is checked before a single entry is
  written. The interface presents it as a confirmation.
- **Memory**: the disk scan seals and stores new entries in batches of
  8 MiB of plaintext instead of keeping everything; on 100,000 notes, the memory of the first
  upload goes from 942 MB to 344 MB (server and two devices in one process) and
  its duration from 35 s to 12 s.
- **Actual location of a device's state**:
  `$XDG_DATA_HOME/tessella/vaults/<id du coffre>/sync/` (and not `…/tessella/sync/`).
- **Server**: options `--data`, `--listen`, `--workers`, `--ping` (health
  check), clean shutdown on SIGINT/SIGTERM, non-root Docker image, hardened systemd unit
  with a dynamic user, `tessella-sync-server` package separate from the application.

## Addendum (December 2026): renames, compaction, clocks, local network

### Renames

- A rename or a move is **a single entry**: the deletion of the old
  path carries the `moved` field (the new path), and the new file descends from the
  last version of the old one. An entry's identifier includes `moved` only if it is
  present: the identifiers of other entries do not change.
- Detection: first the moves reported by the application (file or folder,
  even if it was edited afterwards), then, for those made outside the application, by
  identical content (only files with the size of a missing file are read; a pair is
  kept only if it is unique on both sides). A moved folder is no longer counted
  as a mass deletion.
- Applying: the other device does a real `rename` (the file keeps its inode) when
  the old file is intact and the new path is free; otherwise it writes the new
  file and deletes the old one as before.
- Rename against a simultaneous edit: the edit made at the old path
  follows the file (three-way merge at the new path); if the merge
  conflicts, the other text is kept in a conflict copy next to the new path.
  Tests: `a_rename_travels_as_a_rename`, `an_edit_at_the_old_path_follows_a_rename_made_elsewhere`,
  `a_rename_against_a_clashing_edit_keeps_both_texts_at_the_new_path`,
  `moving_a_large_folder_is_not_a_mass_deletion`.
- **Compatibility**: a 0.1.x device cannot read these entries (its identifier
  computation differs); it counts them as unreadable and ignores them. It sees the
  new file, but keeps the old one. Once updated, a device's state moves to
  format 2 and rereads each remote's whole log once (read cursors reset
  to zero; what it already has changes nothing). All devices must therefore be updated.

### Compaction

- The log keeps **stable sequence numbers**: an `entries.seq` file next to the
  log gives the number of each record kept by the last compaction; the
  cursors of other devices stay valid. Writing: new log and new
  numbers file alongside, `fsync`, rename of the numbers file then of the log,
  `fsync` of the folder. A numbers file that does not match the log (crash between
  the two renames) is ignored.
- A device removes a version only if: it has a newer version, it is
  not the version written on its disk, its path has no concurrent versions
  to merge, it is older than the setting, and all the versions it
  descends from are removed too. **The latest version of each file always stays.**
- "Keep replaced versions" setting: 30, 90 (default), 365 days or forever.
  Compaction at most once a day, after a successful cycle. The local file history
  (ADR 0005) is not touched: it is that history, not the sync log, that is used
  to restore an old version.
- Server: `POST /v1/vaults/{id}/forget` (signed), body = 16-byte identifiers;
  the server removes these entries while keeping the numbers. A device on the local network
  refuses this request (it compacts its own log). The identifiers to send
  wait in `forget.pending` until the server replies; a 0.1.x server
  replies 404 and keeps everything.
- Limits: an edit made on a device that stayed offline longer than
  the setting, on a version already removed elsewhere, no longer has a common ancestor: it
  produces a conflict copy instead of a merge (nothing is lost). A new device
  on the local network that has never compacted can send back removed versions; the
  next compaction removes them again.

### Clocks and local network

- The server sends its time (`X-Tessella-Time`) in each response. When it refuses
  a request because the device's clock is more than 5 minutes off, the device
  signs again once with the server's time, and keeps this offset for that
  server. A clock wrong by several hours no longer prevents sync
  (`a_clock_hours_off_still_syncs`).
- Local network peers are reached **without the system proxy**. Before, a proxy
  set by `HTTPS_PROXY` also received these requests; this was the cause of the
  intermittent failures of the test `devices_sync_directly_over_the_local_network` (the proxy of the
  test machine refused the address), fixed and verified by 100 consecutive runs.
