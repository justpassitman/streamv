#!/bin/bash
# StreamLens relay controls (used by the menu bar icon): relayctl.sh start|stop|restart|sendlog
D="$HOME/.streamlens-relay"
UIDN="$(id -u)"
JOB="gui/$UIDN/com.streamlens.relay"
PLIST="$HOME/Library/LaunchAgents/com.streamlens.relay.plist"
say() { echo "$(date -u '+%Y-%m-%d %H:%M:%S') menu: $*" >> "$D/relay.log"; }
case "$1" in
  start|restart)
    rm -f "$D/stopped-by-you"
    launchctl enable "$JOB" 2>/dev/null
    if launchctl print "$JOB" >/dev/null 2>&1; then
      launchctl kickstart -k "$JOB"
    else
      launchctl bootstrap "gui/$UIDN" "$PLIST" 2>/dev/null || { launchctl bootout "gui/$UIDN" "$PLIST" 2>/dev/null; sleep 1; launchctl bootstrap "gui/$UIDN" "$PLIST"; }
    fi
    say "$1 from the menu bar"
    ;;
  stop)
    touch "$D/stopped-by-you"   # the watchdog leaves it stopped until you start it again
    say "stopped from the menu bar"
    launchctl bootout "gui/$UIDN" "$PLIST" 2>/dev/null
    ;;
  sendlog)
    # the relay sends it if it runs; otherwise send it from here
    if launchctl print "$JOB" 2>/dev/null | grep -q "state = running"; then touch "$D/send-log"; else
      /usr/bin/python3 - "$D" <<'PY'
import json, sys, urllib.request, re
d = sys.argv[1]
def rd(f, n=None):
    try:
        t = open(d + '/' + f, errors='replace').read()
        return '\n'.join(t.splitlines()[-n:]) if n else t
    except Exception: return ''
code = (re.search(r'"code": *"([A-Z0-9]+)"', rd('config.json')) or [None, ''])[1]
body = json.dumps({'app': 'relay', 'label': 'log', 'code': code, 'log': rd('relay.log', 300), 'status': rd('status.txt'), 'lastExit': rd('last-exit.txt'), 'running': False}).encode()
req = urllib.request.Request('https://speedlens.sy91es.workers.dev/report', body, {'Content-Type': 'application/json', 'Origin': 'https://streamlens.pages.dev'})
urllib.request.urlopen(req, timeout=15)
PY
    fi
    osascript -e 'display notification "Log sent. Tell Claude in the chat." with title "StreamLens relay"' 2>/dev/null
    ;;
esac
exit 0
