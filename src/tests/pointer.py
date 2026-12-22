#!/usr/bin/python3
"""Real pointer input for the UI test, through Mutter's RemoteDesktop API of the test's own headless shell.
Usage: pointer.py X Y DX DY - press at (X, Y), drag by (DX, DY), release. Runs only on a private test bus."""
import os, re, sys, time
import gi
gi.require_version('Gio', '2.0')
from gi.repository import Gio, GLib

if re.search(r'/run/user/\d+/bus', os.environ.get('DBUS_SESSION_BUS_ADDRESS', '')):
    sys.exit('refusing to move the pointer of the real session')
x, y, dx, dy = map(float, sys.argv[1:5])
bus = Gio.bus_get_sync(Gio.BusType.SESSION)
N = 'org.gnome.Mutter.RemoteDesktop'


def call(path, iface, method, args=None):
    return bus.call_sync(N, path, iface, method, args, None, Gio.DBusCallFlags.NONE, 5000, None)


s = call('/org/gnome/Mutter/RemoteDesktop', N, 'CreateSession').unpack()[0]
S = N + '.Session'
call(s, S, 'Start')


def move(a, b):
    call(s, S, 'NotifyPointerMotionRelative', GLib.Variant('(dd)', (a, b)))
    time.sleep(0.03)


def button(down):
    call(s, S, 'NotifyPointerButton', GLib.Variant('(ib)', (0x110, down)))
    time.sleep(0.15)


move(-5000, -5000)
move(x, y)
time.sleep(0.3)
button(True)
for _ in range(20):
    move(dx / 20, dy / 20)
time.sleep(0.2)
button(False)
time.sleep(0.3)
call(s, S, 'Stop')
