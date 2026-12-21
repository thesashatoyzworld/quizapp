// Утренняя сводка Саше: письмо со ссылкой на три экрана (src/lib/svodka.ts).
// 03:30 UTC = 08:30 Алматы. Саша 03.12: «вместо бота хотел чтоб на почту ссылка
// приходила и я в кабинете ее смотрел».
import { NextRequest, NextResponse } from 'next/server';
import { sendMail } from '@/lib/mail';
import { svodkaUrl, yesterdayMsk } from '@/lib/svodka';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const MONTHS = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'];

export async function GET(request: NextRequest) {
  const secret = process.env.CRON_SECRET;
  if (secret && request.headers.get('authorization') !== `Bearer ${secret}`) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }
  const day = request.nextUrl.searchParams.get('day') || yesterdayMsk();
  const [, m, d] = day.split('-').map(Number);
  const label = `${d} ${MONTHS[m - 1]}`;
  const url = svodkaUrl(day);
  const to = process.env.SVODKA_EMAIL || 'thesashatoyz@gmail.com';
  const ok = await sendMail({
    to,
    subject: `Сводка за ${label}`,
    text: `Сводка за ${label}: ${url}`,
    html:
      `<div style="font-family:system-ui,-apple-system,sans-serif;font-size:16px;line-height:1.5;color:#16151a">` +
      `<p style="margin:0 0 20px">Сводка за ${label}. Три экрана, одна минута.</p>` +
      `<a href="${url}" style="display:inline-block;background:#ff5a1f;color:#fff;text-decoration:none;font-weight:600;padding:14px 24px;border-radius:12px">Открыть сводку</a>` +
      `</div>`,
  });
  return NextResponse.json({ ok, day });
}
