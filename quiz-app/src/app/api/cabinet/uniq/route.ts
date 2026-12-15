import { NextRequest, NextResponse } from 'next/server';
import { verifiedViewer } from '@/lib/reels/store';
import { tiersForTelegram } from '@/lib/kb/tier';
import { signUniqToken } from '@/lib/uniq/token';
import { boughtFrom, uniqPaid, uniqPlan, uniqTabVisible, UNIQ_ADMINS, type FreePlan } from '@/lib/uniq/access';
import { freePlan } from '@/lib/uniq/free-plan';
import { activeGrant, type Grant } from '@/lib/uniq/grants';
import { paidLimits } from '@/lib/uniq/paid-plan';
import { uniqPreflight, withUniqCors } from '@/lib/uniq/cors';
import { isChannelMember, UNIQ_CHANNEL_URL } from '@/lib/uniq/channel';
import { refStats, type RefStats } from '@/lib/uniq/referral';
import { prisma } from '@/lib/prisma';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// Section «Уникализатор»: hands a short-lived token for the VPS (uniq.thesashatoyz.com),
// which does the upload, the ffmpeg work and the 5-per-video limit itself.
//
//   GET /api/cabinet/uniq → { token, url, max, free, plan, ref, offer, bought, freePlan, name, seller, legacy, until } | { error, code }.
//   Tier 2-3 unlimited; paid «Безлимит» (uniq_grant, Danya sells it) d videos a day; everyone else
//   (tier 1, «Поток спроса», no tariff) is on the free plan (settings by Danya, free-plan.ts; at launch
//   1 video a week + 1 per friend up to 5, 2 versions, channel subscription required).
//   bought = facts for the offer on the uniq page (Danya picks the offer there, web/src/offers.ts);
//   offer = the old cabinet-side pick, kept so pages that do not read bought yet keep working.
//   The standalone page on uniq.thesashatoyz.com calls it cross-origin (?refresh=1 + x-tg-init-data), hence CORS.
//
// Identity is signed only (x-tg-init-data or kb_session cookie), never a bare ?telegramId.

const OFFERS = ['uroven', 'potok', '360'] as const;
type Offer = (typeof OFFERS)[number];

const fail = (status: number, code: string, error: string) =>
  NextResponse.json({ error, code }, { status, headers: { 'Cache-Control': 'no-store' } });

// The subscription screen happens before the page has a VPS token, so the cabinet logs it.
async function vpsEvent(uid: number, ev: string) {
  const secret = process.env.UNIQ_SECRET || '';
  if (!secret) return;
  try {
    await fetch(`${process.env.UNIQ_URL || 'https://uniq.thesashatoyz.com'}/api/ev`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${signUniqToken({ uid, plan: uniqPlan('free', 0) }, secret)}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ ev }),
      signal: AbortSignal.timeout(1500),
    });
  } catch { /* analytics only */ }
}

function nameFromInitData(initData: string | null, id: number): string | undefined {
  if (!initData) return undefined;
  try {
    const u = JSON.parse(new URLSearchParams(initData).get('user') || '{}') as { id?: number; first_name?: string; last_name?: string; username?: string };
    if (u.id !== id) return undefined;
    return [u.first_name, u.last_name].filter(Boolean).join(' ').trim() || u.username || undefined;
  } catch {
    return undefined;
  }
}

export function OPTIONS(request: NextRequest) {
  return uniqPreflight(request.headers.get('origin'));
}

export async function GET(request: NextRequest) {
  return withUniqCors(request.headers.get('origin'), await gate(request));
}

