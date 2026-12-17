import { NextRequest, NextResponse } from 'next/server';
import crypto from 'crypto';
import { trackEvent, markFollowUpPaid, getUserInfo } from '@/lib/notion';
import { prisma } from '@/lib/prisma';
import { CATALOG, resolveProductByOrderId } from '@/lib/catalog';
import { floorPrice } from '@/content/prices';
import { grantAccess } from '@/lib/access';
import { startForDeal, startForUroven } from '@/lib/start360';
import { onBronPaid } from '@/lib/bron360';
import { UNIQ_ADMINS } from '@/lib/uniq/access';
import { UNIQ_OWNER_TG } from '@/lib/uniq/owner';
import { relayUniqPayment } from '@/lib/uniq/pay';
import { UNIQ_PRODUCT_NAME, UNIQ_PRODUCT_SLUG, isUniqOrderId, parseUniqOrderId } from '@/lib/uniq/pay-rules';
import { getDeal, countPayment, dealProduct, parseDealOrderId, alreadyProcessed } from '@/lib/deals';
import { markDuePaid } from '@/lib/payment-dues';
import { matchPayer } from '@/lib/payer-match';
import { sendWelcomeT2, sendWelcomeT3, startIntake } from '@/lib/onboarding';
import { notifyAdmin, sendBotMessage } from '@/lib/telegram';
import { INTAKE_PRODUCT_SLUG } from '@/content/intake-tarif3';
import { T2_PRODUCT_SLUG } from '@/content/intake-tarif2';
import { isEmail } from '@/lib/mail';
import { sendPaidEmail } from '@/lib/paid-email';
import { schedulePaidReminder } from '@/lib/qstash';

const PRODAMUS_SECRET_KEY = process.env.PRODAMUS_SECRET_KEY || '';
const BOT_TOKEN = process.env.BOT_TOKEN;
const MASTERCLASS_CHANNEL_LINK = process.env.MASTERCLASS_CHANNEL_LINK;

function sortDeep(val: unknown): unknown {
  if (Array.isArray(val)) return val.map(sortDeep);
  if (val && typeof val === 'object') {
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(val as Record<string, unknown>).sort()) {
      sorted[key] = sortDeep((val as Record<string, unknown>)[key]);
    }
    return sorted;
  }
  return val;
}

// Parse form-urlencoded body into nested structure.
// Prodamus sends products as products[0][name], products[0][price], etc.
// URLSearchParams gives flat keys — we need to reconstruct the nested object.
function parseFormNested(text: string): Record<string, unknown> {
  const params = new URLSearchParams(text);
  const result: Record<string, unknown> = {};
  for (const [key, value] of params.entries()) {
    // Convert "products[0][name]" to path ["products", "0", "name"]
    const parts = key.replace(/\[([^\]]*)\]/g, '.$1').split('.');
    let cur: Record<string, unknown> = result;
    for (let i = 0; i < parts.length - 1; i++) {
      const part = parts[i];
      const next = parts[i + 1];
      if (cur[part] === undefined) {
        cur[part] = /^\d+$/.test(next) ? [] : {};
      }
      cur = cur[part] as Record<string, unknown>;
    }
    cur[parts[parts.length - 1]] = value;
  }
  return result;
}

function hmacHex(json: string): string {
  return crypto.createHmac('sha256', PRODAMUS_SECRET_KEY).update(json).digest('hex');
}

function verifySignature(body: Record<string, unknown>, signature: string): boolean {
  if (!PRODAMUS_SECRET_KEY) {
    console.error('PRODAMUS_SECRET_KEY is not set');
    return false;
  }

  const sorted = sortDeep(body);
  const plain = JSON.stringify(sorted);
  // Продамус (PHP) кодирует json_encode($data, JSON_UNESCAPED_UNICODE):
  // юникод не экранирован (как у JS), а слэши экранированы (`/` → `\/`), чего
  // JS не делает. Принимаем оба варианта, чтобы подпись сошлась независимо от
  // наличия слэшей в payload.
  const phpStyle = plain.replace(/\//g, '\\/');
  if (hmacHex(plain) === signature || hmacHex(phpStyle) === signature) return true;

  console.error('[Prodamus] signature mismatch', JSON.stringify({
    received: signature,
    tryPlain: hmacHex(plain),
    tryPhp: hmacHex(phpStyle),
    sample: plain.slice(0, 400),
  }));
  return false;
}

async function createPurchase(tgUserId: number, productSlug: string, amount: number, source: string, orderId: string) {
  try {
    // Upsert user
    const user = await prisma.user.upsert({
      where: { telegramId: BigInt(tgUserId) },
      create: { telegramId: BigInt(tgUserId) },
      update: {},
    });

    // Find or create product
    const product = await prisma.product.upsert({
      where: { slug: productSlug },
      create: { slug: productSlug, name: productSlug, price: amount },
      update: {},
    });

    // Create purchase
    await prisma.purchase.create({
      data: {
        userId: user.id,
        productId: product.id,
        amount,
        source,
        prodamusOrderId: orderId,
      },
    });

    console.log(`[Supabase] Purchase created: ${productSlug} for user ${tgUserId}`);
  } catch (error) {
    console.error('[Supabase] Failed to create purchase:', error);
  }
}

async function sendMaterialsToUser(tgUserId: number) {
  if (!BOT_TOKEN) {
    console.error('BOT_TOKEN not set, cannot send materials');
    return;
  }

  // Build message with channel link if available
  let message: string;
  if (MASTERCLASS_CHANNEL_LINK) {
    message = `Оплата получена!

Мастер-класс "Продающий контент"

Ваша ссылка на закрытый канал: ${MASTERCLASS_CHANNEL_LINK}

Бонус "Богатая ЦА" — уже доступен в канале.

Если возникнут вопросы — напишите сюда.`;
  } else {
    message = `Оплата получена!

Мастер-класс "Продающий контент"

Ссылка на канал будет отправлена отдельным сообщением.

Если возникнут вопросы — напишите сюда.`;
    console.warn('MASTERCLASS_CHANNEL_LINK not set, using fallback message');
  }

  const url = `https://api.telegram.org/bot${BOT_TOKEN}/sendMessage`;
  try {
    await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: tgUserId,
        text: message,
        parse_mode: 'HTML',
      }),
    });
  } catch (error) {
    console.error('Failed to send materials to user:', error);
  }
}

