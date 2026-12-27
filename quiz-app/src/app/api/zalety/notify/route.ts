// Monday message «новые 3 залёта твоей ниши» to everyone who picked a niche (bot @testtoyzbot,
// button opens /zalety). The bank calls it after /api/zalety/sync; each call sends up to a batch
// and answers { left }, so the bank repeats until left = 0. Each person gets one message a week.
//
//   POST { week: 'YYYY-MM-DD', dry?: true }   Authorization: Bearer <Sasha's studio key>

import { actorForKey, keyFromRequest } from '@/lib/studio/keys';
import { sendBotMessage } from '@/lib/telegram';
import { latestWeek, markNotified, toNotify, ZALETY_CB_OFF } from '@/lib/zalety/store';
import { logZ } from '@/lib/zalety/track';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const CABINET = (process.env.NEXT_PUBLIC_CABINET_URL || 'https://world.thesashatoyz.com').replace(/\/$/, '');
const BATCH = 200;
const BUDGET_MS = 45_000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function notifyText(title: string) {
  return `Новые 3 залёта недели в нише «${title}»: что залетело, почему и какой заход взять себе.`;
}

export async function POST(request: Request) {
  if (actorForKey(keyFromRequest(request.url, request.headers.get('authorization'))) !== 'sasha') {
    return Response.json({ error: 'Unauthorized' }, { status: 401 });
  }
  const body = (await request.json().catch(() => ({}))) as { week?: string; dry?: boolean };
  const week = await latestWeek();
  if (!week || (body.week && body.week !== week)) {
    return Response.json({ error: `последняя неделя в базе ${week ?? 'нет'}, а просили ${body.week}` }, { status: 409 });
  }
  const queue = await toNotify(week, BATCH);
  if (body.dry) return Response.json({ ok: true, week, would: queue.length });

  const started = Date.now();
  let sent = 0, blocked = 0, failed = 0;
  for (const p of queue) {
    if (Date.now() - started > BUDGET_MS) break;
    const r = await sendBotMessage(
      Number(p.telegram_id),
      notifyText(p.title),
      { inline_keyboard: [
        [{ text: 'Открыть залёты', web_app: { url: `${CABINET}/zalety?src=pn` } }],
        [{ text: 'Отписаться от рассылки', callback_data: ZALETY_CB_OFF }],
      ] },
      null,
    );
    // Blocked bot or a dead chat: mark too, or every call would retry them forever.
    if (r.ok || r.blocked) await markNotified(p.telegram_id, week);
    if (r.ok) sent++; else if (r.blocked) blocked++; else failed++;
    await sleep(40); // well under Telegram's 30 messages a second
  }
  const left = (await toNotify(week, BATCH)).length;
  await logZ(null, 'notify', { week, sent, blocked, failed, left });
  if (failed > 0) await logZ(null, 'server_error', { where: 'notify', msg: `не ушло ${failed} сообщений` });
  return Response.json({ ok: true, week, sent, blocked, failed, left });
}
