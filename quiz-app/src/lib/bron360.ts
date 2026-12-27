// Бронь «Личного бренда на 360» (2 000 ₽, в счёт первого месяца, старт 19.01).
//
//   цепочка  — лист ожидания kind=360 получает по сообщению в день (CHAIN), начиная с BRON360_START;
//              кто записался позже, получает первое сразу после «Старт» в боте, дальше по дню.
//              Выпадают: забронировавшие, нажавшие «не актуально», заблокировавшие бота.
//   оплата   — /pay/bron360?u=<tg> → Продамус, order_id bron360_<tg>_<хвост> → prodamus-webhook → onBronPaid.
//   доступ   — роль bron360 до BRON_ACCESS_UNTIL: неделя 1 место №N + интервью (трек '360') + уникализатор
//              без лимитов, неделя 2 оптимизатор (bronOptOpen).
//   крон     — /api/cron-bron360 раз в день: следующий шаг цепочки, уникализатор через сутки, оптимизатор на 7-й день.

import { prisma } from '@/lib/prisma';
import { sendBotMessage, sendBotPhoto, sendBotMedia, notifyAdmin } from '@/lib/telegram';
import { CATALOG } from '@/lib/catalog';
import { grantAccess } from '@/lib/access';
import { UNIQ_ADMINS } from '@/lib/uniq/access';
import {
  CHAIN, OPT_OUT_BUTTON, ROADMAP_URL, paidText, paidTextNoIntake, START_BUTTON, POTOK_BUTTON, ZALETY_BUTTON,
  INTAKE_INVITE_TEXT, INTAKE_REMIND_TEXT,
  UNIQ_OPEN_TEXT, UNIQ_BUTTON, OPT_OPEN_TEXT, OPT_BUTTON, BRON_SEATS,
  COLD_CHAIN, CHAIN_MEDIA, BRON_REPLY_FORWARDED, CASE_ZHENYA, CASE_KATYA, CASE_VASYA, REEL_TEXT, REEL_ZALETY_BUTTON, REEL_BOOK_BUTTON, ALREADY_TEXT, FULL_TEXT,
  type ChainStep,
} from '@/content/bron360';

export const BRON_SLUG = 'bron-360';
export const BRON_ROLE = 'bron360';
export const BRON_CB_OFF = 'bron360_off';
/** Доступ брони живёт до старта и неделю после: дальше человек на 360 по доплате. */
export const BRON_ACCESS_UNTIL = new Date('2027-01-26T00:00:00+03:00');
const CABINET = (process.env.NEXT_PUBLIC_CABINET_URL || 'https://world.thesashatoyz.com').replace(/\/$/, '');
const BOT = process.env.BOT_USERNAME || 'testtoyzbot';
export const BOT_BRON_URL = `https://t.me/${BOT}?start=bron360`;

const DAY = 24 * 3600_000;
/** Между шагами цепочки: сутки с запасом на то, что крон срабатывает в одно время. */
const STEP_GAP = 20 * 3600_000;

const EV = {
  chain: 'bron360_chain',
  off: 'bron360_optout',
  blocked: 'bron360_blocked',
  paid: 'bron360_paid',
  uniq: 'bron360_uniq_sent',
  opt: 'bron360_opt_sent',
  invite: 'bron360_intake_invite',
  remind: 'bron360_intake_remind',
  reel: 'bron360_reel',
  cold: 'bron360_cold',
} as const;

/** Первое холодное сообщение: не раньше чем через 10 часов после экрана бота (крон в 10:00 мск = «на следующий день»). */
const COLD_FIRST_GAP = 10 * 3600_000;

/** Когда начинается цепочка. Нет переменной = цепочка не идёт (включает Саша). */
export function chainStart(): Date | null {
  const raw = (process.env.BRON360_START || '').trim();
  if (!raw) return null;
  const d = new Date(raw);
  return isNaN(d.getTime()) ? null : d;
}
export function chainRunning(now = new Date()): boolean {
  const s = chainStart();
  return !!s && now >= s;
}

