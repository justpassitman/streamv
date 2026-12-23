#!/bin/bash
# StreamLens relay watchdog. launchd runs it once a minute (a few milliseconds of work, nothing stays running).
# It brings the relay back when it isn't running or stops answering, unless you stopped it yourself from the
# menu bar. Every action is written to relay.log and reported to the StreamLens server (with the end of the log),
# so a problem can be diagnosed from anywhere.
D="$HOME/.streamlens-relay"
UIDN="$(id -u)"
JOB="gui/$UIDN/com.streamlens.relay"
PLIST="$HOME/Library/LaunchAgents/com.streamlens.relay.plist"
LOG="$D/relay.log"
STATE="$D/watchdog.state"   # "<failures in a row> <restarts in the last hour, as timestamps>"
PORT="$(sed -nE 's/.*"port": *([0-9]+).*/\1/p' "$D/config.json" 2>/dev/null)"; PORT="${PORT:-8789}"
CODE="$(sed -nE 's/.*"code": *"([A-Z0-9]+)".*/\1/p' "$D/config.json" 2>/dev/null)"
NOW="$(date +%s)"

[ -f "$D/stopped-by-you" ] && exit 0     # you stopped it from the menu: leave it stopped

say() { echo "$(date -u '+%Y-%m-%d %H:%M:%S') watchdog: $*" >> "$LOG"; }
report() {  # $1 = what happened; sends it with the last 80 log lines
  /usr/bin/python3 - "$1" "$CODE" "$LOG" <<'PY' >/dev/null 2>&1 &
import json, sys, urllib.request
what, code, log = sys.argv[1], sys.argv[2], sys.argv[3]
try: tail = open(log, errors='replace').read().splitlines()[-80:]
except Exception: tail = []
body = json.dumps({'app': 'relay', 'label': 'watchdog', 'code': code, 'what': what, 'log': '\n'.join(tail)}).encode()
req = urllib.request.Request('https://streamlens.sy91es.workers.dev/report', body, {'Content-Type': 'application/json', 'Origin': 'https://streamlens.pages.dev'})
try: urllib.request.urlopen(req, timeout=10)
except Exception: pass
PY
}

[ -f "$STATE" ] && read -r FAILS RECENT < "$STATE"
FAILS="${FAILS:-0}"
# keep only restarts from the last hour
RECENT="$(for t in $RECENT; do [ $((NOW - t)) -lt 3600 ] && printf '%s ' "$t"; done)"

restart() {  # $1 = reason
  local n; n=$(echo $RECENT | wc -w | tr -d ' ')
  # an update that can't run (or keeps crashing) goes back to the previous version
  # (repeated restarts only count against relay.js if it was updated in the last 2 hours)
  local fresh=""; [ $((NOW - $(date -r "$D/relay.js" +%s 2>/dev/null || echo 0))) -lt 7200 ] && fresh=1
  if ! node --check "$D/relay.js" >/dev/null 2>&1 || { [ "$n" -ge 3 ] && [ -n "$fresh" ]; }; then
    if [ -f "$D/relay.js.bak" ] && node --check < "$D/relay.js.bak" >/dev/null 2>&1 && ! cmp -s "$D/relay.js" "$D/relay.js.bak"; then
      cp "$D/relay.js" "$D/relay.js.broken"; cp "$D/relay.js.bak" "$D/relay.js"
      say "relay.js failed (check or $n restarts in an hour): went back to the previous version (bad copy kept as relay.js.broken)"
      report "rolled back to relay.js.bak: $1"
    fi
  fi
  launchctl enable "$JOB" 2>/dev/null
  if launchctl print "$JOB" >/dev/null 2>&1; then
    launchctl kickstart -k "$JOB" >/dev/null 2>&1
  else
    launchctl bootstrap "gui/$UIDN" "$PLIST" >/dev/null 2>&1 || { launchctl bootout "gui/$UIDN" "$PLIST" >/dev/null 2>&1; launchctl bootstrap "gui/$UIDN" "$PLIST" >/dev/null 2>&1; }
  fi
  say "restarted the relay: $1"
  report "restarted: $1"
  RECENT="$RECENT$NOW "
  FAILS=0
}

if ! launchctl print "$JOB" >/dev/null 2>&1; then
  restart "it wasn't loaded in launchd"
elif ! launchctl print "$JOB" 2>/dev/null | grep -q "state = running"; then
  # launchd restarts crashes by itself after 10 s; step in only if it's still down a minute later
  FAILS=$((FAILS + 1)); [ "$FAILS" -ge 2 ] && restart "it was loaded but not running for a minute"
elif ! curl -fsS -m 8 "http://127.0.0.1:$PORT/health?k=$CODE" >/dev/null 2>&1; then
  # running but not answering (stuck): restart after 2 checks in a row. (12-11 bug: this check once lacked the
  # relay code, got 403 and restarted a healthy relay every 2 minutes, cutting streams.)
  FAILS=$((FAILS + 1)); [ "$FAILS" -ge 2 ] && restart "it was running but stopped answering"
else
  FAILS=0
fi
echo "$FAILS $RECENT" > "$STATE"
exit 0