async function notifyAdminMasterclass(tgUserId: number, resultId: string) {
  const text = `Оплата 3,450 руб от user ${tgUserId} (результат: ${resultId})`;
  await notifyAdmin(text, { alsoWork: true });
}

async function sendMidSequenceThankYou(tgUserId: number) {
  if (!BOT_TOKEN) return;

  const message = `Спасибо за покупку! Все дальнейшие материалы ждут вас в закрытом канале.`;

  const url = `https://api.telegram.org/bot${BOT_TOKEN}/sendMessage`;
  try {
    await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: tgUserId,
        text: message,
        parse_mode: 'HTML',
      }),
    });
  } catch (error) {
    console.error('Failed to send mid-sequence thank-you:', error);
  }
}

async function sendConnectorsConfirmation(tgUserId: number, tierLabel: string) {
  if (!BOT_TOKEN) return;

  const message = `Оплата получена!

Программа "Коннекторы" — тариф "${tierLabel}"

Саша свяжется с вами в ближайшее время для организации старта.

Если возникнут вопросы — напишите сюда.`;

  const url = `https://api.telegram.org/bot${BOT_TOKEN}/sendMessage`;
  try {
    await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: tgUserId,
        text: message,
        parse_mode: 'HTML',
      }),
    });
  } catch (error) {
    console.error('Failed to send connectors confirmation:', error);
  }
}

async function notifyAdminConnectors(tgUserId: number, tierLabel: string, amount: number, resultId: string) {
  const text = `Коннекторы: оплата ${amount.toLocaleString('ru-RU')} руб (${tierLabel}) от user ${tgUserId} (результат: ${resultId})`;
  await notifyAdmin(text, { alsoWork: true });
}

// МК «Разрешение быстрых денег»: подтверждение оплаты + кнопка кабинета (доступ-роль).
async function sendMkDengiConfirmation(tgUserId: number) {
  if (!BOT_TOKEN) return;

  const message = `оплата получена ⚡

доступ к мастер-классу <b>«Разрешение быстрых денег»</b> открыт.

материалы — в кабинете, жми кнопку ниже 👇`;

  const url = `https://api.telegram.org/bot${BOT_TOKEN}/sendMessage`;
  try {
    await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: tgUserId,
        text: message,
        parse_mode: 'HTML',
        reply_markup: {
          inline_keyboard: [[{ text: '🚪 Открыть кабинет', web_app: { url: 'https://world.thesashatoyz.com/dostup' } }]],
        },
      }),
    });
  } catch (error) {
    console.error('Failed to send MK Dengi confirmation:', error);
  }
}

async function notifyAdminMkDengi(tgUserId: number, amount: number, orderId: string) {
  const text = `💰 Оплата МК «Разрешение быстрых денег»\n\n${amount.toLocaleString('ru-RU')} ₽ от user ${tgUserId}\nOrder: ${orderId}`;
  await notifyAdmin(text, { alsoWork: true, parseMode: null });
}

// Оплата МК с веб-лендинга — без Telegram-привязки. Уведомляем Сашу с контактом.
async function notifyAdminMkDengiWeb(amount: number, email: string, phone: string, orderId: string) {
  const contact = [email, phone].filter(Boolean).join(' / ') || 'контакт не передан';
  const text = `💰 Оплата МК «Разрешение быстрых денег» (с лендинга)\n\n${amount.toLocaleString('ru-RU')} ₽\nКонтакт: ${contact}\nOrder: ${orderId}\n\n⚠️ Без Telegram-привязки — доступ выдай вручную.`;
  await notifyAdmin(text, { alsoWork: true, parseMode: null });
}

/**
 * Уникализатор, «Безлимит»: order_id uniq_<тариф>_<tg>_<хвост>. Ссылку на Продамус собирает сервер
 * уникализатора (тарифы и цены ведёт Даня, репо uniq, pay.js). Здесь: продажа в выручку Саши и пересылка
 * оплаты на сервер уникализатора. Сумму с ценой тарифа сверяет сервер: недоплата там придерживается,
 * Дане алерт. Сервер не ответил дважды: событие uniq_pay_fail и сообщение Дане, выдаст руками.
 */
/** «Имя @ник (id)» для уведомления: из users, иначе спрашиваем Телеграм (getChat работает, раз человек писал боту). */
async function tgLabel(uid: string | number): Promise<string> {
  let name = '';
  let username: string | null = null;
  try {
    const u = await prisma.user.findUnique({ where: { telegramId: BigInt(uid) }, select: { firstName: true, username: true } });
    name = u?.firstName?.trim() || '';
    username = u?.username || null;
  } catch { /* идём в Телеграм */ }
  if (!name && !username && BOT_TOKEN) {
    try {
      const res = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/getChat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chat_id: uid }),
      });
      const data = await res.json();
      if (data.ok) {
        name = [data.result.first_name, data.result.last_name].filter(Boolean).join(' ').trim();
        username = data.result.username ?? null;
      }
    } catch { /* остаётся id */ }
  }
  const who = [name, username ? `@${username}` : ''].filter(Boolean).join(' ');
  return who ? `${who} (id ${uid})` : `TG ${uid}`;
}