/** Страница оффера под бронь (копия /360, все кнопки ведут в оплату брони с этим u и src). */
export function offerUrl(tg: number, src: string): string {
  return `https://thesashatoyz.com/360/bron?u=${tg}&from=${encodeURIComponent(src)}`;
}

export function payUrl(tg: number, src: string, test = false): string {
  return `${CABINET}/pay/bron360?u=${tg}&src=${encodeURIComponent(src)}${test ? '&k=test' : ''}`;
}

// ── брони ─────────────────────────────────────────────────

async function activeBrons() {
  return prisma.productAccess.findMany({
    where: { productSlug: BRON_SLUG, status: 'active' },
    select: { telegramId: true, createdAt: true },
    orderBy: { createdAt: 'asc' },
  });
}

/** Сколько мест занято. Тестовые брони Саши не считаются. */
export async function seatsTaken(): Promise<number> {
  const rows = await activeBrons();
  return rows.filter((r) => !(r.telegramId && UNIQ_ADMINS.has(Number(r.telegramId)))).length;
}

/** Место человека №N по порядку брони, null = брони нет. */
export async function seatOf(tg: number): Promise<number | null> {
  const rows = (await activeBrons()).filter((r) => !(r.telegramId && UNIQ_ADMINS.has(Number(r.telegramId))));
  const i = rows.findIndex((r) => Number(r.telegramId) === tg);
  if (i >= 0) return i + 1;
  // Саша на тесте: показываем следующее место, в счёт не идёт.
  if (UNIQ_ADMINS.has(tg) && (await hasBron(tg))) return rows.length + 1;
  return null;
}

export async function hasBron(tg: number): Promise<boolean> {
  const row = await prisma.productAccess.findFirst({
    where: { telegramId: BigInt(tg), productSlug: BRON_SLUG, status: 'active', OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }] },
    select: { id: true },
  });
  return !!row;
}

export async function seatsFull(): Promise<boolean> {
  return (await seatsTaken()) >= BRON_SEATS;
}

/** 02.12 Sasha: оптимизатор брони открывается не на 7-й день, а после одобрения Meta: включается
 *  переменной BRON360_OPT=1 в Vercel, тогда крон в тот же день пишет всем броням. */
export function bronOptLive(): boolean {
  return (process.env.BRON360_OPT || '').trim() === '1';
}

/** Оптимизатор брони: после BRON360_OPT=1 и не раньше 7 дней с брони. */
export async function bronOptOpen(tg: number): Promise<boolean> {
  if (!bronOptLive() && !UNIQ_ADMINS.has(tg)) return false;
  const row = await prisma.productAccess.findFirst({
    where: { telegramId: BigInt(tg), productSlug: BRON_SLUG, status: 'active', OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }] },
    select: { createdAt: true },
    orderBy: { createdAt: 'asc' },
  });
  if (!row) return false;
  return UNIQ_ADMINS.has(tg) || Date.now() - row.createdAt.getTime() >= 7 * DAY - 6 * 3600_000;
}

// ── цепочка ───────────────────────────────────────────────

function chainKeyboard(tg: number, step: number, test = false, s: ChainStep = CHAIN[step], src = `m${step + 1}`) {
  const rows: object[][] = [];
  if (s.roadmap) rows.push([{ text: 'смотреть роадмап', web_app: { url: ROADMAP_URL } }]);
  if (s.book) rows.push([{ text: s.book, web_app: { url: payUrl(tg, src, test) } }]);
  rows.push([{ text: OPT_OUT_BUTTON, callback_data: BRON_CB_OFF }]);
  return { inline_keyboard: rows };
}

