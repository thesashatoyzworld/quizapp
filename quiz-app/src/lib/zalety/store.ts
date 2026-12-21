// «Залёты ниши» (/zalety): a person picks their niche once and every Monday gets the 3 reels
// that took off in it. The picks come from the bank of donors (bank-donorov niche_judge.py),
// which posts them to /api/zalety/sync. Tables: scripts/zalety-tables.mjs (raw SQL, no prisma models).

import { prisma } from '@/lib/prisma';

export class ZaletyError extends Error {}

export type Sub = { id: string; title: string };
export type Niche = { id: string; title: string; subs: Sub[] };
/** A person's sub: a sub id, ALL_SUBS for «всё подряд», null when not asked yet. */
export const ALL_SUBS = 'all';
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
  sub: string | null;
  /** 02.12: one line «о чём» for the card; the breakdown inside: first seconds, steps, the reel's text. */
  about: string | null;
  hook: string | null;
  steps: string[] | null;
  /** The reel by blocks: «Хук» 0-3 с — what happens there. */
  structure: { name: string; sec: string; what: string }[] | null;
  speech: string | null;
  duration: number | null;
  /** From another sub of the niche: shown after the person's own sub ran out. */
  near?: boolean;
};
export type Choice = { niche: string | null; sub: string | null; custom: string | null; nextChange: string | null; notify: boolean };

/** Without a tariff the niche can change once in this many days, or the free top-3 of every niche is a click away. */
export const NICHE_LOCK_DAYS = 30;

const ID = /^[a-z0-9_-]{1,40}$/;
const CODE = /^[A-Za-z0-9_-]{5,40}$/;
const WEEK = /^\d{4}-\d{2}-\d{2}$/;
export const MAX_PICKS = 40;   // every on-topic reel of the week (all subs); the free view shows FREE_PICKS
export const FREE_PICKS = 3;
/** Callback data of the buttons under the Monday message (telegram-webhook). */
export const ZALETY_CB_OFF = 'zl_off';
export const ZALETY_CB_ON = 'zl_on';
const MAX_COVER = 400_000;

const str = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const int = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.round(v)) : 0);

