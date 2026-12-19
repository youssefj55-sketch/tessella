# ADR 0018 — Plugins: Web Worker, permissions checked by the host

Status: accepted (refines ADR 0006).

## Context

Plugins must be able to add commands, text in the status bar,
rendered code blocks and automations on notes, without being able to read the
disk, reach the network or launch programs beyond what the user has
accepted. A stuck plugin must not freeze the interface.

## Decision

### Where plugins live

- Installed once per computer in `$XDG_DATA_HOME/tessella/plugins/<id>/`
  (`manifest.json` and a single script). Installation copies a folder chosen by
  the user: only regular files, no symbolic link and no
  subfolder, 4 MiB per script and 16 MiB in total, into a temporary folder that then
  replaces the old one in one step.
- Enabled vault by vault, outside the vault:
  `$XDG_DATA_HOME/tessella/vaults/<coffre>/plugins.json` keeps, for each enabled
  plugin, the exact list of accepted permissions. Nothing is written in the vault and
  `.obsidian/` is never read (ADR 0013).
- An update that asks for one more permission disables the plugin until
  the user reviews and accepts the new list. There is no automatic
  update.

### Permissions

`vault:read`, `vault:write`, `editor`, `network:<hôte>` and `network:*.<domaine>`
(at least two labels, a final label with a letter: no IP address, no
`*` alone). Commands, status bar, notifications, code blocks and the plugin's own data
do not require any.

### Sandbox

- Each plugin runs in its own Web Worker, created from a Blob: Tessella's
  bootstrap script then the plugin's script, inside a function that
  receives the `tessella` object. The plugin's text is never evaluated by the page.
- The worker inherits the page's security policy: `connect-src` only allows
  Tauri's IPC, `script-src 'self'` forbids `eval` and `new Function`, and only
  `worker-src 'self' blob:` was added.
- Tauri's IPC requires a key that only the page knows: a worker cannot call
  the Rust commands itself.
- The bootstrap also removes `fetch`, `XMLHttpRequest`, `WebSocket`, `EventSource`,
  `importScripts`, `indexedDB`, `caches`, `Worker`, `BroadcastChannel`, WebRTC and
  browser storage, on the global object and its prototypes.
- Everything else goes through messages. The host (`ui/src/plugins/host.ts`) checks each
  call: permission, type and size of the arguments, relative path without `..` or a hidden
  segment (`.git/hooks` stays out of reach), text files only, at most 64 calls
  in progress, 3 notifications per 10 s.
- The network goes through the Rust command `plugin_fetch`, which re-checks the permission then
  only accepts `https://` to a host name, without redirects, to a public IP
  address only (in-house resolver: no local network, no loopback, no
  reserved addresses), without a header that changes the target or the cookies, response of at most 10 MiB.
- A code block rendered by a plugin is Markdown, rendered and sanitized by the
  same engine as notes, with remote media forbidden: an image address
  cannot carry away the text of a note.

### Monitoring

The host sends a "ping" every 5 s; a plugin that does not answer two pings
in a row is stopped (`Worker.terminate()`), its commands, blocks and status bar
text are removed, and the user is notified. A code block has 5 s to be
rendered. On disabling, the plugin has 1 s to run its `onUnload`.

## Consequences

- Obsidian plugins do not work: the API is different and does not give
  access to the DOM. That is the price of isolation.
- A plugin cannot add a panel or a view: only commands,
  status bar text, notifications and code blocks.
- A plugin that uses a lot of memory while still answering pings is not
  stopped.
