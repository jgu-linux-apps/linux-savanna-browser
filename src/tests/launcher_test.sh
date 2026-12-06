#!/bin/sh
# sh tests/launcher_test.sh - the launcher must not pass the calling app's CHROME_DESKTOP / ELECTRON_* on to the browser
set -e
D=$(mktemp -d); trap 'rm -r "$D"' EXIT
printf '#!/bin/sh\nenv > "%s/env"; printf "%%s\\n" "$@" > "%s/args"\n' "$D" "$D" > "$D/fake-browser"; chmod +x "$D/fake-browser"
sed "s|^BIN=.*|BIN=$D/fake-browser|" "$(dirname "$0")/../packaging/launcher.sh" > "$D/launcher"
CHROME_DESKTOP=linux-whazzapp.desktop ELECTRON_RUN_AS_NODE=1 KEEP_ME=1 sh "$D/launcher" 'https://example.com/?a=1&b=2' </dev/null >/dev/null
grep -q '^KEEP_ME=1$' "$D/env"
! grep -q -E '^(CHROME_DESKTOP|ELECTRON_RUN_AS_NODE)=' "$D/env"
[ "$(cat "$D/args")" = 'https://example.com/?a=1&b=2' ]
# the activation token travels as a switch in front of the URL
XDG_ACTIVATION_TOKEN=tok-123_TIME0 sh "$D/launcher" 'https://example.com/' </dev/null >/dev/null
[ "$(head -1 "$D/args")" = '--xdg-activation-token=tok-123_TIME0' ] && [ "$(sed -n 2p "$D/args")" = 'https://example.com/' ]
echo launcher_test ok
