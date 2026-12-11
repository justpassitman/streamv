# StreamLens: rules for every Claude session working on this repo

Several Claude sessions work on this repo: the main chat with the owner, the scheduled
"StreamLens auto-tune from feedback" task (twice a day), and follow-up chats the owner opens in that
task's session. They don't share memory, so they coordinate through this repo. Before changing anything:

1. `git pull --rebase` first, and again right before pushing. Never force-push, never rewrite history,
   never revert a commit you didn't make unless the owner asks.
2. Read `CHANGES.md` (newest at top) to see what other sessions changed and why. Don't undo a
   change listed there unless the owner asks; if you think it's wrong, say so in your reply instead.
3. After every change you push, add one entry at the top of `CHANGES.md`:
   `- YYYY-MM-DD HH:MM (Paris) · <which session: main chat / auto-tune / auto-tune follow-up> · <files> · what and why`.
4. Who owns what:
   - `tuning.json`: the auto-tune task. Other sessions change it only when the owner asks, and log it.
   - `index.html`, `config.js`: any session; bump `APP_VERSION` in index.html and `version.json` (same text).
   - `relay/relay.js`: any session; bump `VERSION`, then publish the update to the owner's Mac by opening
     `https://speedlens.sy91es.workers.dev/relay/notify` once Cloudflare Pages has deployed (~1 min).
     The Mac updates when no stream is playing. `relay/install.sh`, `menubar.sh`, `autoupdate.sh` only
     reach the Mac when the owner reruns the installer: tell them.
   - `worker.js` (stream proxy, Workers Builds deploys it from this repo on push).
5. Relay on/off: the owner can ask any session to switch the Mac relay off or on. Do it with
   `https://speedlens.sy91es.workers.dev/relay/switch?code=<relay code>&on=0|1` (code: D1 table `relays`).
   StreamLens then skips (off) or uses (on) the relay within a minute, and the Mac stops/resumes encoding.
6. Data: Cloudflare D1 `speedlens` (id ab9afa56-9a56-463e-8c9f-29841ed735d9): `reports` (SpeedLens tests
   and StreamLens sessions), `relays` (code, tunnel url, enabled), `meta`. StreamLens sessions with
   `engine` starting with `relay-` went through the Mac relay (4 s pieces, 600x338 HEVC, levels lo/hi/max);
   others are direct Twitch/Kick (2 s pieces for Twitch, 10 s for Kick videos).
