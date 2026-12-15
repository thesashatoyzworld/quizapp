import { NextRequest, NextResponse } from 'next/server';
import { verifiedViewer } from '@/lib/reels/store';
import { sendBotMessage } from '@/lib/telegram';
import { prisma } from '@/lib/prisma';
import { verifyUniqToken } from '@/lib/uniq/token';
import { uniqPreflight, withUniqCors } from '@/lib/uniq/cors';
import { UNIQ_OWNER_TG } from '@/lib/uniq/owner';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// Уникализатор: пожелания и баги со страницы /uniq уходят Дане (UNIQ_OWNER_TG) в бота
// и пишутся в events (type uniq_feedback): их видно через MCP uniq_feedback (Даня и Саша).
//   POST /api/cabinet/uniq/feedback { text } → { ok } | 401 / 400 / 502
// Identity is signed only: x-tg-init-data, kb_session cookie, or Authorization: Bearer <uniq token>
// (the standalone page on uniq.thesashatoyz.com, cross-origin, hence CORS).

const MAX = 2000;

function who(initData: string | null, id: number): string {
  try {
    const u = JSON.parse(new URLSearchParams(initData || '').get('user') || '{}') as { id?: number; first_name?: string; last_name?: string; username?: string };
    if (u.id === id) {
      const name = [u.first_name, u.last_name].filter(Boolean).join(' ').trim();
      return [name, u.username ? `@${u.username}` : ''].filter(Boolean).join(' ') + ` (id ${id})`;
    }
  } catch { /* fall through */ }
  return `id ${id}`;
}

// initData is often missing (cookie session): name the person from users instead of a bare id.
async function whoFromDb(id: number): Promise<string> {
  const u = await prisma.user.findUnique({ where: { telegramId: BigInt(id) } }).catch(() => null);
  if (!u) return `id ${id}`;
  return [u.firstName, u.username ? `@${u.username}` : ''].filter(Boolean).join(' ') + ` (id ${id})`;
}

export function OPTIONS(request: NextRequest) {
  return uniqPreflight(request.headers.get('origin'), 'POST, OPTIONS');
}

/** The uniq token's person (numeric uid only, not the MCP admin token). */
function fromUniqToken(request: NextRequest): { id: number; name?: string } | null {
  const bearer = /^Bearer (.+)$/.exec(request.headers.get('authorization') || '');
  if (!bearer) return null;
  const t = verifyUniqToken(bearer[1], process.env.UNIQ_SECRET || '');
  if (!t || t.adm || !/^\d{1,15}$/.test(t.uid)) return null;
  return { id: Number(t.uid), name: t.name };
}

export async function POST(request: NextRequest) {
  return withUniqCors(request.headers.get('origin'), await post(request));
}

async function post(request: NextRequest): Promise<NextResponse> {
  const byToken = verifiedViewer(request) ? null : fromUniqToken(request);
  const id = verifiedViewer(request) ?? byToken?.id ?? null;
  if (!id) return NextResponse.json({ error: 'Войди через Telegram, чтобы отправить.' }, { status: 401 });
  let text = '';
  try { text = String(((await request.json()) as { text?: unknown }).text ?? '').trim(); } catch { /* empty */ }
  if (!text) return NextResponse.json({ error: 'Напиши хоть пару слов.' }, { status: 400 });
  if (text.length > MAX) text = text.slice(0, MAX) + '…';

  let from = byToken?.name ? `${byToken.name} (id ${id})` : who(request.headers.get('x-tg-init-data'), id);
  if (from.startsWith('id ')) from = await whoFromDb(id);
  await prisma.event.create({
    data: { type: 'uniq_feedback', source: 'uniq', telegramId: BigInt(id), metadata: { text, from } },
  }).catch((e) => console.error('[uniq/feedback] save failed', id, e));
  const msg = `💬 Уникализатор, обратная связь\nОт: ${from}\n\n${text}`;
  const r = await sendBotMessage(UNIQ_OWNER_TG, msg, undefined, null);
  if (!r.ok) {
    // Saved in events anyway: the owner sees it in uniq_feedback even when the bot message did not go.
    console.error('[uniq/feedback] send failed', id);
    return NextResponse.json({ error: 'Не получилось отправить. Попробуй ещё раз чуть позже.' }, { status: 502 });
  }
  return NextResponse.json({ ok: true });
}
