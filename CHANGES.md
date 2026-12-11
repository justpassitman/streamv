# Changes (newest first) · every session adds a line here, see CLAUDE.md

- 2026-12-11 01:20 (Paris) · main chat · CLAUDE.md, CHANGES.md, index.html, relay/relay.js · Shared rules + this log so sessions don't undo each other. Relay on/off switch (asked by the owner): `relays.enabled` in D1, `/relay/switch` on the SpeedLens worker; StreamLens skips a switched-off relay; the Mac pauses encoding.
- 2026-12-11 00:02 (Paris) · auto-tune follow-up · index.html · Relay for the glasses only: StreamLens in a computer browser never uses or prewarms the relay. Reverted the low-priority encoder change (not wanted by the owner).
- 2026-12-10 22:42 (Paris) · auto-tune · tuning.json · refillSec 6→8, slowRefillSec 10→12, slowLiveSyncPieces 9→10 (see tuning.json "changes").
- 2026-12-10 20:40 (Paris) · main chat · index.html, relay/relay.js · Exact loading countdown from the relay's encoding progress (/progress) and measured download.
- 2026-12-10 (earlier) · main chat · Mac relay (HEVC 600x338, lo/hi/max), pushed relay updates (/relay/notify), mute button, real loading progress, fast seeking, Kick videos, network dot.
