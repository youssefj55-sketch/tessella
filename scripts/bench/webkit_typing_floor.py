#!/usr/bin/python3.12
"""The typing floor of WebKitGTK on this machine: a window with one web view
showing a bare <textarea>, nothing else. 1 000 keys are sent with xdotool at
10 per second; the page records, for each key, the time from the keydown
event to the first requestAnimationFrame after it (the frame that draws the
character), the same measure as scripts/bench/app.mjs. Prints JSON.
  xvfb-run -a scripts/bench/webkit_typing_floor.py [--keys 1000]
"""
import json
import subprocess
import sys

import gi

gi.require_version("Gtk", "3.0")
gi.require_version("WebKit2", "4.1")
from gi.repository import GLib, Gtk, WebKit2  # noqa: E402

keys = int(sys.argv[sys.argv.index("--keys") + 1]) if "--keys" in sys.argv else 1000
PAGE = """<!doctype html><textarea id=t style="width:90vw;height:80vh"></textarea>
<script>
window.lat = [];
const t = document.getElementById('t');
t.addEventListener('keydown', e => { const s = e.timeStamp;
  requestAnimationFrame(f => window.lat.push(f - s)); });
t.focus();
</script>"""

win = Gtk.Window(title="typing-floor")
win.set_default_size(1280, 800)
view = WebKit2.WebView()
win.add(view)
sent = [0]


def pct(a, p):
    a = sorted(a)
    return a[min(len(a) - 1, int(round(p / 100 * (len(a) - 1))))]


def done(v, res):
    lat = json.loads(v.run_javascript_finish(res).get_js_value().to_string())
    if not lat:
        print(json.dumps({"error": "no key reached the page"}))
        Gtk.main_quit()
        return
    out = {"n": len(lat), "median": pct(lat, 50), "p95": pct(lat, 95), "p99": pct(lat, 99),
           "max": max(lat), "raw": [round(x, 1) for x in lat],
           "method": "keydown timeStamp to the first requestAnimationFrame after it, bare textarea, xdotool at 10 keys/s"}
    print(json.dumps(out))
    Gtk.main_quit()


def tick():
    if sent[0] >= keys:
        GLib.timeout_add(500, lambda: view.run_javascript("JSON.stringify(window.lat)", None, done) and False)
        return False
    subprocess.Popen(["xdotool", "key", "a"])
    sent[0] += 1
    return True


def loaded(v, ev):
    if ev == WebKit2.LoadEvent.FINISHED:
        view.grab_focus()
        subprocess.run(["xdotool", "windowfocus", "--sync", str(win.get_window().get_xid())])
        GLib.timeout_add(2000, lambda: GLib.timeout_add(100, tick) and False)


view.connect("load-changed", loaded)
view.load_html(PAGE, "about:blank")
win.connect("destroy", Gtk.main_quit)
win.show_all()
Gtk.main()
