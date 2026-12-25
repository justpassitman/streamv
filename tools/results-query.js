// Run with the Cloudflare connector (execute tool) to get the numbers for results.json (the owner's widget).
// Measured from real sessions in D1: last 7 days ("now") vs the 7 days before ("before"), and pauses per day.
// The daily review merges this into results.json with its "wins" list (see CLAUDE.md, results.json).
async () => {
  const q = (sql) => cloudflare.request({ method: 'POST', path: `/accounts/${accountId}/d1/database/ab9afa56-9a56-463e-8c9f-29841ed735d9/query`, body: { sql } });
  const rows = (await q("SELECT ts, label, data FROM reports WHERE app='streamlens' AND label IN ('watching','start') AND ts > datetime('now','-14 days')")).result[0].results;
  const now = Date.now(), W = () => ({ secs: 0, stalls: 0, starts: 0, fails: 0, pics: [], relay: 0, top: 0 }), A = { now: W(), before: W() }, day = {};
  for (const x of rows) {
    let d; try { d = JSON.parse(x.data); } catch (e) { continue; }
    const a = A[now - Date.parse(x.ts.replace(' ', 'T') + 'Z') < 7 * 864e5 ? 'now' : 'before'];
    if (x.label === 'watching') {
      // engine '?' = no player existed (a failed start or reconnect): that time was not watching (12-19 c)
      if (/\?$/.test(String(d.engine || ''))) continue;
      // 'play' (app 12-25 a on) = seconds the picture really moved; older reports only have wall-clock 'secs'
      const secs = d.play != null ? +d.play || 0 : +d.secs || 0;
      a.secs += secs; a.stalls += +d.stalls || 0;
      const k = x.ts.slice(0, 10); day[k] = day[k] || { s: 0, p: 0 }; day[k].s += secs; day[k].p += +d.stalls || 0;
      if (String(d.engine || '').startsWith('relay-')) for (const p of d.pieces || []) if (p[4] >= 3.5) { a.relay++; if (p[1] > 100 * 1024) a.top++; }
    } else if (!d.why) { a.starts++; // 'why' = a restart inside a stream (quality change...), not a stream being opened
      if (d.fail) a.fails++; else { const st = (d.steps || []).find((s) => s[0] === 'picture'); if (st) a.pics.push(st[1]); } }
  }
  const med = (v) => (v.length ? [...v].sort((x, y) => x - y)[Math.floor(v.length / 2)] : null);
  const m = (a) => ({ pauses: a.secs ? +(a.stalls / a.secs * 600).toFixed(1) : null, start: med(a.pics) != null ? +(med(a.pics) / 1000).toFixed(1) : null,
    top: a.relay ? Math.round(a.top / a.relay * 100) : null, failed: a.starts ? Math.round(a.fails / a.starts * 100) : null, minutes: Math.round(a.secs / 60) });
  const n = m(A.now), b = m(A.before);
  return {
    updated: new Date().toISOString(),
    metrics: [
      { key: 'pauses', label: 'Pauses per 10 min', now: n.pauses, before: b.pauses, unit: '', better: 'down' },
      { key: 'start', label: 'Time to picture', now: n.start, before: b.start, unit: 's', better: 'down' },
      { key: 'top', label: 'At top quality', now: n.top, before: b.top, unit: '%', better: 'up' },
      { key: 'failed', label: 'Failed starts', now: n.failed, before: b.failed, unit: '%', better: 'down' },
    ],
    watched: { now: n.minutes, before: b.minutes },
    days: Object.keys(day).sort().slice(-14).map((k) => ({ d: k, min: Math.round(day[k].s / 60), pauses: day[k].s ? +(day[k].p / day[k].s * 600).toFixed(1) : null })),
  };
}