export type SyncBody = {
  week: string;
  niches?: { id: string; title: string; subs?: Array<Record<string, unknown>>; picks: Array<Record<string, unknown>> }[];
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
    const subs: Sub[] = (Array.isArray(n.subs) ? n.subs : [])
      .map((x) => ({ id: str(x?.id, 40), title: str(x?.title, 80) }))
      .filter((x) => ID.test(x.id) && x.id !== ALL_SUBS && x.title);
    niches.push({ id, title, subs });
    const known = new Set(subs.map((x) => x.id));
    (Array.isArray(n.picks) ? n.picks : []).slice(0, MAX_PICKS).forEach((p, i) => {
      const code = str(p.code, 40);
      if (!CODE.test(code)) return;
      picks.push({
        niche: id, pos: i + 1, code,
        author: str(p.author, 60), url: str(p.url, 200) || `https://www.instagram.com/reel/${code}/`,
        plays: int(p.plays), median: int(p.median), x: typeof p.x === 'number' ? p.x : 0,
        posted: str(p.date, 10) || null, why: str(p.why, 600), zahod: str(p.zahod, 600),
        sub: known.has(str(p.sub, 40)) ? str(p.sub, 40) : null,
        about: str(p.about, 160) || null, hook: str(p.hook, 200) || null,
        steps: Array.isArray(p.steps) ? p.steps.map((x: unknown) => str(x, 140)).filter(Boolean).slice(0, 3) : null,
        structure: Array.isArray(p.structure)
          ? p.structure.map((b: { name?: unknown; sec?: unknown; what?: unknown }) => ({ name: str(b?.name, 30), sec: str(b?.sec, 12), what: str(b?.what, 160) })).filter((b: { what: string }) => b.what).slice(0, 6)
          : null,
        speech: str(p.speech, 4000) || null, duration: p.duration ? int(p.duration) : null,
      });
    });
  }


  await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`DELETE FROM zalety_niches`;
    for (const [i, n] of niches.entries()) {
      await tx.$executeRaw`INSERT INTO zalety_niches (id, title, ord, subs) VALUES (${n.id}, ${n.title}, ${i}, ${JSON.stringify(n.subs)}::jsonb)`;
    }
    await tx.$executeRaw`DELETE FROM zalety_picks WHERE week = ${week}`;
    // one statement for the whole week: row by row with the reels' texts went over the 30 s transaction (02.12)
    if (picks.length) {
      const rows = JSON.stringify(picks.map((p) => ({ ...p, steps: p.steps ?? null, structure: p.structure && p.structure.length ? p.structure : null })));
      await tx.$executeRaw`INSERT INTO zalety_picks (week, niche, pos, code, author, url, plays, median, x, posted, why, zahod, sub, about, hook, steps, structure, speech, duration)
        SELECT ${week}, r.niche, r.pos, r.code, r.author, r.url, r.plays, r.median, r.x, r.posted, r.why, r.zahod, r.sub, r.about, r.hook, r.steps, r.structure, r.speech, r.duration
        FROM jsonb_to_recordset(${rows}::jsonb) AS r(niche text, pos int, code text, author text, url text, plays int, median int, x float8,
          posted text, why text, zahod text, sub text, about text, hook text, steps jsonb, structure jsonb, speech text, duration int)`;
    }
  }, { timeout: 60_000 });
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
  const rows = await prisma.$queryRaw<{ id: string; title: string; subs: unknown }[]>`SELECT id, title, subs FROM zalety_niches ORDER BY ord`;
  return rows.map((r) => ({ id: r.id, title: r.title, subs: Array.isArray(r.subs) ? (r.subs as Sub[]) : [] }));
}

/** The latest week that has picks, or null before the first sync. */
export async function latestWeek(): Promise<string | null> {
  const r = await prisma.$queryRaw<{ week: string | null }[]>`SELECT MAX(week) AS week FROM zalety_picks`;
  return r[0]?.week ?? null;
}

/** The week's picks of the niche. With a sub: that sub first (in the bank's order), then reels about
 *  the whole niche, then the other subs marked near (the free view shows the first FREE_PICKS). */
export async function picksFor(niche: string, week: string, sub: string | null = null): Promise<Pick[]> {
  const rows = await prisma.$queryRaw<(Omit<Pick, 'x'> & { x: number })[]>`
    SELECT pos, code, author, url, plays, median, x, posted, why, zahod, sub, about, hook, steps, structure, speech, duration
    FROM zalety_picks WHERE week = ${week} AND niche = ${niche} ORDER BY pos`;
  const all = rows.map((r) => ({ ...r, x: Number(r.x) }));
  if (!sub || sub === ALL_SUBS) return all;
  const rank = (p: Pick) => (p.sub === sub ? 0 : p.sub === null ? 1 : 2);
  return all
    .map((p, i) => ({ p, i }))
    .sort((a, b) => rank(a.p) - rank(b.p) || a.i - b.i)
    .map(({ p }) => (rank(p) === 2 ? { ...p, near: true } : p));
}

/** Weeks that have picks for this niche, newest first (the archive of the full access). */
export async function weeksFor(niche: string, limit = 12): Promise<string[]> {
  const r = await prisma.$queryRaw<{ week: string }[]>`
    SELECT DISTINCT week FROM zalety_picks WHERE niche = ${niche} ORDER BY week DESC LIMIT ${limit}`;
  return r.map((x) => x.week);
}

