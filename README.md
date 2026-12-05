# StreamLens: Twitch + Kick for Meta Ray-Ban Display

A live-streaming app for the 600×600 display on the glasses, steered with the Neural Band or touchpad.

- **Home:** the channels you follow that are live right now, most viewers first (Twitch + your Kick favorites).
  Below that: Kick favorites that are offline, all the Twitch channels you follow, and popular Twitch streams.
  It refreshes every 2 minutes.
- **Search:** AZERTY keyboard with `_` and `-` for channel names. Matching Twitch channels appear as you type,
  plus a "Kick: name" shortcut.
- **Favorites (⭐ at the top of Home):** your favorite Twitch and Kick channels, live ones first.
  Add one with **Add to favorites** on any channel page.
- **Channel page:** live stream (if live) and past broadcasts (VODs) for Twitch. For Kick: watch live and add to favorites.
- **Player:** picks **1080p** by default (quality button: 1080p → 720p → 480p → Auto), shows the quality you actually get,
  controls hide while watching, VODs resume where you stopped, and it keeps playing when you turn the display off.
- **Stays signed in:** you sign in to Twitch once with a code on your phone. The app renews the sign-in by itself.

## 1. Put the app on GitHub Pages

1. On github.com, create a **new public repository** named `streamv`.
2. **Add file → Upload files**: upload `index.html`, `config.js`, `manifest.webmanifest` and `README.md`. **Commit changes**.
3. **Settings → Pages → Deploy from a branch → main → /(root) → Save**.
4. The app will be at `https://justpassitman.github.io/streamv/`.

## 2. Create a free Twitch app (gives you a Client ID)

Twitch requires two-factor authentication on your account to do this (Twitch settings → Security and Privacy).

1. Go to https://dev.twitch.tv/console and sign in with your Twitch account.
2. Click **Register Your Application**.
   - **Name:** anything unique, e.g. `streamv-justpassitman`
   - **OAuth Redirect URLs:** `https://justpassitman.github.io/streamv/`
   - **Category:** Website Integration
   - **Client Type:** **Public**
3. Click **Create**, then **Manage** next to the app, and copy the **Client ID**.

## 3. Add the Client ID

On GitHub, open `config.js` → pencil (Edit) → replace `PASTE_YOUR_TWITCH_CLIENT_ID` with your Client ID → **Commit changes**.
You can also list Kick channels there to start with, e.g. `kickChannels: ["xqc", "amouranth"]`.

## 4. Add it to the glasses and sign in

1. Meta AI app → **App Settings → Apps → Web Apps → Connect Web App** → paste
   `https://justpassitman.github.io/streamv/` → **Save**.
2. Open StreamLens on the glasses and select **Sign in with Twitch**.
3. On your phone, open **twitch.tv/activate**, enter the code shown on the glasses, and approve.
4. Done. The glasses stay signed in. If you don't open the app for 30 days, Twitch asks you to sign in again.

## Stream proxy (needed for direct video)

Twitch and Kick refuse stream requests that come straight from a web page, so StreamLens uses a tiny
free proxy, like most third-party stream apps do. It runs on Cloudflare Workers (free plan).

1. Sign up at https://dash.cloudflare.com (free) and open **Workers & Pages**.
2. **Create → Create Worker** → name it `streamv-proxy` → **Deploy**.
3. Click **Edit code**, delete everything, paste the whole content of `worker.js` from this repository, and click **Deploy**.
4. Copy the worker's address (like `https://streamv-proxy.yourname.workers.dev`) and open it: it should say
   "StreamLens proxy is running".
5. In `config.js`, set `streamProxy: "https://streamv-proxy.yourname.workers.dev"` and commit.

If streams start but stay black, set `proxySegments: true` in `config.js`.

## Good to know

- **Kick:** Kick's official API needs a secret key that can't live on a public website, and it has no way to list
  the channels you follow. So Kick works with a favorites list you build on the glasses (Search → type the name →
  Add to favorites). Live status for Kick comes from Kick's website and may show as "unavailable" if Kick blocks it;
  watching still works. Kick past broadcasts aren't available to outside apps.
- **Quality:** Twitch lets the app choose 1080p directly. The glasses' connection is slow, so if a stream stutters,
  try 720p with the quality button. The Kick player sets its quality by itself.
- **Testing on a computer:** open the site in Chrome: arrow keys move, Enter selects, Esc goes back.
