#!/bin/bash
# StreamLens Mac relay installer: brew packages, the relay itself, and a background service that starts with the Mac.
# Run:  curl -fsSL https://streamlens.pages.dev/relay/install.sh | bash
set -e
echo "== StreamLens relay =="
if ! command -v brew >/dev/null 2>&1; then
  echo "Homebrew is needed first: see https://brew.sh"; exit 1
fi
BREW="$(brew --prefix)"
for p in ffmpeg cloudflared node; do
  if brew list "$p" >/dev/null 2>&1; then echo "✓ $p"; else echo "Installing $p…"; brew install "$p"; fi
done

D="$HOME/.streamlens-relay"
mkdir -p "$D"
curl -fsSL "https://streamlens.pages.dev/relay/relay.js?$(date +%s)" -o "$D/relay.js"
if [ ! -f "$D/config.json" ]; then
  CODE="$(LC_ALL=C tr -dc 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789' </dev/urandom | head -c 8)"
  printf '{"code":"%s","port":8789}\n' "$CODE" > "$D/config.json"
fi
CODE="$(sed -nE 's/.*"code": *"([A-Z0-9]+)".*/\1/p' "$D/config.json")"

PLIST="$HOME/Library/LaunchAgents/com.streamlens.relay.plist"
mkdir -p "$HOME/Library/LaunchAgents"
cat > "$PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>com.streamlens.relay</string>
  <key>ProgramArguments</key><array><string>$BREW/bin/node</string><string>$D/relay.js</string></array>
  <key>EnvironmentVariables</key><dict><key>PATH</key><string>$BREW/bin:/usr/bin:/bin:/usr/sbin:/sbin</string></dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>$D/relay.log</string>
  <key>StandardErrorPath</key><string>$D/relay.log</string>
</dict></plist>
EOF
rm -f "$D/stopped-by-you"
# clear anything left from a relay that died: its job, its tunnel, whatever holds its port
launchctl bootout "gui/$(id -u)" "$PLIST" 2>/dev/null || true
pkill -f "cloudflared tunnel --no-autoupdate --url http://127.0.0.1:" 2>/dev/null || true
for p in $(lsof -ti tcp:8789 -sTCP:LISTEN 2>/dev/null); do kill "$p" 2>/dev/null || true; done
sleep 1
launchctl enable "gui/$(id -u)/com.streamlens.relay" 2>/dev/null || true
launchctl bootstrap "gui/$(id -u)" "$PLIST" || { sleep 2; launchctl bootstrap "gui/$(id -u)" "$PLIST"; }

# Watchdog: once a minute, brings the relay back if it isn't running or stops answering (unless you stopped it)
for f in watchdog.sh relayctl.sh; do curl -fsSL "https://streamlens.pages.dev/relay/$f?$(date +%s)" -o "$D/$f"; chmod +x "$D/$f"; done
WPLIST="$HOME/Library/LaunchAgents/com.streamlens.watchdog.plist"
cat > "$WPLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>com.streamlens.watchdog</string>
  <key>ProgramArguments</key><array><string>/bin/bash</string><string>$D/watchdog.sh</string></array>
  <key>EnvironmentVariables</key><dict><key>PATH</key><string>$BREW/bin:/usr/bin:/bin:/usr/sbin:/sbin</string></dict>
  <key>StartInterval</key><integer>60</integer>
  <key>RunAtLoad</key><true/>
  <key>LowPriorityIO</key><true/>
  <key>ProcessType</key><string>Background</string>
</dict></plist>
EOF
launchctl bootout "gui/$(id -u)" "$WPLIST" 2>/dev/null || true
launchctl bootstrap "gui/$(id -u)" "$WPLIST" || true

# Menu bar icon (SwiftBar): shows if the relay runs, if it's streaming to the glasses, and has Start/Stop
if [ ! -d "/Applications/SwiftBar.app" ]; then echo "Installing SwiftBar (menu bar icon)…"; brew install --cask swiftbar; fi
mkdir -p "$D/menubar"
curl -fsSL "https://streamlens.pages.dev/relay/menubar.sh?$(date +%s)" -o "$D/menubar/streamlens.5s.sh"
chmod +x "$D/menubar/streamlens.5s.sh"
curl -fsSL "https://streamlens.pages.dev/relay/autoupdate.sh?$(date +%s)" -o "$D/autoupdate.sh" && chmod +x "$D/autoupdate.sh"
defaults write com.ameba.SwiftBar PluginDirectory "$D/menubar"
defaults write com.ameba.SwiftBar SUHasLaunchedBefore -bool true
osascript -e 'tell application "System Events" to if not (exists login item "SwiftBar") then make login item at end with properties {path:"/Applications/SwiftBar.app", hidden:true}' >/dev/null 2>&1 || true
open -ga SwiftBar

echo "Starting… (waiting for the tunnel)"
for i in $(seq 1 30); do
  if curl -fsS "https://streamlens.sy91es.workers.dev/relay?code=$CODE" 2>/dev/null | grep -q trycloudflare; then OK=1; break; fi
  sleep 2
done
echo
if [ -n "$OK" ]; then echo "✓ Relay is online."; else echo "! The relay started but its tunnel isn't up yet. Check $D/relay.log in a minute."; fi
echo
echo "Your relay code: $CODE"
echo "On your iPhone, in the Meta AI app, open StreamLens's address ONCE as:"
echo "   https://streamlens.pages.dev/?relay=$CODE"
echo "(StreamLens remembers it; afterwards the normal address works.)"
echo
echo "It starts by itself when you log in. The antenna icon in the menu bar shows its state"
echo "(white: ready, green: streaming to your glasses, orange: tunnel connecting, grey: stopped) and has Start/Stop."
echo "A watchdog restarts it within a minute if it ever stops by itself, and reports what happened."
echo "It updates itself between streams (you get a Mac notification); switch that off in the menu bar icon."
echo "Stop it:      launchctl bootout gui/\$(id -u) $PLIST"
echo "Remove it:    the same, then delete $D and $PLIST"
