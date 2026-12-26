# StreamLens: rules for every Claude session working on this repo

Several Claude sessions work on this repo: the main chat with the owner, ONE scheduled task
"StreamLens daily review" (every day 12:16 Paris, and whenever the owner runs it: verifies updates, tunes tuning.json, ships
real improvements within a credit budget (owner's orders 2026-12-25, replace the fixed counts: it MUST use about 4% of
the owner's weekly credits EVERY DAY, completely, to add, fix, improve, correct, or remove useless things, anything
the app needs, without waiting for his input; never more than 5% in one run; no fixed number of improvements,
proactive and free in what it picks); deep-reviews the parts it touches, web research on Mondays or when it helps; owner's order
since 2026-12-17: no useless steps; subagents allowed since 2026-12-25 when they make the work cheaper or better, which is about wasted work, never a limit on what ships), and follow-up chats the owner opens in its sessions. They don't share memory, so they coordinate through this repo. Before changing anything:

0. Take the shared lock before changing anything, so two sessions never work at the same time
   (D1 database below, table `meta`, row k='lock', v = '<session>|<expiry, UTC YYYY-MM-DD HH:MM:SS>' or empty):
   - take it: `UPDATE meta SET v = '<session>|' || datetime('now', '+40 minutes') WHERE k = 'lock' AND
     (v = '' OR substr(v, instr(v, '|') + 1) < datetime('now'))` — taken only if it changed 1 row;
   - if another session holds it: a scheduled task waits (re-check every 2 minutes, up to 15 minutes) and,
     if still held, stops quietly and leaves the work to its next run; the main chat waits too;
   - working longer: renew it the same way (WHERE v LIKE '<session>|%'); done: release it with
     `UPDATE meta SET v = '' WHERE k = 'lock' AND v LIKE '<session>|%'`, also when you stop early.
   Reading data needs no lock. Session names: main-chat, daily, follow-up.
   Web access is allowed for every session (owner's wish). Scheduled tasks name the exact addresses they open
   (streamlens.pages.dev/version.json, streamlens.sy91es.workers.dev/ping and /relay/notify, pages from their own
   web searches) and prefer the Cloudflare API for checks; they never stop to ask the owner.
1. `git pull --rebase` first, and again right before pushing. Never force-push, never rewrite history,
   never revert a commit you didn't make unless the owner asks.
   A rebase conflict in CHANGES.md: keep every entry (newest first); in other files, keep the other session's change
   and re-apply yours on top.
1b. Run `node tools/check.js` before every push (after the pull) and fix all it lists; GitHub runs it again after each push
   (.github/workflows/check.yml, a red mark on the commit = fix it). It compiles everything, checks the version / time /
   CHANGES / results.json / tuning.json rules below, and holds a ratchet (owner's order 2026-12-23, after the review that
   unified the 12-19..12-22 changes): copy-pasted long lines and patterns that have a shared helper may only go down.
   Reuse the helpers instead of copying code. App: curVideo(), loadRatio(bits, bps, dur), relayHas(version), memoKey(it),
   relayInfo(health), fbReset(), RELAY_TIERS / TIER_IN_URL / tierName / relayQ. Relay: speedMeter(s, slot, encOf, minMs)
   for encoder speed, NET_ERR, capKbps / capOn, LIVE_LEVELS / VOD_LEVELS, guardGate(), async run() (never a synchronous
   child process: it blocks every stream). A new shared helper goes into the check's SHARED list with the pattern it replaces.
2. Read `CHANGES.md` (newest at top) to see what other sessions changed and why. Don't undo a
   change listed there unless the owner asks; if you think it's wrong, say so in your reply instead.
3. After every change you push, add one entry at the top of `CHANGES.md`:
   `- YYYY-MM-DD HH:MM (Paris) · <which session: main chat / daily / follow-up> · <files> · what and why`.
4. Who owns what:
   - `tuning.json`: the daily review task. Other sessions change it only when the owner asks, and log it.
     `minHeight` stays 360: the owner never wants 160p (don't lower it unless the owner asks).
   - The daily task's progress is kept in D1 `meta` (reviewLastId, reviewLastWeb, reviewLastDeep, reviewVerified).
   - `results.json`: what the owner's "StreamLens Results" iPhone widget shows (results obtained, not actions or states).
     Written by the daily task each run: `metrics`/`days`/`watched` from `tools/results-query.js` (run it with the
     Cloudflare execute tool), `wins` = improvements with their MEASURED effect (newest first, max 6; text <= 15
     characters, result <= 14, e.g. "Pauses -98%" / "was 17.1 /10m"; measured:false + result "measuring" until data
     proves it), `nextIdeas` = the ROADMAP (owner's order 2026-12-25, replaces the '5 next ideas'): future things to implement that are too big for one run's credit budget (a new feature, a rework, a security hardening...), each {text <= 15 chars, why: what it brings and why it waits}, most valuable first, as many as are real (3-8); `next` = the item the NEXT RUN builds first; every daily report says it on a 'Next run:' line (owner's order 2026-12-25: every single run). Small fixes are not roadmap items: a run just does them. Improvements cover any part of the app (video, menus, cosmetics, animations, usability, security...); the theme and Gemini art stay his. Never invent numbers.
     Owner's order 2026-12-24: the widget shows the updates of EVERY conversation. Each session that pushes an
     improvement (main chat, follow-up, daily) adds it at the top of `wins` in the same push (state "Live" once served,
     result "measuring"); the daily task keeps the other sessions' wins, measures them like its own, and never drops
     one because another session wrote it.
     `live` = what is running now, checked (max 3, e.g. {"text":"Relay 12-18 a","state":"live on the Mac"} once its
     'start' report shows that VERSION, {"text":"App 12-17","state":"live"} once version.json serves it). A new win
     carries `state` ("Live" / "Testing") and `v` (short version, e.g. "12-18 a") until it is measured.
     The widget's headline is wins[0], the latest fix: give it `part` ("Relay" / "App" / "Server"), `v` and `date`
     so it reads "Replay restarts · Relay 12-18 a · Live since 18 Dec" (the owner checks it against the version he uses).
   - Script errors on the glasses arrive in `reports` as app 'streamlens', label 'jserror'.
   - Relay link split (from app 2026-12-22 e + server): 'watching' reports of relay plays carry `mac` = [[kb/s, ms, KB], ...], the
     server's measure of how fast pieces came from the Mac to the server; compare with the pieces' speed at the glasses
     (bytes*8/(totalMs-ttfbMs)): Mac upload much faster = the glasses' link is the limit, about equal = the Mac's upload is.
   - `index.html`, `config.js`: any session; bump `APP_VERSION` in index.html and `version.json` (same text), and set `APP_TIME` to the Paris time (HH:MM, UTC+1 in winter) of the push: the menu shows it (owner, 2026-12-19).
   - `relay/relay.js`: any session; bump `VERSION` and set `VERSION_TIME` to the Paris time (HH:MM) of the push (the app and the Mac menu bar show it, owner 2026-12-19). From relay `2026-12-11 r` on, the Mac looks for a newer relay
     by itself each time it goes to rest (StreamLens closed) and when its hub reconnects, so nothing else is needed.
     Any session may open `https://streamlens.sy91es.workers.dev/relay/notify` to push it at once.
     The Mac updates when no stream is playing. From relay `2026-12-11 d` on, `menubar.sh`, `watchdog.sh`,
     `relayctl.sh`, `autoupdate.sh` update together with relay.js; only `install.sh` changes (and launchd plists) need the
     owner to rerun the installer: tell them.
   - Relay problems: a watchdog (launchd, every 60 s) restarts it and rolls back a broken update. The relay and the
     watchdog report to D1 `reports` with app='relay' (label start / watchdog / error / tunnel-dead / log, with the
     end of relay.log and the previous exit reason). Read those first when the relay misbehaves.
   - Picture quality of the REAL stream: relay reports label 'sample' (from relay 2026-12-19 h): during live plays, from ~24 s
     in then every 2 min (relay 2026-12-19 o on), the exact encoder input frame (`ref`, JPEG base64) and the same frame decoded from the piece sent
     to the glasses (`jpg`), with ssim/psnr between them, tier, kbps, src {h, bw}. Judge quality changes on these, not on lab clips.
   - The relay must never disturb the owner's Mac network (he runs Chrome streams on it, behind a VPN): while resting
     it has no tunnel and downloads nothing; never add background downloads or retries without backoff.
     The quality lab is disabled (owner opt-in only, CONF.lab) after it coincided with a network outage.
     While streaming, the network guard (relay.js) must stay: one source at a time, sources <= 2.5 Mb/s (exception, owner's order 2026-12-19: top/ultra take the BEST source, up to 1080p; never a blanket roll back: per stream, a measured step (CPU-bound -> faster preset; download-starved or repeated stops -> one source rung lower), reported as 'big-source-step'; CONF.bigSource=false turns it off), <= 6 encoder
     starts a minute, circuit breaker on failures. Never weaken it.
   - Relay tests are allowed (owner's order 2026-12-25: 'a way for you to put the relay on maintenance mode where you take
     priority using it to improve the app and run tests'). Any session may wake the relay and test on it, in MAINTENANCE
     (relay 2026-12-25 g on): `https://streamlens.sy91es.workers.dev/relay/switch?code=<relay code>&on=maint&min=<N, max 120>&s=<Mac key>`;
     `min=0` ends it (it also ends by itself, and on a relay restart). Meanwhile the relay stays awake with its tunnel,
     leaves don't rest it, and it serves only streams opened with `&mt=<token>` (token = first 16 hex of
     sha256('maint:' + Mac key); later lists and pieces of that stream need only the code), through the hub path
     `https://streamlens.sy91es.workers.dev/hub/<code>/live|vod/...?k=<code>&mt=<token>`. The glasses play direct and say
     'maintenance'. /health has `maint` (seconds left), reports app 'relay' label 'maint'. The network guard applies to
     tests. Never write the Mac key or the token in the repo, reports or chat. End maintenance when done.
   - `worker.js` (stream proxy, Workers Builds deploys it from this repo on push).
   - `server/worker.js`: the StreamLens server (worker `streamlens`, https://streamlens.sy91es.workers.dev): reports,
     relay registry, hub WebSocket (RelayHub Durable Object), wake/leave/switch/notify. Any session may fix it; it is
     deployed through the Cloudflare API (PUT /workers/scripts/streamlens, bindings exactly as server/wrangler.jsonc:
     D1 `DB` + Durable Object `HUB` class RelayHub + rate limits `RL` (type ratelimit, namespace_id '1001', 120 per 60 s) and `RLHUB` ('1002', 600 per 60 s),
     observability on, no new migration); verify /ping after.
   - Mac key (12-24): the Mac keeps `macKey` in its config.json and the server ties it to the code (D1 `relays.secret`) on
     first use; changing the tunnel address and the hub connection need it. If the owner reinstalls or loses config.json,
     the Mac is refused ('wrong Mac key'): clear it with `UPDATE relays SET secret = NULL WHERE code = '<code>'` (it is
     claimed again by the next connect).
     The Mac key is also needed for /relay/switch (`&s=`, read it from D1 `relays.secret`; never write it in the repo or in chat).
   - Naming: StreamLens things are named StreamLens. SpeedLens (the connection tester, worker `speedlens`, repo
     justpassitman/speedlens) is a separate project: don't change it or route StreamLens through it. Its old
     copy of the relay routes was removed on 2026-12-26 (it wrote to the same D1 without the Mac key: a way round the key);
     never put relay routes back there.
5. Relay on/off. Default mode is 'auto': the Mac relay rests (no tunnel) until StreamLens opens on the glasses
   (app calls /relay/wake, pushed to the Mac over its hub WebSocket; it answers 'ready hub' at once, the tunnel comes up
   as a backup). Resting (owner 2026-12-25: no fixed numbers, rest it in a clever way; 3 minutes is the most): the app
   sends /relay/leave when it closes (pagehide) and when the screen goes off with nothing playing (a stream heard with
   the screen off keeps the relay; its leave goes when it stops). After a leave the relay waits a grace LEARNED from the
   owner's own returns (leave -> wake gaps, last 30, kept on the Mac in rest.json): 80% of his returns between 30 s and
   3 min + 15 s, from 30 s to 3 min max; 30 s when he mostly stays away longer; 3 min until 5 returns are known. It never
   rests while stream pieces are still asked for. Safety net for a lost leave: 30 min without a wake or a stream
   request. Its /health shows rest {graceS, returns, saved, cold}; a 'rest' report (at most every 6 h) gives the same
   ('saved' = returns caught awake, 'cold' = wakes from rest). When the owner asks to force it, use
   `https://streamlens.sy91es.workers.dev/relay/switch?code=<relay code>&on=1&s=<Mac key>` (always on), `on=0` (always off)
   or `on=auto` (back to automatic). Relay code: D1 table `relays` (columns code, url, enabled, mode).
6. Data: Cloudflare D1 (id ab9afa56-9a56-463e-8c9f-29841ed735d9; its name 'speedlens' is historical, D1 can't rename
   it, the scheduled tasks use this id): `reports` (StreamLens sessions, relay reports, also SpeedLens tests), `relays` (code, tunnel url, enabled), `meta`. StreamLens sessions with
   `engine` starting with `relay-` went through the Mac relay (4 s pieces, 600x338 HEVC, levels lo/hi/max);
   others are direct Twitch/Kick (2 s pieces for Twitch, 10 s for Kick videos).
7. The owner and how he works (written 2026-12-19 by the main chat before he moved to Claude Code; every session follows it):
   - France (Europe/Paris), writes English or French: answer in his language. He vibe codes: implement without waiting
     for approval, be thorough and proactive, never lazy; don't ask for confirmation of things he already asked for.
   - Owner's order 2026-12-19: always push tested improvements live (to `main`, which Pages/Workers deploy) without
     waiting for his approval; then verify they are served (version.json, /ping, relay 'start' report).
   - Owner's order 2026-12-19: never blindly roll back a change or a quality step (no blanket timers that lock features
     out); fix the cause, adapt per case from measurements, and report what was adapted.
   - Many improvements land every day: judge a problem only on sessions played on the current version of that part;
     older reports are background, not proof that the problem still exists.
   - Everything free: no paid API, service or plan (no paid Gemini). No fake, estimated or invented features or numbers.
   - No duplicate work (owner's order 2026-12-25, for the main session AND every agent): never spend credits doing the
     exact same thing twice: no two agents, or an agent and the main session, on the same area or review; no re-reading,
     re-testing or re-querying what this session already has; no redoing what another session already pushed (read
     CHANGES.md and git log first). Each piece of work is done once, by one worker.
   - Subagents (owner's order 2026-12-25, replaces the 12-17 ban that followed burned credits): allowed when they make the work more effective or cheaper in credits, e.g. one agent per independent improvement with a short, narrow brief, or a fresh reviewer for risky changes. Each agent re-reads files and costs its own tokens, so don't spawn one for work a few tool calls do; say in CHANGES.md which agents ran. Efficient, no useless steps.
   - No Twitch/Kick chat in the app (owner, 2026-12-25: not interested in chat comments): never build or propose a chat overlay or chat feature.
   - No clips in the app (owner, 2026-12-25: 'not interested in clips'; the Clips tab of app 12-25 f was removed in 12-25 g): never build or propose a clips feature.
   - Daily run content (owner, 2026-12-25): not only fixes and reviews: every run also ADDS new features, inspired by other apps (Twitch's and Kick's own apps, YouTube, other players), within the rules above. Use the credits wisely to push the most features and fixes: agents only for distinct work, never several agents (or the main session) doing the same thing twice.
   - Credit calibration (owner, 2026-12-25, measured 14% -> 16%): the 12-25 g/h run (5 read-only deep reviews by agents on separate areas, about 30 fixes, one new feature (follow the raid), a server deploy, the clips removal) used about 2% of his weekly credits; a daily run should do about twice that (about 4%), never more than 5%, with a bigger share of new features.
   - Never 160p (minHeight 360). The Mac relay must never disturb the Mac's network (see 4).
   - Don't describe his emotions. Words on screens: first say what a thing is (the label), then the thing itself.
   - Hardware: Meta Ray-Ban Display glasses + Neural Band, iPhone Duo, always-on MacBook Pro M1 behind Hotspot Shield
     VPN (relay folder ~/.streamlens-relay). Black is transparent on the glasses.
   - His other apps, same theme "Night City 2" (Cyberpunk 2077 with neon blue instead of red, the owner's Gemini art,
     seasonal themes by date): TubeLens (repo yt-webapp), RideLens (ride-webapp), SpeedLens (speedlens). The theme and
     the Gemini art are his: never redesign them on your own.
   - Art comes from Gemini (free) by hand: folder ~/Documents/Claude on his Mac: "1 - Prompts to paste in Gemini"
     (one folder per job: prompt.txt + a "reference - ..." image), "2 - Drop Gemini images here", "3 - Archive"
     (move a job there after he says done). Ask for many pieces in one picture and cut them, to save his free quota.
   - iPhone widget "StreamLens Results" = claude.ai artifact fb5062c3-69be-4f64-b46d-9f5aa584a892; it reads
     results.json (see 4), so the widget follows the repo without being republished.
   - The scheduled task "StreamLens daily review" is a cloud scheduled task (id trig_016uBky1qbgjb1ss4n1Udt3d,
     every day 12:16 Paris, on). Its stored prompt (updated 2026-12-25 at the owner's request) holds the daily 4% credit budget, the no-duplicate-work rule, relay tests in maintenance mode, the roadmap and the no-chat rule; change it only when the owner asks.
