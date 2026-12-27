// Daily snapshot of «Залёты ниши» for the agent: the day's numbers from the base plus the Clarity export,
// kept as events type zalety_snapshot (one per Moscow day). Clarity keeps only 3 days and 10 calls a day,
// so this is the agent's memory of behaviour. Outside the agent's zone: it cannot rewrite its own inputs.
//
//   POST { clarity }        Authorization: Bearer <Sasha's studio key>   (scripts/zalety-agent/clarity.mjs, daily)
//   GET  ?days=30           → { cohorts, snapshots: [{ day, db, clarity }] }
import { prisma } from '@/lib/prisma';
import { actorForKey, keyFromRequest } from '@/lib/studio/keys';
import { cohorts, weekStats } from '@/lib/zalety/stats';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const TYPE = 'zalety_snapshot';
const allowed = (request: Request) => actorForKey(keyFromRequest(request.url, request.headers.get('authorization'))) === 'sasha';
const mskDay = () => new Date(Date.now() + 3 * 3600e3 - 3600e3).toISOString().slice(0, 10); // run after midnight counts for the day before

export async function POST(request: Request) {
  if (!allowed(request)) return Response.json({ error: 'Unauthorized' }, { status: 401 });
  const body = (await request.json().catch(() => ({}))) as { clarity?: unknown; day?: string };
  const day = /^\d{4}-\d{2}-\d{2}$/.test(body.day ?? '') ? body.day! : mskDay();
  const [s, c] = await Promise.all([weekStats(1), cohorts()]);
  const { lastErrors, topRef, topNiches, custom, ...db } = s;
  void lastErrors; void topRef; void topNiches; void custom;
  const metadata = JSON.parse(JSON.stringify({ day, db, cohorts: c, clarity: body.clarity ?? null }));
  const old = await prisma.event.findFirst({ where: { type: TYPE, metadata: { path: ['day'], equals: day } } });
  if (old) await prisma.event.update({ where: { id: old.id }, data: { metadata } });
  else await prisma.event.create({ data: { type: TYPE, metadata } });
  return Response.json({ ok: true, day, opens: db.openPeople, clarityPaths: body.clarity ? Object.keys((body.clarity as { paths?: object }).paths ?? {}).length : 0 });
}

export async function GET(request: Request) {
  if (!allowed(request)) return Response.json({ error: 'Unauthorized' }, { status: 401 });
  const days = Math.min(120, Math.max(1, Number(new URL(request.url).searchParams.get('days')) || 30));
  const rows = await prisma.event.findMany({
    where: { type: TYPE, createdAt: { gte: new Date(Date.now() - (days + 2) * 86400e3) } }, orderBy: { createdAt: 'asc' },
  });
  return Response.json({ cohorts: await cohorts(), snapshots: rows.map((r: { metadata: unknown }) => r.metadata) }, { headers: { 'Cache-Control': 'no-store' } });
}
