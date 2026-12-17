#!/usr/bin/env python3.12
"""Reads Tessella's accessibility tree as screen readers such as Orca get it
(AT-SPI), and lists every control a user can act on that has no name.

    python3.12 scripts/a11y/atspi_names.py [app-name]

Prints JSON: how many objects were read, how many controls, and the controls
without a name (role, path of roles above it)."""
import json
import sys

import gi

gi.require_version("Atspi", "2.0")
from gi.repository import Atspi  # noqa: E402

CONTROLS = {
    "push button", "toggle button", "check box", "radio button", "combo box",
    "entry", "password text", "spin button", "slider", "menu item",
    "check menu item", "radio menu item", "page tab", "link", "list item",
    "tree item", "option", "switch",
}

name = sys.argv[1] if len(sys.argv) > 1 else "tessella"
desktop = Atspi.get_desktop(0)
apps = [desktop.get_child_at_index(i) for i in range(desktop.get_child_count())]
app = next((a for a in apps if a and name in (a.get_name() or "").lower()), None)
if app is None:
    print(json.dumps({"error": "app not found", "apps": [a.get_name() for a in apps if a]}))
    sys.exit(1)

seen = controls = 0
nameless = []
named = []


def walk(o, path, depth):
    global seen, controls
    if o is None or depth > 60:
        return
    seen += 1
    try:
        role = o.get_role_name()
        states = o.get_state_set()
        visible = states.contains(Atspi.StateType.SHOWING)
    except Exception:  # an object may vanish while it is read
        return
    if role in CONTROLS and visible:
        controls += 1
        label = (o.get_name() or "").strip()
        if not label:
            nameless.append({"role": role, "path": " > ".join(path[-4:])})
        elif len(named) < 400:
            named.append(f"{role}: {label}")
    for i in range(o.get_child_count()):
        try:
            walk(o.get_child_at_index(i), path + [role], depth + 1)
        except Exception:
            pass


walk(app, [], 0)
print(json.dumps({"objects": seen, "controls": controls, "nameless": nameless, "named": named}, ensure_ascii=False))
