// «Залёты ниши» (/zalety): a person picks their niche once and every Monday gets the 3 reels
// that took off in it. The picks come from the bank of donors (bank-donorov niche_judge.py),
// which posts them to /api/zalety/sync. Tables: scripts/zalety-tables.mjs (raw SQL, no prisma models).

import { prisma } from '@/lib/prisma';

export class ZaletyError extends Error {}

export type Niche = { id: string; title: string };
export type Pick = {
  pos: number;
  code: string;
  author: string;
  url: string;
  plays: number;
  median: number;
  x: number;
  posted: string | null;
  why: string;
  zahod: string;
};
export type Choice = { niche: string | null; custom: string | null; nextChange: string | null };

/** Without a tariff the niche can change once in this many days, or the free top-3 of every niche is a click away. */
export const NICHE_LOCK_DAYS = 30;

const ID = /^[a-z0-9_-]{1,40}$/;
const CODE = /^[A-Za-z0-9_-]{5,40}$/;
const WEEK = /^\d{4}-\d{2}-\d{2}$/;
export const MAX_PICKS = 12;   // every on-topic reel of the week; the free view shows FREE_PICKS
export const FREE_PICKS = 3;
const MAX_COVER = 400_000;

const str = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const int = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.round(v)) : 0);

export type SyncBody = {
  week: string;
  niches?: { id: string; title: string; picks: Array<Record<string, unknown>> }[];
  covers?: Record<string, string>; // code → base64 jpeg
};

/** Replaces the niche list and the given week's picks; covers are added (never re-sent ones are kept). */
export async function syncZalety(body: SyncBody) {
  const week = str(body?.week, 10);
  if (!WEEK.test(week)) throw new ZaletyError('week: нужна дата YYYY-MM-DD');
  // Covers-only call: the bank sends covers in batches after the picks (Vercel caps a request at 4.5 MB).
  if (!body.niches && body.covers) return { week, covers: await saveCovers(body.covers) };
  if (!Array.isArray(body.niches) || body.niches.length === 0) throw new ZaletyError('niches: пусто');

  const niches: Niche[] = [];
  const picks: (Pick & { niche: string })[] = [];
  for (const n of body.niches) {
    const id = str(n?.id, 40);
    const title = str(n?.title, 80);
    if (!ID.test(id) || !title) throw new ZaletyError(`ниша без id или названия: ${id || '?'}`);
    niches.push({ id, title });
    (Array.isArray(n.picks) ? n.picks : []).slice(0, MAX_PICKS).forEach((p, i) => {
      const code = str(p.code, 40);
      if (!CODE.test(code)) return;
      picks.push({
        niche: id, pos: i + 1, code,
        author: str(p.author, 60), url: str(p.url, 200) || `https://www.instagram.com/reel/${code}/`,
        plays: int(p.plays), median: int(p.median), x: typeof p.x === 'number' ? p.x : 0,
        posted: str(p.date, 10) || null, why: str(p.why, 600), zahod: str(p.zahod, 600),
      });
    });
  }


  await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`DELETE FROM zalety_niches`;
    for (const [i, n] of niches.entries()) {
      await tx.$executeRaw`INSERT INTO zalety_niches (id, title, ord) VALUES (${n.id}, ${n.title}, ${i})`;
    }
    await tx.$executeRaw`DELETE FROM zalety_picks WHERE week = ${week}`;
    for (const p of picks) {
      await tx.$executeRaw`INSERT INTO zalety_picks (week, niche, pos, code, author, url, plays, median, x, posted, why, zahod)
        VALUES (${week}, ${p.niche}, ${p.pos}, ${p.code}, ${p.author}, ${p.url}, ${p.plays}, ${p.median}, ${p.x}, ${p.posted}, ${p.why}, ${p.zahod})`;
    }
  }, { timeout: 30_000 });
  const covers = await saveCovers(body.covers || {});

  const people = await prisma.$queryRaw<{ n: bigint }[]>`SELECT COUNT(*)::bigint AS n FROM zalety_choice WHERE niche IS NOT NULL`;
  return { week, niches: niches.length, picks: picks.length, covers, people: Number(people[0]?.n ?? 0) };
}

