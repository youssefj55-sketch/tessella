# ADR 0001 — Stack: Rust + Tauri 2 + strict TypeScript + CodeMirror 6
Status: accepted (2026-12-12)

Context: RAM and startup targets ≤ 50% of an Electron app, native Ubuntu integration.
Decision: stack required by the specification. Tauri 2 uses the system WebView
(WebKitGTK 4.1 on Ubuntu 24.04/26.04): no embedded Chromium, a binary of a few MB.
CodeMirror 6 (MIT) is the best-performing web editor on large documents (virtualized rendering).
Consequences: dependency on libwebkit2gtk-4.1-0; identical rendering on X11 and Wayland (GTK).
Alternative rejected without a benchmark: none; to be reconsidered only if a measurement shows something better.