export async function getChoice(telegramId: number): Promise<Choice | null> {
  const r = await prisma.$queryRaw<{ niche: string | null; sub: string | null; custom: string | null; niche_at: Date | null; notify_off_at: Date | null }[]>`
    SELECT niche, sub, custom, niche_at, notify_off_at FROM zalety_choice WHERE telegram_id = ${BigInt(telegramId)}`;
  if (!r[0]) return null;
  const next = r[0].niche && r[0].niche_at ? new Date(r[0].niche_at.getTime() + NICHE_LOCK_DAYS * 86400e3) : null;
  return { niche: r[0].niche, sub: r[0].sub, custom: r[0].custom, nextChange: next && next > new Date() ? next.toISOString().slice(0, 10) : null, notify: !r[0].notify_off_at };
}

/** Counts an open of the page (people who stop opening are the signal the feed is not useful). */
export async function countOpen(telegramId: number) {
  await prisma.$executeRaw`UPDATE zalety_choice SET opens = opens + 1, last_open_at = NOW() WHERE telegram_id = ${BigInt(telegramId)}`;
}

/** Saves the niche (must be a known one) with its sub, and/or the free-text «моей ниши нет».
 *  Without a tariff a change of niche or of an already chosen sub waits for nextChange; the first
 *  answer to «а ты про что?» (sub was null) is free. */
export async function saveChoice(telegramId: number, niche: string | null, custom: string | null, unlimited = false, sub: string | null = null) {
  let lockSub = false;
  if (niche !== null) {
    const n = (await listNiches()).find((x) => x.id === niche);
    if (!n) throw new ZaletyError('Такой ниши нет. Обнови страницу.');
    if (sub !== null && sub !== ALL_SUBS && !n.subs.some((x) => x.id === sub)) throw new ZaletyError('Такого направления нет. Обнови страницу.');
    if (sub === null && n.subs.length === 0) sub = ALL_SUBS;
    const now = await getChoice(telegramId);
    const subChange = now?.niche === niche && now.sub !== null && sub !== null && now.sub !== sub;
    lockSub = subChange;
    if (!unlimited && now?.niche && (now.niche !== niche || subChange) && now.nextChange) {
      const [y, m, d] = now.nextChange.split('-');
      throw new ZaletyError(`Нишу можно менять раз в ${NICHE_LOCK_DAYS} дней. Следующая смена ${d}.${m}.${y}.`);
    }
  }
  const c = custom === null ? null : custom.trim().slice(0, 120) || null;
  const id = BigInt(telegramId);
  await prisma.$executeRaw`
    INSERT INTO zalety_choice (telegram_id, niche, sub, custom, niche_at) VALUES (${id}, ${niche}, ${niche ? sub : null}, ${c}, ${niche ? new Date() : null})
    ON CONFLICT (telegram_id) DO UPDATE SET
      niche_at = CASE WHEN EXCLUDED.niche IS NOT NULL AND EXCLUDED.niche IS DISTINCT FROM zalety_choice.niche THEN NOW()
                      WHEN ${lockSub} THEN NOW() ELSE zalety_choice.niche_at END,
      sub = CASE WHEN EXCLUDED.niche IS NOT NULL THEN EXCLUDED.sub ELSE zalety_choice.sub END,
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
    WHERE c.niche IS NOT NULL AND c.notify_off_at IS NULL AND (c.notified_week IS NULL OR c.notified_week < ${week})
      AND EXISTS (SELECT 1 FROM zalety_picks p WHERE p.week = ${week} AND p.niche = c.niche)
    ORDER BY c.telegram_id LIMIT ${limit}`;
}

/** 09.12 Sasha: people can unsubscribe from the Monday message; the hits stay open in /zalety. */
export async function setZaletyNotify(telegramId: number, on: boolean) {
  await prisma.$executeRaw`
    INSERT INTO zalety_choice (telegram_id, notify_off_at) VALUES (${BigInt(telegramId)}, ${on ? null : new Date()})
    ON CONFLICT (telegram_id) DO UPDATE SET notify_off_at = EXCLUDED.notify_off_at, updated_at = NOW()`;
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
