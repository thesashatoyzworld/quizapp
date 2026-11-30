import { NextRequest, NextResponse } from 'next/server';
import { verifiedViewer } from '@/lib/reels/store';
import { isChannelMember, UNIQ_CHANNEL_URL } from '@/lib/uniq/channel';
import { UNIQ_ADMINS } from '@/lib/uniq/access';
import { countOpen, getChoice, latestWeek, listNiches, picksFor, saveChoice, ZaletyError } from '@/lib/zalety/store';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// «Залёты ниши» (/zalety), a free lead magnet: pick a niche once, get its 3 hits every Monday.
//
//   GET  → { niches, choice, week, picks } | { error, code }   (code: auth | closed | subscribe)
//   POST { niche?: id, custom?: text } → same as GET after saving
//
// Free for subscribers of the channel, like the Уникализатор. Until ZALETY_OPEN=1 only admins.
// Identity is signed only (x-tg-init-data or kb_session cookie).

const fail = (status: number, code: string, error: string, extra: object = {}) =>
  NextResponse.json({ error, code, ...extra }, { status, headers: { 'Cache-Control': 'no-store' } });

async function gate(request: NextRequest): Promise<number | NextResponse> {
  const id = verifiedViewer(request);
  if (!id) return fail(401, 'auth', 'Войди через Telegram, чтобы открыть залёты.');
  const admin = UNIQ_ADMINS.has(id);
  if (!admin && process.env.ZALETY_OPEN !== '1') return fail(403, 'closed', 'Раздел скоро откроется.');
  const q = request.nextUrl.searchParams;
  // Sasha previewing the subscribe screen: ?as=free until he presses «Я подписался» (?checked=1).
  const asFree = admin && q.get('as') === 'free';
  if (!admin || asFree) {
    const member = asFree && q.get('checked') !== '1' ? false : await isChannelMember(id);
    if (member === false) return fail(403, 'subscribe', 'Залёты бесплатные для подписчиков канала. Подпишись и вернись сюда.', { channel: UNIQ_CHANNEL_URL });
  }
  return id;
}

async function view(id: number) {
  const [niches, choice, week] = await Promise.all([listNiches(), getChoice(id), latestWeek()]);
  const picks = choice?.niche && week ? await picksFor(choice.niche, week) : [];
  return { niches, choice, week, picks };
}

export async function GET(request: NextRequest) {
  const id = await gate(request);
  if (typeof id !== 'number') return id;
  try {
    const v = await view(id);
    if (v.choice?.niche && request.nextUrl.searchParams.get('auto') !== '1') await countOpen(id).catch(() => {});
    return NextResponse.json(v, { headers: { 'Cache-Control': 'no-store' } });
  } catch (err) {
    console.error('[zalety] load failed:', err);
    return fail(500, 'server_error', 'Не получилось загрузить. Обнови страницу.');
  }
}

export async function POST(request: NextRequest) {
  const id = await gate(request);
  if (typeof id !== 'number') return id;
  const body = (await request.json().catch(() => ({}))) as { niche?: unknown; custom?: unknown };
  const niche = typeof body.niche === 'string' && body.niche ? body.niche : null;
  const custom = typeof body.custom === 'string' ? body.custom : null;
  if (!niche && !custom?.trim()) return fail(400, 'empty', 'Выбери нишу или напиши свою.');
  try {
    await saveChoice(id, niche, custom);
    return NextResponse.json(await view(id), { headers: { 'Cache-Control': 'no-store' } });
  } catch (err) {
    if (err instanceof ZaletyError) return fail(400, 'bad', err.message);
    console.error('[zalety] save failed:', err);
    return fail(500, 'server_error', 'Не получилось сохранить. Попробуй ещё раз.');
  }
}
