// StreamLens server (worker 'streamlens', https://streamlens.sy91es.workers.dev): the StreamLens app's reports and
// the Mac relay's controls. Source: server/worker.js in justpassitman/streamv, deployed through the Cloudflare API.
//   GET  /ping              tiny reply (the relay checks it's online with it)
//   POST /report            stores one JSON result (StreamLens sessions, script errors, relay reports) in D1
//   POST /relay  {code,url}  the Mac relay registers its current tunnel address
//   GET  /relay?code=        StreamLens looks it up
//   GET  /relay/hub?code=    (WebSocket) the Mac relay's one quiet connection: wake/leave/mode/update are pushed
//                            through it, so the Mac needs no tunnel while it rests (no network use at all)
//   GET  /relay/switch?code=&on=0|1|auto&s=<Mac key>   force a Mac relay off/on, or back to automatic (key: D1 relays.secret)
//   GET  /relay/switch?code=&on=maint&min=N&s=<Mac key> maintenance: Claude's tests for N minutes (0 ends it), see relay.js
//   GET  /relay/wake|leave?code=   StreamLens opened / closed on the glasses (automatic mode)
//   GET  /relay/notify       called once after publishing a new relay: tells the Mac relays to update
//                            (again if the Mac's last report still shows an older version)
// Results are read by the developer straight from the D1 database, there is no public read endpoint.

const ALLOWED = ['https://streamlens.pages.dev', 'http://localhost:8765'];

// The Mac's key (12-24 security review): the relay code is in every stream address, so it can't be the only proof that
// a request comes from the owner's Mac. The first key a Mac presents for its code is kept (relays.secret); after that,
// changing the tunnel address (POST /relay) or holding the hub connection needs it. A relay without a key yet (older
// relay versions) is let through until its Mac claims one. Lost key: clear relays.secret for that code in D1.
const KEY_RE = /^[a-f0-9]{48}$/;
function sameKey(a, b) { a = String(a || ''); b = String(b || ''); if (a.length !== b.length) return false; let d = 0; for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i); return d === 0; }
async function macCheck(env, code, key) { // 'unknown' | 'refused' | 'ok'
  const row = await env.DB.prepare('SELECT secret FROM relays WHERE code = ?').bind(code).first();
  if (!row) return 'unknown';
  if (row.secret) return sameKey(row.secret, key) ? 'ok' : 'refused';
  if (KEY_RE.test(key || '')) await env.DB.prepare('UPDATE relays SET secret = ? WHERE code = ? AND secret IS NULL').bind(key, code).run();
  return 'ok';
}
// Rate limits per address (free Workers rate limiting bindings, approximate, per Cloudflare location). The relay code
// (8 characters, ~10^12 possibilities) is the glasses' only credential, so every route that answers differently for a
// known and an unknown code is limited (12-24 security review: unlimited guesses). RL: 120 a minute (reports, look-ups,
// relay controls, samples); RLHUB: 600 a minute for the hub stream path (a stream asks ~30-60 a minute).
async function tooFast(env, binding, kind, req) {
  const b = env[binding]; if (!b) return false;
  try { const { success } = await b.limit({ key: kind + ':' + (req.headers.get('CF-Connecting-IP') || '') }); return !success; } catch (e) { return false; }
}
function cors(req, extra = {}) {
  const o = req.headers.get('Origin');
  return {
    'Access-Control-Allow-Origin': o && ALLOWED.includes(o) ? o : ALLOWED[0],
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Timing-Allow-Origin': '*',
    'Cache-Control': 'no-store, no-transform',
    Vary: 'Origin',
    ...extra,
  };
}

