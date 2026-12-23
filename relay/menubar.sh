#!/bin/bash
# <xbar.title>StreamLens relay</xbar.title>
# <swiftbar.hideAbout>true</swiftbar.hideAbout>
# <swiftbar.hideRunInTerminal>true</swiftbar.hideRunInTerminal>
# <swiftbar.hideLastUpdated>true</swiftbar.hideLastUpdated>
# <swiftbar.hideDisablePlugin>true</swiftbar.hideDisablePlugin>
# <swiftbar.hideSwiftBar>true</swiftbar.hideSwiftBar>
# StreamLens relay status in the menu bar (refreshes every 5 s). Installed by the relay installer.
D="$HOME/.streamlens-relay"
PLIST="$HOME/Library/LaunchAgents/com.streamlens.relay.plist"
UID_="$(id -u)"
CODE="$(sed -nE 's/.*"code": *"([A-Z0-9]+)".*/\1/p' "$D/config.json" 2>/dev/null)"
RUNNING=""
launchctl print "gui/$UID_/com.streamlens.relay" 2>/dev/null | grep -q "state = running" && RUNNING=1
STATUS="$(cat "$D/status.txt" 2>/dev/null)"
STATE="$(echo "$STATUS" | sed -n 's/^state=//p')"
TUNNEL="$(echo "$STATUS" | sed -n 's/^tunnel=//p')"
ENC="$(echo "$STATUS" | sed -n 's/^encoder=//p')"
VER="$(echo "$STATUS" | sed -n 's/^version=//p')"

if [ -z "$RUNNING" ]; then
  echo "| sfimage=antenna.radiowaves.left.and.right.slash sfcolor=#888888"
elif [ "$STATE" = "off" ]; then
  echo "| sfimage=antenna.radiowaves.left.and.right.slash sfcolor=#888888"
elif [ "$STATE" = "resting" ]; then
  echo "| sfimage=antenna.radiowaves.left.and.right sfcolor=#666666"
elif [ "$STATE" = "encoding" ]; then
  echo "| sfimage=antenna.radiowaves.left.and.right sfcolor=#2bd96b"
elif [ -z "$TUNNEL" ]; then
  echo "| sfimage=antenna.radiowaves.left.and.right sfcolor=#ffa31a"
else
  echo "| sfimage=antenna.radiowaves.left.and.right"
fi
echo "---"
CTL="$D/relayctl.sh"
if [ -z "$RUNNING" ]; then
  if [ -f "$D/stopped-by-you" ]; then
    echo "StreamLens relay: stopped by you | color=#888888"
  elif [ -f "$D/watchdog.sh" ]; then
    echo "StreamLens relay: stopped unexpectedly, the watchdog restarts it within a minute | color=#ffa31a"
  else
    echo "StreamLens relay: stopped | color=#888888"
  fi
  echo "Start relay | bash=$CTL param1=start terminal=false refresh=true"
else
  if [ "$STATE" = "off" ]; then
    echo "StreamLens relay: switched off (StreamLens plays directly) | color=#888888"
  elif [ "$STATE" = "resting" ]; then
    echo "StreamLens relay: resting, wakes up when StreamLens opens on your glasses | color=#888888"
  elif [ "$STATE" = "encoding" ]; then
    echo "StreamLens relay: streaming to your glasses | color=#2bd96b"
    SPD="$(echo "$STATUS" | sed -n 's/^speed=//p')"
    if [ -n "$SPD" ]; then
      if awk "BEGIN{exit !($SPD < 0.97)}"; then echo "Encoding speed ${SPD}x: the Mac is too busy to keep up (expect cuts) | color=#ff4b4b"; else echo "Encoding speed ${SPD}x (keeps up) | color=#2bd96b"; fi
    fi
    echo "$STATUS" | sed -n 's/^session=//p' | while read -r s; do
      set -- $(echo "$s" | tr '/' ' ')
      PF="Twitch"; [ "$2" = "kk" ] && PF="Kick"
      KIND="live"; [ "$1" = "vod" ] && KIND="video"
      echo "--$PF $KIND · $3 · $([ "$4" = au ] && echo "audio only" || echo "600x338 ($4)")"
    done
  else
    echo "StreamLens relay: running, idle"
  fi
  if [ -n "$TUNNEL" ]; then echo "Tunnel: online"; else echo "Tunnel: connecting… | color=#ffa31a"; fi
  echo "Restart relay | bash=$CTL param1=restart terminal=false refresh=true"
  echo "Stop relay | bash=$CTL param1=stop terminal=false refresh=true"
fi
echo "---"
echo "Relay code: $CODE | font=Menlo"
echo "Copy StreamLens setup link | bash=/bin/bash param1=-c param2='printf https://streamlens.pages.dev/?relay=$CODE | pbcopy' terminal=false"
echo "Open log | bash=/usr/bin/open param1=-a param2=Console param3=$D/relay.log terminal=false"
echo "Send log to Claude (for a problem) | bash=$CTL param1=sendlog terminal=false"
GUARD="$(echo "$STATUS" | sed -n 's/^guard=//p')"
case "$GUARD" in paused*) echo "Network guard: $GUARD, your Mac's connection comes first | color=#ffa31a";; esac
TURBO="$(echo "$STATUS" | sed -n 's/^turbo=//p')"
if [ -z "$TURBO" ] || [ "$TURBO" = "off" ]; then
  echo "Twitch Turbo: not set (ads) · Set up… | bash=$CTL param1=turbo terminal=false refresh=true"
else
  case "$TURBO" in active*) C="#2bd96b";; refused*|*"still plans ads"*|*anonymous*|"not used"*) C="#ffa31a";; *) C="#888888";; esac
  echo "Twitch Turbo: $TURBO | color=$C"
  echo "--Paste a new token… | bash=$CTL param1=turbo terminal=false refresh=true"
  echo "--Remove token | bash=$CTL param1=turbo-off terminal=false refresh=true"
fi
AU="$(echo "$STATUS" | sed -n 's/^autoupdate=//p')"
if [ "$AU" = "off" ]; then
  echo "Automatic updates: off (turn on) | bash=$D/autoupdate.sh param1=on terminal=false refresh=true"
else
  echo "Automatic updates: on (turn off) | bash=$D/autoupdate.sh param1=off terminal=false refresh=true"
fi
echo "Check for an update now | bash=/usr/bin/touch param1=$D/update-now terminal=false refresh=true"
# the last versions this Mac ran (kept by the relay in versions/): roll back with one click
if ls "$D"/versions/relay-*.js >/dev/null 2>&1; then
  echo "Roll back to…"
  for F in $(ls -t "$D"/versions/relay-*.js); do T="$(basename "$F" .js)"; T="${T#relay-}"
    echo "--${T/_/ } | bash=$D/relayctl.sh param1=rollback param2=$T terminal=false refresh=true"; done
  echo "--Latest version (automatic updates on) | bash=$D/relayctl.sh param1=rollback param2=latest terminal=false refresh=true"
fi
if [ -n "$VER" ]; then echo "Version $VER · ${ENC:-?} | size=11 color=#888888"; fi
# SwiftBar shows an error box when the script ends with a failing command: always end cleanly
exit 0
