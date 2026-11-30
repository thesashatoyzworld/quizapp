import { NextRequest, NextResponse } from 'next/server';
import { verifiedViewer } from '@/lib/reels/store';
import { tiersForTelegram } from '@/lib/kb/tier';
import { isChannelMember, UNIQ_CHANNEL_URL } from '@/lib/uniq/channel';
import { uniqPaid, UNIQ_ADMINS } from '@/lib/uniq/access';
import { prisma } from '@/lib/prisma';
import {
  countOpen, FREE_PICKS, getChoice, latestWeek, listNiches, picksFor, saveChoice, weeksFor, ZaletyError,
} from '@/lib/zalety/store';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// «Залёты ниши» (/zalety), a free lead magnet: pick a niche once, get its 3 hits every Monday.
//
//   GET  [?niche=&week=] → { niches, choice, view, week, weeks, picks, more, paid, offer } | { error, code }
//   POST { niche?: id, custom?: text } → same as GET after saving
//
// Free (channel subscribers): one niche, the top 3 of the latest week, and one A/B offer below them.
// Full access (same people as the unlimited Уникализатор: «Новый уровень» tier 2-3, the 360 booking,
// admins): every on-topic reel of the week, any niche (?niche=) and past weeks (?week=).
// Until ZALETY_OPEN=1 only admins. Identity is signed only (x-tg-init-data or kb_session cookie).

const OFFERS = ['potok', '360', 'full'] as const;
type Offer = (typeof OFFERS)[number];

const fail = (status: number, code: string, error: string, extra: object = {}) =>
  NextResponse.json({ error, code, ...extra }, { status, headers: { 'Cache-Control': 'no-store' } });

type Viewer = { id: number; paid: boolean; tiers: Record<string, number> };

async function gate(request: NextRequest): Promise<Viewer | NextResponse> {
  const id = verifiedViewer(request);
  if (!id) return fail(401, 'auth', 'Войди через Telegram, чтобы открыть залёты.');
  const admin = UNIQ_ADMINS.has(id);
  if (!admin && process.env.ZALETY_OPEN !== '1') return fail(403, 'closed', 'Раздел скоро откроется.');
  const q = request.nextUrl.searchParams;
  // Sasha previewing as a person without a tariff: ?as=free (subscribe screen until ?checked=1).
  const asFree = admin && q.get('as') === 'free';
  let tiers: Record<string, number> = {};
  try {
    tiers = asFree ? {} : await tiersForTelegram(id);
  } catch (err) {
    console.error('[zalety] tiers failed:', err);
  }
  const paid = !asFree && uniqPaid(id, tiers);
  if (!paid) {
    const member = asFree && q.get('checked') !== '1' ? false : await isChannelMember(id);
    if (member === false) return fail(403, 'subscribe', 'Залёты бесплатные для подписчиков канала. Подпишись и вернись сюда.', { channel: UNIQ_CHANNEL_URL });
  }
  return { id, paid, tiers };
}

/** One offer per person (by id), so the split stays stable. ?cta= forces one (Sasha's check, campaign links). */
function pickOffer(v: Viewer, forced: string | null): Offer | null {
  if (v.paid) return null;
  if (forced && (OFFERS as readonly string[]).includes(forced)) return forced as Offer;
  // Already bought «Поток» or the course: offer only the step up.
  const pool: Offer[] = 'potok' in v.tiers || (v.tiers.uroven ?? 0) >= 1 ? ['360', 'full'] : ['potok', '360', 'full'];
  return pool[v.id % pool.length];
}

async function view(v: Viewer, q: URLSearchParams) {
  const [niches, choice, latest] = await Promise.all([listNiches(), getChoice(v.id), latestWeek()]);
  const asked = q.get('niche');
  const viewNiche = v.paid && asked && niches.some((n) => n.id === asked) ? asked : choice?.niche ?? null;
  let week = latest;
  let weeks: string[] = [];
  if (viewNiche && v.paid) {
    weeks = await weeksFor(viewNiche);
    const w = q.get('week');
    if (w && weeks.includes(w)) week = w;
  }
  const all = viewNiche && week ? await picksFor(viewNiche, week) : [];
  const picks = v.paid ? all : all.slice(0, FREE_PICKS);
  return {
    niches, choice, view: viewNiche, week, weeks, picks,
    more: v.paid ? 0 : Math.max(0, all.length - FREE_PICKS),
    paid: v.paid,
    offer: viewNiche ? pickOffer(v, q.get('cta')) : null,
  };
}

export async function GET(request: NextRequest) {
  const v = await gate(request);
  if (v instanceof NextResponse) return v;
  const q = request.nextUrl.searchParams;
  try {
    const out = await view(v, q);
    if (out.choice?.niche && !q.get('week') && !q.get('niche')) await countOpen(v.id).catch(() => {});
    return NextResponse.json(out, { headers: { 'Cache-Control': 'no-store' } });
  } catch (err) {
    console.error('[zalety] load failed:', err);
    return fail(500, 'server_error', 'Не получилось загрузить. Обнови страницу.');
  }
}

export async function POST(request: NextRequest) {
  const v = await gate(request);
  if (v instanceof NextResponse) return v;
  const body = (await request.json().catch(() => ({}))) as { niche?: unknown; custom?: unknown; ev?: unknown; offer?: unknown };

  // Offer analytics: {ev: 'cta_view' | 'cta_click', offer}. The page sends a view once per session.
  if (typeof body.ev === 'string') {
    const ev = body.ev === 'cta_click' ? 'cta_click' : body.ev === 'cta_view' ? 'cta_view' : null;
    const offer = typeof body.offer === 'string' && (OFFERS as readonly string[]).includes(body.offer) ? body.offer : null;
    if (!ev || !offer) return fail(400, 'bad', 'нет события');
    try {
      await prisma.event.create({ data: { type: `zalety_${ev}`, source: 'zalety', telegramId: BigInt(v.id), metadata: { offer } } });
    } catch (err) { console.error('[zalety] event failed:', err); }
    return NextResponse.json({ ok: true });
  }

  const niche = typeof body.niche === 'string' && body.niche ? body.niche : null;
  const custom = typeof body.custom === 'string' ? body.custom : null;
  if (!niche && !custom?.trim()) return fail(400, 'empty', 'Выбери нишу или напиши свою.');
  try {
    await saveChoice(v.id, niche, custom);
    return NextResponse.json(await view(v, new URLSearchParams()), { headers: { 'Cache-Control': 'no-store' } });
  } catch (err) {
    if (err instanceof ZaletyError) return fail(400, 'bad', err.message);
    console.error('[zalety] save failed:', err);
    return fail(500, 'server_error', 'Не получилось сохранить. Попробуй ещё раз.');
  }
}
