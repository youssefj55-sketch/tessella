#!/usr/bin/python3.12
"""Real keyboard and pointer input for a headless GNOME compositor (mutter
--headless), through mutter's own remote-desktop D-Bus service on the
session bus: events go compositor -> GTK -> WebKit, as a user's would.

Reads one command per line on standard input and answers "ok" (or "error
<text>") on standard output:
  key NAME            press and release a key (an X keysym name: Return, a, F10…)
  chord MOD… NAME     the same with modifiers held (control, shift, alt)
  text TEXT           types TEXT, one character after another
  home                moves the pointer to the screen's top-left corner
  move DX DY          moves the pointer by DX, DY pixels
  click [BUTTON]      clicks (1 left, 3 right)
  down / up [BUTTON]  presses or releases a button
  quit

Needs python3-gi (Gio, Gdk keyval names come from Gdk 3).
"""

import sys
import time

import gi

gi.require_version("Gdk", "3.0")
from gi.repository import Gdk, Gio, GLib  # noqa: E402

BUS = "org.gnome.Mutter.RemoteDesktop"
MODS = {"control": "Control_L", "ctrl": "Control_L", "shift": "Shift_L", "alt": "Alt_L"}
BUTTONS = {1: 0x110, 2: 0x112, 3: 0x111}  # BTN_LEFT, BTN_MIDDLE, BTN_RIGHT

bus = Gio.bus_get_sync(Gio.BusType.SESSION, None)
path = bus.call_sync(BUS, "/org/gnome/Mutter/RemoteDesktop", BUS, "CreateSession", None, GLib.VariantType("(o)"), 0, -1, None).unpack()[0]


def call(method, args=None):
    bus.call_sync(BUS, path, BUS + ".Session", method, args, None, 0, -1, None)


call("Start")


def keysym(name):
    if len(name) == 1:
        v = Gdk.unicode_to_keyval(ord(name))
    else:
        v = Gdk.keyval_from_name(name)
    if not v or v == 0xFFFFFF:
        raise ValueError(f"no keysym for {name!r}")
    return v


def press(sym, down):
    call("NotifyKeyboardKeysym", GLib.Variant("(ub)", (sym, down)))


def tap(names):
    *mods, last = names
    held = [keysym(MODS.get(m.lower(), m)) for m in mods]
    for m in held:
        press(m, True)
    s = keysym(last)
    press(s, True)
    press(s, False)
    for m in reversed(held):
        press(m, False)


def button(n, down):
    call("NotifyPointerButton", GLib.Variant("(ib)", (BUTTONS[n], down)))


for line in sys.stdin:
    line = line.rstrip("\n")
    if not line:
        continue
    cmd, _, rest = line.partition(" ")
    try:
        if cmd == "quit":
            break
        if cmd == "key":
            tap([rest])
        elif cmd == "chord":
            tap(rest.split())
        elif cmd == "text":
            for ch in rest:
                tap([ch])
                time.sleep(0.02)
        elif cmd == "home":
            for _ in range(4):
                call("NotifyPointerMotionRelative", GLib.Variant("(dd)", (-4000.0, -4000.0)))
        elif cmd == "move":
            dx, dy = (float(v) for v in rest.split())
            call("NotifyPointerMotionRelative", GLib.Variant("(dd)", (dx, dy)))
        elif cmd in ("click", "down", "up"):
            n = int(rest or "1")
            if cmd != "up":
                button(n, True)
            if cmd != "down":
                button(n, False)
        else:
            raise ValueError(f"unknown command {cmd}")
        time.sleep(0.03)
        print("ok", flush=True)
    except Exception as e:  # noqa: BLE001 - reported to the caller
        print(f"error {e}", flush=True)
try:
    call("Stop")
except GLib.Error:
    pass
