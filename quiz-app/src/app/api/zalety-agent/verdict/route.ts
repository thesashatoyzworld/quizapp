// Did an agent's change hurt «Залёты ниши»? Called by .github/workflows/zalety-agent-rollback.yml
// two hours after the change went live. Outside the agent's zone on purpose.
//
//   POST { from: ISO merge time, hours?: 2 }                       → { bad, reasons, now, base }
//   POST { notify: 'reverted' | 'stuck', pr, title, reasons, url }  → message to Sasha in the bot
//   Authorization: Bearer <Sasha's studio key>
//
// Compared with the same hours a week earlier (Monday pushes make days unlike each other). Thresholds
// are loose on purpose: a few dozen people a day open the app, small numbers swing on their own.
import { prisma } from '@/lib/prisma';
import { actorForKey, keyFromRequest } from '@/lib/studio/keys';
import { sendBotMessage } from '@/lib/telegram';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const SASHA = 788334680;
const NETWORK = ['Load failed', 'Failed to fetch'];   // the phone lost the network, not our code
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

type Window = { errors: number; errPeople: number; opens: number; cards: number };

async function measure(from: Date, to: Date): Promise<Window> {
  const [e] = await prisma.$queryRaw<{ n: bigint; p: bigint }[]>`
    SELECT COUNT(*)::bigint n, COUNT(DISTINCT telegram_id)::bigint p FROM events
    WHERE type = 'zalety_error' AND created_at >= ${from} AND created_at < ${to}
      AND COALESCE(metadata->>'msg', '') <> ALL(${NETWORK})`;
  const [u] = await prisma.$queryRaw<{ opens: bigint; cards: bigint }[]>`
    SELECT COUNT(DISTINCT telegram_id) FILTER (WHERE metadata->>'ev' = 'open')::bigint opens,
           COUNT(DISTINCT telegram_id) FILTER (WHERE metadata->>'ev' = 'card_view')::bigint cards
    FROM events WHERE type = 'zalety_ev' AND created_at >= ${from} AND created_at < ${to}`;
  return { errors: Number(e?.n ?? 0), errPeople: Number(e?.p ?? 0), opens: Number(u?.opens ?? 0), cards: Number(u?.cards ?? 0) };
}

/** Pure rule, exported for tests. */
export function judge(now: Window, week: Window, before: Window): string[] {
  const reasons: string[] = [];
  const baseErr = Math.max(week.errors, before.errors);
  if (now.errors >= 3 && now.errors > 2 * baseErr + 2) reasons.push(`ошибок ${now.errors} (у ${now.errPeople} чел.), обычно до ${baseErr}`);
  if (week.opens >= 10 && now.opens < 0.4 * week.opens) reasons.push(`открыли ${now.opens} чел., неделю назад в те же часы ${week.opens}`);
  if (week.opens >= 10 && now.opens >= 5) {
    const r = now.cards / now.opens, b = week.cards / Math.max(1, week.opens);
    if (r < 0.5 * b) reasons.push(`карточки увидели ${now.cards} из ${now.opens} открывших, обычно ${Math.round(b * 100)}%`);
  }
  return reasons;
}

export async function POST(request: Request) {
  if (actorForKey(keyFromRequest(request.url, request.headers.get('authorization'))) !== 'sasha') {
    return Response.json({ error: 'Unauthorized' }, { status: 401 });
  }
  const body = (await request.json().catch(() => ({}))) as { from?: string; hours?: number; notify?: string; pr?: number; title?: string; reasons?: string[]; url?: string };

  if (body.notify === 'reverted' || body.notify === 'stuck') {
    const why = (body.reasons ?? []).map((r) => `• ${esc(r)}`).join('\n');
    const head = body.notify === 'reverted'
      ? '↩️ <b>Залёты: агент откатил свою правку</b>'
      : '⚠️ <b>Залёты: правка агента испортила цифры, а откатить сам не смог</b>';
    await sendBotMessage(SASHA, `${head}\n\n${esc(body.title ?? '')} (PR #${body.pr})\n${why}${body.url ? `\n\n${esc(body.url)}` : ''}`, undefined, 'HTML');
    return Response.json({ ok: true });
  }

  const from = new Date(body.from ?? '');
  if (Number.isNaN(from.getTime())) return Response.json({ error: 'нужен from' }, { status: 400 });
  const ms = Math.min(6, Math.max(1, Number(body.hours) || 2)) * 3600e3;
  const to = new Date(from.getTime() + ms);
  const weekAgo = 7 * 86400e3;
  const [now, week, before] = await Promise.all([
    measure(from, to),
    measure(new Date(from.getTime() - weekAgo), new Date(to.getTime() - weekAgo)),
    measure(new Date(from.getTime() - ms), from),
  ]);
  const reasons = judge(now, week, before);
  return Response.json({ bad: reasons.length > 0, reasons, now, week, before }, { headers: { 'Cache-Control': 'no-store' } });
}
