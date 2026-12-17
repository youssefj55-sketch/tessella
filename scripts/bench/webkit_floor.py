#!/usr/bin/python3.12
"""The floor any WebKitGTK app pays: a window with one web view showing a
one-line page, nothing else. Prints JSON: time from process start to the
page's first paint, and the PSS of every process (this one and WebKit's)
after `--idle` seconds. Run under the same display as the app bench:
  xvfb-run -a scripts/bench/webkit_floor.py --idle 60
"""
import json
import os
import sys
import time

T0 = time.monotonic()

import gi  # noqa: E402

gi.require_version("Gtk", "3.0")
gi.require_version("WebKit2", "4.1")
from gi.repository import GLib, Gtk, WebKit2  # noqa: E402

idle = float(sys.argv[sys.argv.index("--idle") + 1]) if "--idle" in sys.argv else 60.0
out = {}


def pss(pid):
    try:
        with open(f"/proc/{pid}/smaps_rollup") as f:
            for line in f:
                if line.startswith("Pss:"):
                    return int(line.split()[1])
    except OSError:
        return 0
    return 0


def tree(root):
    kids = {}
    for p in os.listdir("/proc"):
        if p.isdigit():
            try:
                with open(f"/proc/{p}/stat") as f:
                    ppid = int(f.read().rsplit(")", 1)[1].split()[1])
                kids.setdefault(ppid, []).append(int(p))
            except OSError:
                pass
    seen, todo = [], [root]
    while todo:
        p = todo.pop()
        seen.append(p)
        todo += kids.get(p, [])
    return seen


def measure():
    pids = tree(os.getpid())
    names = {}
    for p in pids:
        try:
            names[p] = open(f"/proc/{p}/comm").read().strip()
        except OSError:
            names[p] = "?"
    out["pss_kib"] = {f"{names[p]}:{p}": pss(p) for p in pids}
    out["pss_total_mib"] = round(sum(out["pss_kib"].values()) / 1024, 1)
    print(json.dumps(out))
    Gtk.main_quit()


win = Gtk.Window(title="floor")
win.set_default_size(1280, 800)
view = WebKit2.WebView()
win.add(view)


def painted(*_):
    if "first_paint_ms" not in out:
        out["first_paint_ms"] = round((time.monotonic() - T0) * 1000)
        GLib.timeout_add(int(idle * 1000), lambda: measure() and False)


def loaded(v, ev):
    if ev == WebKit2.LoadEvent.FINISHED:
        out["load_finished_ms"] = round((time.monotonic() - T0) * 1000)
        # The page reports its first frame.
        v.run_javascript("new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))", None, painted)


view.connect("load-changed", loaded)
view.load_html("<!doctype html><p>floor</p>", "about:blank")
win.connect("destroy", Gtk.main_quit)
win.show_all()
Gtk.main()
