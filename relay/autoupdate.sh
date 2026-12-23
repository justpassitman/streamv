#!/bin/bash
# Turns the relay's automatic updates on or off (used by the menu bar icon): autoupdate.sh on|off
D="$HOME/.streamlens-relay"
V=true; [ "$1" = "off" ] && V=false
# (the key may come first: drop it with the comma after it, else '{,"code":…}' broke config.json and the relay could not start)
sed -i '' -E 's/, *"autoUpdate": *(true|false)//; s/"autoUpdate": *(true|false) *, *//; s/}$/,"autoUpdate":'"$V"'}/' "$D/config.json"
launchctl kickstart -k "gui/$(id -u)/com.streamlens.relay"
