# StreamLens QoL roadmap (round 5, started 2026-12-23)

The owner asked for 100 different quality-of-life improvements, built by 10 parallel agents (10 each, one area each).
Each agent's list is written here as soon as it reports, before its code is merged, so that if the work stops (credits)
what was found stays as a roadmap. Status per item: **live** (merged, released and served), **built** (code done and
tested in the agent's branch, not merged yet), **idea** (found, not built).

| Area | Agent | Status |
|---|---|---|
| 1 Home menu | 1 | working |
| 2 Search and keyboard | 2 | live in app 2026-12-23 i |
| 3 Player controls and on-screen info | 3 | working |
| 4 Live watching | 4 | working |
| 5 Past broadcasts and videos | 5 | working |
| 6 Favorites and channel pages | 6 | working |
| 7 Accounts and settings | 7 | live in app 2026-12-23 h |
| 8 Navigation, focus and readability | 8 | working |
| 9 Connection, Mac relay status and errors (app side) | 9 | working |
| 10 Sound, battery, display-off and notices | 10 | working |

## Improvements by area
(filled in as each agent reports)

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
