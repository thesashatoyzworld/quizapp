import { NextRequest, NextResponse } from 'next/server';
import { verifiedViewer } from '@/lib/reels/store';
import { tiersForTelegram } from '@/lib/kb/tier';
import { isChannelMember, UNIQ_CHANNEL_URL } from '@/lib/uniq/channel';
import { uniqPaid, UNIQ_ADMINS } from '@/lib/uniq/access';
import { logZ, UI_EVENTS } from '@/lib/zalety/track';
import { sendBotMessage } from '@/lib/telegram';
import {
  countOpen, creditZaletyFriend, setZaletyNotify, FREE_PICKS, getChoice, latestWeek, listNiches, picksFor, saveChoice, weeksFor,
  zaletyRefStats, ZaletyError,
} from '@/lib/zalety/store';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// «Залёты ниши» (/zalety), a free lead magnet: pick a niche once, get its 3 hits every Monday.
//
//   GET  [?week=] → { niches, choice, view, week, weeks, picks, more, paid, all, ref, offer } | { error, code }
//   POST { niche?: id, custom?: text } → same as GET after saving;  { ev, offer } → offer analytics
//
// Free (channel subscribers): their niche, the top 3 of the latest week, one A/B offer below them
// («Поток Спроса» / 360 waitlist). One credited friend (zl_<id> link → channel → picked a niche)
// opens every on-topic reel of their niche. Paid (the unlimited Уникализатор people: «Новый уровень»
// tier 2-3, the 360 booking, admins): every reel plus past weeks (?week=). The hits cost nothing per
// person (one weekly collection for everyone), so giving them away is the point: offers sell the next
// step (make your own reel of it), never the list itself.
// Until ZALETY_OPEN=1 only admins and testers from ZALETY_TESTERS (comma-separated telegram ids, default Danya @belyjsneg; they
// see it as an ordinary person would). Identity is signed only (x-tg-init-data or kb_session cookie).

const OFFERS = ['potok', '360'] as const;
type Offer = (typeof OFFERS)[number];

const fail = (status: number, code: string, error: string, extra: object = {}) =>
  NextResponse.json({ error, code, ...extra }, { status, headers: { 'Cache-Control': 'no-store' } });

/** member: follows the channel (or paid). 01.12 Sasha: before the channel one hit is shown, «открыть больше» = subscribe. */
type Viewer = { id: number; admin: boolean; paid: boolean; member: boolean; tiers: Record<string, number> };
const PREVIEW_PICKS = 1;

async function gate(request: NextRequest): Promise<Viewer | NextResponse> {
  const id = verifiedViewer(request);
  if (!id) return fail(401, 'auth', 'Войди через Telegram, чтобы открыть залёты.');
  const admin = UNIQ_ADMINS.has(id);
  // 02.12 Sasha «да, рискуем»: open to everyone; ZALETY_OPEN=0 closes it back to admins and testers
  const testers = (process.env.ZALETY_TESTERS ?? '837634819').split(',').map((x) => Number(x.trim())).filter(Boolean);
  if (!admin && !testers.includes(id) && process.env.ZALETY_OPEN === '0') return fail(403, 'closed', 'Раздел скоро откроется.');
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
  let member = true;
  if (!paid) {
    // unknown (Telegram did not answer) counts as a member: a hiccup must not hide the feed
    member = (asFree && q.get('checked') !== '1' ? false : await isChannelMember(id)) !== false;
  }
  return { id, admin, paid, member, tiers };
}

/** One offer per person (by id), so the split stays stable. ?cta= forces one (Sasha's check, campaign links). */
function pickOffer(v: Viewer, forced: string | null): Offer | null {
  if (v.paid) return null;
  if (forced && (OFFERS as readonly string[]).includes(forced)) return forced as Offer;
  // Already bought «Поток» or the course: offer only the step up.
  const pool: Offer[] = 'potok' in v.tiers || (v.tiers.uroven ?? 0) >= 1 ? ['360'] : ['potok', '360'];
  return pool[v.id % pool.length];
}

async function view(v: Viewer, q: URLSearchParams) {
  const [niches, choice, latest, ref] = await Promise.all([listNiches(), getChoice(v.id), latestWeek(), v.paid && !v.admin ? null : zaletyRefStats(v.id)]);
  const viewNiche = choice?.niche ?? null;
  // 02.12 Sasha: every friend opens +1 hit a week (was: one friend opened everything)
  const bonus = ref?.credited ?? 0;
  const all = v.paid;
  let week = latest;
  let weeks: string[] = [];
  if (viewNiche && v.paid) {
    weeks = await weeksFor(viewNiche);
    const w = q.get('week');
    if (w && weeks.includes(w)) week = w;
  }
  const found = viewNiche && week ? await picksFor(viewNiche, week, choice?.sub ?? null) : [];
  const shown = all ? found.length : v.member ? FREE_PICKS + bonus : PREVIEW_PICKS;
  const picks = found.slice(0, shown);
  return {
    niches, choice, view: viewNiche, week, weeks, picks,
    more: Math.max(0, found.length - picks.length),
    // 02.12 Sasha: the niche changes freely for everyone («пусть пользуются»), the lock stays off
    paid: v.paid, unlocked: true, all, bonus, base: FREE_PICKS, member: v.member, channel: v.member ? null : UNIQ_CHANNEL_URL,
    ref: v.member ? ref : null,
    offer: viewNiche && v.member ? pickOffer(v, q.get('cta')) : null,
  };
}

