# ADR 0005 — Atomic writes and history
Status: accepted. Write = temporary file `.<nom>.tessella-tmp-<rand>` in the same folder,
`write_all`, `fsync`, original permissions copied over, `rename` onto the target, `fsync` of the folder.
Before any overwrite, the old version is stored in the history (zstd, deduplicated by
BLAKE3). A crash leaves either the old or the new file, never a mix; orphaned
temporary files are cleaned up at the next open.
