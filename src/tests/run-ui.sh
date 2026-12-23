#!/bin/bash
# UI smoke test in a fully isolated session: own HOME/XDG dirs, private D-Bus, headless gnome-shell (Wayland).
# Usage: tests/run-ui.sh [light|dark]
set -e
ROOT=$(cd "$(dirname "$0")/../.." && pwd)
# Memory guard: the whole test (headless shell + browser) runs in its own systemd scope
# (2 GB hard, throttled from 1.7 GB, at most 2 CPU cores), and it does not start at all when less than 4 GB is available, so it can never push the laptop into OOM.
MIN_FREE_MB=${SAVANNA_MIN_FREE_MB:-4096}
AVAIL_MB=$(awk '/MemAvailable/ {print int($2/1024)}' /proc/meminfo)
if [ "$AVAIL_MB" -lt "$MIN_FREE_MB" ]; then echo "not enough free memory: ${AVAIL_MB} MB < ${MIN_FREE_MB} MB - test not started"; exit 3; fi
if [ -z "$SAVANNA_IN_SCOPE" ]; then
  exec systemd-run --user --scope --quiet -p MemoryHigh=1700M -p MemoryMax=2G -p MemorySwapMax=0 -p CPUQuota=200% --setenv=SAVANNA_IN_SCOPE=1 \
    env SAVANNA_IN_SCOPE=1 "$0" "$@"
fi
T=${SAVANNA_TMP:-/tmp/claude-1000/savanna-ui}
RUN=/tmp/claude-1000/svr
rm -rf "$T" "$RUN"; mkdir -p "$T"/{home,config,data,cache,out,profile} "$RUN"; chmod 700 "$RUN"
[ -n "$SAVANNA_SEED" ] && cp -r "$SAVANNA_SEED"/. "$T/profile/"   # data prepared by a test
export HOME=$T/home XDG_CONFIG_HOME=$T/config XDG_DATA_HOME=$T/data XDG_CACHE_HOME=$T/cache XDG_RUNTIME_DIR=$RUN GSETTINGS_BACKEND=keyfile
export SAVANNA_RCLONE=$ROOT/src/tests/fixtures/rclone-fake SAVANNA_GDRIVE_MOCK=$T/gdrive-mock   # fake Google Drive (tests only)
mkdir -p "$T/gdrive-mock"
export SAVANNA_ICLOUD_MOCK=$T/icloud-mock SAVANNA_ICLOUD_PYTHON=/usr/bin/python3   # fake iCloud Drive (tests only)
export SAVANNA_TEST_PLAINVAULT=1 SAVANNA_TEST_KEYRING_PW=fake-keyring-secret   # fake vault key + fake browser key (tests only)
# translator: offline Bergamot models (de-en, en-pl) cached outside git; the translator checks are skipped without them
[ -d "$ROOT/.cache/tr-models/enpl" ] && export SAVANNA_TRANSLATE_FIXTURE=$ROOT/.cache/tr-models
export SAVANNA_PROFILE=$T/profile SAVANNA_TEST_OUT=$T/out SAVANNA_TEST_DRIVER=${SAVANNA_DRIVER:-$ROOT/src/tests/driver.js} SAVANNA_THEME=${1:-light}
unset DISPLAY WAYLAND_DISPLAY
# No GPU at all in the test: with the NVIDIA 615 driver, headless mutter crashes in cogl and a test browser using the
# GPU locked the card (RC watchdog) and froze the whole desktop (2026-12-19). The whole session runs without /dev/dri,
# the shell and the browser render in software (Mesa llvmpipe / SwiftShader).
command -v bwrap >/dev/null || { echo "bwrap missing - refusing to run the UI test with GPU access"; exit 4; }
NOGPU="--tmpfs /dev/dri"; for d in /dev/nvidia*; do if [ -d "$d" ]; then NOGPU="$NOGPU --tmpfs $d"; elif [ -e "$d" ]; then NOGPU="$NOGPU --dev-bind /dev/null $d"; fi; done
export __EGL_VENDOR_LIBRARY_FILENAMES=/usr/share/glvnd/egl_vendor.d/50_mesa.json SAVANNA_EXTRA="$SAVANNA_EXTRA --disable-gpu"
bwrap --dev-bind / / $NOGPU dbus-run-session -- bash -c '
  gnome-shell --headless --wayland --no-x11 --virtual-monitor 1400x900 --wayland-display=sav-0 >"$SAVANNA_TEST_OUT/shell.log" 2>&1 &
  SH=$!
  for i in $(seq 50); do [ -S "$XDG_RUNTIME_DIR/sav-0" ] && break; sleep 0.2; done
  WAYLAND_DISPLAY=sav-0 timeout ${SAVANNA_APP_TIMEOUT:-300} "${SAVANNA_BIN:-'"$ROOT"'/runtime/electron}" --ozone-platform=wayland --no-sandbox $SAVANNA_EXTRA >"$SAVANNA_TEST_OUT/app.log" 2>&1 || echo "app exit $?"
  kill $SH 2>/dev/null; wait $SH 2>/dev/null || true
' 2>"$T/dbus.log"
# leave nothing behind: kill every process still in this test's scope (headless shell, D-Bus services, browser)
CG=/sys/fs/cgroup$(cut -d: -f3 /proc/self/cgroup)
for p in $(cat "$CG/cgroup.procs" 2>/dev/null); do [ "$p" != "$$" ] && kill -KILL "$p" 2>/dev/null || true; done
echo "results in $T/out"
