// Check of «Залёты ниши» on real people, for the agent's fence (scripts/zalety-agent/smoke.mjs).
// Lives outside the agent's zone on purpose: the agent cannot weaken the check of its own changes.
//
//   GET ?n=12   Authorization: Bearer <Sasha's studio key>
//   → { ok, problems, week, niches, checked: [{ id, niche, sub, picks }] }
import { prisma } from '@/lib/prisma';
import { actorForKey, keyFromRequest } from '@/lib/studio/keys';
import { FREE_PICKS, getChoice, latestWeek, listNiches, picksFor } from '@/lib/zalety/store';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

export async function GET(request: Request) {
  if (actorForKey(keyFromRequest(request.url, request.headers.get('authorization'))) !== 'sasha') {
    return Response.json({ error: 'Unauthorized' }, { status: 401 });
  }
  const n = Math.min(30, Math.max(1, Number(new URL(request.url).searchParams.get('n')) || 12));
  const problems: string[] = [];
  try {
    const [niches, week] = await Promise.all([listNiches(), latestWeek()]);
    if (niches.length < 15) problems.push(`ниш ${niches.length}, ждали от 15`);
    if (!week) problems.push('нет ни одной недели залётов');
    const people = await prisma.$queryRaw<{ telegram_id: bigint }[]>`
      SELECT telegram_id FROM zalety_choice WHERE niche IS NOT NULL ORDER BY random() LIMIT ${n}`;
    const checked: { id: string; niche: string; sub: string | null; picks: number }[] = [];
    let empty = 0;
    for (const p of people) {
      const id = Number(p.telegram_id);
      const choice = await getChoice(id);
      if (!choice?.niche) { problems.push(`${id}: ниша не читается`); continue; }
      const picks = week ? await picksFor(choice.niche, week, choice.sub) : [];
      if (!picks.length) empty++;
      for (const k of picks.slice(0, FREE_PICKS)) {
        if (!k.code || !k.url || !k.author || !Number.isFinite(k.x)) problems.push(`${id}: битая карточка ${k.code || '?'}`);
      }
      checked.push({ id: String(id), niche: choice.niche, sub: choice.sub, picks: picks.length });
    }
    // a thin niche can honestly be empty for a week; a quarter of people without hits is a breakage
    if (people.length && empty / people.length > 0.25) problems.push(`без залётов ${empty} из ${people.length}`);
    return Response.json({ ok: problems.length === 0, problems, week, niches: niches.length, checked }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (e) {
    return Response.json({ ok: false, problems: ['ошибка: ' + String((e as Error)?.message || e).slice(0, 300)] }, { status: 500 });
  }
}
