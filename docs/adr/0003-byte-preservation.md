# ADR 0003 — Byte-for-byte preservation
Status: accepted. Opening, indexing, searching or displaying a note never writes it.
The editor only saves if the content has changed (hash comparison). Editing a
property rewrites only the byte range of that key. Line endings (LF/CRLF), BOM
and a missing final newline are preserved. Test: `vault_is_untouched_after_full_index`.
