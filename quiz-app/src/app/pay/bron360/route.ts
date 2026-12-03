// Бронь «Личного бренда на 360»: /pay/bron360?u=<tg> → сразу форма Продамуса на 2 000 ₽.
// Ссылка уходит только из бота (цепочка брони), поэтому без u не продаём: ведём в бота,
// там бот отдаст личную ссылку. Бронь без Telegram выдать некуда: интервью и приложения в боте.
//
// order_id = bron360_<tg>_<хвост>, вебхук → onBronPaid (lib/bron360.ts).
// k=test: Саша проверяет цепочку целиком за 10 ₽ (только UNIQ_ADMINS).

import { NextRequest, NextResponse, after } from 'next/server';
import { trackEvent } from '@/lib/notion';
import { cardFields, readCard } from '@/lib/payform-card';
import { BRON_PRICE } from '@/content/bron360';
import { BOT_BRON_URL, hasBron, seatsFull } from '@/lib/bron360';
import { UNIQ_ADMINS } from '@/lib/uniq/access';

export const dynamic = 'force-dynamic';

const FORM = 'https://thesashatoyz.payform.ru';
const NOTIFY = 'https://quizapp-ivory-delta.vercel.app/api/prodamus-webhook';
const BRON_TEST_PRICE = 10;

export async function GET(request: NextRequest) {
  const q = request.nextUrl.searchParams;
  const uid = (q.get('u') || '').replace(/\D/g, '').slice(0, 15);
  if (uid.length < 3) return NextResponse.redirect(BOT_BRON_URL, 302);
  const tg = Number(uid);

  // Уже забронировал или мест нет: бот объяснит сам.
  if (await hasBron(tg)) return NextResponse.redirect(BOT_BRON_URL, 302);
  if (!UNIQ_ADMINS.has(tg) && (await seatsFull())) return NextResponse.redirect(`${BOT_BRON_URL}_full`, 302);

  const test = q.get('k') === 'test' && UNIQ_ADMINS.has(tg);
  const price = test ? BRON_TEST_PRICE : BRON_PRICE;
  const tail = Date.now().toString(36);
  const orderId = `bron360_${uid}_${tail}`;
  const fields: Record<string, string> = {
    do: 'pay',
    order_id: orderId,
    'products[0][name]': 'Бронь места «Личный бренд на 360» (в счёт первого месяца)',
    'products[0][price]': String(price),
    'products[0][quantity]': '1',
    paid_content: `Бронь принята. Вернись в Telegram: ${BOT_BRON_URL}, там твоё место и первые вопросы.`,
    urlNotification: NOTIFY,
    urlSuccess: BOT_BRON_URL,
    ...cardFields(readCard(request)),
  };

  const src = (q.get('src') || '').toLowerCase().replace(/[^a-z0-9-]/g, '').slice(0, 32);
  // Не ждём записи события: экран оплаты открывается сразу.
  after(async () => {
    try {
      await trackEvent({
      event_type: 'checkout_open',
      utm_source: src ? `bron360_${src}` : 'bron360',
      metadata: { tag: 'bron360', price, order_id: orderId, src: src || null, tg, test: test || undefined },
    });
    } catch {}
  });

  const url = `${FORM}?${Object.keys(fields).map((k) => `${k}=${encodeURIComponent(fields[k])}`).join('&')}`;
  // Внутри Telegram форма Продамуса грузится долго (50 файлов), а пустой экран выглядит как зависание.
  // Сначала мгновенно показываем «открываю оплату», потом уходим на форму.
  const safe = JSON.stringify(url).replace(/</g, '\\u003c');
  const html = `<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Оплата брони</title><style>
html,body{margin:0;height:100%;background:#0b0b0c;color:#f2f2f2;font:16px/1.4 -apple-system,system-ui,sans-serif}
.w{height:100%;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:18px;padding:24px;text-align:center}
.s{width:36px;height:36px;border:3px solid #333;border-top-color:#f2f2f2;border-radius:50%;animation:r .8s linear infinite}
@keyframes r{to{transform:rotate(360deg)}}p{margin:0;opacity:.75;font-size:14px}
</style></head><body><div class="w"><div class="s"></div><div>Открываю оплату брони</div><p>форма платёжной системы, это займёт несколько секунд</p></div>
<script>location.replace(${safe})</script></body></html>`;
  return new NextResponse(html, { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } });
}
