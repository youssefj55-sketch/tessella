#!/usr/bin/python3.12
"""A stand-in for a Tessella that is quitting: it owns the single-instance
D-Bus name and, when a new launch hands it its files, disconnects without
answering. Prints "ready" once it owns the name. Used by handoff.sh."""
import os
import sys

from gi.repository import Gio, GLib

NAME = "org.tessella.Tessella.SingleInstance"
PATH = "/org/tessella/Tessella/SingleInstance"
XML = """<node><interface name="org.SingleInstance.DBus">
<method name="ExecuteCallback"><arg type="as" direction="in"/>
<arg type="s" direction="in"/></method></interface></node>"""


def on_call(conn, sender, path, iface, method, params, invocation):
    sys.stdout.write("called\n")
    sys.stdout.flush()
    os._exit(0)  # gone before replying, like an app that was closing


def on_bus(conn, name):
    info = Gio.DBusNodeInfo.new_for_xml(XML).interfaces[0]
    conn.register_object(PATH, info, on_call, None, None)


def on_name(conn, name):
    sys.stdout.write("ready\n")
    sys.stdout.flush()


Gio.bus_own_name(Gio.BusType.SESSION, NAME, Gio.BusNameOwnerFlags.NONE,
                 on_bus, on_name, lambda *a: os._exit(2))
GLib.MainLoop().run()