async function handleUniqPayment(body: Record<string, unknown>, orderId: string) {
  const prods = body.products as Record<string, Record<string, string>> | undefined;
  const first = prods?.['0'] || (Array.isArray(prods) ? prods[0] : undefined);
  const amount = parseInt(String(first?.sum ?? first?.price ?? body.sum ?? ''), 10) || 0;
  const parsed = parseUniqOrderId(orderId);
  const tell = (text: string) => sendBotMessage(UNIQ_OWNER_TG, text, undefined, null).catch((e) => console.error('[uniq pay] owner message failed', e));
  const logFail = (error: string) => prisma.event.create({
    data: {
      type: 'uniq_pay_fail', source: 'uniq', telegramId: parsed ? BigInt(parsed.uid) : null,
      metadata: { orderId, amount, plan: parsed?.plan ?? null, error },
    },
  }).catch((e) => console.error('[uniq pay] fail event insert failed', e));

  if (!parsed) {
    await logFail('order_id не разобран');
    await tell(`Оплата уникализатора ${amount} ₽ с непонятным номером заказа ${orderId}. Безлимит не включён, разберись и выдай руками uniq_grant.`);
    await notifyAdmin(`⚠️ Уникализатор: оплата ${amount} ₽, заказ ${orderId} не разобран, безлимит не включён`, { alsoWork: true, parseMode: null });
    return;
  }

  // Выручка Саши: как у других товаров, покупка в purchases. Повторный вебхук ту же покупку не дублирует.
  await prisma.product.upsert({
    where: { slug: UNIQ_PRODUCT_SLUG },
    create: { slug: UNIQ_PRODUCT_SLUG, name: UNIQ_PRODUCT_NAME, price: amount, type: 'one_time' },
    update: {},
  }).catch((e) => console.error('[uniq pay] product upsert failed', e));
  const already = await prisma.purchase.findFirst({ where: { prodamusOrderId: orderId }, select: { id: true } }).catch(() => null);
  if (!already) await createPurchase(Number(parsed.uid), UNIQ_PRODUCT_SLUG, amount, 'uniq', orderId);

  const r = await relayUniqPayment({ uid: parsed.uid, rub: amount, ref: orderId, plan: parsed.plan });
  let status: string;
  if (!r.ok) {
    status = `⚠️ безлимит НЕ включён: сервер уникализатора не ответил (${r.error}). Дане написал`;
    await logFail(r.error);
    await tell(
      `Оплата уникализатора пришла, а безлимит не включился: сервер не ответил (${r.error}).\n` +
      `Человек ${parsed.uid}, тариф ${parsed.plan}, ${amount} ₽, заказ ${orderId}.\n` +
      `Включи руками: uniq_grant user=${parsed.uid} plan=${parsed.plan} rub=${amount}`,
    );
  } else if (!r.granted) {
    status = `⚠️ безлимит не включён: ${r.held || 'сервер придержал оплату'}. Даня получил алерт`;
  } else {
    status = r.duplicate ? 'повторное уведомление, уже включён' : 'безлимит включён';
  }
  if (!already) {
    await notifyAdmin(`💳 Уникализатор «Безлимит» (${parsed.plan})\n\n${amount.toLocaleString('ru-RU')} ₽ от ${await tgLabel(parsed.uid)}\n${status}\nOrder: ${orderId}`, { alsoWork: true, parseMode: null });
  }
  console.log(`[Prodamus Webhook] uniq ${orderId}: ${amount} ₽, ${status}`);
}

type DealRow = NonNullable<Awaited<ReturnType<typeof getDeal>>>;
type DealProduct = NonNullable<ReturnType<typeof dealProduct>>;

/**
 * Провести оплату по прайс-ссылке человеку с известным телеграмом: покупка,
 * доступ на срок позиции, приветствие тарифа с интервью, закрытие платежа по
 * графику. Один путь и для обычной оплаты по ссылке, и для счёта из кабинета
 * Продамуса, который опознали по почте.
 */
async function fulfillDeal(deal: DealRow, product: DealProduct, tgUserId: number, amount: number, orderId: string) {
  await Promise.all([
    createPurchase(tgUserId, product.slug, amount, 'uroven', orderId),
    grantAccess({ product, telegramId: tgUserId, source: orderId, days: deal.days, notBefore: startForDeal(deal.id) })
      .catch((e) => console.error('[Access] deal grant failed:', e)),
  ]);

  // Дальше человек идёт тем же путём, что и обычная оплата тарифа:
  // приветственный пакет своего тарифа, а внутри него интервью. Галочка
  // «зовёт на интервью» переключает вопросы на полную менторскую анкету.
  const welcomed =
    product.slug === T2_PRODUCT_SLUG
      ? await sendWelcomeT2(tgUserId, false, deal.startsIntake ? 't3' : 't2')
      : product.slug === INTAKE_PRODUCT_SLUG
        ? await sendWelcomeT3(tgUserId)
        : false;

  if (!welcomed && BOT_TOKEN) {
    // Прайс-ссылки выписываются клиентам (доплаты, платежи по графику): чек
    // кладём в переписку, иначе после оплаты мяч по базе висит на Саше.
    await sendBotMessage(
      tgUserId,
      `готово ⚡

оплата принята: <b>${deal.title}</b>.

все материалы в кабинете, жми кнопку ниже.`,
      { inline_keyboard: [[{ text: '🚪 Открыть кабинет', web_app: { url: 'https://world.thesashatoyz.com/dostup' } }]] },
      'HTML',
      'payment-receipt',
    );
  }

  // Приветствие запускает анкету само; здесь добираем случай, когда приветствия
  // нет (тариф 1, предоплата) или оно не ушло, потому что уже здоровались раньше.
  if ((product.slug === INTAKE_PRODUCT_SLUG || deal.startsIntake) && !welcomed) {
    await startIntake(tgUserId, 't3');
  }

  // Платёж по графику закрываем сам, чтобы крон не напомнил об оплаченном.
  await markDuePaid(tgUserId, deal.id, orderId)
    .catch((e) => console.error('[Payment Dues] mark paid failed:', e));
}

async function notifyAdminUroven(productName: string, amount: number, contact: string, orderId: string, heading = 'Новый уровень контента') {
  const text = `💳 Оплата «${heading}»\n\n${productName}\n${amount.toLocaleString('ru-RU')} ₽\nКонтакт: ${contact}\nOrder: ${orderId}`;
  await notifyAdmin(text, { alsoWork: true, parseMode: null });
}

// Оплата дошла до Продамуса, но не завершилась (карта отклонена / рассрочка не
// одобрена / отмена / таймаут). Шлём админу сразу — это горячий лид на дожим.
// Пришла сумма меньше каталожной. Причина почти всегда безобидная (у человека
// открылась закэшированная страница со старой ценой), но тем же путём проходит и
// подмена цены в форме руками. Доступ не выдаём молча — решает Саша.
async function notifyAdminUnderpaid(
  productName: string, expected: number, paid: number,
  contact: string, orderId: string,
) {
  const text = [
    '⚠️ Недоплата — доступ НЕ выдан',
    '',
    productName,
    `Оплачено: ${paid.toLocaleString('ru-RU')} ₽ из ${expected.toLocaleString('ru-RU')} ₽`,
    `Не хватает: ${(expected - paid).toLocaleString('ru-RU')} ₽`,
    `Контакт: ${contact}`,
    `Order: ${orderId}`,
    '',
    'Деньги у тебя. Решаешь ты: выдать доступ вручную или попросить дослать разницу.',
  ].join('\n');
  await notifyAdmin(text, { alsoWork: true, parseMode: null });
}

