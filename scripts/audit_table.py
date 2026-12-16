#!/usr/bin/env python3
"""Turns the record of ui/e2e/audit.mjs into a Markdown table for REALITY_CHECK.md.

    python3 scripts/audit_table.py docs/audit/baseline/commands.json

One line per palette command: what the command changed on screen or on disk,
the notice it showed, and the script errors seen in the page.
"""
import json
import sys

LABELS = {
    "dialogs": "dialogue",
    "panels": "panneau",
    "sidebars": "barre latérale",
    "tabs": "onglets",
    "active": "onglet actif",
    "root": "apparence",
    "doc": "texte affiché",
    "notices": "message",
    "views": "vue",
    "menu": "menu",
    "panes": "volets",
    "body": "page",
    "title": "titre",
}


def main(path):
    data = json.load(open(path, encoding="utf-8"))
    print("| Commande | Effet observé | Message affiché | Erreurs |")
    print("|---|---|---|---|")
    for r in data["results"]:
        if "error" in r:
            print(f"| {r['name']} | non lancée : {r['error']} | | |")
            continue
        e = r["effect"]
        what = [LABELS.get(k, k) for k in e["changed"] if k not in ("notices",)]
        files = e["files"]
        for key, word in (("added", "créé"), ("changed", "modifié"), ("removed", "supprimé")):
            for f in files.get(key, []):
                what.append(f"`{f}` {word}")
        dialogs = e["changed"].get("dialogs", {}).get("after") or []
        dialogs = [d for d in dialogs if not d.startswith("Preview of")]
        if dialogs:
            what.append("« " + " », « ".join(dialogs) + " »")
        notes = e["changed"].get("notices", {}).get("after") or []
        notes = [n for n in notes if n]
        print(
            f"| {r['name']} | {', '.join(what) if what else '**aucun**'} | "
            f"{' / '.join(n.replace('|', '/') for n in notes[-1:])} | {' / '.join(e['errors']) or '0'} |"
        )


if __name__ == "__main__":
    main(sys.argv[1])