// Relay updates are pushed once, when a new relay is published: GET /relay/notify compares the published
// version with the last one announced and, only if it changed, calls /update on every registered Mac relay.
// No timers: nothing runs between updates.
// The published relay's version. 12-15: this worker's fetch of Pages kept getting an older relay.js from Cloudflare's
// cache (Pages already served the new one), so /relay/notify said 'no change' for hours. Now: never cached, and
// GitHub (the source Pages builds from) is read too; the newer version wins.
async function publishedRelayVersion() {
  const get = async (u) => { try { const r = await fetch(u + '?' + Date.now(), { cache: 'no-store', cf: { cacheTtl: -1 }, headers: { 'User-Agent': 'streamlens-server' } } /* GitHub refuses requests without one */); return r.ok ? ((await r.text()).match(/const VERSION = '([^']+)'/) || [])[1] : ''; } catch (e) { return ''; } };
  const [a, b] = await Promise.all([get('https://streamlens.pages.dev/relay/relay.js'), get('https://raw.githubusercontent.com/justpassitman/streamv/main/relay/relay.js')]);
  return [a, b].filter(Boolean).sort((x, y) => verKey(x) < verKey(y) ? -1 : 1).pop() || '';
}
// versions read 'YYYY-MM-DD x'; after 'z' comes 'aa': a plain text sort put '… aa' before '… b'
const verKey = (v) => String(v).replace(/ ([a-z]+)$/, (m, l) => ' ' + String(l.length).padStart(2, '0') + l);
async function pushRelayUpdate(env, force, asked) { // asked: /relay/notify (no 10-min limit)
  await env.DB.prepare('CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT)').run();
  const note = (k, v) => env.DB.prepare("INSERT INTO meta (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v").bind(k, String(v)).run();
  // each StreamLens close calls this: GitHub and Pages are read at most every 10 min (12-23 t), unless forced
  const chk = await env.DB.prepare("SELECT v FROM meta WHERE k = 'relayCheckAt'").first();
  if (!force && !asked && chk && Date.now() - +chk.v < 600000) return;
  if (force || asked) { // anyone can call /relay/notify: at most one a minute (12-23 review); own key, so a close never blocks it
    const na = await env.DB.prepare("SELECT v FROM meta WHERE k = 'relayNotifyAt'").first();
    if (na && Date.now() - +na.v < 60000) return;
    await note('relayNotifyAt', Date.now());
  }
  await note('relayCheckAt', Date.now());
  const v = await publishedRelayVersion();
  if (!v) { await note('cronLastError', 'no version'); return; }
  const last = await env.DB.prepare("SELECT v FROM meta WHERE k = 'relayVersion'").first();
  // also push again to a Mac whose last report is an older version (an announced update can be missed, e.g. it
  // arrived while Pages still served the old file): one push per call, never on a timer. Per relay code (12-23 t:
  // it read the latest report of any relay)
  // only Macs that claimed their key (12-25 server review: keyless or fake codes made the per-code report search below scan the table)
  const rows = (await env.DB.prepare('SELECT code, url, secret FROM relays WHERE secret IS NOT NULL').all()).results || [];
  let pushed = 0;
  for (const x of rows) {
    const mac = await env.DB.prepare("SELECT json_extract(data, '$.v') AS v FROM reports WHERE app = 'relay' AND json_valid(data) AND json_extract(data, '$.code') = ? AND json_extract(data, '$.v') IS NOT NULL ORDER BY id DESC LIMIT 1").bind(x.code).first();
    if (!force && last && last.v === v && (!mac || mac.v === v)) continue;
    pushed++; const h = await hub(env, x.code, 'update'); if (h.mac === 'offline') { try { await fetch(x.url + '/update?k=' + x.code + '&s=' + x.secret, { signal: AbortSignal.timeout(5000) }); } catch (e) { /* Mac asleep: it checks at start */ } }
  }
  await env.DB.prepare("INSERT INTO meta (k, v) VALUES ('relayVersion', ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v").bind(v).run();
  return pushed ? v : undefined;
}

// ---------- Relay hub: one Durable Object per relay code, holding the Mac's WebSocket ----------
// The Mac keeps a single idle WebSocket here (hibernated: costs nothing while idle; pings are answered by
// Cloudflare without waking it). Messages to the Mac: 'wake', 'leave', 'mode on|off|auto', 'update'.
// From the Mac: 'ready <tunnel url>' once its tunnel is up after a wake.
export class RelayHub {
  constructor(state, env) {
    this.state = state; this.waiters = [];
    state.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
    this.pending = new Map(); this.nextId = (Date.now() % 1e9) + 1; // not 1 after each wake from hibernation: a late Mac answer can't complete a new request with a reused id
  }
  async fetch(req) {
    const url = new URL(req.url);
    if (url.pathname === '/connect') {
      if (req.headers.get('Upgrade') !== 'websocket') return new Response('websocket only', { status: 426 });
      for (const old of this.state.getWebSockets()) { this.dropConn(old); try { old.close(1000, 'replaced'); } catch (e) { /* gone */ } }
      const [client, server] = Object.values(new WebSocketPair());
      this.state.acceptWebSocket(server);
      try { server.serializeAttachment({ c: Date.now() }); } catch (e) { /* older runtime: no tag */ }
      // tells a relay that understands it (2026-12-19 c on) that answers may come in pieces (see webSocketMessage)
      try { server.send('caps chunks'); } catch (e) { /* closes */ }
      return new Response(null, { status: 101, webSocket: client });
    }
    if (url.pathname === '/send') {
      const msg = url.searchParams.get('msg') || '';
      const socks = this.state.getWebSockets();
      if (!socks.length) return Response.json({ mac: 'offline' });
      const waitMs = Math.min(25000, +url.searchParams.get('wait') || 0);
      // a wake that got no 'ready' in time takes its waiter away (it stayed in the list until the next 'ready')
      const p = waitMs ? new Promise((res) => { const f = (u) => { clearTimeout(t); res(u); }, t = setTimeout(() => { this.waiters = this.waiters.filter((x) => x !== f); res(null); }, waitMs); this.waiters.push(f); }) : null;
      for (const ws of socks) { try { ws.send(msg); } catch (e) { /* gone */ } }
      if (!p) return Response.json({ mac: 'sent' });
      const u = await p;
      return Response.json(u ? { mac: 'ready', url: u } : { mac: 'no answer' });
    }
    // Hub path (12-15): a relay request carried over the Mac's own WebSocket, no tunnel needed. The quick tunnels
    // kept dying or never answering; this connection is the one that never failed. Request: text 'req <id> <path>';
    // answer: binary [u32 id][u16 status][u16 type length][type][body].
    if (url.pathname === '/proxy') {
      const p = url.searchParams.get('p') || '/';
      // a header asked for ahead (see below): already here, or on its way
      const pre = this.early && this.early.get(p);
      let a = null;
      if (pre) { this.early.delete(p); if (Date.now() - pre.t < 20000) { a = await pre.ans; if (a && (a.stream || a.status !== 200)) a = null; } }
      if (!a) {
        const r = this.ask(p);
        if (r === 'offline') return new Response('Mac not connected', { status: 503 });
        a = await r;
      }
      if (!a) return new Response('Mac did not answer in time', { status: 504 });
      // Live start (12-19 f): after the quality's list, the player asks for the stream header (init.mp4) and only
      // then for the first piece: two trips to the Mac one after the other (behind its VPN, ~0.5-2 s each; start
      // reports 550-558: 2.4-6.1 s from 'level' to 'piece'). The header is ~1 KB and always asked next, so the
      // server asks the Mac for it now, while the list goes to the glasses; it is used once, within 20 s.
      // Videos too (12-19 f): there the Mac's encoder only starts when the header is asked for (a cold start), so
      // asking for it with the list starts the encoder one trip earlier. The header's address is the list's own
      // folder + init.mp4?k=<code> (a video's list can come in parts, so it is not read from the list).
      const lm = a.status === 200 && p.match(/^(\/(?:live|vod)\/[a-z]+\/[^/?]+\/[a-z]+\/)index\.m3u8\?(?:.*&)?k=([A-Z2-9]{6,12})(?:&|$)/);
      if (lm && !/[?&]warm=1/.test(p)) { // a prewarm never starts a video's encoder through this
        const im = [0, 'init.mp4?k=' + lm[2]];
        {
          // only on a start or a switch (no list for this quality in 30 s): the player reloads a live list every
          // ~4 s and must not cause a header request each time. A header from an older list (over 10 s) that was never
          // used is dropped, so one from a restarted encoder is never served.
          const ip = lm[1] + im[1], now = Date.now();
          this.early = this.early || new Map(); this.lists = this.lists || new Map();
          for (const [k, v] of this.early) if (now - v.t > 20000) this.early.delete(k);
          for (const [k, v] of this.lists) if (now - v > 60000) this.lists.delete(k);
          const prev = this.lists.get(lm[1]); this.lists.set(lm[1], now);
          const old = this.early.get(ip); if (old && now - old.t > 10000) this.early.delete(ip); // the same start (app 12-19 g asks the list twice) keeps it
          if (!prev || now - prev > 30000) { const r = this.ask(ip); if (r !== 'offline') this.early.set(ip, { t: now, ans: r }); }
        }
      }
      // X-Mac-Up (12-22 e): how fast the PREVIOUS streamed piece came from the Mac to this server: kb/s, ms from its
      // first to its last part, KB, age in ms. The glasses compare it with how fast pieces reach them, which says
      // whether the Mac's upload (behind its VPN) or the glasses' own link limits the relay (both ~0.5-0.9 Mb/s so far).
      const up = this.lastUp, upH = up ? up.kbps + ',' + up.ms + ',' + up.kb + ',' + (Date.now() - up.t) : '';
      if (a.stream) return new Response(a.stream, { status: a.status, headers: { 'Content-Type': a.type || 'application/octet-stream', 'Cache-Control': 'no-store', 'X-Mac-Up': upH } });
      return new Response(a.body, { status: a.status, headers: { 'Content-Type': a.type || 'application/octet-stream', 'Content-Length': String(a.body.byteLength), 'Cache-Control': 'no-store' } });
    }
    return new Response('not found', { status: 404 });
  }
  // one request to the Mac over its hub WebSocket: a promise of its answer (null after 45 s), or 'offline'
  // Newest connection first: a connection replaced at /connect stays listed while it closes (a Mac whose network
  // dropped never answers the close) and send() on it throws, which made every request a 503 until it was gone.
  ask(p) {
    const socks = this.state.getWebSockets().sort((x, y) => (connOf(y) || 0) - (connOf(x) || 0));
    const id = this.nextId++ % 4000000000;
    for (const ws of socks) {
      try { ws.send('req ' + id + ' ' + p); } catch (e) { continue; }
      const c = connOf(ws);
      return new Promise((res) => { const t = setTimeout(() => { this.pending.delete(id); res(null); }, 45000); const f = (a) => { clearTimeout(t); res(a); }; f.c = c; this.pending.set(id, f); });
    }
    return 'offline';
  }
  async webSocketMessage(ws, m) {
    if (typeof m !== 'string') {
      const b = new Uint8Array(m), dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
      if (b.byteLength < 8) return;
      const id = dv.getUint32(0), status = dv.getUint16(4), tl = dv.getUint16(6);
      // Streamed answer (relay 2026-12-19 c on, 12-19 review): a piece arrives in 16 KB parts and goes on to the glasses
      // as each part comes in. Before, the whole piece had to reach the server from the Mac before its first byte
      // left for the glasses: reports 551-559 waited 1.3-2.2 s for the first byte of every 4 s piece (load ratio ~0.75).
      // First part: status | 0x8000, then [u32 total length] after the type; next parts: status 0x4000, no type.
      if (status === 0x4000) { this.part(id, b.slice(8)); return; }
      const f = this.pending.get(id); if (!f) return;
      this.pending.delete(id);
      const type = new TextDecoder().decode(b.subarray(8, 8 + tl));
      if (status & 0x8000) {
        if (b.byteLength < 12 + tl) { f(null); return; }
        const total = dv.getUint32(8 + tl), fl = new FixedLengthStream(total), w = fl.writable.getWriter();
        const st = { w, total, got: 0, t: 0, c: f.c, t0: Date.now(), first: b.byteLength - 12 - tl };
        this.streams = this.streams || new Map(); this.streams.set(id, st);
        f({ status: status & 0x7fff, type, stream: fl.readable });
        this.part(id, b.slice(12 + tl));
        return;
      }
      f({ status, type, body: b.slice(8 + tl) });
      return;
    }
    const t = m;
    if (t.startsWith('ready ')) { const u = t.slice(6).trim(); const w = this.waiters; this.waiters = []; for (const f of w) f(u); }
  }
  // one part of a streamed answer; a Mac that stops sending for 20 s ends that answer (the player retries it)
  part(id, chunk) {
    const st = this.streams && this.streams.get(id); if (!st) return;
    clearTimeout(st.t);
    const n = Math.min(chunk.byteLength, st.total - st.got);
    if (n > 0) { st.got += n; st.w.write(n < chunk.byteLength ? chunk.slice(0, n) : chunk).catch(() => {}); }
    if (st.got >= st.total) {
      this.streams.delete(id); st.w.close().catch(() => {});
      // the Mac sends all parts of a piece at once, so their spread in arrival here is its upload speed (12-22 e)
      const ms = Date.now() - st.t0, rest = st.total - st.first;
      if (st.total >= 49152 && rest > 0) this.lastUp = { kbps: Math.round(rest * 8 / Math.max(ms, 5)), ms, kb: Math.round(st.total / 1000), t: Date.now() };
      return;
    }
    st.t = setTimeout(() => { this.streams.delete(id); st.w.abort(new Error('Mac stopped sending')).catch(() => {}); }, 20000);
  }
  // 12-20: the Mac answers a request over the connection it came on, so when that connection ends (the Mac's network
  // dropped, its relay restarted or reconnected) the requests still open on it can never be answered. Before, each
  // one hung until its time limit (45 s for an answer, 20 s for a piece cut mid-way): the glasses' player sat on a
  // dead request instead of asking again. Now they end at once (504 / cut piece) and the player's retry goes over the
  // Mac's next connection.
  dropConn(ws) {
    const c = connOf(ws); if (c == null) return;
    for (const [id, f] of this.pending) if (f.c === c) { this.pending.delete(id); f(null); }
    if (this.streams) for (const [id, st] of this.streams) if (st.c === c) { this.streams.delete(id); clearTimeout(st.t); st.w.abort(new Error('Mac connection ended')).catch(() => {}); }
  }
  async webSocketClose(ws, code) { this.dropConn(ws); try { ws.close(code, 'closed'); } catch (e) { /* done */ } }
  async webSocketError(ws) { this.dropConn(ws); }
}
// the tag of one Mac connection (set when it connected), so a request is tied to the connection it was sent on
function connOf(ws) { try { const a = ws.deserializeAttachment(); return a && a.c != null ? a.c : null; } catch (e) { return null; } }
async function hub(env, code, msg, waitMs) {
  try {
    const stub = env.HUB.get(env.HUB.idFromName(code));
    const r = await stub.fetch('https://hub/send?msg=' + encodeURIComponent(msg) + (waitMs ? '&wait=' + waitMs : ''));
    return await r.json();
  } catch (e) { return { mac: 'offline' }; }
}

export default {
  async fetch(req, env, ctx) {
    if (new URL(req.url).pathname === '/relay/notify') {
      if (await tooFast(env, 'RL', 'notify', req)) return new Response('{"error":"slow down"}', { status: 429, headers: { 'Content-Type': 'application/json' } }); const v = await pushRelayUpdate(env, new URL(req.url).searchParams.has('force'), true); return new Response(JSON.stringify({ pushed: v || 'no change' }), { headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } }); }
    const url = new URL(req.url);
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors(req) });

    // the relay through the hub: /hub/<code>/<relay path>?k=<code> (GET), same answers as the tunnel address
    if (url.pathname.startsWith('/hub/')) {
      const H = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Expose-Headers': '*', 'Cache-Control': 'no-store' };
      const mm = url.pathname.match(/^\/hub\/([A-Z2-9]{6,12})(\/.*)$/);
      if (!mm || req.method !== 'GET') return new Response('bad request', { status: 400, headers: H });
      if (await tooFast(env, 'RLHUB', 'hub', req)) return new Response('slow down', { status: 429, headers: H });
      // a registered relay only (12-23 review: any code created a Durable Object); same 503 as an offline Mac
      if (!(await env.DB.prepare('SELECT 1 FROM relays WHERE code = ?').bind(mm[1]).first())) return new Response('unknown relay', { status: 503, headers: H });
      const stub = env.HUB.get(env.HUB.idFromName(mm[1]));
      // the hub restarting (each server deploy resets it) threw here: a 500 without CORS headers, which the
      // glasses see as a network failure; a 503 is the same 'Mac not reachable now' as an offline hub
      let r; try { r = await stub.fetch('https://hub/proxy?p=' + encodeURIComponent(mm[2] + url.search)); } catch (e) { return new Response('hub restarting', { status: 503, headers: H }); }
      const h = new Headers(r.headers); for (const [k, v] of Object.entries(H)) h.set(k, v);
      return new Response(r.body, { status: r.status, headers: h });
    }
    if (url.pathname === '/ping') return new Response('ok', { headers: cors(req, { 'Content-Type': 'text/plain' }) });

    // Quality samples of the real stream (relay 12-19 h on): the frame the Mac's encoder was given and the same frame
    // decoded from the piece sent to the glasses, side by side. /samples?k=<relay code> (page), /sample?k=&id=&w=jpg|ref
    if (url.pathname === '/samples' || url.pathname === '/sample') {
      const code = url.searchParams.get('k') || '', H = { 'Cache-Control': 'no-store' };
      if (await tooFast(env, 'RL', 'look', req)) return new Response('slow down', { status: 429, headers: H });
      const ok = /^[A-Z2-9]{6,12}$/.test(code) && await env.DB.prepare('SELECT code FROM relays WHERE code = ?').bind(code).first();
      if (!ok) return new Response('unknown relay code', { status: 403, headers: H });
      if (url.pathname === '/sample') {
        // 12-23 review (measured): parsing the whole row + Uint8Array.from(atob, cb) took 14-16 ms of the 10 ms CPU limit:
        // the picture is extracted in SQL and decoded with a plain loop
        const w = url.searchParams.get('w') === 'ref' ? '$.ref' : '$.jpg';
        const row = await env.DB.prepare("SELECT json_extract(data, ?) AS b FROM reports WHERE id = ? AND app = 'relay' AND label = 'sample' AND json_valid(data) AND json_extract(data, '$.code') = ?").bind(w, +url.searchParams.get('id') || 0, code).first();
        const b64 = row && row.b; if (!b64) return new Response('no picture', { status: 404, headers: H });
        const bin = atob(b64), out = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
        return new Response(out, { headers: { ...H, 'Content-Type': 'image/jpeg' } });
      }
      // only the small fields, this relay's rows, from SQL (12-23 review: 30 full rows with their pictures, ~12 MB, were parsed)
      const rows = (await env.DB.prepare("SELECT id, ts, json_object('code', json_extract(data, '$.code'), 'tier', json_extract(data, '$.tier'), 'src', json(json_extract(data, '$.src')), 'kbps', json_extract(data, '$.kbps'), 'ssim', json_extract(data, '$.ssim'), 'psnr', json_extract(data, '$.psnr'), 'v', json_extract(data, '$.v'), 'ref', json_extract(data, '$.ref') IS NOT NULL) AS data FROM reports WHERE app = 'relay' AND label = 'sample' AND json_valid(data) AND json_extract(data, '$.code') = ? ORDER BY id DESC LIMIT 30").bind(code).all()).results || [];
      const esc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
      let html = '<!DOCTYPE html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>StreamLens quality samples</title><style>body{background:#05070d;color:#cfe8ff;font:14px system-ui;margin:12px}h1{font-size:18px;color:#1ea7ff}.s{margin:0 0 22px}.p{display:flex;gap:6px;flex-wrap:wrap}.p div{flex:1;min-width:280px}img{width:100%;display:block;border:1px solid #1ea7ff44}small{color:#8aa}</style><h1>StreamLens quality samples</h1><p><small>Left: the picture the Mac\'s encoder was given. Right: the same picture as sent to the glasses. SSIM 1.0 = identical.</small></p>';
      for (const r of rows) {
        let d = {}; try { d = JSON.parse(r.data); } catch (e) { continue; }
        if (d.code !== code) continue;
        const q = (w) => '/sample?k=' + code + '&id=' + r.id + '&w=' + w;
        html += '<div class="s"><b>' + esc(r.ts) + ' UTC</b> · level ' + esc(d.tier) + ' · source ' + esc(d.src && d.src.h ? d.src.h + 'p' : '?') + ' · ' + esc(d.kbps) + ' kb/s · SSIM ' + esc(d.ssim) + ' · PSNR ' + esc(d.psnr) + ' dB · relay ' + esc(d.v) +
          '<div class="p"><div><small>Encoder input</small>' + (d.ref ? '<img loading="lazy" src="' + q('ref') + '">' : '<p><small>(not kept: too big)</small></p>') + '</div><div><small>Sent to the glasses</small><img loading="lazy" src="' + q('jpg') + '"></div></div></div>';
      }
      return new Response(html, { headers: { ...H, 'Content-Type': 'text/html; charset=utf-8' } });
    }

    if (url.pathname === '/report' && req.method === 'POST') {
      const o = req.headers.get('Origin');
      if (!o || !ALLOWED.includes(o)) return new Response('forbidden', { status: 403, headers: cors(req) });
      // the Origin check is easy to fake from outside a browser: at most 120 reports a minute per address (12-24 security
      // review: anyone could fill the free database). RL = a rate limiting binding (free); skipped if it is missing
      if (await tooFast(env, 'RL', 'report', req)) return new Response('slow down', { status: 429, headers: cors(req) });
      // 12-25 server review: the declared size first (the body was read whole, up to 100 MB, before the check), and the
      // 450 KB allowance only for the relay's quality samples (any client could claim 'sample' and fill the database 4x faster)
      if (+(req.headers.get('Content-Length') || 0) > 450000) return new Response('too big', { status: 413, headers: cors(req) });
      const text = await req.text();
      if (text.length > (/"label":"sample"/.test(text.slice(0, 300)) && /"app":"relay"/.test(text.slice(0, 300)) ? 450000 : 100000)) return new Response('too big', { status: 413, headers: cors(req) });
      let j; try { j = JSON.parse(text); } catch (e) { return new Response('bad json', { status: 400, headers: cors(req) }); }
      const app = String(j.app || 'streamlens').slice(0, 20), label = String(j.label || '').slice(0, 40);
      const r = await env.DB.prepare('INSERT INTO reports (app, label, colo, data) VALUES (?, ?, ?, ?)')
        .bind(app, label, (req.cf && req.cf.colo) || '', text).run();
      // quality samples carry two JPEGs (~130-220 KB a row; 12-19: 14 samples were 79% of the database). Their pictures
      // are kept 7 days; the numbers (ssim, psnr, tier, kbps, source) stay for good. The sweep reads every row of the
      // table (D1's free row reads), so it runs on one sample in 20 (a sample every 2 min while watching: ~every 40 min)
      if (label === 'sample' && ctx && r.meta.last_row_id % 20 === 0) ctx.waitUntil(env.DB.prepare("UPDATE reports SET data = json_remove(data, '$.jpg', '$.ref') WHERE label = 'sample' AND ts < datetime('now', '-7 days') AND json_type(data, '$.jpg') IS NOT NULL").run().catch(() => {}));
      return new Response(JSON.stringify({ ok: true, id: r.meta.last_row_id }), { headers: cors(req, { 'Content-Type': 'application/json' }) });
    }

    // Relay modes: 'auto' (default: off until StreamLens opens on the glasses, off again 3 min after it's closed),
    // 'on' or 'off' (set when the owner asks). /relay/wake and /relay/leave come from StreamLens on the glasses.
    if (url.pathname === '/relay/hub') {
      const code = url.searchParams.get('code') || '';
      if (!/^[A-Z2-9]{6,12}$/.test(code)) return new Response('bad code', { status: 400 });
      if (await tooFast(env, 'RL', 'look', req)) return new Response('slow down', { status: 429 });
      const mc = await macCheck(env, code, url.searchParams.get('s'));
      if (mc === 'unknown') return new Response('unknown relay', { status: 404 });
      if (mc === 'refused') return new Response('wrong Mac key', { status: 403 });
      return env.HUB.get(env.HUB.idFromName(code)).fetch(new Request('https://hub/connect', req));
    }
    if (url.pathname === '/relay/switch' || url.pathname === '/relay/wake' || url.pathname === '/relay/leave') {
      const H = { 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store', 'Content-Type': 'application/json' };
      const code = url.searchParams.get('code') || '';
      if (!/^[A-Z2-9]{6,12}$/.test(code)) return new Response('{"error":"bad code"}', { status: 400, headers: H });
      // anyone holding the code can call these: at most 120 a minute per address (each wake can hold the hub 25 s)
      if (await tooFast(env, 'RL', 'relay', req)) return new Response('{"error":"slow down"}', { status: 429, headers: H });
      const row = await env.DB.prepare('SELECT url, mode, secret FROM relays WHERE code = ?').bind(code).first();
      if (!row) return new Response('{"error":"unknown relay"}', { status: 404, headers: H });
      let q;
      if (url.pathname === '/relay/switch') {
        // forcing the relay on/off needs the Mac key once the Mac has one (12-24 security review: the code alone, which
        // is in every stream address, turned the owner's relay off). Sessions read it from D1 relays.secret: &s=<key>
        if (row.secret && !sameKey(row.secret, url.searchParams.get('s'))) return new Response('{"error":"wrong Mac key: add &s=<relays.secret>"}', { status: 403, headers: H });
        const on = url.searchParams.get('on');
        // maintenance (owner 2026-12-25): a Claude session takes the relay for tests for &min=N minutes (0 ends it, at most
        // 120). Not stored in D1: the Mac ends it by itself, and a stored mode would block the glasses' wakes afterwards
        if (on === 'maint') {
          if (!row.secret) return new Response('{"error":"maintenance needs the Mac key: the Mac has not claimed this code yet"}', { status: 403, headers: H });
          const min = Math.max(0, Math.min(120, parseInt(url.searchParams.get('min'), 10) || 0));
          const h = await hub(env, code, 'maint ' + min, 0);
          return new Response(JSON.stringify({ maint: min, mac: h.mac === 'offline' ? 'unreachable (Mac offline)' : h.mac }), { headers: H });
        }
        const mode = on === '1' ? 'on' : on === 'auto' ? 'auto' : 'off';
        await env.DB.prepare('UPDATE relays SET mode = ?, enabled = ? WHERE code = ?').bind(mode, mode === 'off' ? 0 : 1, code).run();
        q = 'mode=' + mode;
      } else {
        if ((row.mode || 'auto') !== 'auto') return new Response(JSON.stringify({ mode: row.mode, mac: 'unchanged' }), { headers: H });
        q = url.pathname === '/relay/wake' ? 'wake=1' : 'leave=180';
      }
      // through the hub first (the resting Mac has no tunnel); a wake waits until the Mac's tunnel is up
      let msg = q.startsWith('mode=') ? 'mode ' + q.slice(5) : q.startsWith('wake') ? 'wake' : 'leave';
      // the glasses could not reach the registered tunnel address: the Mac replaces it (it can't test its own
      // address reliably from behind its VPN, 12-15), then answers 'ready' with the new one
      const dead = url.searchParams.get('dead') || '';
      if (msg === 'wake' && dead && dead === row.url) msg = 'renew ' + dead;
      const h = await hub(env, code, msg, msg !== 'leave' && !msg.startsWith('mode') ? 25000 : 0);
      // StreamLens closed: the moment to make sure the Mac runs the published relay (it updates once idle), so a
      // missed update can never last longer than one watch (12-15: the Mac stayed on an old relay for hours)
      if (msg === 'leave' && ctx) ctx.waitUntil(pushRelayUpdate(env).catch(() => {}));
      let mac = h.mac, out = h.url ? { url: h.url } : {};
      if (mac === 'offline') {
        mac = 'unreachable'; // the tunnel fallback is cut at 2.5 s: the hub already waited up to 25 s and the app gives up at 28 s
        try { const m = await fetch(row.url + '/control?k=' + code + '&' + q + (row.secret && q.startsWith('mode=') ? '&s=' + row.secret : ''), { signal: AbortSignal.timeout(2500) }); mac = m.ok ? await m.text() : 'HTTP ' + m.status; } catch (e) { /* asleep */ }
      }
      return new Response(JSON.stringify({ mode: q.startsWith('mode=') ? q.slice(5) : (row.mode || 'auto'), mac, ...out }), { headers: H });
    }
    if (url.pathname === '/relay') {
      const H = { 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store', 'Content-Type': 'application/json' };
      if (await tooFast(env, 'RL', 'look', req)) return new Response('{"error":"slow down"}', { status: 429, headers: H });
      if (req.method === 'POST') {
        let j; try { j = await req.json(); } catch (e) { return new Response('bad json', { status: 400, headers: H }); }
        const code = String(j.code || ''), u = String(j.url || ''), key = String(j.secret || '');
        if (!/^[A-Z2-9]{6,12}$/.test(code) || !/^https:\/\/[a-z0-9-]+\.trycloudflare\.com$/.test(u) || u === 'https://api.trycloudflare.com') return new Response('bad relay', { status: 400, headers: H });
        // only the code's own Mac may change its address (12-24: anyone with the code could point the glasses elsewhere);
        // a new code needs a key, and at most 20 relays exist (anyone could create codes)
        const mc = await macCheck(env, code, key);
        if (mc === 'refused') return new Response('wrong Mac key', { status: 403, headers: H });
        if (mc === 'unknown') {
          if (!KEY_RE.test(key)) return new Response('a new relay needs its Mac key', { status: 403, headers: H });
          const n = await env.DB.prepare('SELECT COUNT(*) AS n FROM relays').first();
          if (n && n.n >= 20) return new Response('too many relays', { status: 403, headers: H });
        }
        await env.DB.prepare("INSERT INTO relays (code, url, ts, secret) VALUES (?, ?, datetime('now'), ?) ON CONFLICT(code) DO UPDATE SET url = excluded.url, ts = excluded.ts").bind(code, u, KEY_RE.test(key) ? key : null).run();
        return new Response('{"ok":true}', { headers: H });
      }
      const code = url.searchParams.get('code') || '';
      if (!/^[A-Z2-9]{6,12}$/.test(code)) return new Response('{}', { status: 400, headers: H });
      const r = await env.DB.prepare('SELECT url, ts, enabled, mode FROM relays WHERE code = ?').bind(code).first();
      return new Response(JSON.stringify(r || {}), { headers: H });
    }

    return new Response('StreamLens server', { headers: cors(req, { 'Content-Type': 'text/plain' }) });
  },
};
