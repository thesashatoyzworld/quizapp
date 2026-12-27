// Daily: one Clarity export (last 24h, by URL) folded into per-page numbers, sent with the base numbers
// to /api/zalety-agent/snapshot. Clarity allows 10 calls a day and keeps 3 days; this uses one.
// Env: CLARITY_API_TOKEN, STUDIO_KEY, BASE (default prod). DRY=1 prints instead of sending.

// "https://host/zalety?src=bc#tgWebAppData=…" → "/zalety" (Telegram init data never leaves this function)
export function pathOf(url) {
  const m = String(url || '').match(/^https?:\/\/[^/]+(\/[^?#]*)?/);
  const p = (m?.[1] || '/').replace(/\/[0-9a-f-]{8,}.*$/i, '/:id').replace(/\/+$/, '');
  return p || '/';
}

const SHARE = { DeadClickCount: 'dead', RageClickCount: 'rage', QuickbackClick: 'quickback', ScriptErrorCount: 'scriptError', ErrorClickCount: 'errorClick', ExcessiveScroll: 'excessiveScroll' };

export function aggregate(data) {
  const byUrl = new Map(); // full url → sessions, to weight time and scroll
  const paths = {};
  const P = (url) => (paths[pathOf(url)] ??= { sessions: 0, bots: 0, users: 0, _t: 0, _a: 0, _w: 0, _s: 0, _sw: 0 });
  const metric = (name) => data.find((m) => m.metricName === name)?.information ?? [];
  for (const r of metric('Traffic')) {
    const p = P(r.Url), n = Number(r.totalSessionCount) || 0;
    p.sessions += n; p.bots += Number(r.totalBotSessionCount) || 0; p.users += Number(r.distinctUserCount) || 0;
    byUrl.set(r.Url, (byUrl.get(r.Url) ?? 0) + n);
  }
  for (const r of metric('EngagementTime')) {
    const p = P(r.Url), w = byUrl.get(r.Url) || 1;
    p._t += (Number(r.totalTime) || 0) * w; p._a += (Number(r.activeTime) || 0) * w; p._w += w;
  }
  for (const r of metric('ScrollDepth')) {
    const p = P(r.Url), w = byUrl.get(r.Url) || 1;
    p._s += (Number(r.averageScrollDepth) || 0) * w; p._sw += w;
  }
  for (const [name, key] of Object.entries(SHARE)) {
    for (const r of metric(name)) {
      const p = P(r.Url);
      p[key] = (p[key] ?? 0) + (Number(r.sessionsCount) || 0) * (Number(r.sessionsWithMetricPercentage) || 0) / 100;
    }
  }
  const out = {};
  for (const [k, p] of Object.entries(paths)) {
    if (!p.sessions) continue;
    const o = { sessions: p.sessions, bots: p.bots, users: p.users,
      totalTime: p._w ? Math.round(p._t / p._w) : null, activeTime: p._w ? Math.round(p._a / p._w) : null,
      scroll: p._sw ? Math.round(p._s / p._sw) : null };
    for (const key of Object.values(SHARE)) o[key + 'Pct'] = Math.round(((p[key] ?? 0) / p.sessions) * 1000) / 10;
    out[k] = o;
  }
  return { at: new Date().toISOString(), numOfDays: 1, paths: out };
}

async function main() {
  const base = process.env.BASE || 'https://world.thesashatoyz.com';
  let clarity = null;
  if (process.env.CLARITY_API_TOKEN) {
    const r = await fetch('https://www.clarity.ms/export-data/api/v1/project-live-insights?numOfDays=1&dimension1=URL', {
      headers: { Authorization: 'Bearer ' + process.env.CLARITY_API_TOKEN },
    });
    if (r.ok) clarity = aggregate(await r.json());
    else console.log('clarity', r.status, (await r.text()).slice(0, 200));
  } else console.log('no CLARITY_API_TOKEN, base numbers only');
  if (process.env.DRY) { console.log(JSON.stringify(clarity, null, 1)); return; }
  const r = await fetch(base + '/api/zalety-agent/snapshot', {
    method: 'POST', headers: { Authorization: 'Bearer ' + process.env.STUDIO_KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify({ clarity }),
  });
  const text = await r.text();
  console.log('snapshot', r.status, text.slice(0, 300));
  if (!r.ok) process.exit(1);
}

if (import.meta.url === `file://${process.argv[1]}`) await main();