/** A friend counts once they picked a niche and follow the channel (in either order). */
async function creditFriend(v: Viewer) {
  if (!v.member) return;
  const referrer = await creditZaletyFriend(v.id).catch(() => null);
  if (!referrer) return;
  await logZ(v.id, 'ref_credited', { referrer: String(referrer) });
  const n = FREE_PICKS + ((await zaletyRefStats(referrer).catch(() => null))?.credited ?? 1);
  await sendBotMessage(referrer, `Друг засчитан: +1 залёт каждую неделю. Теперь тебе открыто ${n} залётов в неделю, позовёшь ещё — будет больше.`,
    { inline_keyboard: [[{ text: 'Открыть залёты', web_app: { url: 'https://world.thesashatoyz.com/zalety' } }]] }, null).catch(() => {});
}

export async function GET(request: NextRequest) {
  const v = await gate(request);
  if (v instanceof NextResponse) return v;
  const q = request.nextUrl.searchParams;
  try {
    const out = await view(v, q);
    if (out.choice?.niche && !q.get('week')) await countOpen(v.id).catch(() => {});
    if (out.choice?.niche) await creditFriend(v);   // subscribed after picking the niche
    return NextResponse.json(out, { headers: { 'Cache-Control': 'no-store' } });
  } catch (err) {
    console.error('[zalety] load failed:', err);
    await logZ(v.id, 'server_error', { where: 'load', msg: String((err as Error)?.message || err) });
    return fail(500, 'server_error', 'Не получилось загрузить. Обнови страницу.');
  }
}

export async function POST(request: NextRequest) {
  const body = (await request.json().catch(() => ({}))) as { niche?: unknown; sub?: unknown; custom?: unknown; ev?: unknown; offer?: unknown; meta?: unknown; notify?: unknown };

  // UI events from the page: {ev, meta}. Only the signed identity is checked, not the channel:
  // the subscribe screen itself must be counted. Unknown events are dropped.
  if (typeof body.ev === 'string') {
    const id = verifiedViewer(request);
    if (!id) return fail(401, 'auth', 'нет входа');
    if (!(UI_EVENTS as readonly string[]).includes(body.ev)) return fail(400, 'bad', 'нет события');
    const meta = body.meta && typeof body.meta === 'object' ? body.meta : { offer: body.offer };
    await logZ(id, body.ev, meta);
    return NextResponse.json({ ok: true });
  }

  const v = await gate(request);
  if (v instanceof NextResponse) return v;

  // 09.12 the Monday message on/off (the switch under the feed)
  if (typeof body.notify === 'boolean') {
    await setZaletyNotify(v.id, body.notify);
    await logZ(v.id, body.notify ? 'notify_on' : 'notify_off', { where: 'app' });
    return NextResponse.json(await view(v, request.nextUrl.searchParams), { headers: { 'Cache-Control': 'no-store' } });
  }

  const niche = typeof body.niche === 'string' && body.niche ? body.niche : null;
  const sub = typeof body.sub === 'string' && body.sub ? body.sub : null;
  const custom = typeof body.custom === 'string' ? body.custom : null;
  if (!niche && !custom?.trim()) return fail(400, 'empty', 'Выбери нишу или напиши свою.');
  try {
    const before = niche ? await getChoice(v.id) : null;
    await saveChoice(v.id, niche, custom, true, sub);
    if (niche && before?.niche !== niche) await logZ(v.id, before?.niche ? 'niche_change' : 'niche_pick', { niche, sub: sub ?? '', from: before?.niche ?? '' });
    else if (niche && sub && before?.sub !== sub) await logZ(v.id, before?.sub ? 'sub_change' : 'sub_pick', { niche, sub, from: before?.sub ?? '' });
    if (custom?.trim()) await logZ(v.id, 'custom_niche', { text: custom.trim() });
    if (niche) await creditFriend(v);
    return NextResponse.json(await view(v, request.nextUrl.searchParams), { headers: { 'Cache-Control': 'no-store' } });
  } catch (err) {
    if (err instanceof ZaletyError) return fail(400, 'bad', err.message);
    console.error('[zalety] save failed:', err);
    await logZ(v.id, 'server_error', { where: 'save', msg: String((err as Error)?.message || err) });
    return fail(500, 'server_error', 'Не получилось сохранить. Попробуй ещё раз.');
  }
}
