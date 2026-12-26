#!/usr/bin/env node
// StreamLens Mac relay
// Re-encodes Twitch/Kick streams into small HEVC streams sized for Meta Ray-Ban Display's slow link
// (about 0.3-0.6 Mb/s), and makes them reachable through a free Cloudflare quick tunnel.
//
//   Live:   /live/<tw|kk>/<channel>/master.m3u8        rolling playlist, encoded as it comes
//   Videos: /vod/<tw|kk>/<id>/master.m3u8              full-length playlist; each part is encoded when asked,
//                                                      so jumping anywhere in an 8-hour video just works
//   /health                                            is the relay alive
// Every request needs ?k=<your relay code>. Nothing is recorded: pieces live in a temp folder and are deleted.
'use strict';
const http = require('http');
const { spawn, execFile, execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');

const VERSION = '2026-12-26 b';
const VERSION_TIME = '13:01'; // Paris time of this update (HH:MM), shown with the version in the app and the menu bar (owner, 12-19)
const HOME = path.join(os.homedir(), '.streamlens-relay');
const CONF = JSON.parse(fs.readFileSync(path.join(HOME, 'config.json'), 'utf8'));
const CODE = CONF.code;
// The Mac's own secret (12-24 security review): the relay code is in every stream address the glasses use, so it was
// the only credential: anyone who had it could register another tunnel address for it (the glasses would play from
// there) or take the Mac's hub connection. The server now ties the code to this key on first use (POST /relay and the
// hub); only the Mac holding it can change them. Kept in config.json; if it can't be saved, none is sent (a key that
// changed at each start would lock this Mac out). Lost key: clear relays.secret for the code in D1.
const MAC_KEY = (() => {
  if (/^[a-f0-9]{48}$/.test(CONF.macKey || '')) return CONF.macKey;
  const k = require('crypto').randomBytes(24).toString('hex');
  return saveConf({ macKey: k }) ? k : '';
})();
const PORT = CONF.port || 8789;
const SOURCE = (process.env.SL_SOURCE || CONF.source || 'https://streamv.sy91es.workers.dev').replace(/\/+$/, '');
const REGISTRY = CONF.registry || 'https://streamlens.sy91es.workers.dev/relay';
const WORK = path.join(os.tmpdir(), 'streamlens-relay');
const SEG = 4; // seconds per piece: few requests (each costs ~1 s on the glasses) but quick to start
const NO_TUNNEL = process.argv.includes('--no-tunnel');
// Both levels are 360p, sized for OUTSIDE on the phone (the glasses' link there: ~0.33 Mb/s, ~0.49 with two
// downloads at once). HEVC + a lower frame rate + Opus audio keep the picture sharp at a quarter megabit.
//   hi: 360p 18 fps, ~0.22 Mb/s total     lo: 360p 13 fps, ~0.14 Mb/s total (weak signal)
// Made exactly for the lens: the video area on Meta Ray-Ban Display is 600x338 pixels, so the relay encodes
// 600x338 (no resizing blur on the glasses) and spends the data on detail and fluidity instead of pixels the
// screen can't show. Three levels, picked live by StreamLens from your connection:
//   lo: 15 fps ~0.11 Mb/s (weak signal) · hi: 20 fps ~0.17 Mb/s (outside) · max: 30 fps ~0.25 Mb/s (home)
// Sized from real pieces on the glasses (12-11 at home: link 0.49 Mb/s, ~0.65 s before each piece starts
// arriving). A 4 s piece must load in under ~3 s to leave room: outside (0.33 Mb/s) that is ~0.19 Mb/s at most,
// at home (0.49) ~0.29. The old max level really weighed 0.40-0.44 Mb/s (its limits let pieces swell): it could
// never keep up on the glasses. The encoder's buffer is now 1 s, so pieces stay close to their nominal size.
const TIERS = {
  // Frame rates divide 60 evenly (30/20/15), so every frame stays on screen the same time on a 60 Hz
  // display: smoother motion than 24/18/13, where frames alternate between 2 and 3 screen refreshes.
  // top (12-19 d, owner: sharper picture now that streams are stable): the lens is 600 px wide, so more pixels would
  // be shrunk back on the glasses; sharpness at this size comes from bits per pixel. Same 600x338 30 fps as max with
  // 1.6x its video data and a lighter denoise (dn) that keeps fine detail. ~180 KB per 4 s piece: the owner's 12-19
  // home session on mobile data (reports 563-566) moved max's ~125 KB pieces at ~0.7-0.8 Mb/s, so ~2.6 s per piece.
  // Live only; the app asks for it only when its measured link through this Mac is >= relayTopMbps (0.7).
  // Source (12-19 g): the best one up to 1080p, see pickVariant.
  // 12-19 n: no temporal denoise on top/ultra (dn 1:1:0:0): in fast game motion it smeared moving edges; measured on a
  // fast-camera clip, SSIM 0.9684 -> 0.9699 (AV1) and 0.9653 -> 0.9663 (HEVC), same data.
  // crf (12-19 r, owner: "more data for fast pieces"): AV1 at these two levels is quality-capped (constant quality crf,
  // capped at 1.4x vb per piece) instead of a fixed rate: calm pieces take less, fast ones more, about the same in all.
  // Lab (mixed calm + fast clip, 59 s): fixed 400k = 390 kb/s, SSIM avg 0.9777, worst 3 pieces 0.9603, largest 280 KB;
  // crf 37 capped 560k = 383 kb/s, avg 0.9789, worst 3 0.9667, largest 270 KB; crf 40 = 329 kb/s (top's rate).
  top: { w: 600, h: 338, fps: 30, vb: 320, max: 345, ab: 40, dn: '1:1:0:0', big: true, crf: 40 },
  // ultra (12-19 g, owner: max quality while fluid): 450 kb/s video (1.4x top, 2.25x max), ~250 KB per 4 s piece. The app
  // starts at it only on a link >= relayUltraMbps (1.1) through this Mac, or steps up to it while its pieces are
  // predicted to load in < 80% of their play time, and steps back down above 95%. Live only, source up to 1080p.
  // 12-19 n (owner: "ultra seems out of bound"): 450 kb/s needed ~0.75 Mb/s of link through the Mac, and the app's
  // prediction used the announced peak, so it was never reached on the owner's mobile link (~0.65-0.7 Mb/s). Now 400 kb/s
  // (1.25x top, ~220 KB per 4 s piece: ~2.6 s at 0.68 Mb/s), and the app predicts from the pieces it really measured.
  ultra: { w: 600, h: 338, fps: 30, vb: 400, max: 425, ab: 40, dn: '1:1:0:0', big: true, crf: 37 },
  max: { w: 600, h: 338, fps: 30, vb: 200, max: 215, ab: 40 },
  hi: { w: 600, h: 338, fps: 20, vb: 132, max: 142, ab: 32 },
  lo: { w: 600, h: 338, fps: 15, vb: 84, max: 90, ab: 24 },
  // audio-only mode: Opus 40 kb/s, about a tenth of Twitch's own audio-only stream (~0.35 Mb/s)
  au: { audio: true, ab: 40 },
};
const ENCODER = CONF.encoder || pickEncoder();
// AV1 (12-19 e, owner: better picture without more data): same levels named a<level> (alo, ahi, amax, atop), same data
// rates, encoded with SVT-AV1. Measured on two clips at 600x338 30 fps: AV1 at 200 kb/s = HEVC (x265) at ~245 kb/s, and it
// encodes faster (3.5x vs 2.5x real time). Live only. Used only when (1) this Mac's ffmpeg passed a 1 s local test
// encode with these exact settings (no network; once, at start; /health 'av1') and (2) the glasses decode AV1 in
// hardware (the app checks); the app asks with ?c=av1. Videos keep HEVC.
const LIVE_LEVELS = ['lo', 'hi', 'max', 'top', 'ultra'], VOD_LEVELS = ['lo', 'hi', 'max']; // lowest first (videos: no top/ultra, their encoder is the bottleneck)
for (const n of LIVE_LEVELS) TIERS['a' + n] = { ...TIERS[n], av1: true };
// 'n' levels (12-19 f): the same without this Mac's sharpening, for glasses that sharpen the picture themselves (app
// 12-19 j, a GPU filter on the glasses: no data). Sharpening before encoding spends bits on the detail it amplifies;
// without it those bits go to real detail. The app asks for them (?ns=1) only once its own sharpening has run well.
for (const n of Object.keys(TIERS)) if (!TIERS[n].audio) TIERS[n + 'n'] = { ...TIERS[n], ns: true };
// quality-capped AV1 (top/ultra): on when this Mac proved it keeps the cap; the cap is 1.4x the level's video rate
const capKbps = (t) => Math.round(t.vb * 1.4), capOn = (t) => !!(t.av1 && t.crf && av1Cap === true && CONF.av1Crf !== false);
let av1Ok = false, av1Cap = null; // av1Cap: this Mac's SVT-AV1 keeps a quality-capped encode under its cap (null = not checked yet)
function av1CapTest() {
  // 3 s of hard (noisy, moving) picture at top's capped settings: the option must be understood (no 'Error parsing
  // option') and the size must stay under 1.25x the cap; otherwise top/ultra stay at a fixed rate (as before)
  const t = TIERS.atop, f = path.join(os.tmpdir(), 'streamlens-av1cap.ivf');
  let err = '';
  try {
    const p = spawn('nice', ['-n', '15', 'ffmpeg', '-hide_banner', '-loglevel', 'warning', '-nostdin', '-y', '-f', 'lavfi', '-i', 'testsrc2=s=854x480:r=30,noise=alls=30:allf=t+u', '-t', '3', ...videoArgs(t, SEG, true, '', true), '-f', 'ivf', f], { stdio: ['ignore', 'ignore', 'pipe'] });
    p.stderr.on('data', (d) => { err += d; });
    p.on('exit', (c) => {
      let kb = 0; try { kb = fs.statSync(f).size * 8 / 3 / 1000; fs.rmSync(f, { force: true }); } catch (e) { /* none */ }
      av1Cap = c === 0 && !/Error parsing option|Unrecognized|not found/i.test(err) && kb > 0 && kb <= capKbps(t) * 1.25;
      log('AV1 quality cap test:', av1Cap ? 'ok' : 'not kept, fixed rate stays', '(' + Math.round(kb) + ' kb/s for a ' + capKbps(t) + ' cap' + (err.split('\n').filter((l) => l.trim() && !/^Svt\[info\]/.test(l)).join(' ').slice(-160)) + ')');
    });
    p.on('error', () => { av1Cap = false; });
  } catch (e) { av1Cap = false; }
}
(() => {
  if (CONF.av1 === false) return;
  try {
    const t = TIERS.amax, p = spawn('nice', ['-n', '15', 'ffmpeg', '-hide_banner', '-loglevel', 'error', '-nostdin', '-f', 'lavfi', '-i', 'testsrc2=s=854x480:r=30', '-t', '1', ...videoArgs(t, SEG, true), '-f', 'null', '-'], { stdio: 'ignore' });
    p.on('exit', (c) => { av1Ok = c === 0; log('AV1 encoder test:', av1Ok ? 'ok' : 'failed (' + c + '), live stays HEVC'); if (av1Ok) av1CapTest(); });
    p.on('error', () => { av1Ok = false; });
  } catch (e) { av1Ok = false; }
})();

function log(...a) { console.log(new Date().toISOString().slice(0, 19).replace('T', ' '), ...a); }

// ---------- crash safety and diagnostics (after the 12-11 00:11 outage: the relay stopped and nothing said why) ----------
// Every exit writes its reason to last-exit.txt; the next start logs it and reports it (with the end of the log)
// to the StreamLens server, so Claude can see what happened without access to this Mac.
const STARTED = Date.now();
let exitReason = '';
function noteExit(why) {
  if (exitReason) return; exitReason = why;
  try { fs.writeFileSync(path.join(HOME, 'last-exit.txt'), JSON.stringify({ at: new Date().toISOString(), why, v: VERSION, upMin: Math.round((Date.now() - STARTED) / 60000), awake: typeof awake !== 'undefined' && awake,
    // 12-25 d daily: the time of a leave still in its rest grace (nothing streamed in the last 10 s), so a restart keeps resting on time
    leftAt: typeof leftAt !== 'undefined' && awake && Date.now() - lastStream > 10000 ? leftAt : 0 }) + '\n'); } catch (e) { /* ignore */ }
}
function logTail(n) { try { return fs.readFileSync(path.join(HOME, 'relay.log'), 'utf8').split('\n').slice(-n).join('\n'); } catch (e) { return ''; } }
async function report(event, extra) {
  try {
    await fetch('https://streamlens.sy91es.workers.dev/report', { method: 'POST', signal: AbortSignal.timeout(10000), headers: { 'Content-Type': 'application/json', Origin: 'https://streamlens.pages.dev' },
      body: JSON.stringify({ app: 'relay', label: event, v: VERSION, vt: VERSION_TIME, code: CODE, node: process.version, mac: os.release(), freeMemMB: Math.round(os.freemem() / 1e6), ...extra }) });
  } catch (e) { /* offline */ }
}
// a bug in one request must never take the whole relay down: log it with its stack and keep serving
let booted = false, lastErrReport = 0; // booted: the whole file ran (set on its last line)
process.on('uncaughtException', (e) => {
  // during start-up (the file did not run to its end) a relay that keeps running is half alive: /health answers, so the
  // watchdog never rolls back, but the hub and updates never started (12-23 review, confirmed). Exit instead: the
  // watchdog restarts it and rolls a broken update back.
  if (!booted) { log('ERROR at start (exiting):', e && e.stack || e); try { noteExit('start error: ' + String(e && e.message || e).slice(0, 120)); } catch (x) { /* ignore */ } process.exit(1); }
  if (Date.now() - lastErrReport > 60000) { lastErrReport = Date.now(); report('error', { error: String(e && e.stack || e).slice(0, 2000) }); }
  log('ERROR (kept running):', e && e.stack || e);
});
process.on('unhandledRejection', (e) => { log('ERROR in a promise (kept running):', e && e.stack || e); });
for (const sig of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(sig, () => { log('stopping: got', sig, '(from launchd: Stop/Restart in the menu, logout, or an update)'); noteExit(sig); shutdown(0); });
let prevExit = null;
try { prevExit = JSON.parse(fs.readFileSync(path.join(HOME, 'last-exit.txt'), 'utf8')); } catch (e) { /* first start or it crashed hard */ }
try { fs.unlinkSync(path.join(HOME, 'last-exit.txt')); } catch (e) { /* none */ }
// keep the log small: over 2 MB, keep its last 2000 lines
try { const lf = path.join(HOME, 'relay.log'); if (fs.statSync(lf).size > 2e6) fs.writeFileSync(lf, logTail(2000) + '\n'); } catch (e) { /* no log yet */ }
log('starting', VERSION, 'previous stop:', prevExit ? `${prevExit.why} at ${prevExit.at} after ${prevExit.upMin} min (v ${prevExit.v})` : 'unknown (hard crash, Mac restart or first start)');
function pickEncoder() {
  try { const e = execFileSync('ffmpeg', ['-hide_banner', '-encoders'], { encoding: 'utf8' }); if (/libx265/.test(e)) return 'libx265'; if (/hevc_videotoolbox/.test(e)) return 'hevc_videotoolbox'; } catch (e) { /* ignore */ }
  return 'libx264';
}
function videoArgs(t, gopSec, live, preset, capTest) {
  // exact lens size, light sharpening (small screens look soft otherwise)
  // frame rate first (less work), exact lens size, light denoise (grain costs bits and looks like noise on the
  // lens), light sharpening. Measured on a test clip at the same data rate: SSIM 0.972 -> 0.975 (medium) / 0.977 (slow).
  const common = ['-vf', `fps=${t.fps},scale=${t.w}:${t.h}:flags=lanczos,hqdn3d=${t.dn || '1.5:1.5:5:5'}${t.ns ? '' : ',unsharp=5:5:0.35:3:3:0'}`, '-pix_fmt', 'yuv420p'];
  const gop = String((gopSec || SEG) * t.fps);
  if (t.av1) {
    // SVT-AV1 live (12-19 n, owner: fast game action looked low quality, sample 642 SSIM 0.895): preset 9 without its
    // temporal filter (enable-tf=0, which blurs moving edges). Measured on a fast-camera clip at 320k, 2 cores: preset 10
    // used only 281 kb/s of its 320 and gave SSIM 0.9684; preset 9 + tf off uses 308 kb/s for SSIM 0.9741 (2.1x real
    // time on 2 slow cores); also better on the calm clips (0.9636 -> 0.9653, 0.9811 -> 0.9832). A CPU-bound Mac is
    // measured live (bigCheck) and gets preset 11 for that stream ('big-source-step').
    const pr = live ? (preset === 'veryfast' ? '11' : '9') : '8';
    // quality-capped (see TIERS top/ultra): only once this Mac's encoder proved it keeps the cap (av1Cap, checked at start)
    if (live && t.crf && (capTest || capOn(t))) return [...common, '-c:v', 'libsvtav1', '-preset', pr, '-crf', String(t.crf), '-g', gop, '-svtav1-params', `rc=0:tune=0:lookahead=30:enable-tf=0:mbr=${capKbps(t)}`];
    return [...common, '-c:v', 'libsvtav1', '-preset', pr, '-b:v', t.vb + 'k', '-g', gop, '-svtav1-params', `rc=1:tune=0:lookahead=${live ? 30 : 60}${live ? ':enable-tf=0' : ''}`];
  }
  if (ENCODER === 'libx265') {
    // live must keep up with real time even while the Mac does other things: lighter preset than for videos
    // videos: 'slow' (best detail per bit; the Mac has time); live: 'fast' (keeps real time even when the Mac is busy)
    return [...common, '-c:v', 'libx265', '-preset', preset || (live ? 'fast' : 'medium'), /* videos: 'slow' made a cold start 8-21 s to the first piece (12-15) */ '-tag:v', 'hvc1', '-b:v', t.vb + 'k', '-maxrate', t.max + 'k', '-bufsize', t.max + 'k',
      '-x265-params', `keyint=${gop}:min-keyint=${gop}:scenecut=0:rc-lookahead=${live ? 15 : 25}:aq-mode=3:aq-strength=0.9:psy-rd=2.0:psy-rdoq=1.0:deblock=-1,-1:log-level=error`];
  }
  if (ENCODER === 'hevc_videotoolbox') {
    return [...common, '-c:v', 'hevc_videotoolbox', '-tag:v', 'hvc1', '-b:v', t.vb + 'k', '-maxrate', t.max + 'k', '-bufsize', t.max + 'k', '-g', gop, '-realtime', '1', '-prio_speed', '1'];
  }
  return [...common, '-c:v', 'libx264', '-preset', 'veryfast', '-b:v', Math.round(t.vb * 1.6) + 'k', '-maxrate', Math.round(t.max * 1.6) + 'k', '-bufsize', (t.max * 3) + 'k', '-g', gop, '-keyint_min', gop, '-sc_threshold', '0'];
}
const CODECS = ENCODER === 'libx264' ? 'avc1.4D401F,opus' : 'hvc1.1.6.L90.B0,opus';
const audioArgs = (t) => ['-c:a', 'libopus', '-b:a', t.ab + 'k', '-vbr', 'constrained', '-ac', '2', '-ar', '48000'];

// ---------- source playlists (through the StreamLens worker, which already handles Twitch/Kick) ----------
// 12-23 b: every request of the relay has a time limit (a hung request held a stream start, a wake or the update check
// for up to 5 min, Node's own limit, e.g. when the VPN half-drops): sources 10 s
async function text(u) { const r = await fetch(u, { headers: { 'User-Agent': 'StreamLens-relay' }, signal: AbortSignal.timeout(10000) }); if (!r.ok) throw new Error(`source ${r.status}: ${(await r.text()).slice(0, 120)}`); return r.text(); }
// Kick live: the glasses pass the stream address they got from Kick (?src=); Kick answers the server's own
// request with 403. Only Kick/IVS stream hosts are accepted.
const srcHint = new Map();
const chHint = new Map(); // Kick video id -> its channel (lets the proxy fall back to the channel's video list)
function noteSrc(pf, id, src, ch, kind) {
  if (pf !== 'kk') return;
  const k = (kind === 'vod' ? 'vod:' : '') + id.toLowerCase();
  if (ch && /^[a-z0-9_-]{2,40}$/i.test(ch)) chHint.set(id.toLowerCase(), ch.toLowerCase());
  if (!src) return;
  try { const h = new URL(src); if (h.protocol === 'https:' && /(^|\.)(live-video\.net|kick\.com|cloudfront\.net)$/.test(h.hostname)) { if (srcHint.get(k) !== src) refused.delete(`${kind === 'vod' ? 'vod' : 'live'}/${pf}/${id}`.toLowerCase()); srcHint.set(k, src); } } catch (e) { /* ignore */ }
}
// Last resort for Kick videos when the proxy is refused: ask Kick from this Mac (like a browser would), once
async function macKickVod(uuid) {
  const r = await fetch('https://web.kick.com/api/v1/stream/' + uuid + '/playback', { method: 'POST', signal: AbortSignal.timeout(10000),
    headers: { 'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36', Accept: 'application/json', 'Content-Type': 'application/json', Origin: 'https://kick.com', Referer: 'https://kick.com/' },
    body: JSON.stringify({ video_player: { player: {} }, video_session: {}, user_session: { non_personalised_ads: true } }) });
  if (!r.ok) throw new Error('Kick video request failed from the Mac too (' + r.status + ')');
  const j = await r.json();
  const src = (j.playback_url && j.playback_url.vod) || (j.data && j.data.playback_url && j.data.playback_url.vod) || '';
  if (!src) throw new Error('Kick gave no address for this video');
  srcHint.set('vod:' + uuid.toLowerCase(), src);
  return src;
}
function sourceMaster(kind, pf, id) {
  if (pf === 'kk' && kind === 'live' && srcHint.has(id.toLowerCase())) return srcHint.get(id.toLowerCase());
  if (pf === 'kk' && kind !== 'live') {
    if (srcHint.has('vod:' + id.toLowerCase())) return srcHint.get('vod:' + id.toLowerCase());
    const ch = chHint.get(id.toLowerCase());
    return `${SOURCE}/kick/vod/${encodeURIComponent(id)}.m3u8` + (ch ? '?ch=' + ch : '');
  }
  if (pf === 'tw') return `${SOURCE}/twitch/${kind === 'live' ? 'live' : 'vod'}/${encodeURIComponent(id)}.m3u8`;
  return kind === 'live' ? `${SOURCE}/kick/${encodeURIComponent(id)}.m3u8` : `${SOURCE}/kick/vod/${encodeURIComponent(id)}.m3u8`;
}
// pick the smallest source variant that is still sharper than what we make (saves the Mac's bandwidth and work)

// ---------- Quality lab: measure encoder settings on REAL stream content, on this Mac ----------
// /lab?k=CODE[&ch=twitch_login][&secs=30]: when no stream is playing, records `secs` of a live Twitch stream
// (480p source, copied, no re-encode), then encodes it with several candidate settings at low priority and
// measures each one's real size, picture quality against the source (SSIM, and VMAF when this ffmpeg has it)
// and encoding speed. Results go to the StreamLens server (reports: app 'relay', label 'lab') so the settings
// can be chosen from measurements on real content instead of guesses. Nothing is kept afterwards.
let labBusy = false;
function labQueue(q) {
  // 12-11: the owner's Mac lost its network while the first lab run was recording; off unless the owner opts in
  if (CONF.lab !== true) return 'lab disabled';
  if (labBusy) return 'lab already running';
  if (sessions.size) return 'a stream is playing: try later';
  labBusy = true;
  runLab(q.get('ch') || '', Math.min(60, Math.max(10, +q.get('secs') || 30)), q.get('set') || 'hi').catch((e) => { log('lab failed:', e.message); report('lab', { error: e.message }); }).finally(() => { labBusy = false; });
  return 'lab started';
}
function runFf(args) {
  return new Promise((res) => {
    const t0 = Date.now(); let err = '';
    const p = spawn('nice', ['-n', '15', 'ffmpeg', '-hide_banner', '-nostdin', ...args], { stdio: ['ignore', 'ignore', 'pipe'] });
    p.stderr.on('data', (d) => { err = (err + d).slice(-4000); });
    p.on('exit', (c) => res({ code: c, secs: (Date.now() - t0) / 1000, err }));
    p.on('error', (e) => res({ code: -1, secs: (Date.now() - t0) / 1000, err: e.message }));
  });
}
async function topLiveChannel() {
  const r = await fetch('https://gql.twitch.tv/gql', { method: 'POST', signal: AbortSignal.timeout(8000), headers: { 'Client-ID': 'kimne78kx3ncx6brgo4mv6wki5h1ko' },
    body: JSON.stringify({ query: 'query { streams(first: 10) { edges { node { broadcaster { login } } } } }' }) });
  const j = await r.json();
  const L = ((j.data && j.data.streams && j.data.streams.edges) || []).map((e) => e.node.broadcaster.login);
  if (!L.length) throw new Error('no live channel found');
  return L[Math.floor(Math.random() * Math.min(5, L.length))];
}
async function runLab(ch, secs, set) {
  const dir = path.join(WORK, 'lab'); fs.rmSync(dir, { recursive: true, force: true }); fs.mkdirSync(dir, { recursive: true });
  ch = ch || await topLiveChannel();
  log('lab: recording', secs, 's of', ch);
  const src = (await sourceVariant('live', 'tw', ch, { h: 338, fps: 30 })).u;
  const rec = await runFf(['-loglevel', 'error', ...SRC_PROTO, '-i', src, '-t', String(secs), '-map', '0:v:0', '-c', 'copy', path.join(dir, 'src.ts')]);
  if (rec.code !== 0 || !fs.existsSync(path.join(dir, 'src.ts'))) throw new Error('recording failed: ' + rec.err.slice(-200));
  const filters = execFileSync('ffmpeg', ['-hide_banner', '-filters'], { encoding: 'utf8' });
  const encs = execFileSync('ffmpeg', ['-hide_banner', '-encoders'], { encoding: 'utf8' });
  const hasVmaf = /libvmaf/.test(filters), hasSvt = /libsvtav1/.test(encs);
  const T = TIERS[set] || TIERS.hi, F = T.fps;
  const vf = `fps=${F},scale=600:338:flags=lanczos,hqdn3d=1.5:1.5:5:5,unsharp=5:5:0.35:3:3:0`;
  const base = 'aq-mode=3:aq-strength=0.9:psy-rd=2.0:psy-rdoq=1.0:deblock=-1,-1:log-level=error';
  const x265 = (kb, preset, kSec, extra) => ['-c:v', 'libx265', '-preset', preset, '-b:v', kb + 'k', '-maxrate', Math.round(kb * 1.07) + 'k', '-bufsize', Math.round(kb * 1.07) + 'k',
    '-x265-params', `keyint=${F * kSec}:min-keyint=${F * kSec}:scenecut=0:rc-lookahead=${preset === 'fast' ? 15 : 30}:${base}${extra ? ':' + extra : ''}`];
  const vb = T.vb;
  const cands = [
    ['now (2 s keyframes, fast)', x265(vb, 'fast', 2)],
    ['4 s keyframes', x265(vb, 'fast', 4, 'open-gop=0')],
    ['4 s keyframes, medium', x265(vb, 'medium', 4, 'open-gop=0')],
    ['4 s keyframes, slow', x265(vb, 'slow', 4, 'open-gop=0')],
    ['4 s, slow, no SAO', x265(vb, 'slow', 4, 'open-gop=0:no-sao=1')],
    ['4 s, slow, -15% data', x265(Math.round(vb * 0.85), 'slow', 4, 'open-gop=0')],
    ['4 s, slow, -25% data', x265(Math.round(vb * 0.75), 'slow', 4, 'open-gop=0')],
    ['4 s, slow, +20% data', x265(Math.round(vb * 1.2), 'slow', 4, 'open-gop=0')],
  ];
  if (hasSvt) {
    cands.push(['AV1 (SVT preset 8), same data', ['-c:v', 'libsvtav1', '-preset', '8', '-b:v', vb + 'k', '-g', String(F * 4), '-svtav1-params', 'rc=1:tune=0']]);
    cands.push(['AV1 (SVT preset 6), same data', ['-c:v', 'libsvtav1', '-preset', '6', '-b:v', vb + 'k', '-g', String(F * 4), '-svtav1-params', 'rc=1:tune=0']]);
  }
  const results = [];
  for (const [name, args] of cands) {
    if (sessions.size) { log('lab: paused for a stream'); while (sessions.size) await sleep(5000); }
    const out = path.join(dir, 'out.mp4');
    const e = await runFf(['-loglevel', 'error', '-y', '-i', path.join(dir, 'src.ts'), '-an', '-vf', vf, '-pix_fmt', 'yuv420p', ...args, out]);
    if (e.code !== 0) { results.push({ name, error: e.err.slice(-160) }); continue; }
    const kbps = Math.round(fs.statSync(out).size * 8 / secs / 1000);
    const ref = `[1:v]fps=${F},scale=600:338:flags=lanczos,setpts=PTS-STARTPTS[r];[0:v]setpts=PTS-STARTPTS[d]`;
    const sm = await runFf(['-i', out, '-i', path.join(dir, 'src.ts'), '-lavfi', `${ref};[d][r]ssim`, '-f', 'null', '-']);
    const ssim = +((sm.err.match(/All:([\d.]+)/) || [])[1] || 0);
    let vmaf = null;
    if (hasVmaf) { const vm = await runFf(['-i', out, '-i', path.join(dir, 'src.ts'), '-lavfi', `${ref};[d][r]libvmaf`, '-f', 'null', '-']); vmaf = +((vm.err.match(/VMAF score[:=]\s*([\d.]+)/) || [])[1] || 0) || null; }
    results.push({ name, kbps, ssim, vmaf, speed: +(secs / e.secs).toFixed(2) });
    log('lab:', name, kbps + ' kb/s', 'SSIM ' + ssim, vmaf != null ? 'VMAF ' + vmaf : '', (secs / e.secs).toFixed(1) + 'x real time');
  }
  fs.rmSync(dir, { recursive: true, force: true });
  report('lab', { ch, secs, level: set, fps: F, cpu: (os.cpus()[0] || {}).model, cores: os.cpus().length, hasVmaf, hasSvt, results });
  log('lab: done, results sent');
}

// ---------- Twitch Turbo (no ads) ----------
// With your Twitch login token saved on this Mac (menu bar: "Twitch Turbo"), the relay asks Twitch for the stream
// as you, straight from this Mac, so Turbo applies: no ads. The token never leaves this Mac except to Twitch
// (not to the StreamLens server, not to the glasses, never logged). Without it, or if Twitch refuses it, the
// relay gets the stream anonymously as before.
let turbo = CONF.twitchAuth ? 'checking' : 'off', lastFlags = '';
// Which Twitch account the saved token belongs to, and whether that account has Turbo (Twitch's own answer), checked
// once per token. The owner kept getting ads: Twitch said signed in but turbo=false, i.e. the token is from an account
// without Turbo (e.g. another account logged in on this Mac). The login name and yes/no are logged, shown in the menu
// and reported; the token itself still never leaves this Mac except to Twitch.
// Never in the way of a stream: it runs beside the stream start (not awaited), with an 8 s time limit, once per
// token; a failed check is tried again no sooner than 30 min later (no retry loop).
let tokenAccount = null, tokenAccountFor = '', tokenAccountTry = 0, tokenAccountBusy = false;
async function twitchAccount() {
  if (tokenAccountFor === CONF.twitchAuth && tokenAccount) return tokenAccount;
  if (tokenAccountBusy || (tokenAccountFor === CONF.twitchAuth && Date.now() - tokenAccountTry < 30 * 60000)) return null;
  tokenAccountFor = CONF.twitchAuth; tokenAccount = null; tokenAccountTry = Date.now(); tokenAccountBusy = true;
  try {
    const r = await fetch('https://gql.twitch.tv/gql', { method: 'POST', signal: AbortSignal.timeout(8000),
      headers: { 'Client-ID': 'kimne78kx3ncx6brgo4mv6wki5h1ko', Authorization: 'OAuth ' + CONF.twitchAuth, 'Content-Type': 'text/plain;charset=UTF-8' },
      body: JSON.stringify({ query: 'query { currentUser { login hasTurbo } }' }) });
    const j = r.ok ? await r.json() : null; const u = j && j.data && j.data.currentUser;
    if (!u) return null;
    tokenAccount = { login: u.login, hasTurbo: u.hasTurbo === true };
    log('Twitch token belongs to', u.login + ':', tokenAccount.hasTurbo ? 'this account has Turbo' : 'this account has NO Turbo (ads)');
    report('turbo', { account: u.login, hasTurbo: tokenAccount.hasTurbo });
    if (!tokenAccount.hasTurbo && process.platform === 'darwin')
      spawn('osascript', ['-e', `display notification "The saved token is from ${u.login}, which has no Turbo. Log in to twitch.tv with your Turbo account, then menu: Twitch Turbo." with title "StreamLens relay: Twitch ads"`], { stdio: 'ignore' });
    if (/^signed in, but/.test(turbo)) turbo = tokenAccount.hasTurbo ? 'signed in as ' + u.login + ' (Turbo), but' + turbo.slice(14)
      : 'token is from ' + u.login + ', which has no Turbo: set the token of your Turbo account';
  } catch (e) { /* the check is a nicety: the stream still plays */ } finally { tokenAccountBusy = false; }
  return tokenAccount;
}
async function twitchAsYou(kind, id) {
  const vod = kind !== 'live';
  const query = 'query PlaybackAccessToken_Template($login: String!, $isLive: Boolean!, $vodID: ID!, $isVod: Boolean!, $playerType: String!) {' +
    ' streamPlaybackAccessToken(channelName: $login, params: {platform: "web", playerBackend: "mediaplayer", playerType: $playerType}) @include(if: $isLive) { value signature __typename }' +
    ' videoPlaybackAccessToken(id: $vodID, params: {platform: "web", playerBackend: "mediaplayer", playerType: $playerType}) @include(if: $isVod) { value signature __typename } }';
  // 6 s limit: past it the stream starts the normal way (sourceList) instead of waiting on Twitch's login service
  const r = await fetch('https://gql.twitch.tv/gql', { method: 'POST', signal: AbortSignal.timeout(6000),
    headers: { 'Client-ID': 'kimne78kx3ncx6brgo4mv6wki5h1ko', Authorization: 'OAuth ' + CONF.twitchAuth, 'Content-Type': 'text/plain;charset=UTF-8',
      'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36' },
    body: JSON.stringify({ operationName: 'PlaybackAccessToken_Template', query, variables: { isLive: !vod, login: vod ? '' : id, isVod: vod, vodID: vod ? id : '', playerType: 'site' } }) });
  if (r.status === 401 || r.status === 403) { turbo = 'refused (log in to twitch.tv again and set a new token)'; throw new Error('token refused'); }
  if (!r.ok) throw new Error('Twitch ' + r.status);
  const j = await r.json();
  const t = j && j.data && (vod ? j.data.videoPlaybackAccessToken : j.data.streamPlaybackAccessToken);
  if (!t || !t.value) { const e = JSON.stringify((j && j.errors) || '').slice(0, 160); if (/auth|token|unauthor/i.test(e)) turbo = 'refused (log in to twitch.tv again and set a new token)'; throw new Error('no token ' + e); }
  // what Twitch says about this request: logged in as you, with Turbo or not
  let info = {}; try { info = JSON.parse(t.value); } catch (e) { /* unknown format */ }
  // Twitch's own answer for this request (the fields it puts in the token), never guessed
  const flags = ['turbo', 'hide_ads', 'show_ads', 'server_ads', 'subscriber'].filter((k) => k in info).map((k) => k + '=' + info[k]).join(' ');
  if (flags !== lastFlags) { lastFlags = flags; log('Twitch token for this stream:', info.user_id ? 'signed in' : 'anonymous', flags || '(no ad fields)'); }
  const acct = tokenAccountFor === CONF.twitchAuth ? tokenAccount : null;
  if (!acct) twitchAccount(); // beside the stream start, never awaited
  turbo = !info.user_id ? 'Twitch treated the request as anonymous (token not recognised)'
    : info.turbo === true || info.hide_ads === true || info.show_ads === false ? 'active: no ads (Twitch: ' + flags + ')'
    : acct && !acct.hasTurbo ? 'token is from ' + acct.login + ', which has no Turbo: set the token of your Turbo account'
    : (acct ? 'signed in as ' + acct.login + ' (Turbo), but' : 'signed in, but') + ' Twitch still plans ads (' + (flags || 'no ad fields') + ')';
  const q = new URLSearchParams({ sig: t.signature, token: t.value, allow_source: 'true', allow_audio_only: 'true', fast_bread: 'true',
    p: String(Math.floor(Math.random() * 999999)), player_backend: 'mediaplayer', playlist_include_framerate: 'true', supported_codecs: 'avc1' });
  return vod ? 'https://usher.ttvnw.net/vod/' + id + '.m3u8?' + q : 'https://usher.ttvnw.net/api/channel/hls/' + id + '.m3u8?' + q;
}
// the source's list of qualities, kept 2 min per stream: a level change (hi -> lo) or a restart asked Twitch again
// each time (12-15 log: two Twitch lookups within 20 s for one video, each adding seconds to the start)
const srcCache = new Map();
async function sourceVariant(kind, pf, id, tier) {
  const ck = `${kind}/${pf}/${id}`.toLowerCase(), c = srcCache.get(ck);
  if (c && Date.now() - c.t < 120000) return pickVariant(c.m, c.mu, tier);
  const r = await sourceList(kind, pf, id);
  srcCache.set(ck, { t: Date.now(), m: r.m, mu: r.mu });
  for (const [k, v] of srcCache) if (Date.now() - v.t > 120000) srcCache.delete(k);
  return pickVariant(r.m, r.mu, tier);
}
async function sourceList(kind, pf, id) {
  let mu = sourceMaster(kind, pf, id), m = null;
  if (pf === 'tw' && CONF.twitchAuth) {
    try { const u = await twitchAsYou(kind, id); m = await text(u); mu = u; } catch (e) { log('Twitch Turbo: using the normal stream (' + e.message.replace(/OAuth \S+/g, '') + ')'); if (turbo === 'checking' || turbo.startsWith('active') || turbo.startsWith('signed')) turbo = 'not used for the last stream (' + e.message.slice(0, 60) + ')'; }
  }
  if (m === null) {
    try { m = await text(mu); }
    catch (e) {
      if (pf !== 'kk' || kind === 'live' || !/40[13]|429|50\d/.test(e.message)) throw e;
      log('Kick refused the proxy (' + e.message.slice(0, 60) + '), asking Kick from this Mac');
      mu = await macKickVod(id); m = await text(mu);
    }
  }
  return { m, mu };
}
// returns the chosen source { u, h, bw } (12-23 reset: was the URL plus a module-level 'lastSrc', which an audio-only
// pick never set, so a sound-only stream inherited the previous stream's 1080p source info and its big-source checks)
function pickVariant(m, mu, tier) {
  const L = m.split('\n').map((s) => s.trim()); const v = [];
  for (let i = 0; i < L.length; i++) {
    if (!L[i].startsWith('#EXT-X-STREAM-INF')) continue;
    const h = +((L[i].match(/RESOLUTION=\d+x(\d+)/) || [])[1] || 0); let u = L[i + 1];
    const bw = +((L[i].match(/[^-]BANDWIDTH=(\d+)/) || [])[1] || 0);
    if (u && !u.startsWith('#')) v.push({ h, bw, u: new URL(u, mu).href });
  }
  if (tier.audio) { const a = v.find((x) => !x.h); if (a) return a; } // audio-only source if offered
  if (!v.some((x) => x.h)) throw new Error('no video in source');
  v.sort((a, b) => (a.h - b.h) || (a.bw - b.bw));
  if (tier.audio) return v.find((x) => x.h); // otherwise the smallest video, its sound is the same
  // The SMALLEST source that covers the lens: 360p (~0.7-1 Mb/s download) for every level, 480p (~1.5 Mb/s) for
  // the 30 fps one. 12-11: the 30 fps level pulled Twitch's 720p60 (~6 Mb/s) while another level still ran; with
  // Chrome streams on the Mac at the same time the home line saturated and everything on the Mac dropped.
  // Detail lost is nil: the output is 600x338 at ~0.1-0.25 Mb/s.
  // 12-19 (owner's order: "I do not care about the Mac downloading a lot, use 1080p as source if that makes the
  // quality better"): the two sharpest levels (top, ultra; live, good links only) take the best source up to 1080p
  // (~6-8 Mb/s on the Mac, never on the glasses). Measured: a 720p source beats 480p at the same output rate
  // (SSIM 0.9810 -> 0.9818 at 450k). Still one source at a time and the circuit breaker; CONF.bigSource=false turns it off.
  // 12-19 j/k: the first try (relay g/h, the full 1080p60 at ~6-8 Mb/s) broke 'top' on the owner's Mac: pieces
  // 4.5-5.6 s for 4 s, then the encoder died 12 s after starting (relay.log 13:36:30-42). Tuned (k, owner: "maybe
  // your tuning was not good enough"): the best source under CONF.bigMaxBw (default 4.5 Mb/s: Twitch's 720p60,
  // half the download and decode of 1080p60; the lab gain was measured with 720p), and a live check (bigCheck):
  // an encoder on a big source that stops or runs below real time goes back to the 480p source by itself and the
  // big source rests 30 min ('big-source-off' report with the reason). CONF.bigSource=false turns it off.
  // 12-19 l (owner: "never blindly roll back; if I don't use the best quality as a base I cannot get to the best"):
  // the base is the BEST source again (up to 1080p). No blanket rest: per stream, measured. tier.capH is this
  // stream's current ceiling (streamPref, see bigCheck): it only steps down one rung (1080 -> 720 -> 480) when this
  // stream's encoder is measured starved by its download, with a report saying so; a CPU-bound encoder gets a faster
  // preset instead and keeps the source. A new stream starts at the best again.
  if (tier.big && CONF.bigSource !== false && (tier.capH || 1080) > 480) {
    const big = v.filter((x) => x.h && x.h > 480 && x.h <= (tier.capH || 1080) && (!x.bw || x.bw <= (+CONF.bigMaxBw || 9000000)));
    if (big.length) return big[big.length - 1];
  }
  const need = tier.fps >= 30 ? 450 : tier.h;
  const ok = v.filter((x) => !x.bw || x.bw <= 2500000); const pool = ok.length ? ok : v.slice(0, 1);
  const x = pool.find((x) => x.h >= need) || pool.find((x) => x.h >= tier.h) || pool[pool.length - 1];
  return x;
}
const streamPref = new Map(); // live stream -> { capH, preset, at, stops: [] } (measured adjustments, kept 20 min)
function prefOf(key) { const k = key.split('/').slice(0, 3).join('/').toLowerCase(); for (const [x, v] of streamPref) if (Date.now() - v.at > 1200000) streamPref.delete(x); let v = streamPref.get(k); if (!v) { v = { capH: 1080, preset: '', at: Date.now(), stops: [] }; streamPref.set(k, v); } v.at = Date.now(); return v; }
// A video's media playlist: its length, and its pieces when this Mac can download them itself (vodFeed): plain https
// MPEG-TS pieces (Twitch and Kick videos), no init section, encryption, byte ranges or breaks; else segs is null and
// ffmpeg reads the playlist itself as before.
async function mediaPlaylist(u) {
  const m = await text(u), segs = []; let d = 0, dur = 0, plain = true;
  for (const raw of m.split('\n')) {
    const l = raw.trim();
    if (l.startsWith('#EXTINF:')) dur = parseFloat(l.slice(8)) || 0;
    else if (/^#EXT-X-(MAP|BYTERANGE|DISCONTINUITY)\b/.test(l) || (/^#EXT-X-KEY\b/.test(l) && !/METHOD=NONE/.test(l))) plain = false;
    else if (l && !l.startsWith('#')) {
      let x; try { x = new URL(l, u); } catch (e) { plain = false; continue; }
      if (x.protocol !== 'https:' && !(NO_TUNNEL && x.protocol === 'http:')) plain = false;
      if (!/\.ts$/i.test(x.pathname)) plain = false;
      segs.push({ t: d, d: dur, u: x.href }); d += dur; dur = 0;
    }
  }
  return { dur: d, segs: plain && segs.length ? segs : null };
}

// ---------- sessions ----------
const sessions = new Map(); // key -> session
// videos: the piece the glasses will start at (sent with the master playlist as ?at=), so the first encoder starts
// right there instead of at 0 and then again at the resume spot (12-15: a resume 2 h in waited 5-7 s per piece, timed out, fell back to direct)
const vodStartAt = new Map();
// How long the two steps without a progress meter take on this Mac, measured each time (seconds)
const TIMES_F = path.join(HOME, 'timings.json');
const TIMES = Object.assign({ src: 1.2, first: 2.5 }, (() => { try { return JSON.parse(fs.readFileSync(TIMES_F, 'utf8')); } catch (e) { return {}; } })());
function measured(k, sec) { if (!(sec > 0)) return; TIMES[k] = TIMES[k] * 0.6 + sec * 0.4; fs.writeFile(TIMES_F, JSON.stringify(TIMES), () => {}); }
// live encoder progress from ffmpeg's -progress file: seconds of video encoded so far, and speed (x real time)
function progressOf(s) {
  try {
    // its end only (12-23 review: the file grows ~1.2 MB an hour and was read whole every 3 s on the main thread)
    const f = path.join(s.dir, 'progress.txt'), fd = fs.openSync(f, 'r'), size = fs.fstatSync(fd).size, n = Math.min(size, 4096), b = Buffer.alloc(n);
    try { fs.readSync(fd, b, 0, n, size - n); } finally { fs.closeSync(fd); }
    const t = b.toString('utf8');
    const us = t.match(/out_time_us=(\d+)/g), sp = t.match(/speed=\s*([\d.]+)x/g);
    return { enc: us ? +us[us.length - 1].slice(12) / 1e6 : 0, speed: sp ? parseFloat(sp[sp.length - 1].slice(6)) : 0 };
  } catch (e) { return { enc: 0, speed: 0 }; }
}
let caff = null;
function keepAwake() {
  const on = sessions.size > 0;
  if (on && !caff && process.platform === 'darwin') { caff = spawn('caffeinate', ['-i', '-w', String(process.pid)], { stdio: 'ignore' }); }
  if (!on && caff) { caff.kill(); caff = null; }
}
// stop a session's encoder (end, restart at another spot, or parked ahead of the viewer); its CPU reading goes too:
// the pid can be reused by the next encoder, which would start its first speed window from this one's CPU time
function stopEncoder(s) {
  if (!s.ff) return;
  cpuRead.delete(s.ff.pid);
  try { s.ff.kill('SIGKILL'); } catch (e) { /* gone */ }
  s.ff = null;
}
// ONE end for every session (12-23 reset, owner: "one reset of all per-stream state"): every stop path comes here,
// with its reason. Clears what lived outside the session object for this stream, and marks the session ended so the
// work still running for it (a source lookup, a quality sample, a request waiting for a piece) stops instead of
// restarting an encoder nobody can stop, or reporting a sample of a stream that is gone. Idempotent; it only removes
// the session from the map if the map still holds THIS session (a late call on an old one must not drop its successor).
// Kept across sessions on purpose (measured memory, not leaks): streamPref (per live stream, 20 min: source
// ceiling/preset steps, stops within 3 min, outage blip), vodSlow (video preset, 30 min), TIMES (start-up times),
// guard (network circuit breaker and encoder-start budget), refused (platform refusals, 1-5 min), srcCache (source
// lists, 2 min), srcHint/chHint (addresses the glasses sent), sampleBroken (until restart), lastWarmStart /
// lastStopReport / lastServeReport (rate limits).
function endSession(s, why) {
  if (s.ended) return;
  s.ended = why || 'stopped';
  stopEncoder(s);
  if (sessions.get(s.key) === s) sessions.delete(s.key);
  // a video's start spot is for the session that starts at it: dropped once no session of that video is left
  // (it was kept for ever; set again by every master playlist request)
  const vid = s.key.split('/').slice(1, 3).join('/').toLowerCase();
  if (s.kind === 'vod' && ![...sessions.keys()].some((k) => k.toLowerCase().startsWith('vod/' + vid + '/')) && (vodStartAt.get(vid) || {}).t <= s.started) vodStartAt.delete(vid);
  if (!sessions.size && pendingUpdate) { pendingUpdate = false; setTimeout(updateWhenIdle, 2000); }
  // renamed first (12-23 review, confirmed): a restart on the same key re-creates the same folder at once, and the
  // asynchronous delete of the old one removed the NEW encoder's folder (ffmpeg: 'Failed to open s0.m4s'), restart loop
  const gone = s.dir + '.gone-' + Date.now();
  fs.rename(s.dir, gone, (e) => fs.rm(e ? s.dir : gone, { recursive: true, force: true }, () => {}));
  log('stop', s.key, '(' + s.ended + ')'); keepAwake();
}
// ---------- Quality samples of the real stream (12-19 h, owner: "do you capture some part of the actual pushed stream
// to see if your actions improved the quality?") ----------
// The live encoder also writes its exact input frame (after scale, denoise, sharpening) for frame 60 of every 10th
// piece (the middle of pieces 0, 10, 20...: one PNG every 40 s, a filter branch, no extra decode). Once the piece holding
// it is done, the relay decodes that same frame from the piece it really sent, measures SSIM/PSNR between the two
// (what the compression lost) and reports both pictures (JPEG) to D1 as 'sample': first ~45 s in, then every 5 min.
// Local only (files already on this Mac, nice 15), ~60 KB uploaded per sample. CONF.samples=false turns it off.
let sampleBroken = false, sampleBusy = false, lastStopReport = 0;
const SAMPLE_EVERY = 600, SAMPLE_AT = 60; // frames: every 20 s at 30 fps (12-19 o: was 40 s; ffmpeg writes each one only when the next is picked, so the first came ~44 s in, now ~24 s); the middle of a 4 s piece
function sampleMapArgs(t, preset) {
  const a = videoArgs(t, SEG, true, preset || undefined), i = a.indexOf('-vf'), chain = a[i + 1];
  const per = Math.round(SAMPLE_EVERY * t.fps / 30), at = Math.round(SAMPLE_AT * t.fps / 30);
  a.splice(i, 2);
  return ['-filter_complex', `[0:v:0]${chain},split[v][r];[r]select='eq(mod(n\\,${per})\\,${at})'[rs]`, '-map', '[v]', '-map', '0:a:0?', ...a];
}
function run(args, timeout) {
  return new Promise((res) => {
    const p = spawn('nice', ['-n', '15', 'ffmpeg', '-hide_banner', '-nostdin', ...args], { stdio: ['ignore', 'ignore', 'pipe'] });
    let err = ''; p.stderr.on('data', (d) => { err = (err + d).slice(-4000); });
    const k = setTimeout(() => { try { p.kill('SIGKILL'); } catch (e) { /* gone */ } }, timeout || 20000);
    p.on('exit', (c) => { clearTimeout(k); res({ c, err }); });
    // a failed spawn (ENOENT during a brew upgrade, EAGAIN) emits only 'error': without this the promise never ended
    // and the sample lock stayed taken until the relay restarted (12-25 daily review)
    p.on('error', (e) => { clearTimeout(k); res({ c: -1, err: e.message }); });
  });
}
async function sampleTick(s) {
  // one sample at a time on this Mac (12-23 review: during a level switch two live encoders could compare at once in
  // the same sample folder, mixing up each other's pictures and numbers)
  if (sampleBusy || s.sampling || s.ended || s.kind !== 'live' || !s.tier || s.tier.audio) return;
  let refs; try { refs = fs.readdirSync(s.dir).filter((f) => /^ref_\d+\.png$/.test(f)).map((f) => +f.slice(4, -4)).sort((a, b) => a - b); } catch (e) { return; }
  if (!refs.length) return;
  // 12-19 o: first sample as soon as a picture is ready (~24 s in, was ~48 s), then every 2 min (was 5): the owner zaps
  // between streams (12-19 15:52-15:57: 4 live plays of 12-105 s gave a single sample), so most plays had none
  const due = !s.sampleAt ? true : Date.now() - s.sampleAt >= 120000;
  const i = refs[refs.length - 1], k = i * Math.round(SAMPLE_EVERY / 30 / SEG);
  for (const r of refs) if (r < i) fs.rm(path.join(s.dir, 'ref_' + r + '.png'), () => {});
  if (!due || s.sampled === i) return;
  const piece = path.join(s.dir, 's' + k + '.m4s');
  if (!fs.existsSync(piece) || !fs.existsSync(path.join(s.dir, 's' + (k + 1) + '.m4s'))) return; // not finished yet
  s.sampling = sampleBusy = true; s.sampled = i;
  try {
    const dir = path.join(WORK, 'sample'); fs.mkdirSync(dir, { recursive: true });
    const both = path.join(dir, 'piece.mp4'), ref = path.join(dir, 'ref.png');
    fs.writeFileSync(both, Buffer.concat([fs.readFileSync(path.join(s.dir, 'init.mp4')), fs.readFileSync(piece)]));
    fs.copyFileSync(path.join(s.dir, 'ref_' + i + '.png'), ref);
    const bytes = fs.statSync(piece).size, at = Math.round(SAMPLE_AT * s.tier.fps / 30);
    // the piece starts with an open-GOP keyframe whose leading frames are dropped when it is decoded alone, so the
    // frame index can shift by a few: compare the reference with frames at-8..at+8 and keep the best match
    // one pass (12-23 review: was three ffmpeg runs): SSIM and PSNR of each candidate frame against the reference, and
    // the candidates themselves as pictures (c_1.png = the frame of stats line n:1), so the best match needs no second decode.
    // PSNR in RGB, as before (the old pass compared two PNGs), so its numbers stay comparable with older samples
    const lo = Math.max(0, at - 8), slog = path.join(dir, 'ssim.log'), plog = path.join(dir, 'psnr.log'), qf = (f) => f.replace(/[\\:']/g, '\\$&');
    for (const f of fs.readdirSync(dir)) if (/^(ssim|psnr)\.log$|^c_\d+\.png$/.test(f)) fs.rmSync(path.join(dir, f), { force: true });
    const r = await run(['-loglevel', 'error', '-i', both, '-loop', '1', '-i', ref, '-filter_complex',
      `[0:v:0]select='between(n\\,${lo}\\,${at + 8})',setpts=N/TB/30,split=3[e1][e2][e3];[1:v]setpts=N/TB/30,split[r1][r2];[e1][r1]ssim=stats_file=${qf(slog)}:shortest=1[o1];[e2]format=rgb24[e4];[r2]format=rgb24[r4];[e4][r4]psnr=stats_file=${qf(plog)}:shortest=1[o2]`,
      '-map', '[o1]', '-f', 'null', '-', '-map', '[o2]', '-f', 'null', '-', '-map', '[e3]', '-fps_mode', 'passthrough', '-start_number', '1', path.join(dir, 'c_%d.png')]);
    const stat = (f, re) => (() => { try { return fs.readFileSync(f, 'utf8').trim().split('\n'); } catch (e) { return []; } })()
      .map((l) => ({ n: +((l.match(/n:(\d+)/) || [])[1] || 0), v: (l.match(re) || [])[1] }));
    const rows = stat(slog, /All:([\d.]+)/).map((x) => ({ n: x.n, all: +x.v || 0 }));
    if (!rows.length) throw new Error('compare: ' + r.err.slice(-200));
    const best = rows.reduce((a, b) => (b.all > a.all ? b : a)), enc = path.join(dir, 'c_' + best.n + '.png');
    if (!fs.existsSync(enc)) throw new Error('decode: ' + r.err.slice(-200));
    const pv = (stat(plog, /psnr_avg:([\d.]+|inf)/).find((x) => x.n === best.n) || {}).v;
    const ssim = best.all, psnr = +pv || 0;
    const jpg = async (f) => { const o = f.replace('.png', '.jpg'); for (const q of ['2', '4', '7']) { await run(['-loglevel', 'error', '-y', '-i', f, '-q:v', q, o]); const b = fs.readFileSync(o); if (b.length < 150000) return b.toString('base64'); } return ''; }; // 12-19 m: was q 4 and < 45 KB, so detailed frames came without pictures
    const encJ = await jpg(enc), refJ = await jpg(ref);
    if (s.ended) throw new Error('stream ended while comparing'); // no sample of a stream that is gone
    s.sampleAt = Date.now();
    report('sample', { key: s.key, tier: s.tierName, piece: k, at: Math.round((Date.now() - s.started) / 1000), ssim, psnr,
      kbps: Math.round(bytes * 8 / SEG / 1000), bytes, rc: s.rc, src: s.srcInfo, w: s.tier.w, h: s.tier.h, fps: s.tier.fps, vb: s.tier.vb, jpg: encJ, ref: refJ });
    log('quality sample', s.tierName, 'piece', k, 'SSIM', ssim, 'PSNR', psnr);
  } catch (e) { log('quality sample failed:', e.message); }
  s.sampling = sampleBusy = false;
}
setInterval(() => { for (const s of sessions.values()) sampleTick(s); }, 5000);
// unused pieces of work stop after 45 s; a live level the player has left (another level of the same channel is
// in use) stops after 12 s, so the Mac never downloads two sources of one stream for long
setInterval(() => {
  const now = Date.now();
  for (const s of [...sessions.values()]) {
    const idle = now - s.used;
    // videos too (12-15): a level the player left kept encoding ahead for 45 s, two sources on the Mac's network
    const replaced = [...sessions.values()].some((o) => o !== s && o.kind === s.kind && o.key.slice(0, o.key.lastIndexOf('/')) === s.key.slice(0, s.key.lastIndexOf('/')) && o.used > s.used);
    if (idle > 45000 || (replaced && idle > 12000)) endSession(s, replaced && idle <= 45000 ? 'level left' : 'unused');
    else bigCheck(s);
  }
}, 3000);
// A live encoder on a big source must keep real time: measured over 10+ s windows from 20 s after its start (the
// first seconds read the 3 pieces behind live faster than real time). Below 0.92x in two windows in a row, the cause
// is measured (CPU seconds ffmpeg used in the window, Mac load): CPU-bound -> a faster x265 preset, same source;
// otherwise the download is starving it -> this stream's source one rung lower. Restart right away (the glasses'
// next request starts it; hls.js retries meanwhile). Each step is reported ('big-source-step').
function stepDown(s, why, cause, extra) {
  const p = prefOf(s.key), from = { h: s.srcInfo && s.srcInfo.h, preset: p.preset || 'normal' };
  if (cause === 'cpu' && p.preset !== 'veryfast') p.preset = 'veryfast';
  else p.capH = (s.srcInfo && s.srcInfo.h > 720) ? 720 : 480;
  p.downAt = Date.now(); p.stops = [];
  log('big source: ' + why + ' (' + cause + '): ' + (cause === 'cpu' && p.capH === from.h ? 'preset ' + from.preset + ' -> ' + p.preset : 'source ' + from.h + 'p -> ' + p.capH + 'p max') + ' for this stream');
  report('big-source-step', { key: s.key, why: String(why).slice(0, 200), cause, from, to: { capH: p.capH, preset: p.preset || 'normal' }, src: s.srcInfo, upSec: Math.round((Date.now() - s.started) / 1000), ...extra });
}
// One speed meter for the encoders (12-23 review): seconds of output made and CPU seconds ffmpeg used over a window
// of at least minMs. Returns null until a window is complete; a new encoder starts a new window (and drops what the
// caller kept in the slot, like bigCheck's count of slow windows). The CPU reading comes from cpuSecOf, which runs
// 'ps' in the background (12-23 s: it was the last synchronous child process on the streaming path, blocking every
// stream while it ran); cores = CPU seconds between two readings / the time between those readings.
function speedMeter(s, slot, encOf, minMs) {
  const now = Date.now(), m = s[slot], cpu = cpuSecOf(s.ff.pid), same = m && m.ff === s.ff;
  if (same && !m.cpu && cpu) m.cpu = cpu; // the window's first reading arrived after it started
  if (same && now - m.at < minMs) return null;
  const enc = encOf();
  s[slot] = { ...(same ? m : {}), ff: s.ff, at: now, enc, cpu };
  if (!same) return null;
  const wall = (now - m.at) / 1000;
  const cores = m.cpu && cpu && cpu.at > m.cpu.at ? (cpu.sec - m.cpu.sec) / ((cpu.at - m.cpu.at) / 1000) : NaN;
  return { wall, enc, speed: (enc - m.enc) / wall, cores };
}
function livePieces(s) { // highest piece number written so far (+1), from the files themselves
  let n = 0; try { for (const f of fs.readdirSync(s.dir)) { const m = /^s(\d+)\.m4s$/.exec(f); if (m && +m[1] + 1 > n) n = +m[1] + 1; } } catch (e) { /* gone */ }
  return n;
}
function bigCheck(s) {
  if (s.kind !== 'live' || !s.ff || !s.srcInfo || !(s.srcInfo.h > 480) || Date.now() - (s.spawnedAt || s.started) < 20000) return;
  // 12-19 m: speed = pieces really written (s<N>.m4s) x 4 s, over >= 20 s windows. Relay l read ffmpeg's progress
  // out_time, which with the quality-sample output only moves when a sample frame is written (every 40 s): it read
  // '0.00x' while pieces kept coming (reports 611/615), restarted a healthy encoder twice and stepped 1080 -> 480.
  const w = speedMeter(s, 'bigMark', () => livePieces(s) * SEG, 20000);
  if (!w) return;
  const now = Date.now(), { speed, cores } = w, b = s.bigMark;
  b.minSp = Math.min(speed, b.slow ? b.minSp : 9); b.slow = speed < 0.75 ? (b.slow || 0) + 1 : 0;
  if (b.slow < 2) return;
  const load = os.loadavg()[0], ncpu = os.cpus().length;
  const cause = cores >= 2.5 || load >= ncpu * 0.85 ? 'cpu' : 'download';
  // 12-19 n: an outage is not a capacity limit. Report 624 (15:17:50 Paris): the 1080p encoder ran fine for 63 s, then
  // read 0.19x with the CPU idle (0.04 core) right when the owner cut his VPN; it was stepped to 720p for 20 min. Now
  // a near-stop (< 0.4x) with an idle CPU restarts on the SAME source the first time; a second one within 3 min (or a
  // steady 0.4-0.75x, which is a source too big for the download) steps down as before.
  const p = prefOf(s.key);
  if (cause === 'download' && b.minSp < 0.4 && !(p.blipAt && now - p.blipAt < 180000)) {
    p.blipAt = now;
    log('big source: encoder at ' + speed.toFixed(2) + 'x with the CPU idle (network outage?): restart on the same ' + s.srcInfo.h + 'p source');
    report('big-source-retry', { key: s.key, speed: +speed.toFixed(2), ffCores: +cores.toFixed(2), src: s.srcInfo, upSec: Math.round((now - s.started) / 1000) });
    endSession(s, 'big source retry'); return;
  }
  stepDown(s, 'encoder at ' + speed.toFixed(2) + 'x real time', cause, { speed: +speed.toFixed(2), ffCores: +cores.toFixed(2), load1: +load.toFixed(2), cores: ncpu });
  endSession(s, 'big source step');
}


function ffmpeg(args, s, piped) {
  const p = spawn('ffmpeg', ['-hide_banner', '-loglevel', 'error', ...(piped ? [] : ['-nostdin']), ...args], { stdio: [piped ? 'pipe' : 'ignore', 'ignore', 'pipe'] });
  p.stderr.on('data', (d) => { s.err = String(d).slice(-300); });
  p.on('exit', (c) => { cpuRead.delete(p.pid); if (s.ff === p) { s.ff = null; s.exited = c; } });
  // 12-25 daily review: a spawn that fails emits 'error' and never 'exit', so s.ff stayed a dead process: the
  // session looked alive for ever and every request waited 8 s for a 503
  p.on('error', (e) => { s.err = String(e.message); if (s.ff === p) { s.ff = null; s.exited = -1; } });
  return p;
}
const audioMap = ['-map', '0:v:0', '-map', '0:a:0?'];
// what to encode for a tier: video + sound, or sound only
const mapArgs = (t, gopSec, live, preset) => (t.audio ? ['-map', '0:a:0', '-vn'] : [...audioMap, ...videoArgs(t, gopSec, live, preset)]);
// decode the source with the Mac's video hardware (leaves the processor free for the encoder and your browser)
const HW = process.platform === 'darwin' ? ['-hwaccel', 'videotoolbox'] : [];
// what ffmpeg may open for a SOURCE (12-24 security review): sources are https only; a playlist served from an address the
// glasses passed (any *.cloudfront.net is accepted) could otherwise point ffmpeg at file: (the Mac's files) or plain-http
// hosts on the Mac's local network. The test mode (--no-tunnel, local test server) also allows http.
const SRC_PROTO = ['-protocol_whitelist', 'https,tls,tcp,crypto' + (NO_TUNNEL ? ',http' : '')];
function hlsOut(s, extra) {
  return ['-f', 'hls', '-hls_time', String(SEG), '-hls_segment_type', 'fmp4', '-hls_fmp4_init_filename', 'init.mp4',
    '-hls_segment_filename', path.join(s.dir, 's%d.m4s'), ...extra, path.join(s.dir, 'enc.m3u8')];
}

// ---------- Low-delay pieces (12-26 daily, roadmap 'Low-delay relay') ----------
// ffmpeg writes each 4 s piece as ONE moof+mdat, so the glasses can show nothing until the whole piece has arrived
// (start report 1184: the first piece took 3.6 s of a 12.4 s start). Served pieces are re-cut into ~1 s moof+mdat
// fragments (same samples, same bytes, same timing); the app's player (progressive) shows the first second as soon
// as it is in. Anything unexpected in a piece: it is served unchanged.
const SPLIT_SEC = 1;
const splitN = { cut: 0, same: 0, why: '' }; // shown in /health: pieces re-cut / served unchanged (and the last reason)
const timescales = new Map(); // init.mp4 path -> { mtime, tracks: Map(trackId -> { ts, video }) }
function boxes(b, from, to) {
  const out = [];
  for (let i = from; i + 8 <= to;) {
    let n = b.readUInt32BE(i); const t = b.toString('latin1', i + 4, i + 8);
    if (n === 1 || n < 8 || i + n > to) return null; // 64-bit or broken sizes: not for us
    out.push({ t, s: i, e: i + n }); i += n;
  }
  return out;
}
function initTracks(file) {
  let st; try { st = fs.statSync(file); } catch (e) { return null; }
  const c = timescales.get(file); if (c && c.mtime === st.mtimeMs) return c.tracks;
  const b = fs.readFileSync(file), tracks = new Map();
  const moov = (boxes(b, 0, b.length) || []).find((x) => x.t === 'moov'); if (!moov) return null;
  for (const tr of boxes(b, moov.s + 8, moov.e) || []) {
    if (tr.t !== 'trak') continue;
    const kids = boxes(b, tr.s + 8, tr.e) || [], tkhd = kids.find((x) => x.t === 'tkhd'), mdia = kids.find((x) => x.t === 'mdia');
    if (!tkhd || !mdia) continue;
    const id = b.readUInt32BE(tkhd.s + 8 + (b[tkhd.s + 8] === 1 ? 20 : 12));
    const mk = boxes(b, mdia.s + 8, mdia.e) || [], mdhd = mk.find((x) => x.t === 'mdhd'), hdlr = mk.find((x) => x.t === 'hdlr');
    if (!mdhd || !hdlr) continue;
    tracks.set(id, { ts: b.readUInt32BE(mdhd.s + 8 + (b[mdhd.s + 8] === 1 ? 20 : 12)), video: b.toString('latin1', hdlr.s + 16, hdlr.s + 20) === 'vide' });
  }
  if (timescales.size > 8) timescales.delete(timescales.keys().next().value);
  timescales.set(file, { mtime: st.mtimeMs, tracks });
  return tracks;
}
function splitPiece(buf, initFile) {
  if (CONF.splitPieces === false) return buf;
  const out = cutPiece(buf, initFile);
  if (out !== buf) splitN.cut++; else splitN.same++;
  return out;
}
function cutPiece(buf, initFile) {
  try {
    const tracks = initTracks(initFile); if (!tracks) return buf;
    const top = boxes(buf, 0, buf.length); if (!top) return buf;
    const moofs = top.filter((x) => x.t === 'moof'), mdat = top.find((x) => x.t === 'mdat');
    if (moofs.length !== 1 || !mdat || top.some((x) => !/^(styp|sidx|moof|mdat)$/.test(x.t))) return buf;
    const moof = moofs[0], kids = boxes(buf, moof.s + 8, moof.e); if (!kids || kids[0].t !== 'mfhd') return buf;
    const trafs = [];
    for (const tf of kids.slice(1)) {
      if (tf.t !== 'traf') return buf;
      const tk = boxes(buf, tf.s + 8, tf.e); if (!tk || tk.length !== 3 || tk[0].t !== 'tfhd' || tk[1].t !== 'tfdt' || tk[2].t !== 'trun') return buf;
      const [hd, dt, rn] = tk, hf = buf.readUInt32BE(hd.s + 8) & 0xffffff, id = buf.readUInt32BE(hd.s + 12);
      if ((hf & 0x1) || !(hf & 0x20000) || !tracks.has(id)) return buf; // only offsets from the moof's start
      let o = hd.s + 16; if (hf & 0x2) o += 4;
      const defDur = hf & 0x8 ? buf.readUInt32BE(o) : -1; if (hf & 0x8) o += 4;
      const defSize = hf & 0x10 ? buf.readUInt32BE(o) : -1;
      const v1 = buf[dt.s + 8] === 1, base = v1 ? Number(buf.readBigUInt64BE(dt.s + 12)) : buf.readUInt32BE(dt.s + 12);
      const rv = buf[rn.s + 8], rf = buf.readUInt32BE(rn.s + 8) & 0xffffff, n = buf.readUInt32BE(rn.s + 12);
      if (!(rf & 0x1)) return buf;
      let p = rn.s + 16; const off = buf.readInt32BE(p); p += 4;
      const first = rf & 0x4 ? buf.readUInt32BE(p) : null; if (rf & 0x4) p += 4;
      const per = ((rf & 0x100) ? 4 : 0) + ((rf & 0x200) ? 4 : 0) + ((rf & 0x400) ? 4 : 0) + ((rf & 0x800) ? 4 : 0);
      if (p + n * per !== rn.e) return buf;
      const smp = [];
      let at = moof.s + off, t = 0;
      for (let i = 0; i < n; i++) {
        let q = p + i * per; const d = rf & 0x100 ? buf.readUInt32BE(q) : defDur; if (rf & 0x100) q += 4;
        const sz = rf & 0x200 ? buf.readUInt32BE(q) : defSize;
        if (d < 0 || sz < 0) return buf;
        smp.push({ t, d, at, sz, raw: buf.subarray(p + i * per, p + (i + 1) * per) }); t += d; at += sz;
      }
      trafs.push({ id, info: tracks.get(id), hd: buf.subarray(hd.s, hd.e), base, rv, rf, first, smp });
    }
    // every sample inside the mdat, one track after the other, nothing left over
    let pos = mdat.s + 8;
    for (const tr of trafs) { if (!tr.smp.length || tr.smp[0].at !== pos) return buf; pos = tr.smp[tr.smp.length - 1].at + tr.smp[tr.smp.length - 1].sz; }
    if (pos !== mdat.e) return buf;
    const vid = trafs.find((x) => x.info.video); if (!vid) return buf; // sound only: tiny pieces, nothing to gain
    // cut times (seconds from the piece's start) at every SPLIT_SEC of video
    const vEnd = vid.smp[vid.smp.length - 1].t + vid.smp[vid.smp.length - 1].d, vts = vid.info.ts;
    const parts = Math.round(vEnd / vts / SPLIT_SEC); if (parts < 2) return buf;
    const cuts = []; for (let k = 1; k < parts; k++) cuts.push(vEnd / vts * k / parts);
    const groups = (tr) => { const g = [[]]; let c = 0; for (const x of tr.smp) { while (c < cuts.length && x.t / tr.info.ts >= cuts[c] - 1e-9) { g.push([]); c++; } g[g.length - 1].push(x); } while (g.length < parts) g.push([]); return g; };
    const per = trafs.map(groups);
    const out = [];
    for (const x of top) if (x.t === 'styp') out.push(buf.subarray(x.s, x.e));
    const mfhd = buf.subarray(kids[0].s, kids[0].e);
    for (let k = 0; k < parts; k++) {
      const use = trafs.map((tr, i) => ({ tr, g: per[i][k] })).filter((x) => x.g.length);
      if (!use.length) continue;
      const trafLen = use.map(({ tr, g }) => 8 + tr.hd.length + 20 + 16 + (tr.rf & 0x4 && k === 0 ? 4 : 0) + g.length * g[0].raw.length + 4);
      const moofLen = 8 + mfhd.length + trafLen.reduce((a, b) => a + b, 0);
      const mf = Buffer.alloc(moofLen); let w = 0;
      mf.writeUInt32BE(moofLen, w); mf.write('moof', w + 4, 'latin1'); w += 8; mfhd.copy(mf, w); w += mfhd.length;
      let dataAt = moofLen + 8;
      use.forEach(({ tr, g }, i) => {
        const firstFlag = tr.rf & 0x4 && k === 0;
        mf.writeUInt32BE(trafLen[i], w); mf.write('traf', w + 4, 'latin1'); w += 8;
        tr.hd.copy(mf, w); w += tr.hd.length;
        mf.writeUInt32BE(20, w); mf.write('tfdt', w + 4, 'latin1'); mf.writeUInt32BE(0x01000000, w + 8); mf.writeBigUInt64BE(BigInt(tr.base + g[0].t), w + 12); w += 20;
        const rl = 16 + (firstFlag ? 4 : 0) + 4 + g.length * g[0].raw.length;
        mf.writeUInt32BE(rl, w); mf.write('trun', w + 4, 'latin1'); mf.writeUInt32BE(((tr.rv << 24) | (firstFlag ? tr.rf : tr.rf & ~0x4)) >>> 0, w + 8); mf.writeUInt32BE(g.length, w + 12); w += 16;
        mf.writeInt32BE(dataAt, w); w += 4;
        if (firstFlag) { mf.writeUInt32BE(tr.first, w); w += 4; }
        for (const x of g) { x.raw.copy(mf, w); w += x.raw.length; }
        dataAt += g.reduce((a, x) => a + x.sz, 0);
      });
      if (w !== moofLen) return buf;
      const dl = dataAt - moofLen, md = Buffer.alloc(8); md.writeUInt32BE(dl, 0); md.write('mdat', 4, 'latin1');
      out.push(mf, md); for (const { g } of use) out.push(buf.subarray(g[0].at, g[g.length - 1].at + g[g.length - 1].sz));
    }
    return Buffer.concat(out);
  } catch (e) { splitN.why = String(e.message).slice(0, 80); return buf; }
}

// ---------- Network guard: the relay must never be what breaks the Mac's connection ----------
// Hard limits while streaming: one source download at a time (two for a few seconds during a level switch),
// sources capped at ~2.5 Mb/s, at most 6 encoder starts a minute, and a circuit breaker: when sources fail
// twice in a row (VPN or network trouble) the relay stops ALL its downloads and waits 30 s, then 1, 2, 4...
// up to 10 minutes before trying again, only once this Mac is online. Before, a broken network made the
// glasses' requests restart the encoder every few seconds, piling more traffic onto a struggling VPN.
const guard = { fails: 0, until: 0, wait: 30000, starts: [] };
// 12-19 i (owner: "auto recovery, not a blind timer"): a pause ends early when the glasses ask again, 10 s or more
// after it began, and this Mac reaches the StreamLens server (one tiny /ping, at most every 10 s): the next start
// tries the source once; if it fails again the pause comes back, doubled (at most 2 min, was 10).
async function guardGate() { await guardRecover(); guardCheck(); } // before a start: lift a pause early if online, then check it
async function guardRecover() {
  const now = Date.now();
  if (now >= guard.until || now - guard.from < 10000 || now - (guard.probe || 0) < 10000) return;
  guard.probe = now;
  if (await online()) { log('network guard: the Mac is online again, pause lifted after ' + Math.round((Date.now() - guard.from) / 1000) + ' s'); guard.until = 0; guard.fails = 1; }
}
function guardCheck() {
  const now = Date.now();
  if (now < guard.until) throw new Error('network trouble on the Mac: relay paused for ' + Math.ceil((guard.until - now) / 1000) + ' s');
  guard.starts = guard.starts.filter((t) => now - t < 60000);
  if (guard.starts.length >= 6) throw new Error('too many restarts: relay waiting a minute');
  guard.starts.push(now);
}
async function guardFail(why) {
  // only network-type failures count: Kick or Twitch refusing a request (4xx) is not network trouble
  // (not a port: ffmpeg's 'Connection to tcp://…:443 failed' is network trouble, it read as a 4xx and never counted)
  if (/(?<!:)\b4\d\d\b/.test(String(why)) && !/\b5\d\d\b.*fetch failed/.test(String(why))) return;
  guard.fails++;
  if (guard.fails < 2 && (await online())) return;
  for (const s of [...sessions.values()]) endSession(s, 'network guard');
  guard.until = Date.now() + guard.wait; guard.from = Date.now();
  log('network guard: sources failing (' + String(why).slice(0, 80) + '): all downloads stopped for ' + Math.round(guard.wait / 1000) + ' s');
  report('guard', { why: String(why).slice(0, 200), pauseSec: Math.round(guard.wait / 1000) });
  guard.wait = Math.min(120000, guard.wait * 2); guard.fails = 0;
}
// A source the platform REFUSED (Kick/Twitch 4xx: bot wall, subscribers only, offline) is remembered for a while
// (live 1 min, videos 5 min): the glasses' retries get the same answer at once instead of asking Kick or Twitch
// again from this Mac. 12-16 13:16-13:24 UTC: one refused Kick video = ~40 Kick requests from the Mac in 8 min, and
// the failed starts used up the encoder-start budget ('too many restarts' x16).
const refused = new Map();
function refusedCheck(kind, pf, id) {
  const r = refused.get(`${kind}/${pf}/${id}`.toLowerCase());
  if (r && Date.now() < r.until) throw new Error(r.msg + ' (remembered, asking again in ' + Math.ceil((r.until - Date.now()) / 1000) + ' s)');
}
function refusedNote(kind, pf, id, e) {
  const msg = String((e && e.message) || e);
  if (!/\b(40[1-4]|410|451)\b|subscribers only|no address|offline/i.test(msg) || /fetch failed|timeout|aborted|network/i.test(msg)) return;
  refused.set(`${kind}/${pf}/${id}`.toLowerCase(), { until: Date.now() + (kind === 'live' ? 60000 : 300000), msg });
  for (const [k, v] of refused) if (Date.now() > v.until) refused.delete(k);
}
// A prewarm (the glasses' card focused 1.5 s, request marked &warm=1) may start an encoder only while the start
// budget is mostly unused and not more often than every 15 s, so scrolling past cards can never use up the starts
// the real play needs (12-16 08:43-08:44: 5 prewarmed channels in 16 s, then 'too many restarts').
let lastWarmStart = 0;
function warmAllowed() {
  const now = Date.now();
  if (now < guard.until || now - lastWarmStart < 15000 || guard.starts.filter((t) => now - t < 60000).length >= 3) return false;
  lastWarmStart = now; return true;
}
function guardOk() { if (guard.fails || guard.wait > 30000) { guard.fails = 0; guard.wait = 30000; } }
// How far behind live a live encoder starts: ~20 s of source, the reserve the player is tuned for (relayLiveSyncPieces 5
// x 4 s). 12-21: it started 3 source pieces back (6 s on Twitch, 3 s on Kick's 1 s pieces), so a new stream had one
// piece to play and the next ones came in real time: the reserve could never form. Today's owner sessions (reports
// 680-803): 16 of 18 pauses fell in the first report after a start, 4.9 per 10 min there against 0.4 later. The encoder
// runs faster than real time, so the older pieces are ready seconds after the first one, which comes just as soon.
// Twitch pieces are 2 s; Kick's vary (1 s or 2 s and more): counted from its list (one small request, 1.5 s limit).
// Same source, still one at a time: only the first seconds download more. A shorter list starts at its first piece.
const LIVE_BACK = 20;
// an encoder error that comes from the source download (network), not from the encoder itself
// 'fetch failed' (12-25 e daily review): Node's own message for a dropped VPN / DNS / reset in the relay's own downloads
// (the video feed): it never tripped the circuit breaker, so a network drop during a video restarted downloads unchecked
const NET_ERR = /http|tcp|tls|ssl|connection|timed? ?out|input\/output|i\/o error|server returned|resolve|network|end of file|fetch failed/i;
async function liveBack(pf, src) {
  if (pf !== 'kk') return LIVE_BACK / 2;
  try {
    const r = await fetch(src, { headers: { 'User-Agent': 'StreamLens-relay' }, signal: AbortSignal.timeout(1500) });
    const d = r.ok ? [...(await r.text()).matchAll(/#EXTINF:([\d.]+)/g)].map((m) => +m[1]) : [];
    let n = 0, t = 0; while (n < d.length && t < LIVE_BACK - 0.5) t += d[d.length - 1 - n++];
    return Math.max(3, n);
  } catch (e) { return 3; }
}
// a start whose session was stopped or replaced while its source was looked up must not start an encoder
function stillWanted(key, s) { if (s.ended || paused || sessions.get(key) !== s) throw new Error(paused ? 'relay resting' : 'stream replaced while starting'); }
async function liveSession(pf, id, tierName) {
  const key = `live/${pf}/${id}/${tierName}`;
  let s = sessions.get(key);
  // (a start still looking up its source is kept too: a retry 5+ s into a slow lookup restarted it, a second
  // Twitch/Kick lookup from this Mac and one more encoder start counted)
  if (s && (s.ff || s.phase === 'source' || Date.now() - s.started < 5000)) { s.used = Date.now(); return s; }
  if (s) {
    endSession(s, s.exited !== undefined ? 'encoder stopped' : 'restart');
    if (s.exited !== undefined) {
      // 12-19 i: say why (14:37: a live encoder stopped ~1 min in, no reason recorded). Encoders with the quality
      // sample output: samples off until the relay restarts, in case that output is what stopped it.
      const err = String(s.err || '').trim();
      // samples off only when the stop looks like the sample output itself (12-23 review: any stop, a VPN blip
      // included, turned them off for days)
      if (s.smp && !NET_ERR.test(err) && /fps_mode|image2|png|ref_|Unrecognized|filter|split|select/i.test(err)) sampleBroken = true;
      // a big source whose encoder stopped: its download failing, or a second stop within 3 min -> one rung lower
      if (s.srcInfo && s.srcInfo.h > 480) {
        const p = prefOf(key); p.stops = p.stops.filter((t) => Date.now() - t < 180000).concat(Date.now());
        const net = NET_ERR.test(err);
        // 12-19 n: one stop (even a download error: the owner's VPN cut at 15:17 looked like one) restarts on the same
        // source; only a second stop within 3 min steps down
        if (p.stops.length >= 2) stepDown(s, 'encoder stopped twice in 3 min: ' + (err || s.exited), net ? 'download' : 'stops');
      }
      if (Date.now() - lastStopReport > 60000) { lastStopReport = Date.now(); report('encoder-stop', { key, exit: s.exited, err: err.slice(-300), upSec: Math.round((Date.now() - s.started) / 1000), samples: !!s.smp, log: logTail(30) }); }
      log('live encoder stopped (' + s.exited + '): ' + (err || 'no message') + (s.smp && sampleBroken ? ' (quality samples now off)' : ''));
      // only a source download failing is network trouble; an encoder that stopped for another reason just restarts
      if (NET_ERR.test(err)) await guardFail('encoder stopped: ' + err);
    }
  }
  refusedCheck('live', pf, id);
  await guardGate();
  // gone to rest during the awaits above (leave timer, mode off): never start a download then (12-25 daily review)
  if (paused) throw new Error('relay resting');
  // 4: another request started this stream during those awaits: use it (12-25 daily review: overwriting it left its
  // encoder untracked and deleted its folder, two sources for a moment)
  { const cur = sessions.get(key); if (cur && !cur.ended && cur !== s) { cur.used = Date.now(); return cur; } }
  // switching streams: stop every other stream right away, videos too (12-18 13:04-13:05: a prewarmed Twitch video
  // kept encoding while a Kick live started, two sources + two encoders, the live took 19 s and fell back to direct);
  // never more than 2 encoders (level switch)
  for (const o of [...sessions.values()]) if (!o.key.startsWith(`live/${pf}/${id}/`)) endSession(o, 'other stream');
  const live = [...sessions.values()].filter((o) => o.kind === 'live').sort((a, b) => a.used - b.used);
  while (live.length >= 2) endSession(live.shift(), 'third level');
  const tier = TIERS[tierName];
  s = { key, kind: 'live', dir: path.join(WORK, key.replace(/\//g, '_')), used: Date.now(), started: Date.now() };
  fs.rmSync(s.dir, { recursive: true, force: true }); fs.mkdirSync(s.dir, { recursive: true });
  sessions.set(key, s); keepAwake();
  s.phase = 'source'; const t0 = Date.now();
  let src;
  const pref = prefOf(key);
  // 12-19 n: a step down is not for good: 5 min after it, the next start of this stream (level change, reload)
  // tries one rung better again (preset first, then source 480 -> 720 -> 1080), reported 'big-source-up'; if it is
  // measured too heavy again, bigCheck steps it back down
  if (tier.big && pref.downAt && Date.now() - pref.downAt > 300000 && (pref.preset || pref.capH < 1080)) {
    const from = { capH: pref.capH, preset: pref.preset || 'normal' };
    if (pref.preset) pref.preset = ''; else pref.capH = pref.capH < 720 ? 720 : 1080;
    pref.downAt = pref.preset || pref.capH < 1080 ? Date.now() : 0;
    log('big source: trying better again for ' + key + ': ' + JSON.stringify(from) + ' -> ' + pref.capH + 'p ' + (pref.preset || 'normal'));
    report('big-source-up', { key, from, to: { capH: pref.capH, preset: pref.preset || 'normal' } });
  }
  try { src = await sourceVariant('live', pf, id, { ...tier, capH: pref.capH }); } catch (e) { endSession(s, 'source failed'); refusedNote('live', pf, id, e); await guardFail(e.message); throw e; }
  // the source's height and Twitch bandwidth, for the big-source checks and the quality samples (audio: none)
  const srcInfo = tier.audio ? null : { h: src.h, bw: src.bw }; src = src.u;
  const back = await liveBack(pf, src);
  // left or replaced while the source was looked up: starting now would leave an encoder nobody can stop
  stillWanted(key, s);
  measured('src', (Date.now() - t0) / 1000); s.phase = 'encoding'; s.spawnedAt = Date.now();
  // a stuck connection ends after 10 s instead of hanging (and holding the source) forever
  // one keyframe per 4 s piece (was every 2 s: a second, costly full picture in each piece for no benefit; videos
  // already used 4 s). Same data, the saved bits go to detail: SSIM/PSNR up in every local trial at the lo/hi rates.
  s.src = src; s.srcInfo = srcInfo; s.tier = tier; s.tierName = tierName;
  s.rc = capOn(tier) ? 'crf' + tier.crf + '/cap' + capKbps(tier) : 'rate';
  const smp = !tier.audio && CONF.samples !== false && ENCODER === 'libx265' && !sampleBroken; s.smp = smp;
  s.ff = ffmpeg([...HW, ...SRC_PROTO, '-rw_timeout', '10000000', '-live_start_index', String(-back), '-i', src, ...(smp ? sampleMapArgs(tier, pref.preset) : mapArgs(tier, SEG, true, pref.preset || undefined)), ...audioArgs(tier), '-progress', path.join(s.dir, 'progress.txt'), '-stats_period', '0.5',
    ...hlsOut(s, ['-hls_list_size', '10', '-hls_flags', 'delete_segments+independent_segments+omit_endlist']),
    ...(smp ? ['-map', '[rs]', '-fps_mode', 'passthrough', '-c:v', 'png', '-f', 'image2', '-start_number', '0', path.join(s.dir, 'ref_%d.png')] : [])], s);
  // safety: if this Mac's ffmpeg ends at once with the sample output, samples stay off until the relay restarts
  // (the player's next request starts the encoder again without them)
  if (smp) setTimeout(() => { if (!s.ff && s.exited && !fs.existsSync(path.join(s.dir, 'init.mp4')) && /fps_mode|image2|png|Unrecognized|filter|split|select/i.test(s.err || '')) { sampleBroken = true; log('quality samples off: ' + (s.err || 'encoder stopped')); report('error', { error: 'samples off: ' + String(s.err || '').slice(0, 200) }); } }, 15000);
  log('live', key, ENCODER);
  return s;
}

// Videos: a full-length playlist up front; a piece is encoded when asked for. A jump far away restarts the
// encoder at that spot; pieces keep their real timing, so the player sees one continuous video.
// Videos are encoded with x265 'medium' (best detail per bit) as long as the Mac keeps ahead of the viewer. 12-17: a
// Twitch video at the 'lo' level played with 36 pauses in 15 min although the link had 7x the room: the encoder ran
// at ~0.3-0.5x real time on the busy Mac (pieces came 3-19 s late). Now, when the viewer waits for a piece and the
// encoder runs below 1.1x, it restarts at that piece one preset faster (fast, then veryfast: same size and bit rate,
// a little less detail per bit), remembered for 30 min so the next video starts there. Reported once ('vod-slow').
// 12-18: that alone did not help. After the step to 'veryfast' (14:38 UTC) the same video kept coming at ~0.3x real
// time for 30 min (pieces 8-16 s late, 3-7 pauses every 2 min), exactly as at 'medium' before: the encoder was waiting
// for the source download, not for the CPU (veryfast on 360p runs ~10x on 2 cores). And the check read ffmpeg's
// average speed since its start, so 12 s after a restart the start-up time alone read as '0.379x' and forced a
// second restart. Now the speed is measured over the last 8+ s, together with the CPU time ffmpeg used in that
// window (ps, local): a busy encoder (>= 0.9 core) is CPU-bound -> faster preset as before; an idle one is waiting
// for its download -> no restart and no detail lost, reported once as vod-slow cause 'source' for the daily review.
const VOD_PRESETS = ['medium', 'fast', 'veryfast'];
const vodSlow = { at: 0, preset: VOD_PRESETS[0] };
// CPU seconds used by one process: the latest reading { sec, at } (null until the first answer). Each call starts one
// background 'ps' for the next reading (never two at once for a process); ps prints [[dd-]hh:]mm:ss[.cc].
const cpuRead = new Map();
function cpuSecOf(pid) {
  let c = cpuRead.get(pid);
  if (!c) { c = { sec: NaN, at: 0, busy: false }; cpuRead.set(pid, c); if (cpuRead.size > 16) cpuRead.delete(cpuRead.keys().next().value); }
  if (!c.busy) {
    c.busy = true;
    execFile('ps', ['-o', 'time=', '-p', String(pid)], { encoding: 'utf8', timeout: 2000 }, (err, out) => {
      c.busy = false; if (err) return;
      const t = String(out).trim(), [d, rest] = t.includes('-') ? t.split('-') : ['0', t];
      const sec = rest.split(':').reduce((a, x) => a * 60 + parseFloat(x), 0) + 86400 * +d;
      if (!isNaN(sec)) { c.sec = sec; c.at = Date.now(); }
    });
  }
  return c.at ? { sec: c.sec, at: c.at } : null;
}
function vodSpeedCheck(s, k) {
  if (!s.ff || ENCODER !== 'libx265' || s.tier.audio || Date.now() - s.spawnedAt < 15000) return false;
  const w = speedMeter(s, 'mark', () => progressOf(s).enc, 8000);
  if (!w) return false;
  const now = Date.now(), wall = w.wall, speed = +w.speed.toFixed(2), cores = +w.cores.toFixed(2);
  if (!(w.enc > 0) || speed >= 1.1) return false;
  const load = os.loadavg()[0], ncpu = os.cpus().length;
  const cause = cores >= 0.9 || load >= ncpu * 0.8 || isNaN(cores) ? 'cpu' : 'source';
  const i = VOD_PRESETS.indexOf(s.preset);
  const step = cause === 'cpu' && i >= 0 && i < VOD_PRESETS.length - 1;
  const from = s.preset;
  if (step) { s.preset = VOD_PRESETS[i + 1]; vodSlow.at = now; vodSlow.preset = s.preset; }
  if (step || s.slowCause !== cause) {
    log('video encoder slow (' + speed + 'x over ' + Math.round(wall) + ' s, ffmpeg ' + cores + ' cores, load ' + load.toFixed(1) + ' on ' + ncpu + '): ' +
      (step ? from + ' -> ' + s.preset : cause === 'source' ? 'waiting for the source download, preset kept' : 'already at ' + from));
  }
  if (s.slowCause !== cause) { s.slowCause = cause; report('vod-slow', { key: s.key, cause, speed, ffCores: cores, from, to: s.preset, load1: +load.toFixed(2), cores: ncpu, src: String(s.src || '').split('/')[2] || '', dl: s.ff && s.dl ? s.dl : null }); }
  if (!step) return false;
  try { vodEncodeFrom(s, k); } catch (e) { s.preset = from; throw e; } // refused (guard): keep the preset that is really running
  return true;
}
async function vodSession(pf, id, tierName) {
  const key = `vod/${pf}/${id}/${tierName}`;
  let s = sessions.get(key);
  // a request while the video's playlists are still looked up waits for that lookup (12-23 review: it got an empty
  // playlist, e.g. pressing a video ~1 s after its card prepared it, and an init request started ffmpeg with no source)
  if (s) { s.used = Date.now(); if (s.phase === 'source') await s.ready; return s; }
  refusedCheck('vod', pf, id);
  await guardGate();
  if (paused) throw new Error('relay resting'); // went to rest while waiting (12-25 daily review)
  // two first requests (list + header) both waited in guardGate: the second one replaced the first's session and folder (12-25 e)
  { const cur = sessions.get(key); if (cur && !cur.ended) { cur.used = Date.now(); if (cur.phase === 'source') await cur.ready; return cur; } }
  for (const o of [...sessions.values()]) if (!o.key.startsWith(`vod/${pf}/${id}/`)) endSession(o, 'other stream');
  const tier = TIERS[tierName];
  // a level change (12-25 daily review): the new level starts where the level being watched is, not at the spot the
  // video was opened at. Before, its header request started an encoder at that old spot (a cold first piece the player
  // never used, the level playing parked), then the real piece restarted it: 2 encoder starts per level change.
  const sib = [...sessions.values()].filter((o) => o.kind === 'vod' && o.key.startsWith(`vod/${pf}/${id}/`) && o.from >= 0).sort((a, b) => b.used - a.used)[0];
  s = { key, kind: 'vod', tier, preset: Date.now() - vodSlow.at < 30 * 60000 ? vodSlow.preset : VOD_PRESETS[0], dir: path.join(WORK, key.replace(/\//g, '_')), used: Date.now(), started: Date.now(), from: -1, wanted: sib ? (sib.wanted || sib.from) + 1 : (vodStartAt.get(`${pf}/${id}`.toLowerCase()) || {}).at || 0 };
  fs.rmSync(s.dir, { recursive: true, force: true }); fs.mkdirSync(s.dir, { recursive: true });
  sessions.set(key, s); keepAwake();
  s.phase = 'source'; const t0 = Date.now();
  s.ready = (async () => {
    try { s.src = (await sourceVariant('vod', pf, id, { ...tier, big: false })).u; /* videos read at 2.5x: keep the small source */ const mp = await mediaPlaylist(s.src); s.dur = mp.dur; s.segs = CONF.vodFeed === false ? null : mp.segs; } catch (e) { endSession(s, 'source failed'); refusedNote('vod', pf, id, e); await guardFail(e.message); throw e; }
    // left or replaced while the source was looked up (another stream started): no encoder for it
    stillWanted(key, s);
    measured('src', (Date.now() - t0) / 1000); s.phase = 'encoding';
    s.count = Math.ceil(s.dur / SEG);
    log('vod', key, Math.round(s.dur / 60) + ' min', ENCODER);
  })();
  await s.ready;
  return s;
}
function vodEncodeFrom(s, k) {
  if (s.ended) return; // ended while its request waited (another stream, guard, rest): no encoder nobody can stop
  guardCheck(); // 12-23 review: video restarts skipped the network guard (no start limit, no pause): each one is a new download
  stopEncoder(s);
  // 12-24 g (daily): one source download per video. When the glasses change level, the level they left kept encoding
  // (and downloading its own copy of the source at 2.5x) until its 12 s 'level left' timeout: relay.log 08:56:50-08:57:01
  // had hin and maxn of the same video running together, and report 961 measured load 6.85 (vod-slow 'cpu') then.
  // Its pieces already made stay served; it is parked like an encoder far ahead, and restarts if asked again.
  for (const o of sessions.values()) if (o !== s && o.kind === 'vod' && o.ff && !o.waiting && o.key.slice(0, o.key.lastIndexOf('/')) === s.key.slice(0, s.key.lastIndexOf('/'))) { stopEncoder(o); o.parked = true; log('park', o.key, '(level changed)'); }
  s.from = k; s.exited = undefined; s.spawnedAt = Date.now(); s.firstDone = false; s.parked = false;
  try { fs.unlinkSync(path.join(s.dir, 'progress.txt')); } catch (e) { /* none */ }
  // the old encoder's list too (12-25 daily review): after a jump back it still said 'made up to piece 230', so the
  // first new piece looked 60+ pieces behind and the encoder that had just started was parked at once
  try { fs.unlinkSync(path.join(s.dir, 'enc.m3u8')); } catch (e) { /* none */ }
  const t0 = k * SEG;
  // the source: pieces this Mac downloads itself, 3 at a time, fed to ffmpeg in order (vodFeed); else ffmpeg's own reader
  let i0 = -1; if (s.segs) { i0 = s.segs.findIndex((x) => x.t + x.d > t0); if (i0 < 0) i0 = s.segs.length - 1; }
  const input = i0 >= 0 ? ['-f', 'mpegts', '-ss', (t0 - s.segs[i0].t).toFixed(3), '-i', 'pipe:0'] : [...SRC_PROTO, '-rw_timeout', '10000000', '-ss', String(t0), '-i', s.src];
  // read the source a bit faster than real time so a reserve builds up, without racing hours ahead
  s.ff = ffmpeg([...HW, '-readrate', '2.5', '-readrate_initial_burst', '30', ...input, ...mapArgs(s.tier, undefined, false, s.preset), '-progress', path.join(s.dir, 'progress.txt'), '-stats_period', '0.5',
    ...(s.tier.audio ? [] : ['-force_key_frames', `expr:gte(t,n_forced*${SEG})`]), '-output_ts_offset', String(t0),
    ...audioArgs(s.tier),
    ...hlsOut(s, ['-start_number', String(k), '-hls_playlist_type', 'event', '-hls_flags', 'independent_segments',
      '-hls_segment_options', 'movflags=+frag_discont'])], s, i0 >= 0); // pieces keep their real position in the video
  if (i0 >= 0) vodFeed(s, s.ff, i0);
  log('encode', s.key, 'from', Math.round(t0) + 's', s.preset, i0 >= 0 ? '(own download)' : '');
}
// 12-24 h (owner: 'make the Mac's video download faster'): 17 'vod-slow' reports (951-1000) had the video encoder
// waiting for its source at 0.3-1.0x real time with ffmpeg using 0.1-0.8 core, so the download, not the processor, was
// the limit. ffmpeg's playlist reader fetches the video's 10 s pieces one after the other on one connection, each
// request only once the previous piece is read: through the Mac's VPN every piece paid a full round trip and a cold
// transfer. Now this Mac downloads the pieces itself, up to 3 at once (the one ffmpeg needs + the next 2), and writes
// them to ffmpeg in order (MPEG-TS pieces join end to end). Still one source per video at the same 2.5x reading pace
// (ffmpeg's -readrate holds the pipe, so at most ~3 pieces, ~30 s of source, wait ahead); a failed piece is tried twice
// more after 1 s and 3 s; a piece the CDN answers 4xx for is then skipped like ffmpeg's reader did (at most 2 per encoder,
// none before a first piece came: an expired address fails instead), any other failure stops the encoder with the error (the network guard counts it, the glasses' next
// request restarts it). Speeds go into the vod-slow report (dl) so the next review sees what the download did.
// Lab (local fake Twitch video, each connection limited to 16 s per 10 s piece + 0.4 s round trip): ffmpeg's reader made
// 72 s of video in 121 s (0.59x, one piece after the other, like the Mac's 0.3-1.0x), this downloader in 57 s (1.26x),
// same pieces and timing (piece 13 starts at 52.0 s in both). CONF.vodFeed=false goes back to ffmpeg's reader.
const FEED_PAR = 3;
function vodFeed(s, p, i0) {
  const ac = new AbortController(), st = { kbps: 0, segs: 0, waitS: 0, skipped: 0, from: i0 };
  s.dl = st; let bytes = 0, ms = 0;
  p.on('exit', () => ac.abort()); p.on('error', () => ac.abort()); // an ffmpeg that never started emits no 'exit'
  p.stdin.on('error', () => { /* ffmpeg gone */ });
  const get = async (i) => {
    for (let a = 0; ; a++) {
      try {
        const t = Date.now(), r = await fetch(s.segs[i].u, { headers: { 'User-Agent': 'StreamLens-relay' }, signal: AbortSignal.any([ac.signal, AbortSignal.timeout(20000)]) });
        if (!r.ok) throw Object.assign(new Error('source piece http ' + r.status), { gone: r.status >= 400 && r.status < 500 && r.status !== 429 });
        const b = Buffer.from(await r.arrayBuffer());
        bytes += b.length; ms += Date.now() - t; st.segs++; st.kbps = Math.round(bytes * 8 / Math.max(1, ms));
        return b;
      } catch (e) {
        if (ac.signal.aborted) throw e;
        if (a >= 2) { if (e.gone && ++st.skipped <= 2 + (st.segs ? 0 : -2)) return null; throw e; } // a piece the CDN doesn't have: skipped, as ffmpeg's reader did
        await sleep(1000 * 3 ** a);
      }
    }
  };
  (async () => {
    const pending = new Map();
    try {
      for (let i = i0; i < s.segs.length; i++) {
        for (let j = i; j < Math.min(s.segs.length, i + FEED_PAR); j++) if (!pending.has(j)) { const pr = get(j); pr.catch(() => {}); pending.set(j, pr); }
        const t = Date.now(), b = await pending.get(i); pending.delete(i);
        st.waitS = +(st.waitS + (Date.now() - t) / 1000).toFixed(1); // time ffmpeg may have waited for this download
        if (s.ff !== p) return;
        if (!b) { log('video', s.key, 'source piece', i, 'missing on the CDN: skipped'); continue; }
        if (!p.stdin.write(b)) await new Promise((res) => { const f = () => { p.stdin.off('drain', f); p.off('exit', f); res(); }; p.stdin.once('drain', f); p.once('exit', f); }); // both listeners removed (12-25 review: one left per piece)
        if (s.ff !== p) return;
      }
      p.stdin.end();
    } catch (e) {
      ac.abort();
      if (s.ff !== p) return;
      s.err = 'source download: ' + String(e.message || e).slice(0, 200); log('video', s.key, s.err);
      stopEncoder(s); s.exited = 1;
    }
  })();
}
// keep only a window of pieces on disk
function vodTrim(s, k) {
  fs.readdir(s.dir, (e, files) => {
    if (e) return;
    files.forEach((f) => { const m = f.match(/^s(\d+)\.m4s$/); if (m && (+m[1] < k - 15 || +m[1] > k + 120)) fs.unlink(path.join(s.dir, f), () => {}); });
  });
}
function produced(s) { // highest piece index fully written
  try {
    const m = fs.readFileSync(path.join(s.dir, 'enc.m3u8'), 'utf8').match(/s(\d+)\.m4s/g);
    return m ? +m[m.length - 1].slice(1, -4) : -1;
  } catch (e) { return -1; }
}

// ---------- progress for StreamLens's countdown ----------
// Seconds until the piece the glasses wait for exists on this Mac: from the encoder's real progress
// (video seconds encoded and speed); the two steps with no meter use the times measured on this Mac.
function pieceCount(s) { try { return (fs.readFileSync(path.join(s.dir, 'enc.m3u8'), 'utf8').match(/\.m4s/g) || []).length; } catch (e) { return 0; } }
function etaFor(s, k) {
  if (!s) return { phase: 'starting', eta: TIMES.src + TIMES.first };
  const since = (t) => (Date.now() - (t || Date.now())) / 1000;
  if (s.phase === 'source') return { phase: 'source', eta: Math.max(0.2, TIMES.src - since(s.started)) + TIMES.first };
  const p = progressOf(s);
  if (s.kind === 'live') {
    // 12-25 b daily (Encoder timing): start 1148 waited 14.2 s between 'encoder starting' and 'ready' and nothing said
    // whether the source or the encoder was slow. 't' = ms from this stream's request to: source found, first frame
    // encoded (ffmpeg's first progress, so the source's first bytes had arrived), first piece written. The glasses put it
    // in their start report ('macT'). Read from the progress file the glasses already ask about: no extra work.
    if (!s.encAt && p.enc > 0) s.encAt = Date.now();
    const n = pieceCount(s); if (n >= 1 && !s.pieceAt) s.pieceAt = Date.now();
    const rel = (x) => (x && s.started ? Math.max(0, x - s.started) : null);
    const t = [rel(s.spawnedAt), rel(s.encAt), rel(s.pieceAt)];
    if (n >= 1) return { phase: 'ready', eta: 0, speed: p.speed, t };
    if (p.speed > 0 && p.enc > 0) return { phase: 'encoding', eta: Math.max(0, (SEG - p.enc) / p.speed), speed: p.speed, encoded: p.enc, t };
    return { phase: 'encoder starting', eta: Math.max(0.2, TIMES.first - since(s.spawnedAt)), t };
  }
  if (k == null || isNaN(k)) k = s.wanted || 0;
  if (fs.existsSync(path.join(s.dir, 's' + k + '.m4s')) && produced(s) >= k) return { phase: 'ready', eta: 0, speed: p.speed };
  if (!s.ff || k < s.from || k > Math.max(produced(s), s.from) + 3) return { phase: 'encoder starting', eta: TIMES.first };
  if (p.speed > 0) return { phase: 'encoding', eta: Math.max(0, ((k + 1 - s.from) * SEG - p.enc) / p.speed), speed: p.speed, encoded: p.enc };
  return { phase: 'encoder starting', eta: Math.max(0.2, TIMES.first - since(s.spawnedAt)) };
}

// ---------- on/off: automatic by default ----------
// mode 'auto' (default): the relay rests (no encoding, streams refused, no tunnel) until StreamLens opens on the glasses
// (/control?wake=1), and rests again after a 'leave' (StreamLens closed, or its screen off with nothing playing).
// 12-25 (owner: 'those are stupid numbers, rest it in a clever way'): no fixed delay after a leave. The relay learns
// how soon the owner comes back: each leave -> wake gap is kept (last 30, rest.json in this folder, never sent
// anywhere). It stays up just long enough to catch his usual returns: 80% of those between 30 s and 3 min, +15 s, from
// 30 s to 3 min (the owner's maximum); when he mostly stays away longer than 3 min, it rests after 30 s. Until 5 returns are known:
// 3 min. It never rests while stream pieces are still asked for (a stream heard with the screen off). Safety net for a
// lost 'leave': awake with no wake and no stream request for 30 min -> rests.
// mode 'on' / 'off': forced, when the owner asks Claude (/control?mode=…). The server's mode wins at start.
let mode = 'auto', awake = false, leaveTimer = null, lastUse = Date.now(), lastStream = 0, leftAt = 0;
const REST_FILE = path.join(HOME, 'rest.json'), QUICK = 180;
// Maintenance (owner, 2026-12-25: 'a way for you to put the relay on maintenance mode where you take priority using it
// to improve the app and run tests'). A Claude session sends 'maint <minutes>' (server /relay/switch?on=maint&min=N with
// the Mac key; min=0 ends it). For those minutes the relay stays awake with its tunnel, leaves and the 30-min net don't
// rest it, and stream requests are served only when they carry &mt=<maintToken> (the glasses get 503 'maintenance' and
// /health says maint, so the app plays direct at once instead of waiting). The network guard applies to tests as to
// any stream. It ends by itself (at most 2 h) and is not kept across a relay restart; then the normal rest applies.
let maintUntil = 0, maintTimer = null; const maintKeys = new Set(); // streams opened by a test
const maintToken = require('crypto').createHash('sha256').update('maint:' + (MAC_KEY || CODE)).digest('hex').slice(0, 16);
const inMaint = () => Date.now() < maintUntil;
function maintSet(min) {
  clearTimeout(maintTimer); maintTimer = null;
  const was = inMaint();
  if (!min) maintKeys.clear();
  maintUntil = min > 0 ? Date.now() + Math.min(120, min) * 60000 : 0;
  if (maintUntil) {
    clearTimeout(leaveTimer); leaveTimer = null; leftAt = 0; awake = true; lastUse = Date.now();
    maintTimer = setTimeout(() => maintSet(0), maintUntil - Date.now() + 500);
    apply('maintenance ' + Math.round((maintUntil - Date.now()) / 60000) + ' min');
    if (!was) report('maint', { min: Math.min(120, min), on: true });
  } else if (was) {
    // back to normal: a relay with no stream rests after the usual grace (the glasses wake it as always)
    for (const s of [...sessions.values()]) endSession(s, 'maintenance over');
    if (mode === 'auto' && awake) { leftAt = Date.now(); leaveTimer = setTimeout(leaveCheck, restGrace() * 1000); }
    apply('maintenance over'); report('maint', { on: false });
  }
  return inMaint() ? 'maintenance until ' + new Date(maintUntil).toISOString() : 'maintenance off';
}
const restLog = (() => { try { const j = JSON.parse(fs.readFileSync(REST_FILE, 'utf8')); return { gaps: (j.gaps || []).slice(-30), saved: +j.saved || 0, cold: +j.cold || 0 }; } catch (e) { return { gaps: [], saved: 0, cold: 0 }; } })();
function restSave() { try { fs.writeFileSync(REST_FILE + '.new', JSON.stringify(restLog)); fs.renameSync(REST_FILE + '.new', REST_FILE); } catch (e) { /* not critical */ } }
// seconds to stay up after a leave, from the owner's own returns (see above)
function restGrace() {
  const g = restLog.gaps;
  if (g.length < 5) return QUICK;
  // returns within 30 s (a glance away, screen off a moment) are caught by the 30 s floor anyway: learn from the others
  const mid = g.filter((x) => x > 30 && x <= QUICK).sort((a, b) => a - b), far = g.filter((x) => x > QUICK).length;
  if (!mid.length || mid.length < (mid.length + far) * 0.25) return 30; // after 30 s he mostly stays away long: rest soon
  return Math.round(Math.min(QUICK, Math.max(30, mid[Math.min(mid.length - 1, Math.floor(mid.length * 0.8))] + 15)));
}
let restReportAt = 0;
function goRest(why) {
  awake = false; apply(why);
  // what the learning does, at most once every 6 h, with a rest that happens anyway (no extra network at other times)
  if (Date.now() - restReportAt > 6 * 3600000) { restReportAt = Date.now(); report('rest', { why, graceS: restGrace(), returns: restLog.gaps.length, quick: restLog.gaps.filter((x) => x <= QUICK).length, saved: restLog.saved, cold: restLog.cold }); }
}
function leaveCheck() {
  const g = restGrace() * 1000, quiet = Date.now() - Math.max(leftAt, lastStream);
  // pieces still asked for after the leave (a stream heard with the screen off): wait until they stop
  if (quiet < g) { leaveTimer = setTimeout(leaveCheck, g - quiet + 1000); return; }
  goRest('StreamLens left ' + Math.round((Date.now() - leftAt) / 1000) + ' s ago (grace ' + (g / 1000) + ' s)');
}
const restingNow = () => !inMaint() && (mode === 'off' || (mode === 'auto' && !awake));
let paused = true;
function apply(reason) {
  const was = paused; paused = restingNow();
  if (paused && !was) { for (const s of [...sessions.values()]) endSession(s, 'resting'); }
  // going to rest (StreamLens closed): the moment to look for a newer relay, one small request, no timer.
  // Updates arrive without anyone having to open /relay/notify (it still works too).
  if (paused && !was && !NO_TUNNEL) setTimeout(() => checkUpdate(), 2000);
  // Resting = no tunnel, no downloads, no network use at all (only the hub's one idle connection).
  // The tunnel starts when StreamLens opens on the glasses and stops when the relay rests again.
  if (!NO_TUNNEL) setImmediate(() => { if (paused) stopTunnel(); else startTunnel(); });
  if (paused !== was) {
    log(paused ? 'resting' : 'ready', '(' + reason + ')');
    if (process.platform === 'darwin' && (mode !== 'auto' || reason === 'forced')) spawn('osascript', ['-e', `display notification "${paused ? 'Off' : 'On'} (${mode})" with title "StreamLens relay"`], { stdio: 'ignore' });
  }
}
// trusted: the server's hub connection (it checks the owner's Mac key before it sends 'mode'). Through HTTP (tunnel or
// the hub path) anyone holding the relay code reaches /control: switching the mode there needs this Mac's key too
// (12-24 security review: the code alone turned the relay off); wake / leave stay open (the glasses only have the code)
let wakeAt = 0;
function control(q, trusted) {
  if ((q.get('mode') || q.get('on')) && !trusted && MAC_KEY && q.get('s') !== MAC_KEY) return 'mode change refused: the Mac key is needed';
  if (q.get('maint') !== null && !trusted && MAC_KEY && q.get('s') !== MAC_KEY) return 'maintenance refused: the Mac key is needed';
  if (q.get('maint') !== null) return maintSet(Math.max(0, parseInt(q.get('maint'), 10) || 0));
  if (q.get('mode')) { mode = ['on', 'off', 'auto'].includes(q.get('mode')) ? q.get('mode') : 'auto'; clearTimeout(leaveTimer); leftAt = 0; apply('forced'); }
  else if (q.get('on')) { mode = q.get('on') === '1' ? 'on' : 'off'; apply('forced'); } // older server
  else if (q.get('wake')) {
    clearTimeout(leaveTimer); leaveTimer = null;
    // learn the return: seconds since the leave (only real returns: under 6 h), and whether the grace caught it
    if (leftAt && mode === 'auto') {
      // from the last piece, not the leave (12-25 daily review): pieces still asked for after a leave (a stream heard
      // with the screen off for 40 min) counted as a 40 min absence and pushed the learned grace to its 30 s floor
      const gap = (Date.now() - Math.max(leftAt, lastStream)) / 1000;
      if (gap < 6 * 3600) { restLog.gaps = restLog.gaps.concat(Math.round(gap)).slice(-30); if (awake) restLog.saved++; else restLog.cold++; restSave(); }
      leftAt = 0;
    }
    awake = true; lastUse = Date.now(); wakeAt = Date.now(); apply('StreamLens opened'); wantReady = true; sayReady();
  }
  else if (q.get('leave')) {
    // a leave right behind a wake (12-25 daily review): the glasses can hold a screen-off leave back and send it with the
    // wake of the screen coming back on; the two arrive as separate requests, in either order. Taken after the wake, it
    // rested the Mac while the app was open. A real leave dropped here is caught by the next one or the 30 min net.
    // ...but a real quick close (open, then closed within 3 s) must still rest: such a leave rests after the longest
    // grace (3 min) instead of the learned one; a wake meanwhile cancels it as always
    if (inMaint()) return paused ? 'resting (' + mode + ')' : 'ready (' + mode + ')';
    if (Date.now() - wakeAt < 3000) { clearTimeout(leaveTimer); if (awake && mode === 'auto') { if (!leftAt) leftAt = Date.now(); leaveTimer = setTimeout(leaveCheck, QUICK * 1000); } return paused ? 'resting (' + mode + ')' : 'ready (' + mode + ')'; }
    clearTimeout(leaveTimer);
    // StreamLens closed: nobody can ask for pieces any more, so work not asked for in the last 5 s (a prewarm, a level
    // left behind) stops now instead of downloading and encoding for up to 45 s more (12-22 11:54 UTC: a prewarm of a
    // 1080p Twitch source started 8 s before the app closed). The relay itself stays awake as before.
    for (const s of [...sessions.values()]) if (Date.now() - s.used > 5000) endSession(s, 'StreamLens closed');
    // a learned grace instead of the fixed 10 min (12-25, see 'on/off' above); a second leave keeps the first time
    if (awake && mode === 'auto') { if (!leftAt) leftAt = Date.now(); leaveTimer = setTimeout(leaveCheck, restGrace() * 1000); }
  }
  return paused ? 'resting (' + mode + ')' : 'ready (' + mode + ')';
}
// safety net for a lost leave (the page killed without pagehide): no wake and no stream request for 30 min
setInterval(() => { if (mode === 'auto' && awake && !inMaint() && !sessions.size && Date.now() - lastUse > 30 * 60000) { leftAt = 0; goRest('unused for 30 min'); } }, 5 * 60 * 1000);
async function readSwitch() {
  try { const r = await fetch(REGISTRY + '?code=' + CODE, { signal: AbortSignal.timeout(8000) }); const j = await r.json(); if (j && j.mode) { mode = j.mode; apply('server'); } } catch (e) { /* offline */ }
}
// a restart while StreamLens is open (update, watchdog, crash) comes back awake, so the stream continues
// 12-25 d daily: a restart during the rest grace after a leave forgot the leave and held the tunnel for the 30 min
// safety net (report 1175: 'unused for 30 min' after the 09:16 update, nobody watching). The leave time now survives
// the restart: the grace goes on from it (rest at once if it is already over), and the owner's return is still learned.
if (prevExit && prevExit.awake && Date.now() - Date.parse(prevExit.at) < 5 * 60 * 1000) {
  const left = +prevExit.leftAt || 0;
  if (left && mode === 'auto' && Date.now() - left < 6 * 3600000) {
    leftAt = left; // a wake now still counts as a return after that leave
    const g = restGrace() * 1000 - (Date.now() - left);
    if (g > 0) { awake = true; apply('restarted during the rest grace'); leaveTimer = setTimeout(leaveCheck, g); }
    else log('stays resting: StreamLens left ' + Math.round((Date.now() - left) / 1000) + ' s before this restart');
  } else { awake = true; apply('restarted while StreamLens was open'); }
}
if (!NO_TUNNEL) setTimeout(readSwitch, 5000); else { awake = true; apply('test'); }

// ---------- HTTP ----------
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFile(f, ms) { const end = Date.now() + ms; while (Date.now() < end) { if (fs.existsSync(f)) return true; await sleep(150); } return false; }
function send(res, code, body, type) {
  const buf = Buffer.isBuffer(body) ? body : Buffer.from(String(body));
  // the size up front lets the glasses show real download progress
  res.writeHead(code, { 'Content-Type': type || 'text/plain', 'Content-Length': buf.length, 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store', 'Access-Control-Expose-Headers': '*' });
  res.end(buf);
}
function master(kind, pf, id, av1, ns) {
  const a = av1 && av1Ok && kind === 'live' ? 'a' : '', z = ns ? 'n' : '';
  const tiers = (kind === 'live' ? LIVE_LEVELS : VOD_LEVELS).map((n) => a + n + z);
  return '#EXTM3U\n#EXT-X-VERSION:7\n#EXT-X-INDEPENDENT-SEGMENTS\n' + tiers.map((n) => {
    const t = TIERS[n], w = t.w;
    return `#EXT-X-STREAM-INF:BANDWIDTH=${Math.round((t.max + t.ab) * 1080)},AVERAGE-BANDWIDTH=${Math.round((t.vb + t.ab) * 1050)},RESOLUTION=${w}x${t.h},FRAME-RATE=${t.fps},CODECS="${t.av1 ? 'av01.0.04M.08,opus' : CODECS}"\n${n}/index.m3u8?k=${CODE}`;
  }).join('\n') + '\n';
}
async function handle(req, res) {
  const u = new URL(req.url, 'http://x');
  if (req.method === 'OPTIONS') return send(res, 204, '');
  if (u.searchParams.get('k') !== CODE) return send(res, 403, 'wrong relay code');
  // 12-25 f (server review): the relay code is in every stream address; /update and /lab (never used by the app) need this
  // Mac's key when the request comes from outside (the tunnel adds cf-connecting-ip, the hub path x-sl-hub). The Mac itself
  // (watchdog, menu bar) is local. The app's own relay screen still uses /versions, /restart and /rollback with the code.
  if (/^\/(update|lab)$/.test(u.pathname) && (req.headers['cf-connecting-ip'] || req.headers['x-sl-hub']) && MAC_KEY && u.searchParams.get('s') !== MAC_KEY) return send(res, 403, 'the Mac key is needed');
  if (u.pathname === '/lab') { const q = labQueue(u.searchParams); return send(res, 200, q); }
  if (u.pathname === '/update') { updateWhenIdle(); return send(res, 200, sessions.size ? 'update after the current stream' : 'updating'); }
  if (u.pathname === '/control') return send(res, 200, control(u.searchParams, false));
  if (u.pathname === '/versions') return send(res, 200, JSON.stringify({ current: VERSION, currentTime: VERSION_TIME, autoUpdate: CONF.autoUpdate !== false, versions: listVersions() }), 'application/json');
  if (u.pathname === '/rollback') return send(res, 200, rollback(String(u.searchParams.get('to') || '')));
  // the owner's relay menu on the glasses: soft = stop every encoder and clear the network guard (same process,
  // same tunnel); hard = the relay quits and launchd starts it again at once (new tunnel, comes back awake)
  if (u.pathname === '/restart') {
    if (u.searchParams.get('hard')) {
      log('hard restart asked from the glasses'); send(res, 200, 'restarting');
      noteExit('restart (asked from the glasses)'); setTimeout(() => shutdown(0), 800); return;
    }
    for (const s of [...sessions.values()]) endSession(s, 'soft restart');
    guard.fails = 0; guard.until = 0; guard.wait = 30000; guard.starts = []; srcCache.clear(); refused.clear();
    log('soft restart asked from the glasses');
    return send(res, 200, 'soft restart done');
  }
  // only real watching counts as use (12-11: the watchdog's /health checks kept the relay awake for hours)
  if (u.pathname !== '/health' && u.pathname !== '/progress') lastUse = Date.now();
  // maintenance: Claude's tests go first; the glasses play direct meanwhile (they see 'maint' in /health)
  // (a stream opened with the token: its lists and pieces, which carry only the code, are served too)
  if (/^\/(live|vod)\//.test(u.pathname) && inMaint()) {
    const sk = u.pathname.split('/').slice(1, 4).join('/').toLowerCase();
    if (u.searchParams.get('mt') === maintToken) maintKeys.add(sk);
    else if (!maintKeys.has(sk)) return send(res, 423, /* its own status: the app plays direct at once, no retries */ 'relay in maintenance (Claude is testing) for ' + Math.ceil((maintUntil - Date.now()) / 60000) + ' min');
  }
  if (/^\/(live|vod)\//.test(u.pathname)) lastStream = Date.now();
  // where the owner's Twitch account left a video (Twitch's own viewing history, which the official apps keep up to
  // date): one question to Twitch with the saved token, 5 s limit; the token never leaves this Mac except to Twitch
  const rm = u.pathname.match(/^\/resume\/tw\/(\d{4,15})$/);
  if (rm) {
    if (!CONF.twitchAuth) return send(res, 200, '{}', 'application/json');
    try {
      const r = await fetch('https://gql.twitch.tv/gql', { method: 'POST', signal: AbortSignal.timeout(5000),
        headers: { 'Client-ID': 'kimne78kx3ncx6brgo4mv6wki5h1ko', Authorization: 'OAuth ' + CONF.twitchAuth, 'Content-Type': 'text/plain;charset=UTF-8' },
        body: JSON.stringify({ query: `query { video(id: "${rm[1]}") { lengthSeconds self { viewingHistory { position updatedAt } } } }` }) });
      const j = await r.json();
      const v = j && j.data && j.data.video, h = v && v.self && v.self.viewingHistory;
      return send(res, 200, JSON.stringify(h ? { pos: h.position || 0, at: h.updatedAt || '', len: v.lengthSeconds || 0 } : {}), 'application/json');
    } catch (e) { return send(res, 200, JSON.stringify({ err: String(e.message || e).slice(0, 80) }), 'application/json'); }
  }
  if (paused && u.pathname !== '/health') return send(res, 503, 'relay resting (' + mode + ')');
  if (u.pathname === '/progress') {
    const key = String(u.searchParams.get('p') || '');
    return send(res, 200, JSON.stringify(etaFor(sessions.get(key), parseInt(u.searchParams.get('seg'), 10))), 'application/json');
  }
  if (u.pathname === '/health') return send(res, 200, JSON.stringify({ ok: true, paused, mode, v: VERSION, vt: VERSION_TIME, enc: ENCODER, av1: av1Ok, av1Cap, speed: liveSpeed(), guard: Math.max(0, Math.ceil((guard.until - Date.now()) / 1000)), samples: !sampleBroken && CONF.samples !== false, split: splitN, sessions: [...sessions.keys()], maint: inMaint() ? Math.ceil((maintUntil - Date.now()) / 1000) : 0, rest: { graceS: restGrace(), returns: restLog.gaps.length, saved: restLog.saved, cold: restLog.cold, leftS: leftAt ? Math.round((Date.now() - leftAt) / 1000) : null } }), 'application/json');
  const m = u.pathname.match(/^\/(live|vod)\/(tw|kk)\/([A-Za-z0-9_-]{2,60})\/(?:(a?(?:ultra|top|max|hi|lo)n?|au)\/)?(master\.m3u8|index\.m3u8|init\.mp4|s(\d+)\.m4s)$/);
  if (!m) return send(res, 404, 'not found');
  const [, kind, pf, id, tierName, file, segNum] = m;
  noteSrc(pf, id, u.searchParams.get('src'), u.searchParams.get('ch'), kind);
  // a stream still asked for after a leave (out of order, or heard with the screen off) keeps the relay up through
  // lastStream: leaveCheck waits until the pieces stop (12-25; it used to cancel the rest for good, until the hour net)
  if (file === 'master.m3u8') {
    const at = parseInt(u.searchParams.get('at'), 10);
    if (kind === 'vod') vodStartAt.set(`${pf}/${id}`.toLowerCase(), { at: at > 0 && at < 100000 ? at : 0, t: Date.now() });
    return send(res, 200, master(kind, pf, id, u.searchParams.get('c') === 'av1', u.searchParams.get('ns') === '1'), 'application/vnd.apple.mpegurl');
  }
  if (!tierName) return send(res, 404, 'tier missing');
  if (TIERS[tierName].av1 && (kind !== 'live' || !av1Ok)) return send(res, 404, 'AV1: live only, and only when this Mac passed its AV1 test');
  if (u.searchParams.get('warm') === '1' && !sessions.has(`${kind}/${pf}/${id}/${tierName}`)) {
    // a prewarm never replaces a stream that is being watched (another stream's pieces asked in the last 15 s)
    if ([...sessions.values()].some((o) => !o.key.startsWith(`${kind}/${pf}/${id}/`) && Date.now() - o.used < 15000)) return send(res, 429, 'prewarm skipped (another stream is playing)');
    if (!warmAllowed()) return send(res, 429, 'prewarm skipped (keeping the start budget for play)');
  }

  if (kind === 'live') {
    const s = await liveSession(pf, id, tierName);
    s.used = Date.now();
    if (file === 'index.m3u8') {
      const f = path.join(s.dir, 'enc.m3u8');
      // first time: answer as soon as one piece exists (players give up on slow playlist answers);
      // if it isn't ready within 8 s, say so and the player asks again
      const end = Date.now() + 8000;
      while (Date.now() < end) { try { const t = fs.readFileSync(f, 'utf8'); if ((t.match(/\.m4s/g) || []).length >= 1) break; } catch (e) { /* not yet */ } if (s.ended || (!s.ff && s.exited !== undefined)) break; await sleep(150); }
      if (!s.firstDone && pieceCount(s) >= 1) { s.firstDone = true; s.pieceAt = s.pieceAt || Date.now(); measured('first', (Date.now() - s.spawnedAt) / 1000); }
      if (!fs.existsSync(f)) return send(res, 503, 'stream not ready' + (s.err ? ': ' + s.err : ''));
      const body = fs.readFileSync(f, 'utf8').replace(/^(init\.mp4|s\d+\.m4s)$/gm, `$1?k=${CODE}`).replace(/URI="init\.mp4"/, `URI="init.mp4?k=${CODE}"`);
      return send(res, 200, body, 'application/vnd.apple.mpegurl');
    }
    const f = path.join(s.dir, file);
    if (!(await waitFile(f, 15000))) return send(res, 404, 'gone');
    if (file === 'init.mp4') return send(res, 200, fs.readFileSync(f), 'video/mp4');
    guardOk(); return send(res, 200, splitPiece(fs.readFileSync(f), path.join(s.dir, 'init.mp4')), 'video/mp4');
  }

  // vod
  const s = await vodSession(pf, id, tierName);
  if (file === 'index.m3u8') {
    let out = `#EXTM3U\n#EXT-X-VERSION:7\n#EXT-X-TARGETDURATION:${SEG}\n#EXT-X-PLAYLIST-TYPE:VOD\n#EXT-X-INDEPENDENT-SEGMENTS\n#EXT-X-MEDIA-SEQUENCE:0\n#EXT-X-MAP:URI="init.mp4?k=${CODE}"\n`;
    for (let k = 0; k < s.count; k++) out += `#EXTINF:${Math.min(SEG, s.dur - k * SEG).toFixed(3)},\ns${k}.m4s?k=${CODE}\n`;
    return send(res, 200, out + '#EXT-X-ENDLIST\n', 'application/vnd.apple.mpegurl');
  }
  if (file === 'init.mp4') {
    if (!s.ff && s.from < 0) vodEncodeFrom(s, Math.min(s.wanted || 0, Math.max(0, (s.count || 1) - 1)));
    const f = path.join(s.dir, 'init.mp4');
    // the header is complete once the first piece after it exists
    const end = Date.now() + 20000;
    const size = () => { try { return fs.statSync(f).size; } catch (e) { return 0; } };
    // its size too (12-24 h: it can exist empty for a moment: local tests answered 'not ready' in 4 of 5 runs, old and new source reader alike)
    while (Date.now() < end && !s.ended && !(size() > 0 && produced(s) >= 0)) await sleep(150);
    if (!size()) return send(res, 503, 'not ready' + (s.err ? ': ' + s.err : ''));
    return send(res, 200, fs.readFileSync(f), 'video/mp4');
  }
  const k = +segNum; s.wanted = k;
  const f = path.join(s.dir, file);
  const p = produced(s);
  // encoder not on its way to this piece (a jump, or it stopped): restart it right here
  if (!fs.existsSync(f) && (!s.ff || k < s.from || k > Math.max(p, s.from) + 3)) vodEncodeFrom(s, k);
  else if (!fs.existsSync(f)) { try { vodSpeedCheck(s, k); } catch (e) { log('video speed check later:', e.message); } }
  // wait for the piece (the next one must exist too, so this one is complete)
  const end = Date.now() + 25000;
  let checked = Date.now();
  s.waiting = (s.waiting || 0) + 1; // a level with a request waiting for its piece is never parked (see vodEncodeFrom)
  try {
    while (Date.now() < end) {
      if (fs.existsSync(f) && (produced(s) >= k || (!s.ff && s.exited === 0))) break;
      if (Date.now() - checked > 4000) { checked = Date.now(); try { vodSpeedCheck(s, k); } catch (e) { log('video speed check later:', e.message); } } // the guard may refuse a restart: the running encoder goes on
      if (s.ended || (!s.ff && s.exited && s.exited !== 0)) { if (!s.ended && NET_ERR.test(String(s.err || ''))) await guardFail('video encoder stopped: ' + s.err); break; }
      await sleep(150);
    }
  } finally { s.waiting--; }
  if (!fs.existsSync(f)) return send(res, 503, 'piece not ready' + (s.err ? ': ' + s.err : ''));
  if (!s.firstDone && k === s.from) { s.firstDone = true; measured('first', (Date.now() - s.spawnedAt) / 1000); }
  vodTrim(s, k);
  // racing too far ahead of the viewer: pause the encoder until it is needed again
  const pr = produced(s);
  if (s.ff && pr > k + 60) { stopEncoder(s); s.parked = true; }
  // ...and resume it while 20 pieces (80 s) are still ready, right after the last one. Before (12-19 review), it only
  // restarted when the player asked for a missing piece, i.e. with just the player's 40 s reserve left, every ~4 min
  // of a long video: a cold start (source + first piece, ~15 s, more on a busy Mac) right where a pause costs most.
  // a guard refusal here must not turn a piece that is ready into a 502 (12-25 daily review): resume at the next request
  else if (!s.ff && s.parked && pr >= k && pr < k + 20 && pr < s.count - 1) { try { vodEncodeFrom(s, pr + 1); } catch (e) { log('video resume later:', e.message); } }
  return send(res, 200, splitPiece(fs.readFileSync(f), path.join(s.dir, 'init.mp4')), 'video/mp4');
}
// a stream request that fails is reported (at most one every 2 min, with the log's end) so the self-review can see
// why the glasses fell back to direct (12-11: Kick videos failed on the relay with no trace outside the Mac's log)
let lastServeReport = 0;
const server = http.createServer((req, res) => {
  handle(req, res).catch((e) => {
    log('error', e.message);
    if (Date.now() - lastServeReport > 120000) { lastServeReport = Date.now(); report('serve-error', { path: String(req.url || '').split('?')[0].slice(0, 120), error: String(e.message || e).slice(0, 300), log: logTail(40) }); }
    if (!res.headersSent) send(res, 502, String(e.message || e)); else try { res.end(); } catch (err) { /* gone */ }
  });
});
let listenTries = 0;
server.on('error', (e) => {
  if (e.code !== 'EADDRINUSE' || ++listenTries > 5) { log('ERROR: cannot listen on port', PORT, e.message); noteExit('listen ' + e.code); report('error', { error: 'listen ' + e.message }); shutdown(1); return; }
  // usually an old relay that didn't quit properly: stop whatever holds the port, then try again
  log('port', PORT, 'busy, freeing it');
  try { const pids = execFileSync('lsof', ['-ti', `tcp:${PORT}`, '-sTCP:LISTEN']).toString().split('\n').filter((x) => x && +x !== process.pid); for (const p of pids) process.kill(+p, 'SIGTERM'); } catch (err) { /* nothing found */ }
  setTimeout(() => server.listen(PORT, '127.0.0.1'), 2000);
});
server.listen(PORT, '127.0.0.1', () => log(`StreamLens relay ${VERSION} on 127.0.0.1:${PORT}, encoder ${ENCODER}`));

// ---------- Cloudflare quick tunnel: a public https address for the glasses, re-registered when it changes ----------
let tunnelUrl = '';
function reRegister(p, url, wait) {
  setTimeout(async () => {
    if (tunnelProc !== p || tunnelUrl !== url || exitReason) return; // a newer tunnel registers itself
    if (!(await register()) && wait < 480000) reRegister(p, url, wait * 4);
  }, wait);
}
async function register() {
  const url = tunnelUrl; if (!url) return false;
  try { const r = await fetch(REGISTRY, { method: 'POST', signal: AbortSignal.timeout(10000), headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: CODE, url, secret: MAC_KEY || undefined }) }); log('registered', url, r.status); return r.ok; } catch (e) { log('register failed', e.message); return false; }
}
// Is this Mac online at all? (one tiny request) Used before blaming the tunnel, so a VPN or network drop
// never makes the relay churn tunnels (12-11: a tunnel restarted every 20 s for 37 minutes while offline).
async function online() { try { const r = await fetch('https://streamlens.sy91es.workers.dev/ping', { signal: AbortSignal.timeout(8000) }); return r.ok; } catch (e) { return false; } }
let hubUpdAt = 0;
let tunnelProc = null, tunnelWanted = false, tunnelBackoff = 5000, tunnelStarted = 0, tunnelTimer = null;
let wantReady = false;
function startTunnel() { tunnelWanted = true; if (!tunnelProc && !tunnelTimer) tunnel(); }
function stopTunnel() {
  tunnelWanted = false; clearTimeout(tunnelTimer); tunnelTimer = null;
  if (tunnelProc) { log('tunnel off (resting)'); const p = tunnelProc; tunnelProc = null; tunnelUrl = ''; try { p.kill(); } catch (e) { /* gone */ } }
}
function tunnel() {
  tunnelTimer = null;
  if (!tunnelWanted || exitReason || tunnelProc) return; // never a second cloudflared (12-25 daily review)
  tunnelStarted = Date.now();
  // http2 (TCP) instead of QUIC (UDP): gentler through VPNs such as Hotspot Shield
  const p = tunnelProc = spawn('cloudflared', ['tunnel', '--no-autoupdate', '--protocol', 'http2', '--url', `http://127.0.0.1:${PORT}`], { stdio: ['ignore', 'ignore', 'pipe'] });
  // a spawn that fails (cloudflared missing during a brew upgrade, EAGAIN) emits only 'error', never 'exit': tunnelProc stayed set
  // and no tunnel came back until the relay restarted (12-25 e daily review). The exit path below retries with its backoff.
  p.on('error', (e) => { log('tunnel could not start:', e.message); if (tunnelProc === p) p.emit('exit', -1, null); });
  p.stderr.on('data', async (d) => {
    const m = String(d).match(/https:\/\/(?!api\.)[a-z0-9-]+\.trycloudflare\.com/);
    if (m && m[0] !== tunnelUrl && tunnelProc === p) {
      tunnelUrl = m[0];
      // 12-23 b: a failed registration no longer stops here: 'ready' carries the address itself (or the hub path),
      // so this wake still gets its answer; the registration is tried again in the background (30 s, 2 min, 8 min)
      if (!(await register())) reRegister(p, m[0], 30000);
      // a new tunnel takes a few seconds before it answers from outside: say 'ready' only once it does (up to
      // 20 s), so the glasses don't try it too early and fall back to direct (12-11 06:01)
      const t0 = Date.now();
      while (Date.now() - t0 < 20000 && tunnelProc === p) {
        try { const r = await fetch(tunnelUrl + '/health?k=' + CODE, { signal: AbortSignal.timeout(4000) }); if (r.ok) break; } catch (e) { /* not yet */ }
        await sleep(1000);
      }
      log('tunnel answering from outside after', ((Date.now() - t0) / 1000).toFixed(1), 's');
      sayReady();
    }
  });
  p.on('exit', async (c, sig) => {
    if (exitReason || tunnelProc !== p) return;
    tunnelProc = null; tunnelUrl = '';
    if (!tunnelWanted) return;
    // a tunnel that lived 2+ minutes resets the wait; otherwise wait longer each time (5 s ... 5 min)
    tunnelBackoff = Date.now() - tunnelStarted > 120000 ? 5000 : Math.min(300000, tunnelBackoff * 2);
    const net = await online();
    // a wake during that check may already have started a new tunnel: don't schedule a second one (12-25 daily review)
    if (tunnelProc || tunnelTimer || !tunnelWanted) return;
    log('tunnel stopped (' + (sig || c) + ')' + (net ? '' : ', this Mac is offline') + ', next try in ' + Math.round(tunnelBackoff / 1000) + ' s');
    tunnelTimer = setTimeout(tunnel, tunnelBackoff);
  });
}
// 12-15 f checked the tunnel from this Mac at every wake and replaced it when it didn't answer: from this Mac (behind
// its VPN) a working tunnel often doesn't answer within seconds, so f killed good tunnels at every wake (reports
// 343-354, glasses got nothing for 5 min). Removed: no self-check kills a tunnel at a wake.
// The glasses (not this Mac) judge whether the tunnel address works: when they can't reach it, their wake says so
// and the server sends 'renew <address>'. Replaced only if it is still the current address, the tunnel is older
// than 45 s (a new one needs time) and the last renewal is 2+ min ago; then the usual 'ready <new address>'.
let lastRenew = 0;
function renewTunnel(dead) {
  const now = Date.now();
  if (!paused && tunnelProc && tunnelUrl && dead === tunnelUrl && now - tunnelStarted > 45000 && now - lastRenew > 120000) {
    lastRenew = now; const p = tunnelProc;
    log('the glasses cannot reach', tunnelUrl, '- getting a new tunnel address'); report('tunnel-dead', { url: tunnelUrl, at: 'glasses' });
    tunnelBackoff = 5000; tunnelUrl = ''; p.kill();
  }
  control(new URLSearchParams('wake=1')); // 'ready' goes out at once over the hub path (else once there is a new address)
}
// ---------- Hub: one quiet connection to the StreamLens server, for pushed messages ----------
// Wake / leave / mode / update arrive here even while the relay rests without a tunnel. Idle cost: one tiny
// ping a minute. Reconnects with a growing wait (5 s ... 5 min) and never retries fast while offline.
let hubWs = null, hubBackoff = 5000, hubOpenedAt = 0, hubChunks = false;
// Hub path: the glasses' request comes over this Mac's hub WebSocket (server /hub/<code>/...), is answered by the
// local relay server and goes back as one binary message. No tunnel involved: works when the quick tunnel is dead.
function hubRequest(ws, t) {
  const sp = t.indexOf(' ', 4), id = +t.slice(4, sp), p = t.slice(sp + 1);
  if (!/^\//.test(p)) return;
  const reply = (status, type, body) => {
    const tb = Buffer.from(type || ''), head = Buffer.alloc(8);
    head.writeUInt32BE(id >>> 0, 0); head.writeUInt16BE(status, 4); head.writeUInt16BE(tb.length, 6);
    // a server that said 'caps chunks' gets bigger answers in 16 KB parts, passed on to the glasses as they arrive
    // (12-19: every relay piece waited 1.3-2.2 s for its first byte, the whole piece crossing the Mac's upload first)
    const CH = 16384;
    try {
      if (!hubChunks || body.length <= CH) { ws.send(Buffer.concat([head, tb, body])); return; }
      head.writeUInt16BE((status & 0x7fff) | 0x8000, 4);
      const len = Buffer.alloc(4); len.writeUInt32BE(body.length, 0);
      ws.send(Buffer.concat([head, tb, len, body.subarray(0, CH)]));
      for (let o = CH; o < body.length; o += CH) {
        const h = Buffer.alloc(8); h.writeUInt32BE(id >>> 0, 0); h.writeUInt16BE(0x4000, 4);
        ws.send(Buffer.concat([h, body.subarray(o, o + CH)]));
      }
    } catch (e) { /* hub reconnects */ }
  };
  const rq = http.get({ host: '127.0.0.1', port: PORT, path: p, timeout: 44000, headers: { 'x-sl-hub': '1' } }, (r) => {
    const parts = []; r.on('data', (d) => parts.push(d));
    r.on('end', () => { const b = Buffer.concat(parts); if (b.length > 1000000) reply(502, 'text/plain', Buffer.from('too big for the hub path')); else reply(r.statusCode || 502, r.headers['content-type'] || '', b); });
  });
  rq.on('timeout', () => rq.destroy(new Error('timeout')));
  rq.on('error', (e) => reply(502, 'text/plain', Buffer.from(String(e.message || e))));
}
// 'ready' answers the glasses' wake. The glasses play through the hub path first (12-15: requests over this hub
// connection, no tunnel), so once awake the relay is usable at once: it no longer waits for the new tunnel to answer
// from outside (12-22, start report 806: the wake took 16.1 s of a 29.9 s start, all of it the tunnel coming up).
// 'ready hub' goes out as soon as the relay is awake and the server serves the hub path ('caps chunks'); the tunnel
// still starts as the backup and registers its address as before. An older server gets 'ready <tunnel>' as before.
function sayReady() {
  if (!wantReady || !hubWs || hubWs.readyState !== 1) return;
  const via = hubChunks && !paused ? 'hub' : tunnelUrl;
  if (!via) return;
  try { hubWs.send('ready ' + via); wantReady = false; } catch (e) { /* reconnects */ }
}
function hubConnect() {
  if (exitReason || typeof WebSocket === 'undefined') return;
  let ws; const connAt = Date.now();
  try { ws = new WebSocket(REGISTRY.replace(/^http/, 'ws') + '/hub?code=' + CODE + (MAC_KEY ? '&s=' + MAC_KEY : '')); } catch (e) { setTimeout(hubConnect, hubBackoff); return; }
  hubWs = ws;
  // a dead link never ends by itself (12-26 review: Node's WebSocket stays 'closing' for as long as the far end, a VPN
  // that dropped the route, holds the TCP connection, measured 90+ s with no end; a handshake nobody answers waits
  // up to 5 min): meanwhile hubWs was that socket, no reconnect was scheduled and every wake was lost. So a close that
  // doesn't complete in 10 s (and a connection not open in 30 s) is given up here and the usual backoff reconnects.
  let gone = false, ping = null;
  const giveUp = () => { try { ws.close(); } catch (e) { /* gone */ } setTimeout(closed, 10000); };
  const openTimer = setTimeout(() => { if (ws.readyState === 0) giveUp(); }, 30000);
  ws.onopen = () => {
    hubOpenedAt = Date.now(); hubChunks = false; log('hub connected');
    // back online while resting: catch up, at most every 30 min (12-25 e: a hub that drops often made ~150 KB of checks up to 12 times an hour)
    if (paused && Date.now() - STARTED > 60000 && Date.now() - hubUpdAt > 1800000) { hubUpdAt = Date.now(); setTimeout(() => checkUpdate(), 2000); }
    clearTimeout(openTimer); let pong = Date.now();
    ping = setInterval(() => { if (Date.now() - pong > 150000) { clearInterval(ping); giveUp(); return; } try { ws.send('ping'); } catch (e) { /* closes */ } }, 60000);
    ws.onmessage = (ev) => {
      const t = String(ev.data || '');
      if (t === 'pong') { pong = Date.now(); return; }
      if (t.startsWith('req ')) { hubRequest(ws, t); return; }
      if (t === 'caps chunks') { hubChunks = true; sayReady(); return; }
      log('hub:', t);
      if (t === 'wake') control(new URLSearchParams('wake=1'));
      else if (t.startsWith('renew ')) renewTunnel(t.slice(6).trim());
      else if (t.startsWith('rollback ')) log('hub:', rollback(t.slice(9).trim()));
      else if (t === 'leave') control(new URLSearchParams('leave=180'));
      else if (t.startsWith('mode ')) control(new URLSearchParams('mode=' + t.slice(5)), true);
      else if (t.startsWith('maint ')) log('hub:', control(new URLSearchParams('maint=' + t.slice(6).trim()), true));
      else if (t === 'update') updateWhenIdle();
    };
    sayReady();
  };
  const closed = async () => {
    if (gone) return; gone = true; // once per socket: the real close of a socket given up on comes too late to count
    ws.onmessage = null; clearTimeout(openTimer); clearInterval(ping); if (hubWs === ws) hubWs = null;
    if (exitReason) return;
    // a connection that never opened doubles the wait too (12-23 review: the server refusing the hub meant a retry every 5 s, for ever)
    hubBackoff = hubOpenedAt > connAt && Date.now() - hubOpenedAt > 300000 ? 5000 : Math.min(300000, hubBackoff * 2);
    if (!(await online())) hubBackoff = Math.max(hubBackoff, 60000);
    setTimeout(hubConnect, hubBackoff);
  };
  ws.onclose = closed;
  ws.onerror = () => { /* onclose follows */ };
}
if (!NO_TUNNEL) {
  // cloudflared left over from a relay that died hard would hold an old address: clear them first
  // (only StreamLens's own tunnel, to this relay's port: the Mac's other cloudflared tunnels are never touched)
  try { execFileSync('pkill', ['-f', `cloudflared tunnel --no-autoupdate.*--url http://127.0.0.1:${PORT}`]); log('cleared a leftover tunnel'); } catch (e) { /* none */ }
  hubConnect();
  // no periodic self-check: from this Mac (behind its VPN) a working address often doesn't answer, and the check
  // replaced good tunnels every few minutes (12-15 15:29, 15:39). Dead addresses are reported by the glasses ('renew').
  if (!paused) startTunnel();
}
// status file for the menu bar icon (SwiftBar plugin)
function liveSpeed() {
  // the file's end only, like progressOf (12-25 review: this read the whole growing file every 3 s)
  for (const s of sessions.values()) if (s.kind === 'live') { const sp = progressOf(s).speed; if (sp) return sp; }
  return 0;
}
function writeStatus() {
  const lines = [`turbo=${turbo}`, `version=${VERSION} (${VERSION_TIME})`, `autoupdate=${CONF.autoUpdate !== false ? 'on' : 'off'}`, `encoder=${ENCODER}`, `tunnel=${tunnelUrl || ''}`, `state=${mode === 'off' ? 'off' : paused ? 'resting' : sessions.size ? 'encoding' : 'idle'}`, `mode=${mode}`, `guard=${Date.now() < guard.until ? 'paused ' + Math.ceil((guard.until - Date.now()) / 1000) + ' s (network trouble)' : 'ok'}`,
    `speed=${liveSpeed() || ''}`, ...[...sessions.keys()].map((k) => `session=${k}`)];
  const txt = lines.join('\n') + '\n';
  if (txt === lastStatus) return; // written only when it changes (it was rewritten every 3 s, day and night)
  lastStatus = txt; fs.writeFile(path.join(HOME, 'status.txt'), txt, (e) => { if (e) lastStatus = ''; });
}
let lastStatus = '';
setInterval(writeStatus, 3000); writeStatus();
process.on('exit', () => { try { fs.writeFileSync(path.join(HOME, 'status.txt'), 'state=stopped\n'); } catch (e) { /* ignore */ } });
// ---------- updates (you asked for automatic updates; switch them off from the menu bar icon) ----------
// Only between streams: fetches the published relay.js; if it changed, keeps the old copy as relay.js.bak,
// installs the new one, shows a Mac notification and restarts (launchd starts it again).
// The helper scripts (menu bar, watchdog, controls) update with the relay, so fixes to them reach this Mac
// without running the installer again. The watchdog's launchd agent is installed here too if it's missing.
const HELPERS = [['menubar.sh', 'menubar/streamlens.5s.sh'], ['watchdog.sh', 'watchdog.sh'], ['relayctl.sh', 'relayctl.sh'], ['autoupdate.sh', 'autoupdate.sh']];
async function updateHelpers() {
  for (const [src, dst] of HELPERS) {
    try {
      const r = await fetch('https://streamlens.pages.dev/relay/' + src + '?' + Date.now(), { signal: AbortSignal.timeout(15000) }); if (!r.ok) continue;
      const code = await r.text(); if (!code.startsWith('#!/bin/bash')) continue;
      const f = path.join(HOME, dst); let old = ''; try { old = fs.readFileSync(f, 'utf8'); } catch (e) { /* new */ }
      if (code !== old) {
        fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f + '.new', code, { mode: 0o755 });
        // a script that doesn't parse never replaces a working one (12-23 review: only its first line was checked)
        const ok = await new Promise((res) => execFile('bash', ['-n', f + '.new'], { timeout: 10000 }, (e) => res(!e)));
        if (ok) { fs.renameSync(f + '.new', f); log('updated helper', dst); } else { fs.unlink(f + '.new', () => {}); log('helper', dst, 'does not parse: kept the old one'); }
      }
    } catch (e) { /* offline */ }
  }
  if (process.platform !== 'darwin') return;
  const plist = path.join(os.homedir(), 'Library/LaunchAgents/com.streamlens.watchdog.plist');
  if (!fs.existsSync(plist) && fs.existsSync(path.join(HOME, 'watchdog.sh'))) {
    fs.writeFileSync(plist, `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>com.streamlens.watchdog</string>
  <key>ProgramArguments</key><array><string>/bin/bash</string><string>${path.join(HOME, 'watchdog.sh')}</string></array>
  <key>EnvironmentVariables</key><dict><key>PATH</key><string>${path.dirname(process.execPath)}:/usr/bin:/bin:/usr/sbin:/sbin</string></dict>
  <key>StartInterval</key><integer>60</integer>
  <key>RunAtLoad</key><true/>
  <key>LowPriorityIO</key><true/>
  <key>ProcessType</key><string>Background</string>
</dict></plist>
`);
    try { execFileSync('launchctl', ['bootstrap', 'gui/' + process.getuid(), plist]); log('installed the watchdog'); } catch (e) { log('watchdog install:', e.message); }
  }
}
// ---------- Versions kept for rollback ----------
// Every version this Mac runs is kept in versions/ (the 4 newest), so the owner can roll back from the app
// (/versions, /rollback?to=, or hub 'rollback <token>' when the tunnel is down) or from the menu bar
// (relayctl.sh rollback). A rollback turns automatic updates off (every older version honours that);
// 'latest' turns them back on and updates at once.
const VDIR = path.join(HOME, 'versions');
const vtok = (v) => String(v).replace(/[^0-9A-Za-z-]/g, '_');
function keepVersion() {
  try {
    fs.mkdirSync(VDIR, { recursive: true });
    const f = path.join(VDIR, 'relay-' + vtok(VERSION) + '.js');
    if (!fs.existsSync(f)) fs.copyFileSync(__filename, f);
    const all = fs.readdirSync(VDIR).filter((x) => /^relay-.+\.js$/.test(x)).map((x) => ({ x, t: fs.statSync(path.join(VDIR, x)).mtimeMs })).sort((a, b) => b.t - a.t);
    all.slice(4).forEach((o) => fs.unlinkSync(path.join(VDIR, o.x)));
  } catch (e) { log('could not keep this version:', e.message); }
}
// first run of relay i: the versions before it come from the .bak (the one just replaced) and from GitHub (known
// good ones, one small download each, only while fewer than 3 are kept)
async function seedVersions() {
  try {
    const bak = fs.readFileSync(__filename + '.bak', 'utf8'); const v = (bak.match(/const VERSION = '([^']+)'/) || [])[1];
    const f = v && path.join(VDIR, 'relay-' + vtok(v) + '.js');
    if (f && !fs.existsSync(f)) { fs.writeFileSync(f, bak); fs.utimesSync(f, new Date(Date.now() - 60000), new Date(Date.now() - 60000)); }
  } catch (e) { /* no backup */ }
  const known = [['2026-12-15_g', 'e57ea14'], ['2026-12-15_e', 'b7b2097']];
  for (let i = 0; i < known.length && listVersions().length < 4; i++) {
    const [tok, sha] = known[i], f = path.join(VDIR, 'relay-' + tok + '.js');
    if (fs.existsSync(f)) continue;
    try { const r = await fetch(`https://raw.githubusercontent.com/justpassitman/streamv/${sha}/relay/relay.js`, { signal: AbortSignal.timeout(15000) }); if (r.ok) { fs.writeFileSync(f, await r.text()); const t = new Date(Date.now() - 120000 * (i + 2)); fs.utimesSync(f, t, t); } } catch (e) { /* offline: next start */ }
  }
}
if (!NO_TUNNEL) { keepVersion(); setTimeout(() => seedVersions().catch(() => {}), 20000); }
function listVersions() {
  try { return fs.readdirSync(VDIR).filter((x) => /^relay-.+\.js$/.test(x)).map((x) => ({ tok: x.slice(6, -3), t: fs.statSync(path.join(VDIR, x)).mtimeMs })).sort((a, b) => b.t - a.t).map((o) => o.tok); } catch (e) { return []; }
}
function setAutoUpdate(on) {
  if (!saveConf({ autoUpdate: on })) log('config not saved');
}
// config.json changes: written whole (0600) then renamed; true once it is on disk
function saveConf(patch) {
  try { const f = path.join(HOME, 'config.json'); const c = Object.assign(JSON.parse(fs.readFileSync(f, 'utf8')), patch); fs.writeFileSync(f + '.new', JSON.stringify(c)); fs.chmodSync(f + '.new', 0o600); fs.renameSync(f + '.new', f); Object.assign(CONF, patch); return JSON.parse(fs.readFileSync(f, 'utf8')).macKey === CONF.macKey || !patch.macKey; } catch (e) { return false; }
}
function rollback(tok) {
  if (tok === 'latest') { setAutoUpdate(true); log('back to the latest version (automatic updates on)'); setTimeout(() => checkUpdate(true), 500); return 'updating to the latest version'; }
  if (tok === 'prev') tok = listVersions().find((t) => t !== vtok(VERSION)) || '';
  const f = path.join(VDIR, 'relay-' + vtok(tok) + '.js');
  if (!tok || !fs.existsSync(f)) return 'version not on this Mac';
  // relays before 12-24 a have no Mac key: the server refuses them (no hub, no tunnel address), so going back that far
  // breaks the relay until the owner reinstalls; anyone with the relay code can ask for a rollback (12-24 security review)
  if (relVer(tok.replace('_', ' ')) < relVer(ROLLBACK_FLOOR)) return 'too old: versions before ' + ROLLBACK_FLOOR + ' cannot connect any more';
  try { execFileSync(process.execPath, ['--check', f]); } catch (e) { return 'that saved version is damaged'; }
  if (vtok(tok) === vtok(VERSION)) return 'already running it';
  fs.writeFileSync(__filename + '.bak', fs.readFileSync(__filename));
  fs.copyFileSync(f, __filename + '.new'); fs.renameSync(__filename + '.new', __filename);
  setAutoUpdate(false);
  log('rolled back', VERSION, '->', tok, '(automatic updates off)');
  noteExit('rollback'); setTimeout(() => shutdown(0), 1500);
  return 'rolling back to ' + tok.replace('_', ' ');
}
setInterval(() => {
  try { for (const x of fs.readdirSync(HOME)) { const m = x.match(/^rollback-to-(.+)$/); if (m) { fs.unlinkSync(path.join(HOME, x)); log('menu:', rollback(m[1])); } } } catch (e) { /* ignore */ }
}, 3000);
// versions read 'YYYY-MM-DD x' (x = a..z, then aa..): comparable text
const ROLLBACK_FLOOR = '2026-12-24 a';
const relVer = (v) => String(v).replace(/ ([a-z]+)$/, (m, l) => ' ' + String(l.length).padStart(2, '0') + l);
async function checkUpdate(manual) {
  if (sessions.size) return;
  const auto = CONF.autoUpdate !== false;
  if (!auto && !manual) return;
  await updateHelpers();
  try {
    const r = await fetch('https://streamlens.pages.dev/relay/relay.js?' + Date.now(), { signal: AbortSignal.timeout(15000) });
    if (!r.ok) return;
    const code = await r.text();
    const me = fs.readFileSync(__filename, 'utf8');
    const v = (code.match(/const VERSION = '([^']+)'/) || [])[1];
    if (!v || !code.includes('StreamLens Mac relay') || code === me) return;
    // 12-23 review: only a NEWER version (a stale Pages copy downgraded the Mac), and only code that compiles (the
    // rollback already checked; the update did not)
    // the copy the watchdog rolled back from (relay.js.broken) is never installed again: it looped crash -> rollback -> update
    try { if (code === fs.readFileSync(__filename + '.broken', 'utf8')) { log('update skipped: published ' + v + ' is the copy rolled back as broken'); return; } } catch (e) { /* none */ }
    if (relVer(v) < relVer(VERSION) && !manual) { log('update skipped: published ' + v + ' is older than ' + VERSION); return; }
    fs.writeFileSync(__filename + '.chk.js', code);
    const ok = await new Promise((res) => execFile(process.execPath, ['--check', __filename + '.chk.js'], { timeout: 20000 }, (e) => res(!e)));
    fs.unlink(__filename + '.chk.js', () => {});
    if (!ok) { log('update skipped: published ' + v + ' does not compile'); report('error', { error: 'update ' + v + ' does not compile: skipped' }); return; }
    fs.writeFileSync(__filename + '.bak', me);
    fs.writeFileSync(__filename + '.new', code); fs.renameSync(__filename + '.new', __filename);
    log('updated', VERSION, '->', v);
    if (process.platform === 'darwin') spawn('osascript', ['-e', `display notification "Updated to ${v}" with title "StreamLens relay"`], { stdio: 'ignore' });
    noteExit('update'); setTimeout(() => shutdown(0), 1500);
  } catch (e) { /* offline */ }
}
// Updates are pushed: when a new relay is published, the SpeedLens server calls this relay's /update once
// (through its tunnel). If you're watching, the update waits until the stream ends. No timers: besides that,
// the relay only checks once when it starts (catches an update sent while the Mac was asleep or off).
let pendingUpdate = false;
// 12-11 09:09: an update pushed in the seconds after a Kick video failed on the relay (no session left = 'idle')
// restarted the relay mid-attempt; its tunnel address changed and the glasses fell back to direct. A pushed update
// now also waits until 2 min after the last stream request or wake (one timer, no polling).
let updTimer = null;
function updateWhenIdle() {
  if (sessions.size) { pendingUpdate = true; return; }
  const wait = 120000 - (Date.now() - lastUse);
  if (wait > 0) {
    pendingUpdate = true; clearTimeout(updTimer);
    updTimer = setTimeout(() => { updTimer = null; if (pendingUpdate && !sessions.size) { pendingUpdate = false; updateWhenIdle(); } }, wait + 5000);
    return;
  }
  pendingUpdate = false; checkUpdate();
}
if (!NO_TUNNEL) setTimeout(checkUpdate, 60000);
// helper scripts (watchdog, menu) right away: an old watchdog must not be left running a broken check
if (!NO_TUNNEL) setTimeout(() => { updateHelpers().catch(() => {}); }, 3000);
// the menu bar's "Update now" touches this file
setInterval(() => { const f = path.join(HOME, 'update-now'); if (fs.existsSync(f)) { fs.unlinkSync(f); checkUpdate(true); } }, 3000);
function shutdown(code) {
  for (const s of [...sessions.values()]) { try { endSession(s, 'shutdown'); } catch (e) { /* ignore */ } }
  try { if (tunnelProc) tunnelProc.kill(); } catch (e) { /* ignore */ }
  try { if (caff) caff.kill(); } catch (e) { /* ignore */ }
  setTimeout(() => process.exit(code), 300);
}
// tell the server about this start (and why the last run ended), once the network is up
setTimeout(() => report('start', { prevExit, log: prevExit && prevExit.why !== 'update' ? logTail(80) : '' }), 8000);
// the menu bar's "Send log to Claude" touches this file
setInterval(() => { const f = path.join(HOME, 'send-log'); if (fs.existsSync(f)) { try { fs.unlinkSync(f); } catch (e) { /* ignore */ } report('log', { log: logTail(300), status: (() => { try { return fs.readFileSync(path.join(HOME, 'status.txt'), 'utf8'); } catch (e) { return ''; } })() }).then(() => log('log sent to the StreamLens server')); } }, 3000);
booted = true; // keep this the last line: see uncaughtException
