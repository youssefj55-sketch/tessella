# CLEANROOM.md — clean-room design rules

Tessella is designed and written from scratch. Rules applied to every commit:

**Forbidden**: decompiling, disassembling or reading Obsidian's code (app.asar, minified JS,
binaries, developer console, network traffic); copying its code, its CSS, its icons,
its interface text, its name, its logo or its visual identity; copying code
from community plugins.

**Allowed and used**: public documentation (obsidian.md/help), public changelog and forum,
public plugin descriptions, documented open formats (CommonMark,
GFM, JSON Canvas, YAML), GPL-3.0-compatible open-source libraries listed in
THIRD_PARTY.md.

**Own identity**: the name "Tessella" (a tessera is a small mosaic tile:
each note is a tile, the vault is the mosaic). Logo: three offset hexagonal
tiles, drawn for this project (assets/logo.svg). Palette, interface icons
and text written for this project.

Sources consulted during phase 0:
- https://obsidian.md/help/Plugins/Core%20plugins (list and role of the modules)
- https://obsidian.md/help/plugins/search (search syntax)
- https://forum.obsidian.md/c/feature-requests/8 (user requests)
