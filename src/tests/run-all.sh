#!/bin/bash
# Every UI check in one theme, one part after another (never two at once: memory), each in its own fresh session.
# Usage: tests/run-all.sh light|dark [part...]      parts: driver frame_checks page_checks tab_checks window_checks ...
D=$(cd "$(dirname "$0")" && pwd); TH=${1:-light}; shift
PARTS=${*:-driver $(cd "$D" && ls *_checks.js | sed 's/\.js$//')}
OUT=${SAVANNA_TMP:-/tmp/claude-1000/savanna-ui}/out; KEEP=${SAVANNA_KEEP:-}; BAD=0
for p in $PARTS; do
  T0=$(date +%s)
  SAVANNA_DRIVER=$D/$p.js SAVANNA_APP_TIMEOUT=$([ "$p" = driver ] && echo 330 || echo 100) "$D/run-ui.sh" "$TH" >/dev/null 2>&1
  python3 - "$p" "$OUT" $(( $(date +%s) - T0 )) <<'P' || BAD=1
import json, sys
part, out, sec = sys.argv[1:]
try: r = json.load(open(out + '/result.json'))
except Exception: print(f'{part}: NO RESULT after {sec} s'); print(*[l.rstrip()[:300] for l in open(out + '/app.log')][-4:], sep='\n'); sys.exit(1)
ok = [k for k, v in r if (k.endswith('Ok') or k == 'ok') and v is True]
bad = [k for k, v in r if (k.endswith('Ok') or k == 'ok') and v is not True]
print(f'{part}: {len(ok)} passed, {len(bad)} failed, {sec} s', *bad)
hot = [k for k, v in r if k in ('error', 'mainError', 'mainReject', 'renderGone')]
for k, v in r:
    if k in hot or k + 'Ok' in bad: print('  ', k, json.dumps(v, ensure_ascii=False)[:900])
sys.exit(1 if bad or hot or 'ok' not in ok else 0)
P
  [ -n "$KEEP" ] && mkdir -p "$KEEP/$TH/$p" && cp "$OUT"/*.png "$OUT"/result.json "$OUT"/app.log "$KEEP/$TH/$p/" 2>/dev/null
done
exit $BAD
