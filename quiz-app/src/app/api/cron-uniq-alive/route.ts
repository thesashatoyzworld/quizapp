// Каждые 10 минут: жив ли сервер уникализатора (uniq.thesashatoyz.com на VPS).
// 25.11 VPS пролежал ~час, узнали из отзывов людей. Проверка снаружи, с Vercel:
// если сервер лежит, его собственные алерты не дойдут. Пишет Дане (UNIQ_OWNER_TG) только при смене
// состояния (упал / поднялся), состояние в events type uniq_alive.
import { NextRequest, NextResponse } from 'next/server';
import { sendBotMessage } from '@/lib/telegram';
import { prisma } from '@/lib/prisma';
import { UNIQ_OWNER_TG } from '@/lib/uniq/owner';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const URL_ME = 'https://uniq.thesashatoyz.com/api/me';

async function ping(): Promise<string | null> {
  try {
    const r = await fetch(URL_ME, { signal: AbortSignal.timeout(8000), cache: 'no-store' });
    // 401 без токена = сервис отвечает; 5xx = Caddy жив, сервис нет.
    return r.status < 500 ? null : `HTTP ${r.status}`;
  } catch (e) {
    return String((e as Error)?.message || e).slice(0, 120);
  }
}

export async function GET(request: NextRequest) {
  if (request.headers.get('authorization') !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  let err = await ping();
  if (err) { await new Promise((r) => setTimeout(r, 5000)); err = await ping(); }
  const up = !err;

  const last = await prisma.event.findFirst({ where: { type: 'uniq_alive' }, orderBy: { createdAt: 'desc' } });
  const wasUp = (last?.metadata as { up?: boolean } | null)?.up ?? true;
  if (up === wasUp) return NextResponse.json({ up, changed: false });

  await prisma.event.create({ data: { type: 'uniq_alive', source: 'uniq', metadata: { up, err, at: Date.now() } } });
  // created_at без зоны и съезжает при чтении, поэтому время берём из metadata.at.
  const lastAt = (last?.metadata as { at?: number } | null)?.at;
  const since = lastAt ? Math.round((Date.now() - lastAt) / 60000) : null;
  const text = up
    ? `✅ Уникализатор снова отвечает${since !== null ? ` (лежал ~${since} мин)` : ''}.`
    : `🔴 Уникализатор не отвечает: ${err}.\nЛоги: ssh uniq-deploy@72.56.16.252, потом sudo -n /usr/local/bin/uniq-journal -n 200. Перезапуск: sudo -n /usr/bin/systemctl restart uniq-server. Если сервер не пускает по ssh, он лежит целиком: напиши Саше.`;
  await sendBotMessage(UNIQ_OWNER_TG, text, undefined, null);
  return NextResponse.json({ up, changed: true, err });
}