// Успешный платёж, чей order_id мы не разобрали: счёт выставлен руками из
// кабинета Продамуса, оплачена чужая карточка подписки, или автосписание пришло
// без order_num. Деньги пришли, доступ не выдан — и до 26.08.2026 об этом никто
// не узнавал, пока человек сам не написал.
async function notifyAdminUnknownPayment(
  productName: string, amount: string, email: string, phone: string,
  orderId: string, init: string, hint = '',
) {
  let name = productName;
  try { name = decodeURIComponent(productName); } catch { /* keep as-is */ }
  name = name.replace(/&quot;/g, '"');
  const contact = [email, phone].filter(Boolean).join(' · ') || 'нет контакта';
  const text = [
    '❓ Платёж прошёл, а чей — система не поняла',
    '',
    name || 'товар не указан',
    amount ? `${Number(amount).toLocaleString('ru-RU')} ₽` : '',
    `Контакт: ${contact}`,
    `Order: ${orderId || 'пустой'}${init ? ` · ${init}` : ''}`,
    '',
    hint,
    'Доступ НЕ выдан: order_id не наш, а по почте платёж по графику не нашёлся.',
    'Если это оплата тарифа, выдай ссылкой:',
    'node scripts/grant-paid-link.mjs <username> <uroven-t2|uroven-t3> <сумма>',
  ].filter((l) => l !== '').join('\n');
  await notifyAdmin(text, { alsoWork: true, parseMode: null });
}

async function notifyAdminPaymentFailed(
  status: string, statusDesc: string, productName: string,
  amount: string, email: string, phone: string, orderId: string,
) {
  let name = productName;
  try { name = decodeURIComponent(productName); } catch { /* keep as-is */ }
  const contact = [email, phone].filter(Boolean).join(' · ') || 'нет контакта';
  const text = `❌ Оплата НЕ прошла (Продамус)\n\n`
    + `${name || 'товар не указан'}\n`
    + `${amount ? Number(amount).toLocaleString('ru-RU') + ' ₽\n' : ''}`
    + `Статус: ${statusDesc || status}\n`
    + `Контакт: ${contact}\n`
    + `Order: ${orderId || '—'}\n\n`
    + `⚡ Дошёл до оплаты, сорвалось — можно дожать по горячим следам.`;
  await notifyAdmin(text, { alsoWork: true, parseMode: null });
}

async function notifyAdminError(errorMessage: string) {
  await notifyAdmin(`⚠️ Ошибка webhook: ${errorMessage}`);
}

