#!/bin/sh
# Dock icon over D-Bus on a PRIVATE bus (never the real session): progress/count signals seen by dbus-monitor, and the
# right-click menu read and clicked with libdbusmenu (the library Ubuntu Dock itself uses).
set -e
cd "$(dirname "$0")/.."
exec dbus-run-session -- sh -c 'set +e
  out=$(mktemp); res=$(mktemp)
  dbus-monitor --session "interface=com.canonical.Unity.LauncherEntry" >"$out" 2>&1 & mon=$!
  sleep 0.5
  node -e "
    const d = require(\"./dockEntry\").create({ appId: \"linux-savanna-browser.desktop\", log: console.error });
    let opened = \"\";
    d.setMenu([{ label: \"report_2026.pdf\", click: () => { opened = \"report\"; } }, { type: \"separator\" }, { label: \"Open Downloads\", click: () => { opened = \"folder\"; } }]);
    d.update(0.42, 2);
    setTimeout(() => d.update(null, 0), 300);
    setTimeout(() => d.setMenu([{ label: \"second.zip\", click: () => { opened = \"second\"; } }]), 2500);
    setTimeout(() => d.close(), 5500);   // the bus answers with NameLost etc.; nothing may be written after this
    setTimeout(() => { require(\"fs\").writeFileSync(process.argv[1], JSON.stringify({ opened, st: d.state() })); process.exit(0); }, 6000);
  " "$res" & app=$!
  sleep 1
  name=$(grep -o "sender=:[0-9.]*" "$out" | head -1 | cut -d= -f2)
  python3 - "$name" <<PY
import sys, gi
gi.require_version("Dbusmenu", "0.4")
from gi.repository import Dbusmenu, GLib
name = sys.argv[1]
c = Dbusmenu.Client.new(name, "/io/github/jgu/Savanna/DockMenu")
loop = GLib.MainLoop(); seen = []
def labels():
    r = c.get_root()
    return [ch.property_get("label") or ch.property_get("type") for ch in (r.get_children() if r else [])]
def done(*a):
    seen.append(labels())
    if len(seen) == 1:
        c.get_root().get_children()[0].handle_event("clicked", GLib.Variant("i", 0), 0)
    if len(seen) >= 2: loop.quit()
c.connect("root-changed", done)
c.connect("layout-updated", lambda *a: len(seen) == 1 and labels() != seen[0] and done())
GLib.timeout_add(4000, loop.quit); loop.run()
print("menus", seen)
ok = len(seen) >= 2 and seen[0] == ["report_2026.pdf", "separator", "Open Downloads"] and seen[1] == ["second.zip"]
print("dbusmenu", "ok" if ok else "FAIL")
sys.exit(0 if ok else 1)
PY
  py=$?
  wait $app; kill $mon
  ok=1; [ $py = 0 ] || ok=0
  for want in "application://linux-savanna-browser.desktop" "double 0.42" "int64 2" "int64 0" "/io/github/jgu/Savanna/DockMenu"; do
    grep -q "$want" "$out" || { echo "missing: $want"; ok=0; }
  done
  grep -q "\"opened\":\"report\"" "$res" || { echo "menu click not delivered: $(cat $res)"; ok=0; }
  [ $ok = 1 ] || { cat "$out"; exit 1; }
  rm -f "$out" "$res"; echo dock_entry_test ok'
