// «Залёты ниши» numbers for /admin/zalety and the Monday digest. Events: zalety_ev (UI and server
// steps), zalety_error, zalety_start (bot /start zl…); tables zalety_choice and zalety_referrals.
import { prisma } from '@/lib/prisma';

type N = { n: bigint };
const num = (r: N[]) => Number(r[0]?.n ?? 0);

async function people(ev: string, days: number) {
  return num(await prisma.$queryRaw<N[]>`
    SELECT COUNT(DISTINCT telegram_id)::bigint AS n FROM events
    WHERE type = 'zalety_ev' AND metadata->>'ev' = ${ev} AND created_at > NOW() - (${days}::int * interval '1 day')`);
}

// Weekly cohorts by the first open (weeks start Monday, Moscow time): how many of them opened again
// in the next 1, 2 and 3 weeks. The quest bar is w1 >= 30%.
export async function cohorts() {
  const rows = await prisma.$queryRaw<{ cohort: string; people: number; w1: number; w2: number; w3: number }[]>`
    WITH o AS (SELECT telegram_id, date_trunc('week', created_at + interval '3 hours')::date AS wk FROM events
               WHERE type = 'zalety_ev' AND metadata->>'ev' = 'open' AND telegram_id IS NOT NULL GROUP BY 1, 2),
         f AS (SELECT telegram_id, MIN(wk) AS c FROM o GROUP BY 1)
    SELECT f.c::text AS cohort, COUNT(DISTINCT f.telegram_id)::int AS people,
      COUNT(DISTINCT o.telegram_id) FILTER (WHERE o.wk = f.c + 7)::int AS w1,
      COUNT(DISTINCT o.telegram_id) FILTER (WHERE o.wk = f.c + 14)::int AS w2,
      COUNT(DISTINCT o.telegram_id) FILTER (WHERE o.wk = f.c + 21)::int AS w3
    FROM f LEFT JOIN o USING (telegram_id) GROUP BY 1 ORDER BY 1`;
  // a week that has not finished yet is not a result: mark which columns are already closed
  const thisWeek = new Date(Date.now() + 3 * 3600e3);
  thisWeek.setUTCDate(thisWeek.getUTCDate() - ((thisWeek.getUTCDay() + 6) % 7));
  const monday = thisWeek.toISOString().slice(0, 10);
  const closed = (cohort: string, k: number) => {
    const d = new Date(cohort + 'T00:00:00Z');
    d.setUTCDate(d.getUTCDate() + 7 * k);
    return d.toISOString().slice(0, 10) < monday;
  };
  type Row = (typeof rows)[number];
  return rows.map((r: Row) => ({
    cohort: r.cohort, people: r.people,
    w1: closed(r.cohort, 1) ? r.w1 : null, w2: closed(r.cohort, 2) ? r.w2 : null, w3: closed(r.cohort, 3) ? r.w3 : null,
  }));
}

