// Every hour: the «Залёты ниши» watcher.
//  1. New errors (events zalety_error: page JS errors, failed cabinet calls, sync/notify failures)
//     go to Sasha in the bot, grouped, each error once.
//  2. Monday after 12:00 MSK: if this week's hits did not arrive from the bank, say so once.
//  3. Monday 20:00 MSK: a weekly digest (people, niches, referral, offers) with a link to /admin/zalety.
// State lives in events type zalety_watch (metadata: seen error ids, flags per week).
import { NextRequest, NextResponse } from 'next/server';
import { sendBotMessage } from '@/lib/telegram';
import { prisma } from '@/lib/prisma';
import { latestWeek } from '@/lib/zalety/store';
import { weekStats } from '@/lib/zalety/stats';
import { agentWeek } from '@/lib/zalety-agent/journal';


export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const SASHA = 788334680;
type State = { seen: string[]; missing?: string; digest?: string };

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function msk(now = new Date()) {
  const d = new Date(now.getTime() + 3 * 3600e3);
  return { day: d.getUTCDay(), hour: d.getUTCHours(), date: d.toISOString().slice(0, 10) };
}

export async function GET(request: NextRequest) {
  if (request.headers.get('authorization') !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  const last = await prisma.event.findFirst({ where: { type: 'zalety_watch' }, orderBy: { createdAt: 'desc' } });
  const state: State = { seen: [], ...((last?.metadata as State | null) ?? {}) };
  const out: string[] = [];

  // 1. errors of the last 2 days not reported yet
  const errors = await prisma.event.findMany({
    where: { type: 'zalety_error', createdAt: { gte: new Date(Date.now() - 2 * 86400e3) } },
    orderBy: { createdAt: 'asc' }, take: 200,
  });
  const fresh = errors.filter((e) => !state.seen.includes(e.id));
  if (fresh.length) {
    const groups = new Map<string, { n: number; people: Set<string> }>();
    for (const e of fresh) {
      const m = (e.metadata ?? {}) as Record<string, unknown>;
      const key = `${m.ev}${m.where ? ` · ${m.where}` : ''}${m.status ? ` · ${m.status}` : ''}: ${String(m.msg ?? '').slice(0, 160)}`;
      const g = groups.get(key) ?? { n: 0, people: new Set<string>() };
      g.n++;
      if (e.telegramId) g.people.add(String(e.telegramId));
      groups.set(key, g);
    }
    const lines = [...groups].slice(0, 10).map(([k, g]) => `• ${esc(k)}  ×${g.n}${g.people.size ? `, людей ${g.people.size}` : ''}`);
    await sendBotMessage(SASHA, `⚠️ <b>Залёты ниши: ошибки</b>\n\n${lines.join('\n')}\n\nВсе события: /admin/zalety`, undefined, 'HTML');
    out.push(`errors ${fresh.length}`);
  }
  state.seen = [...state.seen, ...fresh.map((e) => e.id)].slice(-400);

  // 2. Monday: did this week's hits arrive?
  const t = msk();
  if (t.day === 1 && t.hour >= 12 && state.missing !== t.date) {
    const week = await latestWeek();
    if (week !== t.date) {
      await sendBotMessage(SASHA, `⚠️ <b>Залёты ниши</b>: залёты этой недели не пришли из банка доноров. Последняя неделя в кабинете ${esc(week ?? 'нет')}. Смотри journalctl на сервере банка (niche_watch / niche_judge).`, undefined, 'HTML');
      out.push('missing');
    }
    state.missing = t.date;
  }

  // 3. Monday evening digest
  if (t.day === 1 && t.hour >= 20 && state.digest !== t.date) {
    const s = await weekStats(7);
    const offers = s.offers.map((o) => `${o.offer}: показали ${o.views}, нажали ${o.clicks}`).join('; ') || 'нет';
    const text = [
      '📊 <b>Залёты ниши за неделю</b>',
      '',
      `Открывали: ${s.openPeople} чел. (новых с нишей ${s.newNiche}, всего с нишей ${s.withNiche})`,
      `Смотрели карточки: ${s.cardPeople}, открыли рилс: ${s.reelPeople}`,
      `Время на странице (вовлечённое): медиана ${s.timeMedian} с на человека за неделю`,
      `Рефералка: видели ${s.refViewPeople}, поделились ${s.refSharePeople}, пришли по ссылке ${s.refStarts}, засчитано ${s.refCredited}`,
      `Предложения: ${offers}`,
      `Уведомления в понедельник: ушло ${s.notifySent}, бот в блоке ${s.notifyBlocked}`,
      `Ошибок: ${s.errors}`,
      s.topNiches.length ? `Ниши: ${s.topNiches.map((n) => `${n.title} ${n.n}`).join(', ')}` : '',
      s.custom.length ? `«Моей нет»: ${s.custom.map(esc).join('; ')}` : '',
      '',
      await agentWeek(esc).catch(() => '🤖 Журнал агента не прочитался'),
      '',
      'Подробно: world.thesashatoyz.com/admin/zalety',
    ].filter((x) => x !== '').join('\n');
    await sendBotMessage(SASHA, text, undefined, 'HTML');
    state.digest = t.date;
    out.push('digest');
  }

  await prisma.event.create({ data: { type: 'zalety_watch', source: 'zalety', metadata: state } });
  // keep the state table small
  await prisma.event.deleteMany({ where: { type: 'zalety_watch', createdAt: { lt: new Date(Date.now() - 3 * 86400e3) } } });
  return NextResponse.json({ ok: true, did: out });
}