async function saveCovers(raw: Record<string, string>): Promise<number> {
  let n = 0;
  for (const [code, b64] of Object.entries(raw || {})) {
    if (!CODE.test(code) || typeof b64 !== 'string') continue;
    const jpeg = Buffer.from(b64, 'base64');
    if (jpeg.length === 0 || jpeg.length > MAX_COVER) continue;
    await prisma.$executeRaw`INSERT INTO zalety_covers (code, jpeg) VALUES (${code}, ${jpeg}) ON CONFLICT (code) DO UPDATE SET jpeg = EXCLUDED.jpeg`;
    n++;
  }
  return n;
}

export async function listNiches(): Promise<Niche[]> {
  return prisma.$queryRaw<Niche[]>`SELECT id, title FROM zalety_niches ORDER BY ord`;
}

/** The latest week that has picks, or null before the first sync. */
export async function latestWeek(): Promise<string | null> {
  const r = await prisma.$queryRaw<{ week: string | null }[]>`SELECT MAX(week) AS week FROM zalety_picks`;
  return r[0]?.week ?? null;
}

export async function picksFor(niche: string, week: string): Promise<Pick[]> {
  const rows = await prisma.$queryRaw<(Omit<Pick, 'x'> & { x: number })[]>`
    SELECT pos, code, author, url, plays, median, x, posted, why, zahod
    FROM zalety_picks WHERE week = ${week} AND niche = ${niche} ORDER BY pos`;
  return rows.map((r) => ({ ...r, x: Number(r.x) }));
}

/** Weeks that have picks for this niche, newest first (the archive of the full access). */
export async function weeksFor(niche: string, limit = 12): Promise<string[]> {
  const r = await prisma.$queryRaw<{ week: string }[]>`
    SELECT DISTINCT week FROM zalety_picks WHERE niche = ${niche} ORDER BY week DESC LIMIT ${limit}`;
  return r.map((x) => x.week);
}

export async function getChoice(telegramId: number): Promise<Choice | null> {
  const r = await prisma.$queryRaw<{ niche: string | null; custom: string | null; niche_at: Date | null }[]>`
    SELECT niche, custom, niche_at FROM zalety_choice WHERE telegram_id = ${BigInt(telegramId)}`;
  if (!r[0]) return null;
  const next = r[0].niche && r[0].niche_at ? new Date(r[0].niche_at.getTime() + NICHE_LOCK_DAYS * 86400e3) : null;
  return { niche: r[0].niche, custom: r[0].custom, nextChange: next && next > new Date() ? next.toISOString().slice(0, 10) : null };
}

/** Counts an open of the page (people who stop opening are the signal the feed is not useful). */
export async function countOpen(telegramId: number) {
  await prisma.$executeRaw`UPDATE zalety_choice SET opens = opens + 1, last_open_at = NOW() WHERE telegram_id = ${BigInt(telegramId)}`;
}

/** Saves the niche (must be a known one) and/or the free-text «моей ниши нет». */
export async function saveChoice(telegramId: number, niche: string | null, custom: string | null, unlimited = false) {
  if (niche !== null) {
    const known = (await listNiches()).some((n) => n.id === niche);
    if (!known) throw new ZaletyError('Такой ниши нет. Обнови страницу.');
    const now = await getChoice(telegramId);
    if (!unlimited && now?.niche && now.niche !== niche && now.nextChange) {
      const [y, m, d] = now.nextChange.split('-');
      throw new ZaletyError(`Нишу можно менять раз в ${NICHE_LOCK_DAYS} дней. Следующая смена ${d}.${m}.${y}.`);
    }
  }
  const c = custom === null ? null : custom.trim().slice(0, 120) || null;
  const id = BigInt(telegramId);
  await prisma.$executeRaw`
    INSERT INTO zalety_choice (telegram_id, niche, custom, niche_at) VALUES (${id}, ${niche}, ${c}, ${niche ? new Date() : null})
    ON CONFLICT (telegram_id) DO UPDATE SET
      niche_at = CASE WHEN EXCLUDED.niche IS NOT NULL AND EXCLUDED.niche IS DISTINCT FROM zalety_choice.niche THEN NOW() ELSE zalety_choice.niche_at END,
      niche = COALESCE(EXCLUDED.niche, zalety_choice.niche),
      custom = COALESCE(EXCLUDED.custom, zalety_choice.custom),
      updated_at = NOW()`;
}

