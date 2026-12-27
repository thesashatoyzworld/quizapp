// Server-only. Referral for the free Уникализатор: a friend counts once they finished their
// first video and follow the channel; each counted friend is +friendBonus videos a week, up to friendCap
// friends (free plan settings, see free-plan.ts; REF_CAP is the launch default).
import { prisma } from '@/lib/prisma';
import { sendBotMessage } from '@/lib/telegram';
import { freeWeekMax, type FreePlan } from './access';

export const REF_CAP = 4;
export const BOT_USERNAME = 'testtoyzbot';
export const refLink = (telegramId: number) => `https://t.me/${BOT_USERNAME}?start=uniq_${telegramId}`;

export type RefStats = { link: string; invited: number; credited: number; cap: number };

/** cap = friends that count at most (free plan setting friendCap, REF_CAP by default). */
export async function refStats(telegramId: number, cap: number = REF_CAP): Promise<RefStats> {
  const rows = await prisma.uniqReferral.findMany({ where: { referrerId: BigInt(telegramId) }, select: { creditedAt: true } });
  const credited = Math.min(cap, rows.filter((r) => r.creditedAt).length);
  return { link: refLink(telegramId), invited: rows.length, credited, cap };
}

/** Parse «uniq_<id>» from /start. Returns the referrer id, or null for a plain «uniq». */
export function parseRefParam(param: string): number | null {
  const m = /^uniq_(\d{3,15})$/.exec(param);
  return m ? Number(m[1]) : null;
}

/**
 * Remember who brought the friend. First referrer wins; nobody refers themselves; a person
 * who already finished a video (the VPS told us, so a row exists as credited or they are a
 * referrer already) is not new. Returns true when the row was created.
 */
export async function rememberReferral(friendId: number, referrerId: number): Promise<boolean> {
  if (friendId === referrerId) return false;
  const created = await prisma.uniqReferral.createMany({
    data: [{ friendId: BigInt(friendId), referrerId: BigInt(referrerId) }],
    skipDuplicates: true,
  });
  return created.count > 0;
}

const roliki = (k: number) => `${k} ${k % 10 === 1 && k % 100 !== 11 ? 'ролик' : [2, 3, 4].includes(k % 10) && ![12, 13, 14].includes(k % 100) ? 'ролика' : 'роликов'}`;

/** Tell the referrer their friend counted. n = credited friends now, including this one. */
export async function notifyReferrerCredited(referrerId: number, friendId: number, n: number, fp: FreePlan) {
  const user = await prisma.user.findUnique({ where: { telegramId: BigInt(friendId) }, select: { firstName: true, username: true } }).catch(() => null);
  const who = user?.firstName || (user?.username ? `@${user.username}` : 'Твой друг');
  const week = fp.perWeek + fp.friendBonus * n;
  return sendBotMessage(
    referrerId,
    `${who} сделал первый ролик в уникализаторе, друг засчитан.\n\nТеперь у тебя ${roliki(week)} в неделю, и один из них можно сделать прямо сейчас.${n >= fp.friendCap ? ' Это максимум для бесплатного.' : ` Каждый следующий друг даёт ещё +${roliki(fp.friendBonus)} в неделю, до ${freeWeekMax(fp)}.`}`,
    { inline_keyboard: [[{ text: 'Открыть уникализатор', web_app: { url: 'https://world.thesashatoyz.com/uniq' } }]] },
    null,
  );
}
