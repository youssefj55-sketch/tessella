# Extensions

An extension adds to Tessella commands, text in the status bar,
notifications, drawn code blocks and automations on notes. It runs
isolated: it sees only what you have allowed it to, and a stuck extension is
stopped without freezing the application. The design choice is explained in ADR 0018.

Extensions written for Obsidian do not work in Tessella: the API is
different, and it does not give access to the interface.

## Installing, turning on, removing

Settings → Extensions:

1. **Browse** and choose the extension's folder (it contains `manifest.json` and its
   script), then **Install**. Tessella copies the folder to
   `~/.local/share/tessella/plugins/<id>/`.
2. Tessella shows what the extension asks for, in plain words ("Read every note of the
   vault", "Connect to en.wikipedia.org"…). **Turn on** turns it on for this vault
   only.
3. **Turn off** stops it. **Remove** deletes it from the computer.

The choice is kept outside the vault, in `~/.local/share/tessella/vaults/<coffre>/plugins.json`:
opening the same vault on another device turns nothing on without your consent.

There is no catalog and no automatic update. To update an extension,
install the new version over it. If it asks for one more permission, it stays
stopped until you reread and accept the new list (**Review** button).

## Writing an extension

A folder with two files:

```json
{
  "id": "progress",
  "name": "Progress bars",
  "version": "1.0.0",
  "description": "Draws progress blocks as a bar.",
  "author": "Vous",
  "api": 1,
  "permissions": []
}
```

| Field | Rule |
|---|---|
| `id` | 2 to 64 characters: lowercase letters, digits, `-` |
| `name` | 1 to 80 characters |
| `version` | letters, digits, `.`, `-`, `+`; 32 characters at most |
| `description`, `author` | 500 and 120 characters at most |
| `api` | `1` |
| `main` | optional, `main.js` by default; a `.js` file at the root of the folder |
| `permissions` | see below; 32 at most, no duplicates |

The script is ordinary JavaScript (no module, no `import`). It receives a global
`tessella` object. Its types are in `examples/plugins/tessella.d.ts`: copy this file
next to `main.js` and add `// @ts-check` at the top to get completion and
checks in your editor.

```js
// @ts-check
tessella.codeBlocks.register("progress", (source) =>
  source.split("\n").map((l) => `**${l}**`).join("\n\n"));
```

The whole folder is 16 MiB at most, the script 4 MiB. Only regular files are
copied (no symbolic link and no subfolder).

## Permissions

| Permission | Gives access to |
|---|---|
| *(none)* | commands, status bar, notifications, code blocks, `data` |
| `vault:read` | `vault.list`, `vault.read`, `vault.search`, `events` |
| `vault:write` | `vault.write`, `vault.delete` (trash) |
| `editor` | the open note: path, text, selection, replace the selection |
| `network:hôte` | `net.fetch` to exactly this host, for example `network:en.wikipedia.org` |
| `network:*.domaine` | `net.fetch` to all subdomains, for example `network:*.example.org` |

An IP address, `*` alone or a single-word domain are refused.

## API

| Call | What it does |
|---|---|
| `tessella.plugin` | `id`, `name`, `version`, granted `permissions` |
| `notice(texte)` | short message; 3 at most every 10 s |
| `commands.add({id, name, run})` | command in the palette, under the extension's name; 100 at most |
| `statusBar.set(texte)` | text in the status bar, 80 characters at most; `""` hides it |
| `codeBlocks.register(langage, rendu)` | draws ```` ```langage ```` blocks. `rendu(source, {path})` returns Markdown, which Tessella renders and sanitizes; 5 s at most. 20 languages at most |
| `vault.list()`, `vault.read(chemin)`, `vault.search(requête, limite)` | read the vault (with the unsaved changes of an open note) |
| `vault.write(chemin, texte)`, `vault.delete(chemin)` | write a text file (4 MiB at most); move a file to the trash |
| `editor.activePath()`, `getText()`, `getSelection()`, `replaceSelection(texte)` | the open note; `null` if none |
| `events.on("note-open" \| "note-save" \| "vault-change", f)` | follow openings, saves and changes to the vault |
| `data.get()`, `data.set(valeur)` | JSON data specific to the extension and the vault, 1 MiB at most |
| `net.fetch(url, {method, headers, body})` | `https://` request; returns `{status, headers, body}` |
| `onUnload(f)` | called when the extension is turned off or the vault is closed; 1 s at most |

Paths are relative to the vault. Refused: an absolute path, `..`, `.`, an empty
or hidden segment (`.git`, `.obsidian`…), a backslash. Writing accepts only
`.md`, `.canvas`, `.base`, `.tql`, `.txt`, `.csv` and `.json` files.

At most 64 calls can be in progress at once. A refused call rejects its promise with
a clear message, for example "needs the vault:write permission".

## What an extension cannot do

- **Read or write outside the vault**, nor in a hidden folder of the vault.
- **Reach a host other** than those on its list. `net.fetch` accepts only `https://`
  to a host name, does not follow redirects, refuses addresses on the local network or
  of the machine (even when a public name leads there), refuses headers that change the
  target or carry cookies (`Host`, `Cookie`, `Proxy-*`…), and cuts off a response of more
  than 10 MiB. The body sent is 2 MiB at most.
- **Get around these checks**: it runs in a Web Worker. The application's security
  policy forbids any connection and `eval` there; Tessella also removes
  `fetch`, `XMLHttpRequest`, `WebSocket`, `importScripts`, IndexedDB, the cache and the
  other storage access. It does not have the key that allows calling Tessella's core:
  everything goes through the application, which checks every call.
- **Leak a note's text through an image**: a block drawn by an extension
  never shows a remote image or media.
- **Touch the interface**: no panel, no view, no CSS.
- **Freeze Tessella**: the application polls each extension every 5 s. An
  extension that does not answer twice in a row is stopped; its commands, blocks and
  text disappear, and the settings show "stopped answering".

## Examples

In `examples/plugins/`:

- **progress**: draws ```` ```progress ```` blocks ("3/8 Chapters") as bars.
  No permission.
- **reading-time**: reading time of the open note in the status bar, and a
  command that counts the words of the selection. Permissions `editor` and `vault:read`.
- **wikipedia**: replaces the selected title with the summary of its English Wikipedia
  article, as a quote with its source. Permissions `editor` and `network:en.wikipedia.org`.

To check the types of the examples: `cd ui && npm run typecheck`.