export async function coverJpeg(code: string): Promise<Buffer | null> {
  if (!CODE.test(code)) return null;
  const r = await prisma.$queryRaw<{ jpeg: Buffer }[]>`SELECT jpeg FROM zalety_covers WHERE code = ${code}`;
  return r[0]?.jpeg ? Buffer.from(r[0].jpeg) : null;
}

/** People with a niche who have not been told about this week yet (the notify route sends in batches). */
export async function toNotify(week: string, limit: number) {
  return prisma.$queryRaw<{ telegram_id: bigint; niche: string; title: string }[]>`
    SELECT c.telegram_id, c.niche, n.title FROM zalety_choice c JOIN zalety_niches n ON n.id = c.niche
    WHERE c.niche IS NOT NULL AND (c.notified_week IS NULL OR c.notified_week < ${week})
      AND EXISTS (SELECT 1 FROM zalety_picks p WHERE p.week = ${week} AND p.niche = c.niche)
    ORDER BY c.telegram_id LIMIT ${limit}`;
}

export async function markNotified(telegramId: bigint, week: string) {
  await prisma.$executeRaw`UPDATE zalety_choice SET notified_week = ${week} WHERE telegram_id = ${telegramId}`;
}

// ── Referral ────────────────────────────────────────────────────────────────

export const ZALETY_BOT = 'testtoyzbot';
export const zaletyRefLink = (telegramId: number) => `https://t.me/${ZALETY_BOT}?start=zl_${telegramId}`;

/** «zl_<id>» from /start → the referrer id, or null for a plain «zl». */
export function parseZaletyRef(param: string): number | null {
  const m = /^zl_(\d{3,15})$/.exec(param);
  return m ? Number(m[1]) : null;
}

/** First referrer wins; nobody refers themselves; someone who already picked a niche is not new. */
export async function rememberZaletyReferral(friendId: number, referrerId: number): Promise<boolean> {
  if (friendId === referrerId) return false;
  const known = await getChoice(friendId);
  if (known?.niche) return false;
  const n = await prisma.$executeRaw`
    INSERT INTO zalety_referrals (friend_id, referrer_id) VALUES (${BigInt(friendId)}, ${BigInt(referrerId)})
    ON CONFLICT (friend_id) DO NOTHING`;
  return n > 0;
}

/** The friend picked a niche (and passed the channel check): credit whoever brought them. Returns the referrer id. */
export async function creditZaletyFriend(friendId: number): Promise<number | null> {
  const r = await prisma.$queryRaw<{ referrer_id: bigint }[]>`
    UPDATE zalety_referrals SET credited_at = NOW()
    WHERE friend_id = ${BigInt(friendId)} AND credited_at IS NULL RETURNING referrer_id`;
  return r[0] ? Number(r[0].referrer_id) : null;
}

export async function zaletyRefStats(telegramId: number) {
  const r = await prisma.$queryRaw<{ invited: bigint; credited: bigint }[]>`
    SELECT COUNT(*)::bigint AS invited, COUNT(credited_at)::bigint AS credited
    FROM zalety_referrals WHERE referrer_id = ${BigInt(telegramId)}`;
  return { link: zaletyRefLink(telegramId), invited: Number(r[0]?.invited ?? 0), credited: Number(r[0]?.credited ?? 0) };
}
