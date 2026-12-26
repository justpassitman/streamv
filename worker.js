// StreamLens stream proxy — a Cloudflare Worker (free plan is enough).
// Fetches the stream address for Twitch (live + VODs) and Kick, and serves the video playlists with
// the headers a web page needs. Video segments are loaded straight from Twitch/Kick's servers unless
// the app asks for them through the proxy too.
//
// Endpoints:
//   /twitch/live/<channel>.m3u8    /twitch/vod/<id>.m3u8    /kick/<channel>.m3u8
//   /kick/videos/<channel>   (JSON list of Kick past broadcasts)    /kick/vod/<uuid>.m3u8
//   /p?u=<playlist url>   (playlists, rewritten)          /s?u=<segment url>  (segments, passed through)
// Add ?seg=1 to an endpoint to route video segments through the proxy as well.

const TW_CLIENT = 'kimne78kx3ncx6brgo4mv6wki5h1ko';
const ALLOWED_HOSTS = [/\.ttvnw\.net$/, /\.live-video\.net$/, /\.cloudfront\.net$/, /(^|\.)kick\.com$/, /\.twitch\.tv$/, /\.akamaized\.net$/];
// 12-24 security review: *.cloudfront.net and *.akamaized.net are shared CDNs (anyone can have an address there), so
// on those two the proxy only serves addresses it handed out itself, in a playlist it fetched from Twitch/Kick: each
// carries &t=, a signature of its folder (one per playlist, so a 2000-piece video costs one signature). Twitch and
// Kick change their CDN addresses without notice, so a fixed list of hosts would break videos. The key is the
// worker secret SIG_KEY (set through the Cloudflare API, kept across deploys); without it nothing is checked.
const SHARED_CDN = [/\.cloudfront\.net$/, /\.akamaized\.net$/];
let sigKey = null, sigFor = '';
function sharedCdn(u) { try { const h = new URL(u).hostname; return SHARED_CDN.some((re) => re.test(h)); } catch (e) { return false; } }
function folderOf(u) { const x = new URL(u); return x.origin + x.pathname.replace(/[^/]*$/, ''); }
async function sign(env, u) {
  const k = env && env.SIG_KEY; if (!k) return '';
  if (sigFor !== k) { sigFor = k; sigKey = crypto.subtle.importKey('raw', new TextEncoder().encode(k), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']); }
  const b = new Uint8Array(await crypto.subtle.sign('HMAC', await sigKey, new TextEncoder().encode(folderOf(u)))).slice(0, 12);
  return btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
async function signedOk(env, u, t) {
  if (!sharedCdn(u) || !(env && env.SIG_KEY)) return true;
  const want = await sign(env, u); t = String(t || '');
  let d = t.length ^ want.length; for (let i = 0; i < want.length; i++) d |= want.charCodeAt(i) ^ t.charCodeAt(i % (t.length || 1));
  return d === 0;
}
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';

export default {
  async fetch(req, env) {
    const res = await handle(req, env);
    // ?debug=1: show playlists as plain text, to check them from a browser
    if (new URL(req.url).searchParams.get('debug') === '1' && /mpegurl/.test(res.headers.get('Content-Type') || '')) {
      return new Response(await res.text(), { headers: Object.assign({ 'Content-Type': 'text/plain; charset=utf-8' }, cors()) });
    }
    return res;
  }
};

async function handle(req, env) {
  {
    const url = new URL(req.url);
    if (req.method === 'OPTIONS') return new Response(null, { headers: cors() });
    // 12-24 security review: the proxy is public (the glasses and the Mac use it without a credential), so one address
    // could use up the free daily requests: at most 600 a minute per address (a stream asks ~30-90). RL = free rate
    // limiting binding (wrangler.jsonc); skipped if it is missing
    if (env && env.RL) { try { const { success } = await env.RL.limit({ key: 'px:' + (req.headers.get('CF-Connecting-IP') || '') }); if (!success) return text('Too many requests from this address', 429); } catch (e) { /* not limited */ } }
    try {
      let m;
      const seg = url.searchParams.get('seg') === '1';
      if ((m = url.pathname.match(/^\/twitch\/live\/([a-z0-9_]{2,40})\.m3u8$/i))) return await playlist(await twitchUrl(m[1].toLowerCase(), false, url.searchParams.get('codecs')), url.origin, seg, env);
      if ((m = url.pathname.match(/^\/twitch\/vod\/(\d{3,20})\.m3u8$/))) return await playlist(await twitchUrl(m[1], true, url.searchParams.get('codecs')), url.origin, seg, env);
      if ((m = url.pathname.match(/^\/kick\/videos\/([a-z0-9_-]{2,40})$/i))) return await kickVideos(m[1].toLowerCase(), url.searchParams.get('raw'));
      if ((m = url.pathname.match(/^\/kick\/vod\/([0-9a-f-]{20,40})\.m3u8$/i))) {
        const id = m[1].toLowerCase();
        // 12-26 review: an address kept 20 min that Kick no longer serves was handed out again on every retry: forget it
        try { return await playlist(await kickVodUrl(id, (url.searchParams.get('ch') || '').toLowerCase()), url.origin, seg, env); }
        catch (e) { kickVodMemo.delete(id); await caches.default.delete(new Request('https://cache.streamlens/kickvod/' + id)).catch(() => {}); throw e; }
      }
      if ((m = url.pathname.match(/^\/kick\/([a-z0-9_-]{2,40})\.m3u8$/i))) return await playlist(await kickUrl(m[1].toLowerCase()), url.origin, seg, env);
      if (url.pathname === '/p' || url.pathname === '/s') {
        const u = url.searchParams.get('u');
        if (!allowed(u)) return text('Host not allowed', 403);
        if (!(await signedOk(env, u, url.searchParams.get('t')))) return text('Address not given by this proxy', 403);
        return url.pathname === '/p' ? await playlist(u, url.origin, seg, env) : await segment(u, req);
      }
      if (url.pathname === '/debug/live') return text(await liveNow());
      if (url.pathname === '/') return text('StreamLens proxy is running');
      return text('Not found', 404);
    } catch (e) {
      // ?debug=1 shows the error with status 200 (handy for checking from a browser)
      return text(String((e && e.message) || e), url.searchParams.get('debug') === '1' ? 200 : 502);
    }
  }
}

function cors() {
  return { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET, OPTIONS', 'Access-Control-Allow-Headers': '*', 'Access-Control-Expose-Headers': '*' };
}
function text(t, status) { return new Response(t, { status: status || 200, headers: Object.assign({ 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' }, cors()) }); }
// 12-23 review: fetch() followed redirects to ANY host (a self-made *.cloudfront.net could bounce /s anywhere): each
// hop is checked against ALLOWED_HOSTS, at most 4. 12-26 review: no upstream fetch had a time limit (a stalled
// Twitch/Kick answer held the request, and the Mac's ffmpeg, open with no error); ms limits the wait for the answer
// (whole=true: for its body too, used for playlists and API answers; segments only wait up to their headers)
const TIMEOUT_MS = 10000;
async function tfetch(u, opts, ms, whole) {
  const c = new AbortController(), timer = setTimeout(() => c.abort(new Error('Upstream did not answer in time')), ms || TIMEOUT_MS);
  try { const r = await fetch(u, Object.assign({}, opts, { signal: c.signal })); if (whole === false) clearTimeout(timer); return r; }
  catch (e) { clearTimeout(timer); throw c.signal.aborted ? new Error('Upstream did not answer in time') : e; }
}
async function safeFetch(u, opts, ms, whole) {
  for (let i = 0; i < 5; i++) {
    const r = await tfetch(u, Object.assign({}, opts, { redirect: 'manual' }), ms, whole);
    const loc = r.status >= 300 && r.status < 400 && r.headers.get('Location');
    if (!loc) return r;
    if (r.body) r.body.cancel().catch(() => {}); // unread bodies keep one of the worker's 6 connections busy
    u = new URL(loc, u).toString(); if (!allowed(u)) throw new Error('Redirect to a host not allowed');
  }
  throw new Error('Too many redirects');
}
function allowed(u) {
  try { const h = new URL(u).hostname; return ALLOWED_HOSTS.some((re) => re.test(h)); } catch (e) { return false; }
}

async function twitchUrl(id, vod, codecs) {
  const query = 'query PlaybackAccessToken_Template($login: String!, $isLive: Boolean!, $vodID: ID!, $isVod: Boolean!, $playerType: String!) {' +
    ' streamPlaybackAccessToken(channelName: $login, params: {platform: "web", playerBackend: "mediaplayer", playerType: $playerType}) @include(if: $isLive) { value signature __typename }' +
    ' videoPlaybackAccessToken(id: $vodID, params: {platform: "web", playerBackend: "mediaplayer", playerType: $playerType}) @include(if: $isVod) { value signature __typename } }';
  const r = await tfetch('https://gql.twitch.tv/gql', {
    method: 'POST',
    headers: { 'Client-ID': TW_CLIENT, 'Content-Type': 'text/plain;charset=UTF-8', 'User-Agent': UA },
    body: JSON.stringify({ operationName: 'PlaybackAccessToken_Template', query,
      variables: { isLive: !vod, login: vod ? '' : id, isVod: vod, vodID: vod ? id : '', playerType: 'site' } })
  });
  if (!r.ok) throw new Error('Twitch token request failed (' + r.status + ')');
  const j = await r.json();
  const t = j && j.data && (vod ? j.data.videoPlaybackAccessToken : j.data.streamPlaybackAccessToken);
  if (!t || !t.value) throw new Error((vod ? 'VOD not available' : 'Channel offline') + (j && j.errors ? ': ' + JSON.stringify(j.errors).slice(0, 200) : ''));
  const q = new URLSearchParams({ sig: t.signature, token: t.value, allow_source: 'true', allow_audio_only: 'true', fast_bread: 'true',
    p: String(Math.floor(Math.random() * 999999)), player_backend: 'mediaplayer', playlist_include_framerate: 'true', supported_codecs: /^[a-z0-9,]{2,40}$/.test(codecs || '') ? codecs : 'avc1' });
  return vod ? 'https://usher.ttvnw.net/vod/' + id + '.m3u8?' + q : 'https://usher.ttvnw.net/api/channel/hls/' + id + '.m3u8?' + q;
}

// Test helper: a few channels that are live right now.
async function liveNow() {
  const r = await tfetch('https://gql.twitch.tv/gql', { method: 'POST', headers: { 'Client-ID': TW_CLIENT, 'User-Agent': UA },
    body: JSON.stringify({ query: 'query { streams(first: 5) { edges { node { broadcaster { login } viewersCount } } } }' }) });
  const j = await r.json();
  return ((j.data && j.data.streams && j.data.streams.edges) || []).map((e) => e.node.broadcaster.login + ' ' + e.node.viewersCount).join('\n') || JSON.stringify(j).slice(0, 300);
}

async function kickUrl(slug) {
  const r = await tfetch('https://kick.com/api/v2/channels/' + slug, { headers: { 'User-Agent': UA, Accept: 'application/json' } });
  if (!r.ok) throw new Error('Kick channel request failed (' + r.status + ')');
  const j = await r.json();
  if (!j.playback_url) throw new Error('Channel offline');
  return j.playback_url;
}

// Kick past broadcasts of a channel, trimmed to what the app shows.
async function kickVideos(slug, raw) {
  // Newer list (web.kick.com, Sept 2026 onwards): its ids are the ones Kick's playback accepts.
  try {
    const c = await tfetch('https://kick.com/api/v2/channels/' + slug, { headers: { 'User-Agent': UA, Accept: 'application/json' } });
    const cid = c.ok ? (await c.json()).id : null;
    if (cid) {
      const w = await tfetch('https://web.kick.com/api/v1/channels/' + cid + '/videos', { headers: { 'User-Agent': UA, Accept: 'application/json', Origin: 'https://kick.com', Referer: 'https://kick.com/' } });
      if (raw === '2') return new Response(w.status + '\n' + (await w.text()).slice(0, 1500), { headers: Object.assign({ 'Content-Type': 'text/plain' }, cors()) });
      if (w.ok) {
        const wj = await w.json();
        const items = (wj.data || wj.videos || []).map((v) => ({
          uuid: v.id || v.uuid || '', title: v.title || v.session_title || 'Past broadcast',
          seconds: Math.round((+v.duration || 0) / (+v.duration > 100000 ? 1000 : 1)), created: v.start_time || v.created_at || '',
          thumb: (v.thumbnail && (v.thumbnail.src || v.thumbnail.url)) || '', views: +(v.views || v.view_count || v.viewer_count || 0), live: !!v.is_live, src: ''
        })).filter((v) => v.uuid);
        if (items.length) return new Response(JSON.stringify(items), { headers: Object.assign({ 'Content-Type': 'application/json', 'Cache-Control': 'max-age=60' }, cors()) });
      }
    }
  } catch (e) { /* fall back to the older list below */ }
  const r = await tfetch('https://kick.com/api/v2/channels/' + slug + '/videos', { headers: { 'User-Agent': UA, Accept: 'application/json' } });
  if (!r.ok) throw new Error('Kick videos request failed (' + r.status + ')');
  const j = await r.json();
  if (raw) { // ?raw=1: show the shape of Kick's answer, to follow changes in their API
    const v = (Array.isArray(j) ? j : (j.data || []))[0] || j;
    const shape = {}; Object.keys(v).forEach((k) => { const x = v[k]; shape[k] = x && typeof x === 'object' ? JSON.stringify(x).slice(0, 400) : typeof x === 'string' ? x.slice(0, 100) : x; });
    return new Response(JSON.stringify(shape, null, 1), { headers: Object.assign({ 'Content-Type': 'text/plain' }, cors()) });
  }
  const list = (Array.isArray(j) ? j : (j.data || [])).map((v) => {
    const vid = v.video || {};
    return {
      uuid: vid.uuid || v.uuid || '', title: v.session_title || vid.title || 'Past broadcast',
      seconds: Math.round((+v.duration || 0) / 1000), created: v.start_time || v.created_at || vid.created_at || '',
      thumb: (v.thumbnail && (v.thumbnail.src || v.thumbnail.url)) || vid.thumbnail || '', views: +(vid.views || v.views || v.viewer_count || 0),
      live: !!v.is_live, src: v.source || ''
    };
  }).filter((v) => v.uuid);
  return new Response(JSON.stringify(list), { headers: Object.assign({ 'Content-Type': 'application/json', 'Cache-Control': 'max-age=60' }, cors()) });
}
// Kick changed how videos play (Sept 2026): a playback address is minted per view with a POST to web.kick.com,
// the same request Kick's own web player sends. The answer's playback_url.vod is a normal HLS master playlist.
// 12-11 10:00: Kick sometimes answers this server's POST with 403 (its bot protection), and every retry from the
// app asked again. Now: an address Kick gave is kept 20 min (one request per video, not per retry), a refused
// request is tried once more, and as a last resort the channel's older video list gives the address
// (?ch=<channel> from the app).
// The Cache API does nothing on a workers.dev address (this proxy's), so the address is also kept in this worker's
// memory (lives as long as the worker instance: most retries of one video reach the same one).
const kickVodMemo = new Map();
async function kickVodUrl(uuid, ch) {
  const cache = caches.default, key = new Request('https://cache.streamlens/kickvod/' + uuid);
  const mem = kickVodMemo.get(uuid); if (mem && Date.now() - mem.t < 1200000) return mem.src;
  const hit = await cache.match(key); if (hit) return await hit.text();
  const keep = (src) => { kickVodMemo.set(uuid, { src, t: Date.now() }); if (kickVodMemo.size > 200) kickVodMemo.delete(kickVodMemo.keys().next().value); };
  let status = 0, noSrc = false;
  for (let i = 0; i < 2; i++) {
    if (i) await new Promise((r) => setTimeout(r, 900));
    const r = await tfetch('https://web.kick.com/api/v1/stream/' + uuid + '/playback', {
      method: 'POST',
      headers: { 'User-Agent': UA, Accept: 'application/json', 'Accept-Language': 'en-US,en;q=0.9', 'Content-Type': 'application/json', Origin: 'https://kick.com', Referer: 'https://kick.com/' },
      body: JSON.stringify({ video_player: { player: {} }, video_session: {}, user_session: { non_personalised_ads: true } })
    });
    status = r.status;
    if (r.ok) {
      // 12-26 review: a 200 that is not JSON (a challenge page) or has no address threw at once (a 502 'Unexpected
      // token' or no fallback): now the channel's list below is tried too
      const j = await r.json().catch(() => ({})) || {};
      const src = (j.playback_url && j.playback_url.vod) || (j.data && j.data.playback_url && j.data.playback_url.vod) || '';
      if (!src) { noSrc = true; break; }
      keep(src); await cache.put(key, new Response(src, { headers: { 'Cache-Control': 'max-age=1200' } }));
      return src;
    }
    if (r.body) r.body.cancel().catch(() => {});
    if (r.status !== 403 && r.status !== 429 && r.status < 500) break;
  }
  if (/^[a-z0-9_-]{2,40}$/.test(ch || '')) {
    try {
      const r = await tfetch('https://kick.com/api/v2/channels/' + ch + '/videos', { headers: { 'User-Agent': UA, Accept: 'application/json' } });
      if (r.ok) {
        const j = await r.json();
        const v = (Array.isArray(j) ? j : (j.data || [])).find((x) => ((x.video || {}).uuid || x.uuid || '').toLowerCase() === uuid);
        if (v && v.source) { keep(v.source); await cache.put(key, new Response(v.source, { headers: { 'Cache-Control': 'max-age=1200' } })); return v.source; }
      }
    } catch (e) { /* fall through */ }
  }
  throw new Error(noSrc ? 'This Kick video is for subscribers only, or Kick gave no address' : 'Kick video request failed (' + status + ')');
}

// Fetch a playlist and rewrite every address in it: nested playlists go through this proxy,
// video segments go straight to the CDN (or through /s when seg=1).
async function playlist(u, origin, seg, env) {
  const r = await safeFetch(u, { headers: { 'User-Agent': UA } });
  if (r.status === 404 || r.status === 403) {
    const why = (await r.text().catch(() => '')).slice(0, 160);
    throw new Error(/usher\.ttvnw\.net|playback\.live-video\.net/.test(u) && !/\/v1\/playlist\//.test(u) ? (r.status === 404 ? 'Channel offline' : 'The stream was refused') + ' (' + r.status + (why ? ': ' + why.split('\n')[0] : '') + ')' : 'Playlist expired (' + r.status + ')');
  }
  if (!r.ok) throw new Error('Playlist request failed (' + r.status + ')');
  const body = await r.text();
  if (!body.startsWith('#EXTM3U')) throw new Error('Not a playlist');
  const base = r.url || u;
  // signatures for the shared-CDN folders this playlist points to (usually one)
  const lines = body.split('\n'), tags = new Map();
  const absOf = (raw) => { try { return new URL(raw, base).href; } catch (e) { return raw; } };
  for (const line of lines) {
    const l = line.trim(); if (!l) continue;
    for (const raw of l.startsWith('#') ? [...l.matchAll(/URI="([^"]+)"/g)].map((m) => m[1]) : [l]) {
      const abs = absOf(raw); if (sharedCdn(abs)) { const f = folderOf(abs); if (!tags.has(f)) tags.set(f, sign(env, abs)); }
    }
  }
  for (const [f, p] of tags) tags.set(f, await p);
  const tagQ = (abs) => { const t = sharedCdn(abs) && tags.get(folderOf(abs)); return t ? '&t=' + t : ''; };
  const wrap = (raw) => {
    const abs = absOf(raw);
    if (/\.m3u8(\?|$)/i.test(abs)) return origin + '/p?u=' + encodeURIComponent(abs) + tagQ(abs) + (seg ? '&seg=1' : '');
    return seg ? origin + '/s?u=' + encodeURIComponent(abs) + tagQ(abs) : abs;
  };
  const out = lines.map((line) => {
    const l = line.trim();
    if (!l) return line;
    if (l.startsWith('#')) return line.replace(/URI="([^"]+)"/g, (_, x) => 'URI="' + wrap(x) + '"');
    return wrap(l);
  }).join('\n');
  return new Response(out, { headers: Object.assign({ 'Content-Type': 'application/vnd.apple.mpegurl', 'Cache-Control': 'no-store' }, cors()) });
}

async function segment(u, req) {
  const h = { 'User-Agent': UA };
  const range = req.headers.get('Range'); if (range) h.Range = range;
  const r = await safeFetch(u, { headers: h }, 15000, false);
  const headers = new Headers(cors());
  // 12-26 review: fetch() hands back a gzip/br answer already decoded, so its Content-Length (of the encoded bytes) is
  // wrong for the body sent here: kept only for answers that were not encoded
  const enc = /^(gzip|br|deflate)/i.test(r.headers.get('Content-Encoding') || '');
  ['Content-Length', 'Content-Range', 'Accept-Ranges'].forEach((k) => { const v = r.headers.get(k); if (v && !(enc && k === 'Content-Length')) headers.set(k, v); });
  // media types only (12-23 review): an upstream text/html page must never be served from this address
  const ct = r.headers.get('Content-Type') || '';
  headers.set('Content-Type', /^(video|audio)\/|^application\/(octet-stream|mp4|vnd\.apple\.mpegurl|x-mpegurl)|^binary\//i.test(ct) ? ct : 'application/octet-stream');
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('Cache-Control', 'no-store');
  return new Response(r.body, { status: r.status, headers });
}