export async function POST(request: NextRequest) {
  try {
    const text = await request.text();
    const contentType = request.headers.get('content-type') || '';

    let body: Record<string, unknown>;
    if (contentType.includes('application/x-www-form-urlencoded')) {
      body = parseFormNested(text);
    } else {
      body = JSON.parse(text);
    }

    // Prodamus sends signature in 'Sign' header (not in body)
    let signature = request.headers.get('sign') || request.headers.get('Sign') || '';
    // Strip "Sign: " prefix if present in header value
    if (signature.startsWith('Sign: ')) signature = signature.slice(6);

    // ── ЛОГ ВХОДЯЩИХ ВЕБХУКОВ (постоянный, не диагностика) ──
    // Пишем каждый заход ДО проверки подписи. Это единственное место, где видно
    // платежи, которые система не опознала: счёт, выставленный руками в кабинете
    // Продамуса, приходит с ПУСТЫМ order_num, и разбор по нему не срабатывает.
    // Из этого лога вытащены 24 таких платежа за июль-август 2026 — от 6 550
    // за доплату тарифа до 150 000 за менторство. Не удалять.
    try {
      const dbgPlain = JSON.stringify(sortDeep(body));
      const logSub = (body.subscription || {}) as Record<string, unknown>;
      const logProds = body.products as Record<string, Record<string, string>> | undefined;
      const logFirst = logProds?.['0'] || (Array.isArray(logProds) ? logProds[0] : undefined);
      await prisma.event.create({
        data: {
          type: 'wh_debug', source: 'thesasha',
          metadata: {
            hasSign: !!signature, sign: signature.slice(0, 80),
            paymentStatus: (body.payment_status ?? null) as string | null,
            order: (body.order_num || body.order_id || null) as string | null,
            tryPlain: hmacHex(dbgPlain),
            tryPhp: hmacHex(dbgPlain.replace(/\//g, '\\/')),
            // Разобранные поля: платёж читается из базы без разбора payload.
            init: (body.payment_init ?? null) as string | null,
            email: (body.customer_email ?? null) as string | null,
            phone: (body.customer_phone ?? null) as string | null,
            sum: (logFirst?.sum ?? logFirst?.price ?? body.sum ?? null) as string | null,
            product: (logFirst?.name ?? null) as string | null,
            // id подписки: по нему автосписание можно связать с человеком даже
            // тогда, когда order_num пуст.
            subId: (logSub.id ?? logSub.subscription_id ?? null) as string | null,
            subProfile: (logSub.profile_id ?? null) as string | null,
            sample: dbgPlain.slice(0, 4000),
          },
        },
      });
    } catch (e) { console.error('wh_debug failed', e); }

    if (!signature) {
      console.error('No signature in Sign header');
      return NextResponse.json({ success: false }, { status: 400 });
    }

    // Verify HMAC signature over the full body (signature is separate in header)
    if (!verifySignature(body, signature)) {
      console.error('Invalid webhook signature');
      return NextResponse.json({ success: false }, { status: 403 });
    }

    // Check payment status
    const paymentStatus = body.payment_status;
    if (paymentStatus !== 'success') {
      console.log(`Payment status is "${paymentStatus}", skipping`);
      // Оплата дошла до Продамуса, но не прошла → уведомляем админа (горячий лид).
      const failProducts = body.products as Record<string, Record<string, string>> | undefined;
      await notifyAdminPaymentFailed(
        String(paymentStatus ?? ''),
        String(body.payment_status_description ?? ''),
        failProducts?.['0']?.name ?? '',
        String(failProducts?.['0']?.sum ?? failProducts?.['0']?.price ?? body.sum ?? ''),
        String(body.customer_email ?? ''),
        String(body.customer_phone ?? ''),
        String(body.order_num || body.order_id || ''),
      ).catch((e) => console.error('notifyAdminPaymentFailed failed', e));
      return NextResponse.json({ success: true });
    }

    // Prodamus puts their internal order_id in body.order_id,
    // our order ID (userId_resultId) comes in body.order_num
    const orderId = body.order_num || body.order_id || '';
    const isSyncMk = typeof orderId === 'string' && orderId.startsWith('sync_mk');
    const isConnectors = typeof orderId === 'string' && orderId.startsWith('conn_');
    const isMkDengi = typeof orderId === 'string' && orderId.startsWith('mkdengi');
    const isUroven = typeof orderId === 'string' && orderId.startsWith('uroven_');
    // «Поток Спроса» за 1 490. order_id — potok_sprosa_<tgId> / potok_sprosa_web_<token>:
    // третий сегмент тот же, что у uroven_<tier>_<...>, поэтому разбор общий.
    const isPotok = typeof orderId === 'string' && orderId.startsWith('potok_sprosa');
    const isDeal = typeof orderId === 'string' && orderId.startsWith('deal_');

    // Бронь «Личного бренда на 360»: bron360_<tg>_<хвост>, ссылка только из бота (/pay/bron360).
    if (typeof orderId === 'string' && orderId.startsWith('bron360_')) {
      const tg = Number(orderId.split('_')[1]);
      const products = body.products as Record<string, Record<string, string>> | undefined;
      const paidRaw = products?.['0']?.sum ?? products?.['0']?.price;
      const amount = parseInt(String(paidRaw ?? CATALOG.bron_360.price), 10) || CATALOG.bron_360.price;
      // Саша проверяет за 10 ₽ (k=test в /pay/bron360), остальным недоплата доступ не открывает.
      const floor = UNIQ_ADMINS.has(tg) ? 10 : CATALOG.bron_360.price;
      if (!Number.isFinite(tg) || tg < 1000) {
        await notifyAdmin(`⚠️ бронь 360 без Telegram: ${orderId}, ${amount} ₽. выдать руками`, { alsoWork: true });
        return NextResponse.json({ success: true });
      }
      if (amount < floor) {
        await notifyAdminUnderpaid(CATALOG.bron_360.name, floor, amount, `TG user ${tg}`, orderId);
        return NextResponse.json({ success: true });
      }
      await prisma.product.upsert({
        where: { slug: CATALOG.bron_360.slug },
        create: { slug: CATALOG.bron_360.slug, name: CATALOG.bron_360.name, price: CATALOG.bron_360.price, type: 'one_time' },
        update: { name: CATALOG.bron_360.name },
      });
      const already = await prisma.purchase.findFirst({ where: { prodamusOrderId: orderId }, select: { id: true } });
      if (!already) await createPurchase(tg, CATALOG.bron_360.slug, amount, 'bron360', orderId);
      const u = await prisma.user.findUnique({ where: { telegramId: BigInt(tg) }, select: { username: true } }).catch(() => null);
      await onBronPaid(tg, orderId, amount, u?.username ?? null);
      return NextResponse.json({ success: true });
    }

    if (isUniqOrderId(orderId)) {
      await handleUniqPayment(body, orderId as string);
      return NextResponse.json({ success: true });
    }

    if (isDeal) {
      // Прайс-ссылка: цена и срок вне каталога.
      // order_id = deal_<id>_<tgId>_<хвост>. Строка прайса — источник правды и для
      // суммы, и для срока: ни форма, ни браузер задать их не могут.
      const parsed = parseDealOrderId(orderId as string);
      const deal = parsed ? await getDeal(parsed.id) : null;
      if (!deal) {
        console.error('[Prodamus Webhook] deal: позиция прайса не найдена по order', orderId);
        return NextResponse.json({ success: true });
      }

      const product = dealProduct(deal.tier);
      if (!product) {
        console.error('[Prodamus Webhook] deal: тариф не опознан', deal.id, deal.tier);
        return NextResponse.json({ success: true });
      }

      const products = body.products as Record<string, Record<string, string>> | undefined;
      const paidRaw = products?.['0']?.sum ?? products?.['0']?.price;
      const amount = parseInt(String(paidRaw ?? deal.price), 10) || deal.price;
      // Кто платит, знает только order_id: ссылка многоразовая, за позицией
      // прайса конкретный человек не закреплён.
      const tgUserId = parsed?.telegramId ?? null;

      const email = (body.customer_email || body.email || '') as string;
      const phone = (body.customer_phone || body.phone || '') as string;
      const contact = tgUserId
        ? `TG user ${tgUserId}`
        : [email, phone].filter(Boolean).join(' · ') || 'нет контакта';

      // Недоплата: доступ не открываем, решает Саша. Тот же порядок, что у тарифов.
      if (paidRaw !== undefined && amount < deal.price) {
        await prisma.event.create({
          data: {
            type: 'underpaid',
            source: 'thesasha',
            productSlug: product.slug,
            telegramId: tgUserId ? BigInt(tgUserId) : null,
            metadata: {
              deal: deal.id, expected: deal.price, paid: amount,
              email, phone, orderId: String(orderId), granted: false,
            },
          },
        }).catch((e) => console.error('[Supabase] deal underpaid event insert failed:', e));

        await notifyAdminUnderpaid(deal.title, deal.price, amount, contact, orderId as string);
        console.warn(`[Prodamus Webhook] deal underpaid: ${orderId} paid ${amount} of ${deal.price}`);
        return NextResponse.json({ success: true });
      }

      // Повторный вебхук по той же оплате: срок не двигаем. Ключ — наш order_id,
      // у каждой оплаты он свой, поэтому законная повторная покупка по той же
      // ссылке проходит, а дубль отсекается.
      if (await alreadyProcessed(String(orderId))) {
        console.log('[Prodamus Webhook] deal: повторный вебхук, пропускаем', orderId);
        return NextResponse.json({ success: true });
      }

      await prisma.product.upsert({
        where: { slug: product.slug },
        create: { slug: product.slug, name: product.name, price: product.price, type: product.type },
        update: { name: product.name },
      });

      if (tgUserId && tgUserId > 1000) {
        await fulfillDeal(deal, product, tgUserId, amount, orderId as string);
      } else {
        // Телеграма нет: платили не из бота. Доступ вешаем
        // на order_id, привяжется при входе в бота, и зовём Сашу разобраться.
        await grantAccess({ product, telegramId: null, source: orderId as string, days: deal.days, notBefore: startForDeal(deal.id) })
          .catch((e) => console.error('[Access] deal web grant failed:', e));
      }

      await countPayment(deal.id);
      await notifyAdminUroven(
        `${deal.title} (прайс ${deal.id}, ${deal.days} дн.)`,
        amount, contact, orderId as string,
      );
      console.log(`[Prodamus Webhook] deal ${deal.id} paid, ${amount} ₽, tg ${tgUserId ?? 'нет'}`);
    } else if (isMkDengi) {
      // order_id: "mkdengi_<tgUserId>" — оплата из мини-аппа (привязка к Telegram)
      //           "mkdengi_web_<ts>"   — оплата с веб-лендинга (без Telegram)
      const parts = (orderId as string).split('_');
      const second = parts[1] || '';
      const tgUserId = /^\d+$/.test(second) ? parseInt(second, 10) : null;
      const amount = 4884;

      // Человекочитаемое имя продукта (createPurchase upsert'ит с name=slug).
      await prisma.product.upsert({
        where: { slug: 'mk-dengi' },
        create: { slug: 'mk-dengi', name: 'МК «Разрешение быстрых денег»', price: amount, type: 'one_time' },
        update: { name: 'МК «Разрешение быстрых денег»' },
      });

      if (tgUserId && tgUserId > 1000) {
        // Telegram-привязанная оплата → доступ + кабинет.
        await Promise.all([
          sendMkDengiConfirmation(tgUserId),
          notifyAdminMkDengi(tgUserId, amount, orderId as string),
          trackEvent({
            event_type: 'payment_success',
            user_id: tgUserId,
            result_title: 'mk_dengi',
            amount,
          }),
          createPurchase(tgUserId, 'mk-dengi', amount, 'mk_dengi', orderId as string),
          grantAccess({ product: CATALOG.mk_dengi, telegramId: tgUserId, source: orderId as string })
            .catch((e) => console.error('[Access] telegram grant failed:', e)),
        ]);
        console.log(`[Prodamus Webhook] MK Dengi (telegram) payment for user ${tgUserId}`);
      } else {
        // Веб-лендинг без Telegram (оплата картой на сайте) → трекаем по контакту.
        const email = (body.customer_email || body.email || '') as string;
        const phone = (body.customer_phone || body.phone || '') as string;

        // Код оплаты из order_id (mkdengi_web_<token>). По нему бот выдаст доступ.
        const token = String(orderId).replace('mkdengi_web_', '');

        // Запись в Event: подтверждённая оплата картой. consumed=false — доступ ещё
        // не выдан; выдаст бот по /start paid_<token>. userId/telegramId nullable.
        await prisma.event.create({
          data: {
            type: 'mk_web_paid',
            source: 'thesasha',
            productSlug: 'mk-dengi',
            metadata: { token, email, phone, amount, orderId: String(orderId), consumed: false },
          },
        }).catch((e) => console.error('[Supabase] web sale event insert failed:', e));

        // Доступ выдаём сразу (telegramId null) — кабинет на сайте найдёт его по токену
        // в source. Если человек зайдёт в бота по /start paid_<token>, доступ привяжется к TG.
        await grantAccess({ product: CATALOG.mk_dengi, telegramId: null, source: orderId as string })
          .catch((e) => console.error('[Access] web grant failed:', e));

        await notifyAdminMkDengiWeb(amount, email, phone, orderId as string);
        console.log(`[Prodamus Webhook] MK Dengi (web) payment, order ${orderId}`);
      }
    } else if (isUroven || isPotok) {
      // Товары каталога с общим разбором order_id:
      //   uroven_<tier>_<tgUserId>   — курс, оплата из бота
      //   uroven_<tier>_web_<token>  — курс, оплата картой с сайта
      //   potok_sprosa_<tgUserId>    — «Поток Спроса» из бота
      //   potok_sprosa_web_<token>   — «Поток Спроса» картой с сайта
      // Во всех четырёх третий сегмент — либо telegram id, либо 'web'.
      const product = resolveProductByOrderId(orderId as string);
      if (!product) {
        console.error('[Prodamus Webhook] uroven: product not resolved for order', orderId);
        return NextResponse.json({ success: true });
      }
      const products = body.products as Record<string, Record<string, string>> | undefined;
      // Что реально списано. sum — итог позиции, price — цена за единицу; берём sum.
      const paidRaw = products?.['0']?.sum ?? products?.['0']?.price;
      const amount = parseInt(String(paidRaw ?? product.price), 10) || product.price;
      const parts = (orderId as string).split('_'); // ['uroven', tier, tgId|'web', ...]
      const third = parts[2] || '';
      const isWeb = third === 'web';
      const tgUserId = !isWeb && /^\d+$/.test(third) ? parseInt(third, 10) : null;

      // ── Гейт по сумме ───────────────────────────────────────────────
      // Цену платёжной формы собирает браузер, поэтому она НЕ источник правды:
      // 20.08 у покупателя открылась закэшированная страница с ценой до 8 августа
      // и Тариф 1 ушёл за 3 450 вместо 5 450. Тем же путём проходит и подмена
      // цены руками. Источник правды — CATALOG; недоплата доступ не открывает.
      // Только разовые товары: у подписок сумму диктует карточка Продамуса, а не
      // браузер, и она законно расходится с каталогом — на старой карточке т2
      // (2987944) десять человек продолжают платить 7 500 вместо 10 000, и их
      // продления гейт обязан пропускать.
      // 13 сентября цены поднимаются, и ссылку, взятую накануне, оплачивают
      // уже по новой дате. Двое суток после смены старая сумма ещё законна,
      // иначе в день X гейт отрежет всех, у кого страница открыта со вчера.
      const floor = floorPrice(product.slug) ?? product.price;

      if (product.type === 'one_time' && paidRaw !== undefined && amount < floor) {
        const email = (body.customer_email || body.email || '') as string;
        const phone = (body.customer_phone || body.phone || '') as string;
        const contact = tgUserId
          ? `TG user ${tgUserId}`
          : [email, phone].filter(Boolean).join(' · ') || 'нет контакта';

        await prisma.event.create({
          data: {
            type: 'underpaid',
            source: 'thesasha',
            productSlug: product.slug,
            telegramId: tgUserId ? BigInt(tgUserId) : null,
            metadata: {
              expected: floor, paid: amount,
              email, phone, orderId: String(orderId), granted: false,
            },
          },
        }).catch((e) => console.error('[Supabase] underpaid event insert failed:', e));

        await notifyAdminUnderpaid(product.name, floor, amount, contact, orderId as string);
        console.warn(`[Prodamus Webhook] underpaid: ${orderId} paid ${amount} of ${floor}, access withheld`);
        return NextResponse.json({ success: true });
      }

      await prisma.product.upsert({
        where: { slug: product.slug },
        create: { slug: product.slug, name: product.name, price: product.price, type: product.type },
        update: { name: product.name },
      });

      if (tgUserId && tgUserId > 1000) {
        // Оплата привязана к Telegram → выдаём доступ и пишем в чат.
        await Promise.all([
          createPurchase(tgUserId, product.slug, amount, isPotok ? 'potok' : 'uroven', orderId as string),
          grantAccess({ product, telegramId: tgUserId, source: orderId as string, notBefore: startForUroven(product.slug, amount) })
            .catch((e) => console.error('[Access] uroven telegram grant failed:', e)),
        ]);
        // Тарифы 2 и 3 встречают своим пакетом: где что лежит, именная ссылка
        // в группу, следом интервью.
        const welcomed =
          product.slug === T2_PRODUCT_SLUG
            ? await sendWelcomeT2(tgUserId)
            : product.slug === INTAKE_PRODUCT_SLUG
              ? await sendWelcomeT3(tgUserId)
              : false;

        if (!welcomed && BOT_TOKEN) {
          // «Поток Спроса» ведём сразу в его ветку и предупреждаем про компьютер:
          // с телефона метод не работает, и узнать это лучше сразу, а не через день.
          const doneText = isPotok
            ? `готово ⚡\n\nоплата принята: <b>${product.name}</b>.\n\nметодичка и правила для нейронки в кабинете, жми кнопку. сразу учти: нужен компьютер, с телефона метод не работает.`
            : `готово ⚡\n\nоплата принята: <b>${product.name}</b>.\n\nвсе материалы в кабинете, жми кнопку ниже.`;
          await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/sendMessage`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              chat_id: tgUserId,
              text: doneText,
              parse_mode: 'HTML',
              reply_markup: { inline_keyboard: [[{
                text: isPotok ? '⚡ Открыть «Поток Спроса»' : '🚪 Открыть кабинет',
                web_app: { url: isPotok ? 'https://world.thesashatoyz.com/potok' : 'https://world.thesashatoyz.com/dostup' },
              }]] },
            }),
          }).catch(() => {});
        }
        // Приветствие т3 запускает анкету само; здесь добираем случай, когда
        // приветствие не ушло, потому что человеку уже здоровались раньше.
        if (product.slug === INTAKE_PRODUCT_SLUG && !welcomed) {
          await startIntake(tgUserId, 't3');
        }

        await notifyAdminUroven(product.name, amount, `TG user ${tgUserId}`, orderId as string, isPotok ? 'Поток Спроса' : undefined);
        console.log(`[Prodamus Webhook] Uroven (telegram) payment user ${tgUserId}, ${product.slug}`);
      } else {
        // Оплата картой с сайта. Токен = хвост order_id после _web_.
        // Доступ выдаём сразу (telegramId null); человек откроет кабинет по токену/почте,
        // либо привяжет Telegram, зайдя в бота по /start paid_<token>.
        const token = (orderId as string).split('_web_')[1] || '';
        const email = (body.customer_email || body.email || '') as string;
        const phone = (body.customer_phone || body.phone || '') as string;

        // Повторный вебхук по той же оплате: письмо второй раз не шлём.
        const seen = await prisma.event.findFirst({
          where: { type: 'web_paid', metadata: { path: ['orderId'], equals: String(orderId) } },
          select: { id: true },
        }).catch(() => null);

        await prisma.event.create({
          data: {
            type: 'web_paid',
            source: 'thesasha',
            productSlug: product.slug,
            metadata: { token, email, phone, amount, orderId: String(orderId), consumed: false },
          },
        }).catch((e) => console.error('[Supabase] uroven web event insert failed:', e));

        // Со страницы Продамуса до бота доходят не все (СБП, рассрочка, закрытая
        // вкладка), а кроме почты других контактов нет. Письмо со ссылкой сразу,
        // напоминание через час, если оплата так и не привязана.
        if (!seen && token && isEmail(email)) {
          await sendPaidEmail({ kind: 'first', to: email, token, productSlug: product.slug, productName: product.name });
          await schedulePaidReminder(String(orderId));
        }

        await grantAccess({ product, telegramId: null, source: orderId as string, notBefore: startForUroven(product.slug, amount) })
          .catch((e) => console.error('[Access] uroven web grant failed:', e));

        await notifyAdminUroven(product.name, amount, email || phone || 'нет контакта', orderId as string, isPotok ? 'Поток Спроса' : undefined);
        console.log(`[Prodamus Webhook] Uroven (web) payment, order ${orderId}`);
      }
    } else if (isSyncMk) {
      // МК Синхронизация payment
      // order_id formats: sync_mk_[ts] (no TG) or sync_mk_[userId]_[ts] (from TG Mini App)
      // early bird: sync_mk_eb_[ts] or sync_mk_eb_[userId]_[ts]
      const products = body.products as Record<string, Record<string, string>> | undefined;
      const productName = products?.['0']?.name || 'МК Синхронизация';
      const amount = products?.['0']?.price || '?';
      const customerEmail = (body.customer_email || body.email || '') as string;
      const customerPhone = (body.customer_phone || body.phone || '') as string;

      // Extract TG user ID if present in order_id
      let tgUserId: number | null = null;
      if (typeof orderId === 'string') {
        // sync_mk_[userId]_[ts] or sync_mk_eb_[userId]_[ts]
        const parts = orderId.split('_');
        // Find the numeric part that looks like a TG user ID (>1000, not a timestamp)
        for (const part of parts) {
          const num = parseInt(part, 10);
          if (num > 1000 && num < 10000000000) { // TG IDs are typically 6-10 digits
            tgUserId = num;
            break;
          }
        }
      }

      const contact = customerEmail || customerPhone || (tgUserId ? `TG user ${tgUserId}` : 'нет контакта');

      // If opened from TG Mini App — send materials to user
      if (tgUserId && BOT_TOKEN) {
        const mkMessage = `Оплата получена!\n\nМК «Синхронизация» — 27 апреля, 17:00 МСК\n\nСсылка на Zoom и инструкция придут отдельным сообщением ближе к дате.\n\nЕсли возникнут вопросы — напишите сюда.`;
        await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/sendMessage`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ chat_id: tgUserId, text: mkMessage }),
        });
      }

      // Always notify admin
      {
        const src = tgUserId ? `TG Mini App (user ${tgUserId})` : 'Сайт';
        const text = `Оплата МК Синхронизация!\n\n${productName} — ${amount} руб\nИсточник: ${src}\nКонтакт: ${contact}\nOrder: ${orderId}`;
        await notifyAdmin(text, { alsoWork: true, parseMode: null });
      }

      // Record purchase in Supabase
      const parsedAmount = parseInt(String(amount), 10) || 0;
      if (tgUserId) {
        await createPurchase(tgUserId, 'sync-mk', parsedAmount, 'sync_mk_landing', orderId as string);
      }

      console.log(`[Prodamus Webhook] Sync MK payment: ${productName}, ${amount} rub, contact: ${contact}, tgUser: ${tgUserId}`);
    } else if (isConnectors) {
      // Connectors payment: order_id format "conn_userId_tier_resultId"
      const parts = orderId.split('_');
      // parts: ["conn", <userId>, <tier>, <resultId>]
      const tgUserId = parts.length >= 3 ? parseInt(parts[1], 10) : null;
      const tier = parts.length >= 3 ? parts[2] : 'unknown';
      const resultId = parts.length >= 4 ? parts[3] : 'unknown';

      if (!tgUserId || tgUserId <= 0) {
        console.error('No tg_user_id in connectors order_id:', orderId);
        return NextResponse.json({ success: true });
      }

      const tierLabel = tier === 'premium' ? 'Премиум' : 'Базовый';
      const amount = tier === 'premium' ? 20000 : 10000;

      await Promise.all([
        sendConnectorsConfirmation(tgUserId, tierLabel),
        notifyAdminConnectors(tgUserId, tierLabel, amount, resultId),
        trackEvent({
          event_type: 'connectors_payment',
          user_id: tgUserId,
          result_title: tier,
          result_id: resultId,
          amount,
        }),
        createPurchase(tgUserId, tier === 'premium' ? 'connectors-premium' : 'connectors-basic', amount, 'connectors', orderId as string),
      ]);

      console.log(`[Prodamus Webhook] Connectors ${tierLabel} payment from user ${tgUserId}, result: ${resultId}`);
    } else {
      // Masterclass payment: order_id format "userId_resultId"
      let tgUserId: number | null = null;
      let resultId = 'unknown';

      if (typeof orderId === 'string' && orderId.includes('_')) {
        const [userPart, ...resultParts] = orderId.split('_');
        const parsed = parseInt(userPart, 10);
        if (parsed > 0) tgUserId = parsed;
        resultId = resultParts.join('_') || 'unknown';
      }

      if (!tgUserId) {
        // Сюда падает всё, чей order_id мы не разобрали. Раньше здесь стоял
        // тихий return, и деньги пропадали из виду: счета, выставленные руками
        // в кабинете Продамуса, приходят с пустым order_num. Так молча прошли
        // 24 платежа за июль-август 2026, включая доплаты тарифа 2.
        console.error('No tg_user_id in order_id:', orderId);
        const unkProds = body.products as Record<string, Record<string, string>> | undefined;
        const unkFirst = unkProds?.['0'] || (Array.isArray(unkProds) ? unkProds[0] : undefined);
        const unkEmail = String(body.customer_email ?? '');
        const unkAmount = parseInt(String(unkFirst?.sum ?? unkFirst?.price ?? body.sum ?? ''), 10) || 0;
        // У Продамуса свой номер заказа есть всегда, им и ключуем покупку.
        const unkOrder = String(orderId || body.order_id || '');

        // Счёт из кабинета Продамуса: пробуем узнать человека по почте и
        // провести как очередной платёж по его графику (см. payer-match.ts).
        const match = unkEmail && unkAmount && unkOrder
          ? await matchPayer(unkEmail, unkAmount).catch((e) => {
            console.error('[Prodamus Webhook] matchPayer failed:', e);
            return null;
          })
          : null;
        if (match?.kind === 'due') {
          const deal = await getDeal(match.dealId);
          const product = deal ? dealProduct(deal.tier) : null;
          if (deal && product) {
            if (await alreadyProcessed(unkOrder)) {
              console.log('[Prodamus Webhook] email match: повторный вебхук, пропускаем', unkOrder);
              return NextResponse.json({ success: true });
            }
            await prisma.product.upsert({
              where: { slug: product.slug },
              create: { slug: product.slug, name: product.name, price: product.price, type: product.type },
              update: { name: product.name },
            });
            await fulfillDeal(deal, product, match.telegramId, unkAmount, unkOrder);
            await countPayment(deal.id);
            await notifyAdminUroven(
              `${deal.title} (прайс ${deal.id}, ${deal.days} дн.)
`
                + `Счёт из кабинета, опознан по почте: ${match.label || 'платёж по графику'} закрыт`,
              unkAmount, `TG user ${match.telegramId}, ${unkEmail}`, unkOrder,
            );
            console.log(`[Prodamus Webhook] email match ${unkEmail} → tg ${match.telegramId}, deal ${deal.id}`);
            return NextResponse.json({ success: true });
          }
        }
        const hint = match?.kind === 'person' || match?.kind === 'due'
          ? `С этой почты раньше платил TG ${match.telegramId}, но платежа по графику на эту сумму у него нет.`
          : match?.kind === 'none' && match.candidates.length > 1
            ? `С этой почты платили несколько человек: TG ${match.candidates.join(', ')}.`
            : '';
        await notifyAdminUnknownPayment(
          String(unkFirst?.name ?? ''),
          String(unkFirst?.sum ?? unkFirst?.price ?? body.sum ?? ''),
          String(body.customer_email ?? ''),
          String(body.customer_phone ?? ''),
          String(orderId || ''),
          String(body.payment_init ?? ''),
          hint,
        ).catch((e) => console.error('notifyAdminUnknownPayment failed', e));
        return NextResponse.json({ success: true });
      }

      const userInfo = await getUserInfo(tgUserId);

      await Promise.all([
        sendMaterialsToUser(tgUserId),
        notifyAdminMasterclass(tgUserId, resultId),
        trackEvent({
          event_type: 'payment_success',
          user_id: tgUserId,
          username: userInfo.username,
          first_name: userInfo.first_name,
          result_title: resultId,
          amount: 3450,
        }),
        markFollowUpPaid(tgUserId),
        sendMidSequenceThankYou(tgUserId),
        createPurchase(tgUserId, 'masterclass', 3450, 'quiz', orderId as string),
      ]);

      console.log(`[Prodamus Webhook] Payment success for user ${tgUserId}, result: ${resultId}`);
    }

    return NextResponse.json({ success: true });
  } catch (error) {
    console.error('Prodamus webhook error:', error);

    // Notify admin about webhook error
    const errorMessage = error instanceof Error ? error.message : String(error);
    await notifyAdminError(errorMessage);

    return NextResponse.json({ success: false }, { status: 500 });
  }
}