async function gate(request: NextRequest): Promise<NextResponse> {
  const id = verifiedViewer(request);
  if (!id) return fail(401, 'auth', 'Войди через Telegram, чтобы открыть уникализатор.');

  let tiers: Record<string, number>;
  try {
    tiers = await tiersForTelegram(id);
  } catch (err) {
    console.error('[uniq] access check failed:', err);
    return fail(500, 'server_error', 'Не получилось проверить доступ. Обнови страницу.');
  }

  // Sasha previewing as a person without a tariff (?as=free): no tiers, and the channel
  // screen is shown until he presses «Я подписался» (?checked=1), since he owns the channel.
  const q = request.nextUrl.searchParams;
  const asFree = q.get('as') === 'free' && UNIQ_ADMINS.has(id);
  if (asFree) tiers = {};

  // ?src=<campaign> (e.g. bc = the bot broadcast): one uniq_open event per person and campaign,
  // so we know who came from where and never send them the same campaign again.
  const src = (q.get('src') || '').replace(/[^a-z0-9_-]/gi, '').slice(0, 32);
  if (src) {
    try {
      const seen = await prisma.event.findFirst({ where: { type: 'uniq_open', telegramId: BigInt(id), metadata: { path: ['src'], equals: src } }, select: { id: true } });
      if (!seen) await prisma.event.create({ data: { type: 'uniq_open', source: 'uniq', telegramId: BigInt(id), metadata: { src } } });
    } catch (err) { console.error('[uniq] open source save failed:', err); }
  }

  // Paid «Безлимит» bought from Danya (uniq_grant). Course students do not need it.
  let grant: Grant | null = null;
  if (!asFree && !uniqPaid(id, tiers)) {
    try { grant = await activeGrant(id); } catch (err) { console.error('[uniq] grant check failed:', err); }
  }
  const unlimited = !asFree && (uniqPaid(id, tiers) || !!grant);

  // Until Sasha opens it to everyone (UNIQ_OPEN=1): students, tier 3, testers only.
  if (!asFree && !unlimited && !uniqTabVisible(id, undefined, tiers)) return fail(403, 'paid', 'Уникализатор открыт ученикам курса «Новый уровень».');

  const fp: FreePlan = await freePlan();
  // Free users: subscription to the channel is the price (unless Danya turned it off). Telegram outage → let them through.
  if (!unlimited && fp.requireChannel) {
    const checked = q.get('checked') === '1';
    // auto=1: the subscribe screen re-checking by itself (on return from the channel and every few
    // seconds). A miss is not logged, or the funnel would count every poll.
    const auto = q.get('auto') === '1';
    const member = asFree && !checked ? false : await isChannelMember(id);
    if (member === false) {
      if (!auto) await vpsEvent(id, checked ? 'sub_no' : 'sub_screen');
      return NextResponse.json(
        { error: 'Уникализатор бесплатный для подписчиков канала. Подпишись и вернись сюда.', code: 'subscribe', channel: UNIQ_CHANNEL_URL },
        { status: 403, headers: { 'Cache-Control': 'no-store' } },
      );
    }
    if (checked || auto) await vpsEvent(id, 'sub_ok');
  }

  const secret = process.env.UNIQ_SECRET || '';
  if (!secret) {
    console.error('[uniq] UNIQ_SECRET is not set');
    return fail(500, 'not_configured', 'Уникализатор ещё не настроен. Напиши Саше.');
  }
  // Name is cosmetic (VPS logs); taken only when initData is the identity source.
  const free = !unlimited;
  let ref: RefStats | null = null;
  if (free) {
    try { ref = await refStats(id, fp.friendCap); } catch (err) { console.error('[uniq] referral stats failed:', err); }
  }
  const plan = free ? uniqPlan('free', ref?.credited || 0, undefined, fp) : grant && !uniqPaid(id, tiers) ? uniqPlan('grant', 0, await paidLimits()) : uniqPlan('course');
  // A/B offer on the final screen (free plan only): «Новый уровень» / «Поток Спроса» / «Личный бренд на 360».
  // Tier 1 students see 360 (the step up); «Поток» buyers split course / 360; the rest split three ways by uid.
  let offer: Offer | null = null;
  if (free) {
    // ?cta= picks the offer: Sasha's preview, or a campaign link (the broadcast shows only 360).
    const forced = q.get('cta');
    const pool: Offer[] = 'uroven' in tiers ? ['360'] : 'potok' in tiers ? ['uroven', '360'] : ['uroven', 'potok', '360'];
    offer = forced && (OFFERS as readonly string[]).includes(forced) ? (forced as Offer) : pool[id % pool.length];
  }
  const name = nameFromInitData(request.headers.get('x-tg-init-data'), id);
  const token = signUniqToken({ uid: id, name, plan }, secret);
  // The /uniq page in the cabinet is now an opener for the standalone page; UNIQ_LEGACY_PAGE=1 (or
  // ?legacy=1 for admins) keeps the old in-cabinet page as a rollback.
  const legacy = process.env.UNIQ_LEGACY_PAGE === '1' || (q.get('legacy') === '1' && UNIQ_ADMINS.has(id));
  // Telegram username of the seller of «Безлимит» (Danya); empty hides the buy button.
  const seller = (process.env.UNIQ_SELLER_TG || 'belyjsneg').replace(/^@/, '').replace(/[^A-Za-z0-9_]/g, '');
  return NextResponse.json(
    { token, url: process.env.UNIQ_URL || 'https://uniq.thesashatoyz.com', max: plan.v, free, plan, ref, offer, bought: boughtFrom(tiers), freePlan: fp, name: name || null, seller, legacy, until: grant?.untilMs ?? null },
    { headers: { 'Cache-Control': 'no-store' } },
  );
}
