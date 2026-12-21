import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';

export const runtime = 'nodejs';

// Аватарка участника сообщества из Телеграма.
//
//   GET /api/cabinet/forum/avatar?id=<telegram_id> → картинка или 404
//
// Берём через бота (getUserProfilePhotos): работает и для тех, кто заходил
// только из браузера. Ссылка на файл Телеграма содержит токен бота, поэтому
// отдаём байты сами и держим их в forum_avatar неделю. Нет фото или его
// скрыли настройками приватности — 404, кабинет рисует инициалы.
// Только для участников форума (есть строка в forum_member).

const FRESH_MS = 7 * 86400_000;
const SIDE = 160;

type Row = { mime: string | null; data: Buffer | null; fetched_at: Date };

function notFound(maxAge = 86400) {
  return new NextResponse('not found', { status: 404, headers: { 'Cache-Control': `public, max-age=${maxAge}` } });
}

function image(row: { mime: string; data: Buffer }) {
  return new NextResponse(new Uint8Array(row.data), {
    headers: { 'Content-Type': row.mime, 'Cache-Control': 'public, max-age=86400, stale-while-revalidate=604800' },
  });
}

async function tg(method: string, body: object) {
  const res = await fetch(`https://api.telegram.org/bot${process.env.BOT_TOKEN}/${method}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  return res.json();
}

/** Фото профиля из Телеграма; null — фото нет или его не видно боту. */
async function fetchPhoto(telegramId: string): Promise<{ mime: string; data: Buffer } | null> {
  const photos = await tg('getUserProfilePhotos', { user_id: Number(telegramId), limit: 1 });
  const sizes: { file_id: string; width: number }[] | undefined = photos?.result?.photos?.[0];
  if (!photos?.ok || !sizes?.length) return null;
  const size = sizes.find((s) => s.width >= SIDE) ?? sizes[sizes.length - 1];
  const file = await tg('getFile', { file_id: size.file_id });
  if (!file?.ok || !file.result?.file_path) return null;
  const res = await fetch(`https://api.telegram.org/file/bot${process.env.BOT_TOKEN}/${file.result.file_path}`);
  if (!res.ok) return null;
  return { mime: 'image/jpeg', data: Buffer.from(await res.arrayBuffer()) };
}

export async function GET(request: NextRequest) {
  const id = request.nextUrl.searchParams.get('id') || '';
  if (!/^\d{3,15}$/.test(id)) return notFound();
  try {
    const member = await prisma.forumMember.findUnique({ where: { telegramId: BigInt(id) }, select: { telegramId: true } });
    if (!member) return notFound();

    const [cached] = await prisma.$queryRaw<Row[]>`
      SELECT mime, data, fetched_at FROM forum_avatar WHERE telegram_id = ${BigInt(id)}`;
    if (cached && Date.now() - new Date(cached.fetched_at).getTime() < FRESH_MS) {
      return cached.data && cached.mime ? image({ mime: cached.mime, data: cached.data }) : notFound();
    }

    const photo = await fetchPhoto(id).catch(() => null);
    // Пустую строку тоже пишем: не дёргать Телеграм на каждый показ без фото.
    await prisma.$executeRaw`
      INSERT INTO forum_avatar (telegram_id, mime, data, fetched_at)
      VALUES (${BigInt(id)}, ${photo?.mime ?? null}, ${photo?.data ?? null}, now())
      ON CONFLICT (telegram_id) DO UPDATE SET mime = EXCLUDED.mime, data = EXCLUDED.data, fetched_at = EXCLUDED.fetched_at`;
    if (photo) return image(photo);
    if (cached?.data && cached.mime) return image({ mime: cached.mime, data: cached.data });
    return notFound();
  } catch (error) {
    console.error('[forum] avatar error:', error);
    return notFound(60);
  }
}
