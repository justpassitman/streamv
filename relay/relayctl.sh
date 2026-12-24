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
  turbo)
    # Twitch Turbo: paste the login token from twitch.tv (Chrome), saved only in this Mac's relay settings
    T="$(osascript <<'OSA' 2>/dev/null
set msg to "Twitch Turbo for StreamLens (no ads through your Mac relay)" & return & return & "1. In Chrome, open twitch.tv (logged in)." & return & "2. Press Option-Command-J (console)." & return & "3. Paste this line and press Enter:" & return & "document.cookie.split('; ').find(c=>c.startsWith('auth-token=')).split('=')[1]" & return & "4. Copy the result (without quotes) and paste it below." & return & return & "It stays on this Mac: only Twitch ever receives it. Logging out of twitch.tv cancels it."
text returned of (display dialog msg default answer "" with hidden answer buttons {"Cancel", "Save"} default button "Save" with title "StreamLens relay")
OSA
)"
    T="$(printf '%s' "$T" | tr -d "\"' \n\r")"
    [ -z "$T" ] && exit 0
    if ! printf '%s' "$T" | grep -Eq '^[a-z0-9]{20,40}$'; then osascript -e 'display alert "That does not look like a Twitch token (about 30 letters and digits). Nothing was saved."' 2>/dev/null; exit 0; fi
    /usr/bin/python3 - "$D/config.json" "$T" <<'PY'
import json, sys
f, t = sys.argv[1], sys.argv[2]
c = json.load(open(f)); c['twitchAuth'] = t
open(f + '.new', 'w').write(json.dumps(c)); import os; os.chmod(f + '.new', 0o600); os.replace(f + '.new', f)
PY
    say "Twitch Turbo token saved"
    launchctl kickstart -k "$JOB"
    ;;
  turbo-off)
    /usr/bin/python3 - "$D/config.json" <<'PY'
import json, sys, os
f = sys.argv[1]; c = json.load(open(f)); c.pop('twitchAuth', None)
open(f + '.new', 'w').write(json.dumps(c)); os.replace(f + '.new', f)
PY
    say "Twitch Turbo token removed"
    launchctl kickstart -k "$JOB"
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
req = urllib.request.Request('https://streamlens.sy91es.workers.dev/report', body, {'Content-Type': 'application/json', 'Origin': 'https://streamlens.pages.dev'})
urllib.request.urlopen(req, timeout=15)
PY
    fi
    osascript -e 'display notification "Log sent. Tell Claude in the chat." with title "StreamLens relay"' 2>/dev/null
    ;;
  rollback)
    # relayctl.sh rollback <version file token, e.g. 2026-12-15_h> | latest
    # Older version: copy it over relay.js and turn automatic updates off (every relay version honours that), restart.
    # latest: automatic updates back on and an update check right away.
    if [ "$2" = "latest" ]; then
      "$D/autoupdate.sh" on; sleep 4; touch "$D/update-now"; say "back to the latest version (automatic updates on)"
    else
      F="$D/versions/relay-$2.js"
      [ -f "$F" ] || { osascript -e 'display alert "That relay version is not on this Mac."' 2>/dev/null; exit 0; }
      node --check "$F" >/dev/null 2>&1 || { osascript -e 'display alert "That saved version is damaged."' 2>/dev/null; exit 0; }
      # relays before 2026-12-24 a have no Mac key: the StreamLens server refuses them (the relay would stop working)
      [[ "$2" < "2026-12-24_a" ]] && { osascript -e 'display alert "Too old: relay versions before 2026-12-24 a cannot connect any more."' 2>/dev/null; exit 0; }
      cp "$D/relay.js" "$D/relay.js.bak"; cp "$F" "$D/relay.js.new" && mv "$D/relay.js.new" "$D/relay.js"
      say "rolled back to $2 from the menu bar (automatic updates off)"
      "$D/autoupdate.sh" off
    fi
    ;;
esac
exit 0
