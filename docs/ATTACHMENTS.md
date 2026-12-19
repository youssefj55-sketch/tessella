# Attachments

Paste (Ctrl+V) or drop one or more files into a note: Tessella
saves them in the vault and inserts a link at the cursor position, or where the file was
dropped.

- An image copied from a screenshot (with no real name) gets a dated name:
  `Image 2026-12-13 091502.png`. A file dropped from Files keeps its name.
- If the name is already taken, a number is added (`photo 2.png`): no file is
  ever replaced.
- Characters that would break a link (`[ ] | # ^ :` …) are replaced with `-`.
- Images, sounds, videos and PDFs are embedded (`![[…]]`); other files are
  linked (`[[…]]`).
- Pasting text stays an ordinary text paste, even when the clipboard
  also holds an image.

## Settings (Settings → "Fichiers collés et déposés" (pasted and dropped files))

| Folder | Where the files go |
|---|---|
| (empty) | at the root of the vault |
| `./` | in the note's folder |
| `./images` | in an `images` subfolder of the note's folder (created if needed) |
| `Pièces jointes` | in this folder of the vault |

A folder that would leave the vault (`../`) is refused.

Link format: `![[nom.png]]` (wiki, the default) or `![nom](chemin%20relatif.png)`
(Markdown, path relative to the note). In a wiki link, the full path is written only if
another file has the same name.

These settings are stored outside the vault, like the other vault-specific settings
(ADR 0013).
