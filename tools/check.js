#!/usr/bin/env node
// StreamLens pre-push check (12-23, owner: "a clever way to prevent those things", after the review that unified the
// 12-19..12-22 changes). Every session runs `node tools/check.js` before pushing; GitHub runs it after each push to main
// (.github/workflows/check.yml). It fails (exit 1) on:
//  1. code that doesn't compile: relay, servers, tools, the app's inline scripts;
//  2. rules of CLAUDE.md that are easy to forget: APP_VERSION = version.json, APP_TIME / VERSION_TIME as HH:MM, a version
//     bump when the app or the relay changed, a new CHANGES.md entry, results.json limits, tuning.json inside the app's
//     ranges and minHeight 360;
//  3. a RATCHET against the drift the 12-23 review removed: duplicated long code lines, and patterns that have a shared
//     helper (see SHARED below). Their count may go down, never up, compared with the base (origin/main, or the commit
//     before the push on GitHub). So old code is never blocked, but each change can only make it cleaner.
// Usage: node tools/check.js [base-ref]   (default: origin/main; with no base, only checks 1-2 run)
'use strict';
const fs = require('fs'), path = require('path'), vm = require('vm'), { execFileSync } = require('child_process');
const ROOT = path.resolve(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const errors = [], notes = [];
const fail = (m) => errors.push(m), note = (m) => notes.push(m);

// ---- base version of a file (the ratchet and the 'did it change' rules compare with it)
let base = process.argv[2] || 'origin/main';
const git = (...a) => { try { return execFileSync('git', a, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64e6 }); } catch (e) { return null; } };
if (/^0+$/.test(base) || git('rev-parse', '--verify', '--quiet', base + '^{commit}') === null) { note('no base ' + base + ': ratchet and change rules skipped'); base = null; }
const atBase = (f) => (base ? git('show', base + ':' + f) : null);
const changed = (f) => base !== null && atBase(f) !== read(f);

