# StreamLens QoL roadmap (round 5, started 2026-12-23)

The owner asked for 100 different quality-of-life improvements, built by 10 parallel agents (10 each, one area each).
Each agent's list is written here as soon as it reports, before its code is merged, so that if the work stops (credits)
what was found stays as a roadmap. Status per item: **live** (merged, released and served), **built** (code done and
tested in the agent's branch, not merged yet), **idea** (found, not built).

| Area | Agent | Status |
|---|---|---|
| 1 Home menu | 1 | live in app 2026-12-23 l |
| 2 Search and keyboard | 2 | live in app 2026-12-23 i |
| 3 Player controls and on-screen info | 3 | live in app 2026-12-23 q |
| 4 Live watching | 4 | live in app 2026-12-23 n |
| 5 Past broadcasts and videos | 5 | live in app 2026-12-23 p |
| 6 Favorites and channel pages | 6 | live in app 2026-12-23 j |
| 7 Accounts and settings | 7 | live in app 2026-12-23 h |
| 8 Navigation, focus and readability | 8 | live in app 2026-12-23 o |
| 9 Connection, Mac relay status and errors (app side) | 9 | live in app 2026-12-23 k |
| 10 Sound, battery, display-off and notices | 10 | live in app 2026-12-23 m |

## Improvements by area
All 100 are live (app 2026-12-23 h to 2026-12-23 q). Area 3 first had 3 items that duplicated areas 5 and 8 (button names, chapters, aired time): replaced by 3 new ones before merging.

### Area 7: Accounts and settings (live in app 2026-12-23 h)
1. Jump chips at the top of Accounts (Twitch · Player · Watched · Data · App): one pinch reaches a section
2. 'What it does:' line under Accounts explains the focused setting
3. Second-pinch confirm for Sign out, Reset and the Clear buttons (a stray pinch no longer signs you out)
4. Sign-in check with Twitch: 'Twitch account: me · renews by itself', or what is wrong; an expired sign-in shows signed out
5. Your Twitch row: 'Following: N channels', and a pinch opens your own channel page
6. Reset player settings: shows how many are changed, puts them all back to default at once
7. Most watched: your top 3 channels by watch time (live ones play at once)
8. Clear watch history (Continue watching, Recently watched, Back to), with counts; watch time and favorites kept
9. Clear search history, with count, and 'Stored on the glasses: N KB'
10. Check for update: 'up to date (12-23 g)' or 'Update ready: … · pinch to load it'

### Area 2: Search and keyboard (live in app 2026-12-23 i)
1. Remove one recent search: a ✕ beside each recent search deletes it
2. Live recent searches: a recent search that is live now shows LIVE and its game, and opens the channel
3. Undo Clear: after Clear, Delete on the empty box brings the text back
4. Next-letter hints: keys that continue a channel name you know are underlined in the theme colour
5. Layout key AZ / QW: switches the keyboard between AZERTY (default) and QWERTY, remembered
6. Exact match first: the channel named exactly what you typed comes first in results, then live ones
7. Live info in results: viewers and 'Live: 1h 2m · title' for live channels (one Twitch request)
8. Marks in results: ★ for favorites, 'Following · …' for followed channels
9. More results: loads 20 more Twitch channels at a time, up to 100
10. Categories in results: matching Twitch categories; opening one lists its live channels (your 'Popular in' language), pinch to play

### Area 6: Favorites and channel pages (live in app 2026-12-23 j)
1. Pin to top: pinned favorites come first (Favorites screen and the menu's orbs)
2. Add back: for 10 min after removing a favorite, 'Add back: name' restores it with one pinch
3. Instant Favorites: the last list shows at once while it checks who is live
4. Seen live: offline favorites say 'Seen live: 3 hours ago' (from what the app already saw, no extra request)
5. Live line on channel pages: 'Live for 2h 10m · game' (Twitch and Kick)
6. Followers on channel pages: 'Followers: 12K'
7. About on channel pages: the channel's own description in two lines; renamed favorites updated
8. Your watch time on channel pages: 'Watched by you: 1 h 07'
9. Live stream first on a live channel's page (the first pinch no longer lands on the Favorite button)
10. Suggested favorites: channels you watched 10 min or more, one pinch adds them

### Area 9: Connection, Mac relay status and errors (live in app 2026-12-23 k)
1. R chip says its state when focused: 'Mac relay: connected (HEVC) · select: details'
2. Relay lost / back toasts in the menus: 'Mac relay: not reachable now · your Mac may be asleep or offline' / 'connected again'
3. Mac relay screen in plain words: a status block (offline, switched off, waking up, connected, not reachable) with what to do, and 'Wake your Mac now'
4. Use the relay again now: after a failed relay start, the screen says until when streams skip it and offers a button to stop waiting
5. Last start in words: 'Last start: picture in 5.2 s (through your Mac, live) · Slowest step: Mac encoding 3.2 s'
6. What to do after a failed start: a second line matched to the cause
7. Real cause when the phone is offline: says 'no internet connection on the phone' instead of blaming Twitch or the Mac
8. Starts by itself when the connection is back after a start failed for lack of internet
9. Waiting counter: 'No connection on the phone… · Waiting: 0:42'
10. Clearer menu errors (offline, slow Twitch, Twitch 5xx, sign-in refused) with a 'Try again now' button

### Area 1: Home menu (live in app 2026-12-23 l)
1. Following order: a chip switches 'Order: A–Z' (default) / 'Order: Last watched', remembered
2. Instant menu at opening: the last menu (at most 30 min old) shows at once, 'Updated: 4 minutes ago · refreshing…'; a failed load keeps it
3. Refresh button at the end of the menu: 'Refresh · updated 19:02', keeps your place, 'Menu updated: 3 live'
4. Top button at the end of the menu: back to the top
5. Screen back on after more than 2 min: the menu refreshes at once
6. Continue watching shows the channel: 'TestChan · Left: 35 min · 3 days ago'
7. Continue watching ✕: remove a video from the list (its spot is kept)
8. Live now cards: 'NEW' on streams started less than 10 min ago
9. Live now cards: the stream's title
10. Following rows: 'Watched: 2 days ago' instead of 'Offline' for channels you watched

### Area 10: Sound, battery, display-off and notices (live in app 2026-12-23 m)
1. Readable notice times: a notice stays at least 1 s + 60 ms per character (max 10 s)
2. Notices don't erase each other: an important notice cut off by a short one ('Volume 25%') comes back for the rest of its time
3. Notices missed while the display was off come back: 'While the display was off (4 min): …'
4. Volume bar and limits: 'Volume 5% ■□□□□□□□□□ · lowest (Mute for silence)', '· Vol+ again: boost', '· maximum'
5. Fast volume: from the 3rd quick press in a row, steps of 10% instead of 5% (streams still start at 20%)
6. Menu left untouched 15 min: refreshes every 10 min instead of 2 (battery, data); the first press brings back 2 min
7. 'Sound: muted' in the corner while muted and the controls are hidden
8. Accounts > Player 'Display off: Keep video / Sound only' (default Keep video): sound only 15 s after the display goes off, video back when it's on
9. Device battery notices at 20% and 10% (where the browser tells it), with the Audio only hint
10. Data notices: 'Data used by this stream: 250 MB', 500 MB, 1 GB, 2 GB…

### Area 4: Live watching (live in app 2026-12-23 n)
1. Title changed: a new stream title shows as a toast, with the new category ('Title changed: … · Category: Chess'), no extra request
2. Live line uptime moves every minute ('live for 1h 23m')
3. New stream: 'New stream: name restarted the stream' when the streamer restarts
4. Ad break line: 'Ad break: 25 s left' on direct Twitch live, read from the stream's own ad markers
5. Faster 'Stream ended': a stall of 8 s checks at once whether the channel went offline
6. Ended summary: 'Ended name · Lasted: 4h 12m · You watched: 35 min'
7. Next scheduled stream on the ended line: '· Next stream: Tomorrow 20:00 · Racing'
8. Back live: staying on the ended screen, the stream restarts by itself when the channel comes back (checked every minute, 30 min)
9. Went-live jump: 'Live now: X · ⏭ plays it', and ⏭ plays that channel first for 2 min
10. ⏭ skips channels gone offline: 'Next live: X went offline · trying Y'

### Area 8: Navigation, focus and readability (live in app 2026-12-23 o)
1. Back lands on the channel you watched, even when the menu refreshed meanwhile
2. List wrap: down past the last item goes to the top ('Top of the list')
3. Section jumps: Right/Left on a list row with nothing beside it jumps to the next/previous section
4. Back to the top: Back deep in a long list first returns to the top ('Top · Back again to leave')
5. Focus rescue: when a refresh removed the focused item, the next swipe continues from the same place
6. Context scrolling: the next item and the section's title stay visible around the focused one
7. Full title on focus for live cards and video rows (no '…')
8. Scrolling names: a name cut with '…' scrolls slowly while focused
9. Button names: an icon-only button shows its name ('Volume up') for 1.6 s when focused
10. Accounts > Player 'Text contrast: Normal / High' (default Normal): brighter, bolder grey texts

### Area 5: Past broadcasts and videos (live in app 2026-12-23 p)
1. Muted parts: 'Muted by Twitch: this part (copyright) · sound back at 1:23:45'
2. Video info line: 'Name · Streamed: Sun 20 Dec 10:00 (3 days ago) · Views: 1.2K'
3. Aired time in the seek preview: 'Aired: 21:34' (the real clock time of the spot you jump to)
4. Chapters: 'Chapter: Elden Ring' in the seek preview and 'Chapter 2/5: Elden Ring' when a new one starts
5. Time left in channel video lists: 'Left: 38 min · …' on started videos
6. Watched marks: videos played to the end show WATCHED and a full bar in the lists
7. Start over: a ⏮ button on videos jumps back to 0:00
8. Auto Load more: reaching 'Load more' loads the next page by itself
9. Resume a bit earlier: a video left more than 10 min ago resumes 10 s before the saved spot
10. End of the latest video: plays the channel live after a countdown if it is live, otherwise 'The end: no later broadcast'

### Area 3: Player controls and on-screen info (live in app 2026-12-23 q)
1. Player button row wraps around (right on the last goes to the first, left on the first to the last)
2. Loaded-ahead bar: a lighter bar on a video's seek bar shows how far it is loaded
3. Time row: '0:35 / 0:44' on the left, 'Left: 0:08' on the right
4. Seek picture (Twitch videos): the seek preview shows a picture of the spot you will land on (Twitch's own preview images, same request as the chapters)
5. Undo jump: Back within 6 s of a jump returns to where you were ('Jump undone: back at 12:03 · Back again leaves')
6. Paused for: 'Paused for 2 min' while paused; on live over 20 s adds '· Play goes back to live'
7. Behind live: a replay opened from live shows 'Behind live: 0:37'
8. Jump total: during a series of jumps the seek preview adds them up ('Total: +7:30 from 12:03')
9. Ahead on live: the live time row shows how much is loaded ('Ahead: 13 s')
10. Pinch on the seek bar with no jump waiting pauses or resumes

## Code review ideas (2026-12-23, 6 review agents; not built yet)
The review's bug fixes are live (app 12-23 r and s, relay 12-23 c, server 12-23). These improvement ideas came with it:
1. **Built (app 12-23 u, relay 12-23 e)** One per-stream reset (onStreamReset registry, endSession on the relay), guarded by check.js.
2. One 1-second player tick (areas 3, 4, 5, 9 each run their own) that stops outside the player and while the display is off (battery).
3. Merge the per-channel trackers (watch time, lastWatch, seenLive, vodDone) into one record with one timer (fewer storage writes).
4. Merge the press trackers (lastPress, lastNavInput, menuPress).
5. Explicit notice priority (toast(text, ms, {keep:true})) instead of guessing 'important' from a duration of 3 s or more.
6. **Built (app 2026-12-23 t)** Update check when returning to the menu (at most every 30 min).
7. **Built (relay 12-23 d)** Relay: cpuSecOf/speedMeter async.
8. **Built (relay 12-23 d)** Relay: narrow the startup pkill to StreamLens's own cloudflared tunnel (port-specific), so the Mac's other tunnels are never touched.
9. Relay: backpressure on hub piece sends (ws.bufferedAmount); fs.watch instead of 150 ms disk polling. (status.txt only on change: **built, relay 12-23 d**)
10. Relay: one shared failure classifier (HTTP status vs network vs encoder) for refusedNote and guardFail.
11. **Built (server 12-23)** Server: version-aware comparison, per-relay filter, GitHub/Pages reads at most every 10 min per close.
12. Server: a per-relay secret for /relay registration and /relay/switch (today only the relay code protects them).
13. Sign-in: half-signed-in recovery **built (app 2026-12-23 t)**; keep Accounts' focus on Back.
14. Menu: all Twitch favorites checked **built (app 2026-12-23 t)**; cap Kick status requests at 4 at a time.
15. Docs: CLAUDE.md says the relay rests 3 min after StreamLens closes; the relay uses at least 10 min (owner's 12-15 wish). Align at the owner's choice.

## Deep review 12-23 (8 agents): found, not built yet
Full findings: one file per area, written by the reviewers (player, netclient, ui, data, relaystream, relayops, server, perf).
1. **Built (relay 12-24 a/b + server + proxy): Mac key (address, hub, switch, relay mode); /report and wake/leave/switch rate limits; signed shared-CDN addresses in the proxy; rollback floor.** The code (the glasses' only credential) can no longer be guessed quickly (12-24 b: per-address limits on every look-up); with the code, streaming / wake / restart stay possible by design: the glasses only know the code. Security: the relay code is the only credential (anyone with it can take the hub, answer a wake with another address, switch the relay off): give the Mac its own secret for /relay/hub and POST /relay (needs install.sh rerun). /report accepts unlimited writes (Origin is easy to fake).
2. Relay: a live encoder restart starts its pieces again at s0 / MEDIA-SEQUENCE 0 (a 'seamless' big-source step becomes a stall): carry -start_number over + discont_start.
3. Relay: the two speed meters read a missing CPU reading opposite ways (live: download problem, video: CPU); work folder not cleaned at start after a hard crash.
4. Relay: a fresh install / deleted relays row deadlocks (rests without a tunnel, never registers, server answers 404 to its hub).
5. App: a level switch is recorded before the restart happens; lvRate keyed by level index survives a direct->relay switch.
6. App: link guard pings only the StreamLens server (a server outage looks like the phone offline); 'watching' reports only sent when a piece arrives (frozen stretches unreported).
7. App: 'Load more' auto-click on restored focus; 'Clear watch history' leaves watchSec/watchDays/lastWatch/vodDone/posRew/seenLive.
8. CI: check.js only compiles: add an undeclared-name check or a headless smoke load; unknown tuning.json keys pass; CHANGES rule passes on an edited old line.
9. Startup: the 440 KB inline script is parsed and re-downloaded at every change: app.js?v=APP_VERSION would cache it; config.js cache-buster stale.
10. Idle home runs ~17.6 timer callbacks/s (26 permanent intervals): one player clock; netTick drawing while the display is off.
