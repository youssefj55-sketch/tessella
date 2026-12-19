# ADR 0010: end-to-end tests on the release binary via WebDriver

Status: accepted.

## Context

Unit tests in jsdom see neither the real WebKitGTK engine, nor the Rust
commands, nor the file system, nor the watching of external changes.

## Decision

- `ui/e2e/run.mjs` starts `tauri-driver` with `WebKitWebDriver` and drives the release
  binary through the W3C WebDriver protocol (plain `fetch`, no dependency), under a
  virtual display (`xvfb-run`).
- Each run creates a vault and temporary XDG folders, then checks the
  result on disk (file saved, links rewritten, merge with an
  external change, trash, non-UTF-8 file intact, nothing written in the vault).
- The documentation screenshots are produced by this same script
  (`docs/screenshots/`), so they show the real application.

## Consequences

- CI must install `webkit2gtk-driver`, `xvfb` and `tauri-driver`.
- The tests are slow (about 10 s) and stay separate from `pnpm test`.
