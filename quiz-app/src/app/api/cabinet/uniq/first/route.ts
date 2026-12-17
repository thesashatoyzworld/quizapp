import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { verifyUniqToken } from '@/lib/uniq/token';
import { tiersForTelegram } from '@/lib/kb/tier';
import { uniqPaid } from '@/lib/uniq/access';
import { freePlan } from '@/lib/uniq/free-plan';
import { isChannelMember } from '@/lib/uniq/channel';
import { notifyReferrerCredited, refStats } from '@/lib/uniq/referral';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// Called by the VPS (uniq.thesashatoyz.com) once per person, when their first video is done.
// Auth: the same HMAC token format, signed by the VPS with UNIQ_SECRET.
// If the person came by a friend's link and is a free user following the channel (when the free plan
// requires it), the friend gets friendBonus more videos a week and a message in the bot.
//
//   POST /api/cabinet/uniq/first  (Authorization: Bearer <token{uid}>) → { ok, credited }

/** Every first video is logged (events uniq_first), so the Studio tool uniq_referral can say why a friend did or did not count. */
async function done(friendId: number, credited: boolean, reason?: string, referrerId?: number) {
  await prisma.event.create({
    data: { type: 'uniq_first', source: 'uniq', telegramId: BigInt(friendId), metadata: { credited, ...(reason ? { reason } : {}), ...(referrerId ? { referrer: String(referrerId) } : {}) } },
  }).catch((e) => console.error('[uniq first] log failed', e instanceof Error ? e.message : e));
  return NextResponse.json({ ok: true, credited, ...(reason && reason !== 'no_referrer' && reason !== 'already' ? { reason } : {}) });
}

export async function POST(request: NextRequest) {
  const bearer = /^Bearer (.+)$/.exec(request.headers.get('authorization') || '');
  const auth = verifyUniqToken(bearer?.[1] || '', process.env.UNIQ_SECRET || '');
  if (!auth || !/^\d+$/.test(auth.uid)) return NextResponse.json({ ok: false }, { status: 401 });
  const friendId = Number(auth.uid);

  const ref = await prisma.uniqReferral.findUnique({ where: { friendId: BigInt(friendId) } });
  if (!ref) return done(friendId, false, 'no_referrer');
  if (ref.creditedAt) return done(friendId, false, 'already', Number(ref.referrerId));

  // Students do not count (they would invite each other for free); the friend must follow the channel.
  const tiers = await tiersForTelegram(friendId).catch(() => ({}) as Record<string, number>);
  if (uniqPaid(friendId, tiers)) return done(friendId, false, 'student', Number(ref.referrerId));
  const fp = await freePlan();
  if (fp.friendBonus === 0 || fp.friendCap === 0) return done(friendId, false, 'off', Number(ref.referrerId));
  if (fp.requireChannel && (await isChannelMember(friendId)) === false) return done(friendId, false, 'channel', Number(ref.referrerId));

  const referrerId = Number(ref.referrerId);
  const before = await refStats(referrerId, fp.friendCap);
  if (before.credited >= fp.friendCap) return done(friendId, false, 'cap', referrerId);

  // Conditional update: a repeated call from the VPS cannot credit twice.
  const upd = await prisma.uniqReferral.updateMany({
    where: { friendId: BigInt(friendId), creditedAt: null },
    data: { creditedAt: new Date() },
  });
  if (!upd.count) return done(friendId, false, 'already', referrerId);

  await notifyReferrerCredited(referrerId, friendId, before.credited + 1, fp);
  return done(friendId, true, undefined, referrerId);
}
