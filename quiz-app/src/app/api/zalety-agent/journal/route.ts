// The agent's journal for «Залёты ниши»: what it noticed, what it thinks, what it changed, and a week later
// what came of it. Entries are events type zalety_journal; Sasha reads them on /admin/zalety.
// Outside the agent's zone: the agent writes entries through this route but cannot change how they are kept.
//
//   GET  ?limit=50                                   → { entries }  (newest first)
//   POST { noticed, hypothesis, change, metric, baseline, pr?, checkDays? }   → new entry, check in 7 days by default
//   POST { id, result, verdict: 'kept' | 'reverted' | 'no-effect' }          → closes the entry
//   Authorization: Bearer <Sasha's studio key>
import { prisma } from '@/lib/prisma';
import { actorForKey, keyFromRequest } from '@/lib/studio/keys';
import { JOURNAL_TYPE as TYPE, listJournal } from '@/lib/zalety-agent/journal';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const VERDICTS = ['kept', 'reverted', 'no-effect'];
const allowed = (request: Request) => actorForKey(keyFromRequest(request.url, request.headers.get('authorization'))) === 'sasha';
const str = (v: unknown, max = 600) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

export async function GET(request: Request) {
  if (!allowed(request)) return Response.json({ error: 'Unauthorized' }, { status: 401 });
  const limit = Math.min(200, Math.max(1, Number(new URL(request.url).searchParams.get('limit')) || 50));
  return Response.json({ entries: await listJournal(limit) }, { headers: { 'Cache-Control': 'no-store' } });
}

export async function POST(request: Request) {
  if (!allowed(request)) return Response.json({ error: 'Unauthorized' }, { status: 401 });
  const b = (await request.json().catch(() => ({}))) as Record<string, unknown>;

  if (b.id) {
    const verdict = str(b.verdict, 20);
    const result = str(b.result, 1200);
    if (!VERDICTS.includes(verdict) || !result) return Response.json({ error: 'need result and verdict: ' + VERDICTS.join('|') }, { status: 400 });
    const old = await prisma.event.findFirst({ where: { id: String(b.id), type: TYPE } });
    if (!old) return Response.json({ error: 'no such entry' }, { status: 404 });
    const metadata = { ...(old.metadata as object), result, verdict, closedAt: new Date().toISOString() };
    await prisma.event.update({ where: { id: old.id }, data: { metadata } });
    return Response.json({ ok: true, id: old.id });
  }

  const e = { noticed: str(b.noticed), hypothesis: str(b.hypothesis), change: str(b.change), metric: str(b.metric, 200), baseline: str(b.baseline, 200) };
  const missing = Object.entries(e).filter(([, v]) => !v).map(([k]) => k);
  if (missing.length) return Response.json({ error: 'missing: ' + missing.join(', ') }, { status: 400 });
  const days = Math.min(28, Math.max(1, Number(b.checkDays) || 7));
  const created = await prisma.event.create({
    data: { type: TYPE, metadata: { ...e, pr: str(b.pr, 200) || null, checkAt: new Date(Date.now() + days * 86400e3).toISOString(), result: null, verdict: null, closedAt: null } },
  });
  return Response.json({ ok: true, id: created.id });
}
