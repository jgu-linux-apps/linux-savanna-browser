#!/bin/bash
# Starts Savanna as a profile and as a site app (own process, own data) and checks both. Usage: tests/run-instances.sh light|dark
D=$(cd "$(dirname "$0")" && pwd); S=$(mktemp -d); trap 'rm -rf "$S"' EXIT
mkdir -p "$S/profiles/aaaa1111" "$S/apps/bbbb2222"
echo '[{"id":"aaaa1111","name":"Praca","color":"green"}]' > "$S/profiles.json"
echo '{"id":"bbbb2222","name":"Przykład","url":"https://example.com/"}' > "$S/apps/bbbb2222/app.json"
E=$SAVANNA_EXTRA; R=0
SAVANNA_SEED=$S SAVANNA_EXTRA="$E --savanna-profile=aaaa1111" "$D/run-all.sh" "${1:-light}" instance_run || R=1
[ -n "$SAVANNA_KEEP" ] && mv "$SAVANNA_KEEP/${1:-light}/instance_run" "$SAVANNA_KEEP/${1:-light}/instance_profile" 2>/dev/null
SAVANNA_SEED=$S SAVANNA_EXTRA="$E --savanna-app=bbbb2222" "$D/run-all.sh" "${1:-light}" instance_run || R=1
exit $R
