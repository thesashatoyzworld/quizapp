import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { verifyUniqToken } from '@/lib/uniq/token';
import { tiersForTelegram } from '@/lib/kb/tier';
import { freeWeekMax, uniqPaid } from '@/lib/uniq/access';
import { freePlan } from '@/lib/uniq/free-plan';
import { isChannelMember } from '@/lib/uniq/channel';
import { refStats } from '@/lib/uniq/referral';
import { sendBotMessage } from '@/lib/telegram';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// Called by the VPS (uniq.thesashatoyz.com) once per person, when their first video is done.
// Auth: the same HMAC token format, signed by the VPS with UNIQ_SECRET.
// If the person came by a friend's link and is a free user following the channel (when the free plan
// requires it), the friend gets friendBonus more videos a week and a message in the bot.
//
//   POST /api/cabinet/uniq/first  (Authorization: Bearer <token{uid}>) → { ok, credited }

export async function POST(request: NextRequest) {
  const bearer = /^Bearer (.+)$/.exec(request.headers.get('authorization') || '');
  const auth = verifyUniqToken(bearer?.[1] || '', process.env.UNIQ_SECRET || '');
  if (!auth || !/^\d+$/.test(auth.uid)) return NextResponse.json({ ok: false }, { status: 401 });
  const friendId = Number(auth.uid);

  const ref = await prisma.uniqReferral.findUnique({ where: { friendId: BigInt(friendId) } });
  if (!ref || ref.creditedAt) return NextResponse.json({ ok: true, credited: false });

  // Students do not count (they would invite each other for free); the friend must follow the channel.
  const tiers = await tiersForTelegram(friendId).catch(() => ({}) as Record<string, number>);
  if (uniqPaid(friendId, tiers)) return NextResponse.json({ ok: true, credited: false, reason: 'student' });
  const fp = await freePlan();
  if (fp.friendBonus === 0 || fp.friendCap === 0) return NextResponse.json({ ok: true, credited: false, reason: 'off' });
  if (fp.requireChannel && (await isChannelMember(friendId)) === false) return NextResponse.json({ ok: true, credited: false, reason: 'channel' });

  const referrerId = Number(ref.referrerId);
  const before = await refStats(referrerId, fp.friendCap);
  if (before.credited >= fp.friendCap) return NextResponse.json({ ok: true, credited: false, reason: 'cap' });

  // Conditional update: a repeated call from the VPS cannot credit twice.
  const upd = await prisma.uniqReferral.updateMany({
    where: { friendId: BigInt(friendId), creditedAt: null },
    data: { creditedAt: new Date() },
  });
  if (!upd.count) return NextResponse.json({ ok: true, credited: false });

  const user = await prisma.user.findUnique({ where: { telegramId: BigInt(friendId) }, select: { firstName: true, username: true } }).catch(() => null);
  const who = user?.firstName || (user?.username ? `@${user.username}` : 'Твой друг');
  const n = before.credited + 1;
  const week = fp.perWeek + fp.friendBonus * n;
  const roliki = (k: number) => `${k} ${k % 10 === 1 && k % 100 !== 11 ? 'ролик' : [2, 3, 4].includes(k % 10) && ![12, 13, 14].includes(k % 100) ? 'ролика' : 'роликов'}`;
  await sendBotMessage(
    referrerId,
    `${who} сделал первый ролик в уникализаторе, друг засчитан.\n\nТеперь у тебя ${roliki(week)} в неделю, и один из них можно сделать прямо сейчас.${n >= fp.friendCap ? ' Это максимум для бесплатного.' : ` Каждый следующий друг даёт ещё +${roliki(fp.friendBonus)} в неделю, до ${freeWeekMax(fp)}.`}`,
    { inline_keyboard: [[{ text: 'Открыть уникализатор', web_app: { url: 'https://world.thesashatoyz.com/uniq' } }]] },
    null,
  );
  return NextResponse.json({ ok: true, credited: true });
}