export async function weekStats(days = 7) {
  const [openPeople, cardPeople, reelPeople, refViewPeople, refSharePeople, pickerPeople, blockedPeople, subScreenPeople, subRetryPeople] =
    await Promise.all(['open', 'card_view', 'reel_open', 'ref_view', 'ref_share', 'picker', 'niche_blocked', 'sub_screen', 'sub_retry'].map((e) => people(e, days)));

  const withNiche = num(await prisma.$queryRaw<N[]>`SELECT COUNT(*)::bigint AS n FROM zalety_choice WHERE niche IS NOT NULL`);
  const newNiche = num(await prisma.$queryRaw<N[]>`
    SELECT COUNT(*)::bigint AS n FROM zalety_choice WHERE niche IS NOT NULL AND chosen_at > NOW() - (${days}::int * interval '1 day')`);
  const refStarts = num(await prisma.$queryRaw<N[]>`
    SELECT COUNT(DISTINCT telegram_id)::bigint AS n FROM events
    WHERE type = 'zalety_start' AND metadata->>'src' = 'ref' AND created_at > NOW() - (${days}::int * interval '1 day')`);
  const refCredited = num(await prisma.$queryRaw<N[]>`
    SELECT COUNT(*)::bigint AS n FROM zalety_referrals WHERE credited_at > NOW() - (${days}::int * interval '1 day')`);
  const starts = await prisma.$queryRaw<{ src: string; n: bigint }[]>`
    SELECT COALESCE(metadata->>'src', '') AS src, COUNT(DISTINCT telegram_id)::bigint AS n FROM events
    WHERE type = 'zalety_start' AND created_at > NOW() - (${days}::int * interval '1 day') GROUP BY 1 ORDER BY 2 DESC`;
  const offers = await prisma.$queryRaw<{ offer: string; views: bigint; clicks: bigint }[]>`
    SELECT metadata->>'offer' AS offer,
      COUNT(DISTINCT telegram_id) FILTER (WHERE metadata->>'ev' = 'cta_view')::bigint AS views,
      COUNT(DISTINCT telegram_id) FILTER (WHERE metadata->>'ev' = 'cta_click')::bigint AS clicks
    FROM events WHERE type = 'zalety_ev' AND metadata->>'ev' IN ('cta_view', 'cta_click')
      AND created_at > NOW() - (${days}::int * interval '1 day')
    GROUP BY 1 ORDER BY 1`;
  // 25.12: place in the person's own carousel (meta.i), not the number in the bank (meta.pos):
  // with a sub the cards are re-ranked, so by pos the funnel came out broken (22.12: 94 people saw
  // a card, pos1 only 60, and pos3 50 was above pos2 42). Old events have no i: they fall back to pos.
  const depth = await prisma.$queryRaw<{ pos: number; n: bigint }[]>`
    SELECT COALESCE((metadata->>'i')::int, (metadata->>'pos')::int) AS pos, COUNT(DISTINCT telegram_id)::bigint AS n FROM events
    WHERE type = 'zalety_ev' AND metadata->>'ev' = 'card_view' AND created_at > NOW() - (${days}::int * interval '1 day')
    GROUP BY 1 ORDER BY 1`;
  const opensBySrc = await prisma.$queryRaw<{ src: string; n: bigint }[]>`
    SELECT COALESCE(NULLIF(metadata->>'src', ''), 'кабинет') AS src, COUNT(DISTINCT telegram_id)::bigint AS n FROM events
    WHERE type = 'zalety_ev' AND metadata->>'ev' = 'open' AND created_at > NOW() - (${days}::int * interval '1 day')
    GROUP BY 1 ORDER BY 2 DESC`;
  const niches = await prisma.$queryRaw<{ title: string; n: bigint }[]>`
    SELECT COALESCE(n.title, c.niche) AS title, COUNT(*)::bigint AS n FROM zalety_choice c
    LEFT JOIN zalety_niches n ON n.id = c.niche WHERE c.niche IS NOT NULL GROUP BY 1 ORDER BY 2 DESC`;
  const custom = await prisma.$queryRaw<{ custom: string }[]>`
    SELECT custom FROM zalety_choice WHERE custom IS NOT NULL ORDER BY updated_at DESC LIMIT 30`;
  const returning = num(await prisma.$queryRaw<N[]>`SELECT COUNT(*)::bigint AS n FROM zalety_choice WHERE opens >= 2`);
  const notify = await prisma.$queryRaw<{ sent: bigint; blocked: bigint }[]>`
    SELECT COALESCE(SUM((metadata->>'sent')::int), 0)::bigint AS sent, COALESCE(SUM((metadata->>'blocked')::int), 0)::bigint AS blocked
    FROM events WHERE type = 'zalety_ev' AND metadata->>'ev' = 'notify' AND created_at > NOW() - (${days}::int * interval '1 day')`;
  // engaged seconds per person over the window: median and the 75th percentile
  const time = await prisma.$queryRaw<{ med: number | null; p75: number | null; people: bigint }[]>`
    SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY s) AS med, percentile_cont(0.75) WITHIN GROUP (ORDER BY s) AS p75, COUNT(*)::bigint AS people
    FROM (SELECT telegram_id, SUM((metadata->>'ms')::numeric) / 1000 AS s FROM events
          WHERE type = 'zalety_ev' AND metadata->>'ev' = 'time' AND created_at > NOW() - (${days}::int * interval '1 day')
          GROUP BY 1) t`;
  const errors = num(await prisma.$queryRaw<N[]>`
    SELECT COUNT(*)::bigint AS n FROM events WHERE type = 'zalety_error' AND created_at > NOW() - (${days}::int * interval '1 day')`);
  const lastErrors = await prisma.$queryRaw<{ at: Date; ev: string; where: string | null; msg: string | null; tg: bigint | null }[]>`
    SELECT created_at AS at, metadata->>'ev' AS ev, metadata->>'where' AS where, metadata->>'msg' AS msg, telegram_id AS tg
    FROM events WHERE type = 'zalety_error' ORDER BY created_at DESC LIMIT 20`;
  const topRef = await prisma.$queryRaw<{ referrer: bigint; invited: bigint; credited: bigint }[]>`
    SELECT referrer_id AS referrer, COUNT(*)::bigint AS invited, COUNT(credited_at)::bigint AS credited
    FROM zalety_referrals GROUP BY 1 ORDER BY 3 DESC, 2 DESC LIMIT 15`;

  return {
    days, openPeople, cardPeople, reelPeople, refViewPeople, refSharePeople, pickerPeople, blockedPeople,
    subScreenPeople, subRetryPeople, withNiche, newNiche, refStarts, refCredited, returning, errors,
    timeMedian: Math.round(Number(time[0]?.med ?? 0)), timeP75: Math.round(Number(time[0]?.p75 ?? 0)), timePeople: Number(time[0]?.people ?? 0),
    notifySent: Number(notify[0]?.sent ?? 0), notifyBlocked: Number(notify[0]?.blocked ?? 0),
    starts: starts.map((r) => ({ src: r.src, n: Number(r.n) })),
    offers: offers.map((o) => ({ offer: o.offer, views: Number(o.views), clicks: Number(o.clicks) })),
    depth: depth.map((d) => ({ pos: d.pos, n: Number(d.n) })),
    opensBySrc: opensBySrc.map((r) => ({ src: r.src, n: Number(r.n) })),
    topNiches: niches.map((r) => ({ title: r.title, n: Number(r.n) })),
    custom: custom.map((r) => r.custom),
    lastErrors: lastErrors.map((e) => ({ at: e.at.toISOString(), ev: e.ev, where: e.where, msg: e.msg, tg: e.tg ? String(e.tg) : null })),
    topRef: topRef.map((r) => ({ referrer: String(r.referrer), invited: Number(r.invited), credited: Number(r.credited) })),
  };
}
