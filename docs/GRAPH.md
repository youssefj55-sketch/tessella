# Graph

The graph shows notes and the links between them.

- **Global graph**: Ctrl+G, or the "Open the graph" command. It opens in a
  tab.
- **Local graph**: Ctrl+Shift+G, or the "Local graph" tab of the right sidebar. It
  follows the open note.

## Usage

| Action | Mouse | Keyboard |
|---|---|---|
| Open a note | click on the node (Ctrl+click: new tab) | Enter (Ctrl+Enter: new tab) |
| Move to a linked node | — | arrows |
| Move a node | drag the node | — |
| Pan the view | drag the background | Shift+arrows |
| Zoom | mouse wheel | + and − |
| Show everything | double-click on the background | 0 |
| Deselect | — | Esc |

When a node is selected, its links and its neighbours are highlighted and the
others are dimmed. With a screen reader (Orca), each move announces the name
of the node, its type, its number of links and its first neighbours.

A click on a tag starts the search `tag:…`. A click on an unresolved link
creates the note, like a click on that link in the editor.

## Global graph settings

The "Graph settings" button opens the settings panel.

- **Filter**: the search syntax (`path:Projets`, `tag:idée`, `-path:Archives`,
  `[statut:fini]`, etc.). A syntax error is shown below the field.
- **Show**:
  - tags (one node per level: `#a/b` is linked to `#a`);
  - attachments;
  - unresolved links;
  - orphan notes.
- **Groups**: one colour per query. The first matching group wins.
- **Display**:
  - node size;
  - zoom level from which all names appear (below it, only important
    nodes keep their name).
- **Forces**:
  - repulsion;
  - link length;
  - gravity.
- **Buttons**: "Fit to view" and "Restart layout".

The local graph has its own settings:

- depth, from 1 to 6;
- incoming and outgoing links;
- tags.

Settings are saved per vault in `~/.config/tessella/vaults/`. Nothing is
written in the vault.

## Colours

The theme provides the CSS variables `--graph-note`, `--graph-attachment`,
`--graph-unresolved`, `--graph-tag` and `--graph-line`. The selection uses the accent
colour. A CSS snippet can redefine them.

## Performance

The details are in [ADR 0015](adr/0015-graph.md). The measurements are in
`bench-results/graph-*.json`. To reproduce them:

```
cargo run --release -p tessella-bench -- graph /chemin/du/vault
xvfb-run -a -s "-screen 0 1600x1000x24" node ui/e2e/graph-bench.mjs /chemin/du/vault
```
