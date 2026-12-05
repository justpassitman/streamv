// StreamLens settings. This is the only file you need to edit.
window.STREAMLENS_CONFIG = {
  // Your Twitch app's Client ID, between the quotes (see README, step 2).
  // A Client ID is public by design: it's safe in a public repository.
  twitchClientId: "tgbm0xol7zd5hvbpghwfbg7w1d9cir",

  // Kick channels to start with in your favorites (you can add more on the glasses).
  // Example: ["xqc", "amouranth"]
  kickChannels: [],

  // Your stream proxy (Cloudflare Worker) address, e.g. "https://streamv-proxy.yourname.workers.dev".
  // Needed for direct video: Twitch and Kick block these requests from web pages without it (see README).
  streamProxy: "https://streamv.sy91es.workers.dev",

  // true: video segments also go through the proxy (try this if streams start but stay black).
  proxySegments: false,

  // false (recommended): Twitch's own player loads directly, fastest start on the glasses.
  // true: StreamLens controls Twitch's player itself (volume, 1080p button, resume), but needs Twitch's
  // control script, which may not load on the glasses.
  advancedPlayer: false,

  // Starting video quality (only with advancedPlayer: true): "1080", "720", "480" or "auto".
  quality: "1080",

  // Language for the "Popular on Twitch" list, e.g. "fr", "en". Leave "" for all languages.
  language: "fr"
};
