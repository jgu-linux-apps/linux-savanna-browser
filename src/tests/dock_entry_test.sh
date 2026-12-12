#!/bin/sh
# Sends LauncherEntry updates on a private D-Bus and checks what a listener sees (never the real session bus).
set -e
cd "$(dirname "$0")/.."
exec dbus-run-session -- sh -c '
  out=$(mktemp); dbus-monitor --session "interface=com.canonical.Unity.LauncherEntry" >"$out" 2>&1 & mon=$!
  sleep 0.5
  node -e "
    const d = require(\"./dockEntry\").create({ appId: \"linux-savanna-browser.desktop\", log: console.error });
    d.update(0.42, 2);
    setTimeout(() => d.update(null, 0), 300);
    setTimeout(() => process.exit(0), 700);
  "
  sleep 0.5; kill $mon
  ok=1
  for want in "application://linux-savanna-browser.desktop" "double 0.42" "int64 2" "int64 0"; do
    grep -q "$want" "$out" || { echo "missing: $want"; ok=0; }
  done
  [ $(grep -c "member=Update" "$out") -eq 2 ] || { echo "expected 2 Update signals"; ok=0; }
  [ $ok = 1 ] || { cat "$out"; exit 1; }
  rm -f "$out"; echo dock_entry_test ok'