// ---- 1. everything compiles
const JS = ['relay/relay.js', 'server/worker.js', 'worker.js', 'config.js', ...fs.readdirSync(path.join(ROOT, 'tools')).filter((f) => f.endsWith('.js')).map((f) => 'tools/' + f)];
for (const f of JS) {
  if (!fs.existsSync(path.join(ROOT, f))) continue;
  try { execFileSync(process.execPath, ['--check', path.join(ROOT, f)], { stdio: ['ignore', 'ignore', 'pipe'] }); } catch (e) { fail(f + ' does not compile: ' + String(e.stderr || e.message).split('\n').slice(0, 5).join(' ')); }
}
const html = read('index.html');
const scripts = (h) => [...h.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
scripts(html).forEach((code, i) => { try { new vm.Script(code, { filename: 'index.html script ' + (i + 1) }); } catch (e) { fail('index.html inline script ' + (i + 1) + ' does not compile: ' + e.message); } });

// ---- 2. CLAUDE.md rules
const appV = (html.match(/const APP_VERSION = '([^']+)'/) || [])[1], appT = (html.match(/const APP_TIME = '([^']*)'/) || [])[1];
let verJson = ''; try { verJson = JSON.parse(read('version.json')).version; } catch (e) { fail('version.json is not valid JSON'); }
if (!appV) fail('index.html: APP_VERSION not found');
else if (appV !== verJson) fail('APP_VERSION "' + appV + '" differs from version.json "' + verJson + '" (CLAUDE.md: same text)');
if (!/^\d{2}:\d{2}$/.test(appT || '')) fail('index.html: APP_TIME must be the Paris time HH:MM of the push');
const relay = read('relay/relay.js');
const relV = (relay.match(/const VERSION = '([^']+)'/) || [])[1], relT = (relay.match(/const VERSION_TIME = '([^']*)'/) || [])[1];
if (!relV) fail('relay.js: VERSION not found');
if (!/^\d{2}:\d{2}$/.test(relT || '')) fail('relay.js: VERSION_TIME must be the Paris time HH:MM of the push');
if (base) {
  const bHtml = atBase('index.html'), bRelay = atBase('relay/relay.js');
  if (bHtml && bHtml !== html && (bHtml.match(/const APP_VERSION = '([^']+)'/) || [])[1] === appV) fail('index.html changed but APP_VERSION is still "' + appV + '": bump it (and version.json, APP_TIME)');
  if (bRelay && bRelay !== relay && (bRelay.match(/const VERSION = '([^']+)'/) || [])[1] === relV) fail('relay.js changed but VERSION is still "' + relV + '": bump it (and VERSION_TIME)');
  const code = ['index.html', 'relay/relay.js', 'server/worker.js', 'worker.js', 'config.js', 'tuning.json'].filter(changed);
  const bCh = atBase('CHANGES.md');
  if (code.length && bCh !== null && read('CHANGES.md') === bCh) fail('changed ' + code.join(', ') + ' without a new CHANGES.md entry (CLAUDE.md rule 3)');
}
const top = read('CHANGES.md').split('\n').find((l) => l.startsWith('- '));
if (top && !/^- \d{4}-\d{2}-\d{2} \d{2}:\d{2} \(Paris\) · (main chat|daily|follow-up) · /.test(top)) fail('CHANGES.md top entry must read "- YYYY-MM-DD HH:MM (Paris) · main chat|daily|follow-up · files · what and why"');
try {
  const r = JSON.parse(read('results.json'));
  const wins = r.wins || [];
  if (wins.length > 6) fail('results.json: max 6 wins');
  wins.forEach((w, i) => {
    if (String(w.text || '').length > 15) fail('results.json wins[' + i + '].text over 15 characters: "' + w.text + '"');
    if (String(w.result || '').length > 14) fail('results.json wins[' + i + '].result over 14 characters: "' + w.result + '"');
    if (w.measured === false && w.result !== 'measuring') fail('results.json wins[' + i + ']: not measured, so result must be "measuring" (never invent numbers)');
  });
  if ((r.live || []).length > 3) fail('results.json: max 3 live entries');
  if (r.next && String(r.next.text || '').length > 15) fail('results.json next.text over 15 characters');
} catch (e) { fail('results.json is not valid JSON: ' + e.message); }
try {
  const t = JSON.parse(read('tuning.json'));
  if (t.minHeight !== undefined && t.minHeight !== 360) fail('tuning.json: minHeight must stay 360 (owner: never 160p)');
  const rm = html.match(/const TUNE_RANGE = (\{[\s\S]*?\});/);
  if (rm) {
    const range = vm.runInNewContext('(' + rm[1] + ')');
    for (const [k, v] of Object.entries(t)) if (range[k] && typeof v === 'number' && (v < range[k][0] || v > range[k][1])) fail('tuning.json ' + k + '=' + v + ' is outside the app\'s range ' + JSON.stringify(range[k]) + ' (the app would ignore it)');
  }
} catch (e) { fail('tuning.json is not valid JSON: ' + e.message); }

// ---- 3. the ratchet: may go down, never up
// Each entry: a pattern that has a shared helper since the 12-23 review, and that helper. Counts are compared with the base.
const SHARED = [
  ['index.html', /\$\('pl-box'\)\.querySelector\('video'\)/g, 'use curVideo()'],
  ['index.html', /String\(relay\.v \|\| ''\) >=/g, "use relayHas('<version>')"],
  ['index.html', /\.pf \+ '\/' \+ String\([a-z]+\.login/g, 'use memoKey(it)'],
  ['index.html', /\(\(net\.ttfb \|\| \d+\) \/ 1000 \+/g, 'use loadRatio(bits, bps, dur)'],
  ['index.html', /relay\.resting = !!hj\.paused/g, 'use relayInfo(hj)'],
  ['index.html', /fb\.pieces = \[\]/g, 'use fbReset()'],
  ['index.html', /\(lo\|hi\|max/g, 'use RELAY_TIERS / TIER_IN_URL'],
  ['relay/relay.js', /cpuSecOf\(/g, 'measure encoder speed with speedMeter(s, slot, encOf, minMs) (runs ps only per window)'],
  ['relay/relay.js', /\/http\|tcp\|tls/g, 'use NET_ERR'],
  ['relay/relay.js', /\.vb \* 1\.4/g, 'use capKbps(t) / capOn(t)'],
  ['relay/relay.js', /\['lo', 'hi', 'max'/g, 'use LIVE_LEVELS / VOD_LEVELS'],
  ['relay/relay.js', /await guardRecover\(\);\s*guardCheck\(\);/g, 'use await guardGate()'],
  ['relay/relay.js', /execFileSync\(|execSync\(|spawnSync\(/g, 'a synchronous child process blocks every stream the relay serves: use the async run() / spawn'],
  ['relay/relay.js', /setInterval\(/g, 'a new timer on the Mac: hook into an existing loop if you can (the Mac must stay quiet)'],
  ['index.html', /!== [a-zA-Z0-9]+\.(it|key)\)/g, 'per-stream state: register its reset with onStreamReset(() => ...) next to its declaration instead of detecting a new stream'],
  ['relay/relay.js', /sessions\.delete\(/g, 'a session ends through endSession(s, why) (clears all its state)'],
];
// the one per-stream reset (12-23 u): destroyPlayer must run streamReset(), after the reports, before the teardown
{
  const h = read('index.html'), i = h.indexOf('function destroyPlayer()'), body = i < 0 ? '' : h.slice(i, h.indexOf('\n  }\n', i));
  if (!/streamReset\(\)/.test(body)) fail('index.html: destroyPlayer() no longer calls streamReset() (the one reset of all per-stream state)');
  else if (body.indexOf('fbSend()') > body.indexOf('streamReset()')) fail("index.html: destroyPlayer() resets before fbSend(): the stream's last report would carry reset values");
}
// duplicated long lines (normalized): copy-pasted logic that should be one helper. Comments and closing lines ignored.
function dupLines(text) {
  const seen = new Map();
  for (const raw of text.split('\n')) {
    const l = raw.trim().replace(/\s+/g, ' ');
    if (l.length < 70 || l.startsWith('//') || l.startsWith('*') || l.startsWith('/*') || /^[})\]; ,]*$/.test(l)) continue;
    seen.set(l, (seen.get(l) || 0) + 1);
  }
  return new Map([...seen].filter(([, n]) => n > 1));
}
if (base) {
  for (const [f, re, why] of SHARED) {
    const now = (read(f).match(re) || []).length, was = ((atBase(f) || '').match(re) || []).length;
    if (atBase(f) !== null && now > was) fail(f + ': ' + re.source + ' went from ' + was + ' to ' + now + ' - ' + why);
  }
  for (const f of ['index.html', 'relay/relay.js', 'server/worker.js']) {
    const b = atBase(f); if (b === null) continue;
    const nowD = dupLines(read(f)), wasD = dupLines(b);
    for (const [l, n] of nowD) if (n > (wasD.get(l) || 1)) fail(f + ': new duplicated line (' + n + 'x), make it one helper: ' + l.slice(0, 140));
  }
}

for (const n of notes) console.log('note: ' + n);
if (errors.length) { console.log('StreamLens check: ' + errors.length + ' problem(s)\n- ' + errors.join('\n- ')); process.exit(1); }
console.log('StreamLens check: ok (app ' + appV + ' ' + appT + ', relay ' + relV + ' ' + relT + (base ? ', compared with ' + base : '') + ')');
