// ─────────────────────────────────────────────────────────────
// Утренняя сводка Саше (03.12.2026), уровень 1: три экрана, одна мысль на экран.
//
// «важно чтоб эта сводка не перегрузила меня - дальше чтоб я несколько раз
// открывал ее чтобы привыкнуть - дальше можно усложнять и добавлять».
// Поэтому здесь ровно три вещи: деньги за вчера, кто дольше всех ждёт ответа,
// куда ушло время. Новый экран добавляем, когда сводку открывают 5 утр из 7
// (события svodka_open).
//
// Письмо со ссылкой шлёт /api/cron-svodka. Ссылка подписана, чтобы открываться
// из почты без входа в админку: страница показывает деньги и имена клиентов.
// ─────────────────────────────────────────────────────────────

import { createHmac, timingSafeEqual } from 'crypto';
import { prisma } from './prisma';
import { listEntries, listOrphans } from './revenue';
import { waitingClients } from './kontrol';

const DAY_MS = 86_400_000;
const MSK_OFFSET_MS = 3 * 60 * 60 * 1000;

/** Вчерашний день по Москве, YYYY-MM-DD. Письмо уходит утром, сводка за вчера. */
export function yesterdayMsk(now = new Date()): string {
  return new Date(now.getTime() + MSK_OFFSET_MS - DAY_MS).toISOString().slice(0, 10);
}

function prevDay(day: string): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) - DAY_MS).toISOString().slice(0, 10);
}

function secret(): string {
  return process.env.CRON_SECRET || process.env.BOT_TOKEN || '';
}

export function svodkaToken(day: string): string {
  return createHmac('sha256', secret()).update(`svodka:${day}`).digest('hex').slice(0, 24);
}

export function checkSvodkaToken(day: string, k: string | undefined): boolean {
  if (!k || !/^\d{4}-\d{2}-\d{2}$/.test(day) || !secret()) return false;
  const a = Buffer.from(svodkaToken(day));
  const b = Buffer.from(k);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function svodkaUrl(day: string): string {
  const base = (process.env.NEXT_PUBLIC_CABINET_URL || 'https://world.thesashatoyz.com').replace(/\/$/, '');
  return `${base}/svodka/${day}?k=${svodkaToken(day)}`;
}

// ── Экран 1. Деньги ─────────────────────────────────────────

export interface MoneyScreen {
  amount: number;
  prevAmount: number;
  payments: number;
  bron: number;
}

/** Реестр выручки + оплаты из базы, которые в реестр ещё не внесены (без дублей). */
async function moneyOn(day: string): Promise<{ amount: number; payments: number }> {
  const month = day.slice(0, 7);
  const [entries, orphans] = await Promise.all([listEntries(month), listOrphans(month)]);
  const e = entries.filter((x) => x.paidAt === day);
  const o = orphans.filter((x) => x.paidAt === day && !x.duplicateOf);
  return {
    amount: e.reduce((s, x) => s + x.amount, 0) + o.reduce((s, x) => s + x.amount, 0),
    payments: e.length + o.length,
  };
}

async function bronOn(day: string): Promise<number> {
  const from = new Date(Date.parse(`${day}T00:00:00Z`) - MSK_OFFSET_MS);
  const to = new Date(from.getTime() + DAY_MS);
  return prisma.event.count({ where: { type: 'bron360_paid', createdAt: { gte: from, lt: to } } });
}

async function money(day: string): Promise<MoneyScreen> {
  const [cur, prev, bron] = await Promise.all([moneyOn(day), moneyOn(prevDay(day)), bronOn(day)]);
  return { amount: cur.amount, prevAmount: prev.amount, payments: cur.payments, bron };
}

// ── Экран 2. Кто ждёт ───────────────────────────────────────

export interface WaitingScreen {
  who: string | null;
  days: number;
  text: string;
  where: string;
  /** сколько ещё ждут, кроме первого */
  more: number;
}

// Реакцию эмодзи база не видит, а «спасибо», «ок», «получилось» разговор закрывают:
// такие хвосты не считаем ожиданием (lessons_reaction-closes-chat).
const CLOSING = /^(спасибо|благодарю|ок|окей|ok|да|ага|хорошо|отлично|супер|класс|понял|поняла|принял|приняла|получилось|договорились|до связи|сделаю|👍|🙏|❤️|🔥|🙌)/i;

const WAIT_WINDOW_DAYS = 7;

function closesChat(text: string): boolean {
  const t = text.trim();
  return !t.includes('?') && t.length <= 60 && CLOSING.test(t);
}

async function waiting(now: Date): Promise<WaitingScreen> {
  // Окно неделя: хвосты старше обычно закрыты созвоном или голосом мимо базы
  // (проверено 03.12: 12.11 и 17.11 в базе висели, по факту нет). Старые — уровень 2.
  const all = (await waitingClients()).filter(
    (w) => !closesChat(w.text) && now.getTime() - Date.parse(w.at) <= WAIT_WINDOW_DAYS * DAY_MS,
  );
  const first = all[0];
  if (!first) return { who: null, days: 0, text: '', where: '', more: 0 };
  return {
    who: first.who,
    days: Math.max(0, Math.floor((now.getTime() - Date.parse(first.at)) / DAY_MS)),
    text: first.text.length > 140 ? `${first.text.slice(0, 140)}…` : first.text,
    where: first.where,
    more: all.length - 1,
  };
}

// ── Экран 3. Время ──────────────────────────────────────────

export interface TimeScreen {
  /** null — Мак не прислал день (был выключен в 23:55) */
  minutes: number | null;
  questMinutes: number;
  /** самая долгая сессия не про 360 */
  topOther: { title: string; minutes: number } | null;
}

interface TimeRow {
  minutes: number;
  quest_minutes: number;
  sessions: { title: string; minutes: number; quest: boolean }[];
}

async function time(day: string): Promise<TimeScreen> {
  const rows = await prisma.$queryRaw<TimeRow[]>`
    SELECT minutes, quest_minutes, sessions FROM shtab_time_day WHERE day = ${day}::date`;
  const r = rows[0];
  if (!r) return { minutes: null, questMinutes: 0, topOther: null };
  const list: TimeRow["sessions"] = r.sessions || [];
  const other = list.filter((s) => !s.quest).sort((a, b) => b.minutes - a.minutes)[0];
  return {
    minutes: r.minutes,
    questMinutes: r.quest_minutes,
    topOther: other && other.minutes >= 20 ? { title: other.title, minutes: other.minutes } : null,
  };
}

// ── Всё вместе ──────────────────────────────────────────────

export interface Svodka {
  day: string;
  money: MoneyScreen;
  waiting: WaitingScreen;
  time: TimeScreen;
}

export async function getSvodka(day: string, now = new Date()): Promise<Svodka> {
  const [m, w, t] = await Promise.all([money(day), waiting(now), time(day).catch(() => ({ minutes: null, questMinutes: 0, topOther: null }))]);
  return { day, money: m, waiting: w, time: t };
}

/** Открытие из письма: по этим событиям видно, привык ли Саша к сводке. */
export async function markOpened(day: string): Promise<void> {
  // База общая: локальные и превью-открытия не должны засчитываться как утро Саши.
  if (process.env.VERCEL_ENV !== 'production') return;
  await prisma.event.create({ data: { type: 'svodka_open', source: 'svodka', metadata: { day } } }).catch(() => {});
}
