# ADR 0006 — Isolated plugins (refined by ADR 0018)
Status: accepted. A plugin = a JS package run in a dedicated Web Worker (no DOM, no
Tauri API, no direct `fetch`: `fetch` is replaced by a proxy that checks the list
of allowed domains). Every action goes through messages to the host, which checks the
permissions declared in `manifest.json` and accepted by the user.
Compatibility with Obsidian plugins: no (different API, a deliberate security choice).
