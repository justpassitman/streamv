#!/bin/bash
# Turns the relay's automatic updates on or off (used by the menu bar icon): autoupdate.sh on|off
D="$HOME/.streamlens-relay"
V=true; [ "$1" = "off" ] && V=false
sed -i '' -E 's/,? *"autoUpdate": *(true|false)//; s/}$/,"autoUpdate":'"$V"'}/' "$D/config.json"
launchctl kickstart -k "gui/$(id -u)/com.streamlens.relay"