/** Запись Саши перед шагом, если для шага задан file_id. Не дошла (кроме блока) = шаг уходит текстом. */
async function sendStepMedia(tg: number, key: string): Promise<{ blocked?: boolean }> {
  const m = CHAIN_MEDIA[key];
  const fileId = m ? ((process.env[m.env] || '').trim() || m.fileId || '') : '';
  if (!m || !fileId) return {};
  const r = await sendBotMedia(tg, m.kind, fileId);
  return { blocked: r.blocked };
}

/** Отправить шаг цепочки. log=false для теста Саши: в прогресс не пишем. */
export async function sendChainStep(tg: number, step: number, opts: { log?: boolean; test?: boolean; taken?: number } = {}) {
  const { log = true, test = false } = opts;
  const taken = opts.taken ?? (step === CHAIN.length - 1 ? await seatsTaken() : 0);
  const s = CHAIN[step];
  const media = await sendStepMedia(tg, s.key);
  const kb = chainKeyboard(tg, step, test);
  const res = media.blocked
    ? { ok: false, blocked: true as const, messageId: undefined }
    : s.photo
      ? await sendBotPhoto(tg, `${CABINET}${s.photo}`, s.text(taken), kb)
      : await sendBotMessage(tg, s.text(taken), kb, null);
  if (log) {
    if (res.ok) {
      await prisma.event.create({ data: { type: EV.chain, source: 'bron360', telegramId: BigInt(tg), metadata: { step, key: CHAIN[step].key, messageId: res.messageId ?? null } } });
    } else if (res.blocked) {
      await prisma.event.create({ data: { type: EV.blocked, source: 'bron360', telegramId: BigInt(tg), metadata: { step } } });
    }
  }
  return res;
}

async function tgSet(type: string): Promise<Set<number>> {
  const rows = await prisma.event.findMany({ where: { type }, select: { telegramId: true } });
  return new Set(rows.filter((r) => r.telegramId != null).map((r) => Number(r.telegramId)));
}

/** Телеграмы листа ожидания 360, до которых бот может достучаться. */
export async function waitlistTelegrams(): Promise<number[]> {
  const leads = await prisma.dwyLead.findMany({ where: { kind: '360', telegramId: { not: null } }, select: { telegramId: true } });
  return [...new Set(leads.map((l) => Number(l.telegramId)).filter((n) => Number.isFinite(n) && n > 0))];
}

/** Шаг цепочки, который человек должен получить сейчас, или null. */
async function nextStepFor(tg: number, now: Date): Promise<number | null> {
  const sent = await prisma.event.findMany({
    where: { type: EV.chain, telegramId: BigInt(tg) },
    select: { createdAt: true, metadata: true },
    orderBy: { createdAt: 'desc' },
  });
  if (sent.length && now.getTime() - sent[0].createdAt.getTime() < STEP_GAP) return null;
  // По ключам, а не по счёту: 08.12 в цепочку вставили кейсы, у тех, кто уже шёл, номера шагов сдвинулись.
  // Кто прошёл старые шаги, получит пропущенные кейсы и дальше по порядку.
  const seen = new Set(sent.map((e) => (e.metadata as { key?: string } | null)?.key).filter(Boolean));
  const next = CHAIN.findIndex((s) => !seen.has(s.key));
  return next < 0 ? null : next;
}

/** Записался после старта: первое сообщение сразу после «Старт». */
export async function chainOnJoin(tg: number): Promise<boolean> {
  if (!chainRunning()) return false;
  if (await hasBron(tg)) return false;
  // Пришёл с рилса и уже в холодной цепочке: вторую параллельно не запускаем.
  const off = await prisma.event.findFirst({ where: { type: { in: [EV.off, EV.chain, EV.cold] }, telegramId: BigInt(tg) }, select: { id: true } });
  if (off) return false;
  const r = await sendChainStep(tg, 0);
  return r.ok;
}

export async function optOut(tg: number): Promise<void> {
  const seen = await prisma.event.findFirst({ where: { type: EV.off, telegramId: BigInt(tg) }, select: { id: true } });
  if (!seen) await prisma.event.create({ data: { type: EV.off, source: 'bron360', telegramId: BigInt(tg) } });
}


