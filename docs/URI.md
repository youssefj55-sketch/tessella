# `tessella://` links

A `tessella://` link lets another program, a script, a launcher or a web page
open a note, offer a new one or start a search. The scheme is
specific to Tessella (it does not imitate that of any other application).

The `.deb` package registers Tessella as the handler for `x-scheme-handler/tessella`.
If Tessella is already open, the link goes to the open window.

## Format

`tessella://ACTION?clé=valeur&clé=valeur`; values are percent-encoded
(`%20` or `+` for a space).

| Action | Parameters | Effect |
|---|---|---|
| `open` | `vault`, `file` (optional) | Opens the vault, then the note `file` (path within the vault). |
| `open` | `path` | Opens a file or a folder by its full path. |
| `new` | `vault`, `name`, `content` (optional) | **Offers** to create the note `name` (`.md` added if needed) with the text `content`. Nothing is written without consent; if the note exists, it is opened. |
| `search` | `vault`, `query` | Opens the vault and searches for `query` (same syntax as search). |

`vault` is the name of the vault's folder or its full path. **Only vaults already
opened in Tessella** (the list of recent vaults) are accepted: a link cannot
make Tessella open an arbitrary folder. If two vaults have the same name, the full path
is required. A note path with `..` or an absolute one is refused. A link longer than 64 KiB is
refused.

## Examples

```sh
tessella 'tessella://open?vault=Notes&file=Projets%2FPlan.md'
tessella 'tessella://search?vault=Notes&query=tag%3Atodo'
xdg-open 'tessella://new?vault=Notes&name=Inbox%2FIdée&content=Penser+%C3%A0+%5B%5BPlan%5D%5D'
```

A refused link shows the reason in the window and does nothing else.
