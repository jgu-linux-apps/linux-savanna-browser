#!/bin/sh
# Launcher for /usr/bin/linux-savanna-browser.
# Links clicked in other Electron/Chromium apps (WhazzApp, Slack, VS Code...) start us with THEIR environment, and
# Chromium's zygote dies at once when CHROME_DESKTOP is inherited ("Failed to receive hello message from zygote"),
# so the link was lost. Drop what belongs to the calling app before starting the browser.
unset CHROME_DESKTOP ELECTRON_RUN_AS_NODE ELECTRON_NO_ATTACH_CONSOLE ELECTRON_ENABLE_LOGGING
# Wayland focus: the app where the link was clicked hands us an activation token in XDG_ACTIVATION_TOKEN. Electron's
# single-instance handoff drops the environment, so the already running window could not come to the front (the link
# opened in a background tab). Passed as a switch, it travels with the URL and the running browser uses it.
if [ -n "$XDG_ACTIVATION_TOKEN" ]; then set -- "--xdg-activation-token=$XDG_ACTIVATION_TOKEN" "$@"; fi
BIN=/opt/linux-savanna-browser/linux-savanna-browser
# detach from a terminal so closing the terminal does not close the browser
if [ -t 0 ] || [ -t 1 ]; then setsid -f "$BIN" "$@" >/dev/null 2>&1 </dev/null; else exec "$BIN" "$@"; fi