// ── рилс «мировой тренд»: экран бота и холодная цепочка ───

/** /start r360_<метка>: экран бота с залётами и бронью. Записывает человека в холодную цепочку. */
export async function reelStart(tg: number, src: string): Promise<void> {
  await prisma.event.create({ data: { type: EV.reel, source: 'bron360', telegramId: BigInt(tg), metadata: { src } } });
  if (await hasBron(tg)) {
    await sendBotMessage(tg, ALREADY_TEXT((await seatOf(tg)) ?? 1), undefined, null);
    return;
  }
  const rows: object[][] = [[{ text: REEL_ZALETY_BUTTON, web_app: { url: `${CABINET}/zalety` } }]];
  if (await seatsFull()) {
    await sendBotMessage(tg, FULL_TEXT, { inline_keyboard: rows }, null);
    return;
  }
  rows.push([{ text: REEL_BOOK_BUTTON, web_app: { url: payUrl(tg, `reel_${src}`) } }]);
  await sendBotMessage(tg, REEL_TEXT, { inline_keyboard: rows }, null);
}

/** Шаг холодной цепочки: кейсы уходят фото с подписью. */
export async function sendColdStep(tg: number, step: number, opts: { log?: boolean; test?: boolean; taken?: number } = {}) {
  const { log = true, test = false } = opts;
  const s = COLD_CHAIN[step];
  const taken = opts.taken ?? (s.key === 'mesta' ? await seatsTaken() : 0);
  const kb = chainKeyboard(tg, step, test, s, `r${step + 1}`);
  const media = await sendStepMedia(tg, s.key);
  const res = media.blocked ? { ok: false, blocked: true as const, messageId: undefined } : s.photo
    ? await sendBotPhoto(tg, `${CABINET}${s.photo}`, s.text(taken), kb)
    : await sendBotMessage(tg, s.text(taken), kb, null);
  if (log) {
    if (res.ok) {
      await prisma.event.create({ data: { type: EV.cold, source: 'bron360', telegramId: BigInt(tg), metadata: { step, key: s.key, messageId: res.messageId ?? null } } });
    } else if (res.blocked) {
      await prisma.event.create({ data: { type: EV.blocked, source: 'bron360', telegramId: BigInt(tg), metadata: { step, cold: true } } });
    }
  }
  return res;
}

async function nextColdStepFor(tg: number, now: Date): Promise<number | null> {
  const sent = await prisma.event.findMany({ where: { type: EV.cold, telegramId: BigInt(tg) }, select: { createdAt: true }, orderBy: { createdAt: 'desc' } });
  if (sent.length >= COLD_CHAIN.length) return null;
  if (sent.length) return now.getTime() - sent[0].createdAt.getTime() < STEP_GAP ? null : sent.length;
  const first = await prisma.event.findFirst({ where: { type: EV.reel, telegramId: BigInt(tg) }, select: { createdAt: true }, orderBy: { createdAt: 'asc' } });
  if (!first || now.getTime() - first.createdAt.getTime() < COLD_FIRST_GAP) return null;
  return 0;
}

// ── после оплаты ──────────────────────────────────────────

function daysUntilEnd(now = new Date()): number {
  return Math.max(1, Math.ceil((BRON_ACCESS_UNTIL.getTime() - now.getTime()) / DAY));
}

// ── ответы людей из цепочки ───────────────────────────────

/** Человек из цепочки брони (тёплой или холодной) без брони: его сообщения боту идут Саше, а не базе знаний.
 *  08.12 Саша в кружке: «если будут вопросы, пиши в бота, я отвечаю всем». */
export async function inBronChain(tg: number): Promise<boolean> {
  const ev = await prisma.event.findFirst({
    where: { type: { in: [EV.chain, EV.cold, EV.reel] }, telegramId: BigInt(tg) },
    select: { id: true },
  });
  if (!ev) return false;
  return !(await hasBron(tg));
}

/** Переслать сообщение Саше на рабочий аккаунт и ответить человеку, что передали. */
export async function forwardBronReply(m: { chat: { id: number }; message_id?: number; text?: string; caption?: string; from?: { id?: number; username?: string; first_name?: string; last_name?: string } }): Promise<void> {
  const work = (process.env.ADMIN_CHAT_ID_WORK || '6013902004').trim();
  const who = [m.from?.first_name, m.from?.last_name].filter(Boolean).join(' ') || String(m.chat.id);
  const nick = m.from?.username ? ` @${m.from.username}` : '';
  const body = m.text || m.caption || '(голосовое, кружок или файл, ниже)';
  await sendBotMessage(Number(work), `💬 бронь 360, пишет ${who}${nick} (id ${m.chat.id}):\n\n${body}${m.from?.username ? '' : '\n\nника нет: ответить можно только через бота'}`, undefined, null);
  if (!m.text && m.message_id && process.env.BOT_TOKEN) {
    await fetch(`https://api.telegram.org/bot${process.env.BOT_TOKEN}/forwardMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: work, from_chat_id: m.chat.id, message_id: m.message_id }),
    }).catch((e) => console.error('[bron360] forward failed:', e));
  }
  await sendBotMessage(m.chat.id, BRON_REPLY_FORWARDED, undefined, null);
}

/** Вызывается вебхуком Продамуса один раз на оплату. */
export async function onBronPaid(tg: number, orderId: string, amount: number, username?: string | null): Promise<void> {
  // Повтор вебхука по той же оплате: ничего второй раз не шлём.
  const dup = await prisma.event.findFirst({ where: { type: EV.paid, metadata: { path: ['orderId'], equals: orderId } }, select: { id: true } });
  if (dup) return;

  await grantAccess({ product: CATALOG.bron_360, telegramId: tg, source: orderId, days: daysUntilEnd() });
  await prisma.event.create({ data: { type: EV.paid, source: 'bron360', telegramId: BigInt(tg), productSlug: BRON_SLUG, metadata: { orderId, amount } } });

  const seat = (await seatOf(tg)) ?? (await seatsTaken());

  // 02.12 Sasha: «Поток Спроса» сразу после брони (навсегда, как при покупке за 1 490).
  await grantAccess({ product: CATALOG.potok_sprosa, telegramId: tg, source: orderId })
    .catch((e) => console.error('[bron360] potok grant failed:', e));
  const openKb = { inline_keyboard: [[{ text: POTOK_BUTTON, web_app: { url: `${CABINET}/potok` } }], [{ text: ZALETY_BUTTON, web_app: { url: `${CABINET}/zalety` } }]] };

  // Интервью: трек '360'. Если у человека уже есть анкета (ученик т2/т3), второй не заводим.
  const { ensureIntake } = await import('@/lib/intake');
  const existing = await prisma.intake.findUnique({ where: { telegramId: BigInt(tg) }, select: { id: true, track: true, status: true } });
  const fresh = !existing || (existing.track === '360' && existing.status !== 'done');
  if (!existing) await ensureIntake(tg, username ?? null, null, undefined, '360');

  // Интервью не сразу: через 2 дня (крон), сначала человек смотрит «Поток Спроса».
  if (fresh) {
    await sendBotMessage(tg, paidText(seat), openKb, null, 'bron360');
  } else {
    await sendBotMessage(tg, paidTextNoIntake(seat), openKb, null, 'bron360');
    await sendUniqOpen(tg);
  }

  const taken = await seatsTaken();
  await notifyAdmin(
    `💰 <b>Бронь 360</b>: место №${seat}\n👤 ${username ? '@' + username : 'tg ' + tg}\n💵 ${amount} ₽\nзанято ${taken} из ${BRON_SEATS}${fresh ? '' : '\n⚠ анкета у него уже была, интервью не запускал'}`,
    { alsoWork: true },
  );
}

/** Неделя 1: уникализатор. Один раз на человека. */
export async function sendUniqOpen(tg: number): Promise<void> {
  const seen = await prisma.event.findFirst({ where: { type: EV.uniq, telegramId: BigInt(tg) }, select: { id: true } });
  if (seen) return;
  const r = await sendBotMessage(tg, UNIQ_OPEN_TEXT, { inline_keyboard: [[{ text: UNIQ_BUTTON, web_app: { url: `${CABINET}/uniq` } }]] }, null, 'bron360');
  if (r.ok) await prisma.event.create({ data: { type: EV.uniq, source: 'bron360', telegramId: BigInt(tg) } });
}

/** Неделя 2: оптимизатор. Один раз на человека. */
export async function sendOptOpen(tg: number): Promise<void> {
  const seen = await prisma.event.findFirst({ where: { type: EV.opt, telegramId: BigInt(tg) }, select: { id: true } });
  if (seen) return;
  const r = await sendBotMessage(tg, OPT_OPEN_TEXT, { inline_keyboard: [[{ text: OPT_BUTTON, web_app: { url: `${CABINET}/optimizator` } }]] }, null, 'bron360');
  if (r.ok) await prisma.event.create({ data: { type: EV.opt, source: 'bron360', telegramId: BigInt(tg) } });
}

/** Через 2 дня после брони: приглашение на интервью; через сутки после него, если не начал, одно напоминание.
 *  Только тем, у кого анкета трека 360 и она ещё не начата. */
async function sendIntakeInvite(tg: number, now: Date): Promise<'invite' | 'remind' | null> {
  const intake = await prisma.intake.findUnique({ where: { telegramId: BigInt(tg) }, select: { track: true, status: true, startedAt: true } });
  if (!intake || intake.track !== '360' || intake.status !== 'invited') return null;
  // Интервью идёт в кабинете (/intervyu): статус там остаётся 'invited' до конца, поэтому «начал» = startedAt.
  const kb = { inline_keyboard: [[{ text: START_BUTTON, web_app: { url: `${CABINET}/intervyu` } }]] };
  const invited = await prisma.event.findFirst({ where: { type: EV.invite, telegramId: BigInt(tg) }, select: { createdAt: true } });
  if (!invited) {
    const r = await sendBotMessage(tg, INTAKE_INVITE_TEXT, kb, null, 'bron360');
    if (r.ok) { await prisma.event.create({ data: { type: EV.invite, source: 'bron360', telegramId: BigInt(tg) } }); return 'invite'; }
    return null;
  }
  if (now.getTime() - invited.createdAt.getTime() < DAY - 4 * 3600_000) return null;
  const reminded = await prisma.event.findFirst({ where: { type: EV.remind, telegramId: BigInt(tg) }, select: { id: true } });
  if (reminded) return null;
  if (intake.startedAt) return null;
  const r = await sendBotMessage(tg, INTAKE_REMIND_TEXT, kb, null, 'bron360');
  if (r.ok) { await prisma.event.create({ data: { type: EV.remind, source: 'bron360', telegramId: BigInt(tg) } }); return 'remind'; }
  return null;
}

// ── крон ──────────────────────────────────────────────────

export async function runBronCron(now = new Date()) {
  const report = { chain: CHAIN.map(() => 0), cold: COLD_CHAIN.map(() => 0), blocked: 0, uniq: 0, opt: 0, invite: 0, remind: 0, skipped: 'none' as string };

  // Брони: уникализатор через сутки (если интервью ещё не закончено), оптимизатор на 7-й день.
  const brons = await activeBrons();
  for (const b of brons) {
    if (!b.telegramId) continue;
    const tg = Number(b.telegramId);
    const age = now.getTime() - b.createdAt.getTime();
    if (age >= DAY - 4 * 3600_000) {
      const had = await prisma.event.findFirst({ where: { type: EV.uniq, telegramId: BigInt(tg) }, select: { id: true } });
      if (!had) { await sendUniqOpen(tg); report.uniq++; }
    }
    if (age >= 2 * DAY - 4 * 3600_000) await sendIntakeInvite(tg, now).then((r) => { if (r) report[r]++; });
    if (bronOptLive() && age >= 7 * DAY - 6 * 3600_000) {
      const had = await prisma.event.findFirst({ where: { type: EV.opt, telegramId: BigInt(tg) }, select: { id: true } });
      if (!had) { await sendOptOpen(tg); report.opt++; }
    }
  }

  if (!chainRunning(now)) {
    report.skipped = chainStart() ? 'before start' : 'BRON360_START not set';
    return report;
  }

  const [all, off, blocked] = await Promise.all([waitlistTelegrams(), tgSet(EV.off), tgSet(EV.blocked)]);
  const booked = new Set(brons.map((b) => Number(b.telegramId)));
  const taken = await seatsTaken();
  for (const tg of all) {
    if (off.has(tg) || blocked.has(tg) || booked.has(tg)) continue;
    const step = await nextStepFor(tg, now);
    if (step == null) continue;
    const r = await sendChainStep(tg, step, { taken });
    if (r.ok) report.chain[step]++;
    else if (r.blocked) report.blocked++;
  }

  // Холодная цепочка: пришли с рилса, в листе ожидания их нет (там своя, тёплая).
  const warmSet = new Set([...all, ...(await tgSet(EV.chain))]);
  for (const tg of await tgSet(EV.reel)) {
    if (warmSet.has(tg) || off.has(tg) || blocked.has(tg) || booked.has(tg)) continue;
    const step = await nextColdStepFor(tg, now);
    if (step == null) continue;
    const r = await sendColdStep(tg, step, { taken });
    if (r.ok) report.cold[step]++;
    else if (r.blocked) report.blocked++;
  }
  return report;
}

async function coldStatLine(): Promise<string> {
  const reel = await tgSet(EV.reel);
  const sent = await prisma.event.groupBy({ by: ['telegramId'], where: { type: EV.cold }, _count: { _all: true } });
  const perStep = Array(COLD_CHAIN.length).fill(0);
  for (const s of sent) for (let i = 0; i < Math.min(s._count._all, COLD_CHAIN.length); i++) perStep[i]++;
  return `с рилса 360: ${reel.size} · холодная: ${perStep.map((n, i) => `${i + 1}: ${n}`).join(' · ')}`;
}

/** /bron360_stat для Саши. */
export async function bronStat(): Promise<string> {
  const [all, off, blocked, brons] = await Promise.all([waitlistTelegrams(), tgSet(EV.off), tgSet(EV.blocked), activeBrons()]);
  const leads = await prisma.dwyLead.count({ where: { kind: '360' } });
  const sent = await prisma.event.groupBy({ by: ['telegramId'], where: { type: EV.chain }, _count: { _all: true } });
  const perStep = Array(CHAIN.length).fill(0);
  for (const s of sent) for (let i = 0; i < Math.min(s._count._all, CHAIN.length); i++) perStep[i]++;
  const start = chainStart();
  return [
    `бронь 360`,
    `старт цепочки: ${start ? start.toISOString() : 'не задан (BRON360_START)'}`,
    `лист ожидания: ${leads}, в боте ${all.length}`,
    `получили: ${perStep.map((n, i) => `${i + 1}: ${n}`).join(' · ')}`,
    await coldStatLine(),
    `отписались: ${off.size} · заблокировали бота: ${blocked.size}`,
    `брони: ${await seatsTaken()} из ${BRON_SEATS}${brons.length !== (await seatsTaken()) ? ' (+ тест Саши)' : ''}`,
  ].join('\n');
}
