// Server-only. Logic behind the Уникализатор tools of the Studio MCP (uniq_*), for Danya and Sasha.
// Reads uniq rows of events and sends bot messages to people who wrote to the uniq feedback or bought
// «Безлимит». Who paid, paid limits and the pay link live on the uniq server (admin API, uniqVps).
// No other student data leaves here.
import { prisma } from '@/lib/prisma';
import { sendBotMessage } from '@/lib/telegram';
import { StudioError } from '@/lib/studio/store';
import { signUniqAdminToken } from './token';
import { freePlan, saveFreePlan } from './free-plan';
import { freeWeekMax, type FreePlan } from './access';
import { UNIQ_OWNER_TG } from './owner';
import {
  CONTACT_DAYS, REPLY_PREFIX, ddmm, formatStats, grantBlocked, parseUserRef, replyBlocked, type VpsStats,
} from './admin-rules';

const UNIQ_URL = () => process.env.UNIQ_URL || 'https://uniq.thesashatoyz.com';

/** Admin API of the uniq server (token {uid:'mcp', adm:1} signed with UNIQ_SECRET). GET without body, POST with. */
async function uniqVps<T>(path: string, body?: unknown): Promise<T> {
  const secret = process.env.UNIQ_SECRET || '';
  if (!secret) throw new StudioError('UNIQ_SECRET не настроен');
  let res: Response;
  try {
    res = await fetch(`${UNIQ_URL()}${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { Authorization: `Bearer ${signUniqAdminToken(secret)}`, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      cache: 'no-store', signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw new StudioError('сервер уникализатора не ответил');
  }
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new StudioError(data.error ? `сервер уникализатора: ${data.error}` : `сервер уникализатора ответил ${res.status}`);
  return data;
}

export async function uniqStats(days: number): Promise<{ text: string; raw: VpsStats }> {
  const raw = await uniqVps<VpsStats>(`/api/admin/stats?days=${days}`);
  return { text: formatStats(raw), raw };
}

type FeedbackRow = { at: string; uid: string | null; kind: string; text: string | null; from: string | null };

/** Newest first. created_at goes out as text: it is timestamp without time zone, never via JS Date. */
export async function uniqFeedback(days: number, limit: number) {
  const rows = await prisma.$queryRaw<FeedbackRow[]>`
    SELECT created_at::text AS at, telegram_id::text AS uid, type AS kind, metadata->>'text' AS text, metadata->>'from' AS "from"
      FROM events
     WHERE created_at > (now() AT TIME ZONE 'UTC') - make_interval(days => ${days}::int)
       AND (type = 'uniq_feedback'
            OR (type = 'bot_inbox' AND (metadata->>'text' ILIKE '%уник%' OR metadata->>'uniq' = 'true')))
     ORDER BY created_at DESC
     LIMIT ${limit}`;
  return rows.map((r) => ({ date: r.at.slice(0, 16), from: r.from || (r.uid ? `id ${r.uid}` : '?'), uid: r.uid, where: r.kind === 'uniq_feedback' ? 'уникализатор' : 'бот', text: r.text || '' }));
}

async function resolveUser(raw: string): Promise<{ id: number; label: string }> {
  const ref = parseUserRef(raw);
  if (!ref) throw new StudioError('user: Telegram id (цифры) или @username');
  if ('id' in ref) {
    const u = await prisma.user.findUnique({ where: { telegramId: BigInt(ref.id) }, select: { firstName: true, username: true } }).catch(() => null);
    return { id: ref.id, label: label(ref.id, u) };
  }
  const u = await prisma.user.findFirst({ where: { username: { equals: ref.username, mode: 'insensitive' } }, select: { telegramId: true, firstName: true, username: true } });
  if (!u) throw new StudioError(`@${ref.username} не найден среди тех, кто писал боту. Попроси у человека его Telegram id (например через @userinfobot) и передай цифрами.`);
  return { id: Number(u.telegramId), label: label(Number(u.telegramId), u) };
}

const label = (id: number, u: { firstName: string | null; username: string | null } | null) =>
  [u?.firstName, u?.username ? `@${u.username}` : ''].filter(Boolean).join(' ') + ` (id ${id})`;

/** Ever bought «Безлимит» (uniq server paid list). Server down → false: reply only to feedback writers. */
async function paidEver(uid: number): Promise<boolean> {
  try {
    const rep = await uniqVps<PaidReport>('/api/admin/paid');
    return (rep.list || []).some((r) => r.uid === String(uid) && r.payments > 0);
  } catch { return false; }
}

export async function uniqReply(actor: string, uidRaw: string, text: string) {
  const ref = parseUserRef(uidRaw);
  if (!ref || !('id' in ref)) throw new StudioError('uid: Telegram id цифрами (из uniq_feedback)');
  const uid = ref.id;
  const tg = BigInt(uid);
  const [contact, repliesToday, grant] = await Promise.all([
    prisma.$queryRaw<{ n: number }[]>`
      SELECT count(*)::int AS n FROM events
       WHERE telegram_id = ${tg} AND created_at > (now() AT TIME ZONE 'UTC') - make_interval(days => ${CONTACT_DAYS}::int)
         AND (type = 'uniq_feedback' OR (type = 'bot_inbox' AND (metadata->>'text' ILIKE '%уник%' OR metadata->>'uniq' = 'true')))`,
    prisma.$queryRaw<{ n: number }[]>`
      SELECT count(*)::int AS n FROM events
       WHERE telegram_id = ${tg} AND type = 'uniq_reply' AND created_at > (now() AT TIME ZONE 'UTC') - interval '1 day'`,
    paidEver(uid),
  ]);
  const why = replyBlocked({ contact: (contact[0]?.n ?? 0) > 0, grant, repliesToday: repliesToday[0]?.n ?? 0, text });
  if (why) throw new StudioError(why);
  const r = await sendBotMessage(uid, `${REPLY_PREFIX}\n\n${text.trim()}`, undefined, null);
  await prisma.event.create({ data: { type: 'uniq_reply', source: 'uniq', telegramId: tg, metadata: { text: text.trim(), by: actor, ok: r.ok, blocked: !!r.blocked } } })
    .catch((e) => console.error('[uniq mcp] reply log failed', e instanceof Error ? e.message : e));
  if (r.blocked) throw new StudioError('человек заблокировал бота, сообщение не дошло');
  if (!r.ok) throw new StudioError('Телеграм не принял сообщение, попробуй позже');
  return { ok: true, uid, sent: true };
}

/** Who paid, from the uniq server (GET /api/admin/paid). See uniq repo pay.js. */
type PaidHistory = { at: number; days: number; rub: number; source: string; by?: string; note?: string };
type PaidRow = { uid: string; untilMs: number; active: boolean; totalRub: number; payments: number; last: PaidHistory | null };
type PaidReport = {
  active: number; list: PaidRow[];
  sums: { allRub: number; month: string; monthRub: number; monthPays: number; split: { all: { danya: number; sasha: number }; month: { danya: number; sasha: number } } };
};
type PaidSettings = { d: number; v: number; p: number; priceRub: number; days: number; payUrl: string };
/** A plan of the uniq server catalog (repo uniq, pay.js checkPlan). */
export type UniqPlan = { id: string; name?: string; priceRub?: number; days?: number; d?: number; v?: number; p?: 0 | 1; paidText?: string };
type Webhook = { on: boolean; prodamus?: boolean; own?: boolean; from?: string | null };
type SettingsReply = { paid: PaidSettings; plans?: UniqPlan[]; webhook: Webhook };
export type UniqPlanPatch = Partial<PaidSettings> & { paySecret?: string; plan?: UniqPlan; removePlan?: string };

export async function uniqGrant(actor: string, user: string, days?: number, rub?: number, note?: string, plan?: string) {
  const why = grantBlocked(days, rub);
  if (why) throw new StudioError(why);
  const who = await resolveUser(user);
  // The uniq server extends paid.json and tells the person in the bot itself.
  const g = await uniqVps<{ untilMs: number; days: number; rub: number }>('/api/admin/grant', {
    uid: String(who.id), ...(plan ? { plan } : {}), ...(days !== undefined ? { days } : {}), ...(rub !== undefined ? { rub } : {}), by: actor, ...(note?.trim() ? { note: note.trim() } : {}),
  });
  return { ok: true, user: who.label, until: ddmm(g.untilMs, true), days: g.days, rub: g.rub, notified: 'человеку ушло сообщение в бот (если он запускал бота)' };
}

export async function uniqRevoke(actor: string, user: string, note?: string) {
  const who = await resolveUser(user);
  const r = await uniqVps<{ untilMs: number }>('/api/admin/revoke', { uid: String(who.id), by: actor, ...(note?.trim() ? { note: note.trim() } : {}) });
  return { ok: true, user: who.label, offFrom: ddmm(r.untilMs, true) };
}

export async function uniqPaidList() {
  const now = Date.now();
  const rep = await uniqVps<PaidReport>('/api/admin/paid');
  // Active and ended in the last 60 days; the sums cover everyone.
  const rows = (rep.list || []).filter((r) => r.active || r.untilMs > now - 60 * 864e5);
  const ids = rows.filter((r) => /^\d{1,19}$/.test(r.uid)).map((r) => BigInt(r.uid));
  const users = ids.length ? await prisma.user.findMany({ where: { telegramId: { in: ids } }, select: { telegramId: true, firstName: true, username: true } }) : [];
  const byId = new Map(users.map((u) => [String(u.telegramId), u]));
  return {
    people: rows.map((r) => ({
      user: label(Number(r.uid), byId.get(r.uid) ?? null), status: r.active ? 'активен' : r.last?.source === 'revoke' ? 'отключён' : 'истёк',
      until: ddmm(r.untilMs, true), rubTotal: r.totalRub, payments: r.payments,
      lastPayment: r.last ? new Date(r.last.at).toISOString().slice(0, 10) : null, source: r.last?.source ?? null, by: r.last?.by ?? null, note: r.last?.note ?? null,
    })),
    active: rep.active,
    revenue: { total: rep.sums.allRub, totalSplit: rep.sums.split.all, month: rep.sums.month, thisMonth: rep.sums.monthRub, paymentsThisMonth: rep.sums.monthPays, monthSplit: rep.sums.split.month },
    split: 'danya = доля Дани, sasha = доля Саши (50/50)',
  };
}

export async function uniqSetPlan(actor: string, patch: UniqPlanPatch) {
  const { paySecret, plan, removePlan, ...rest } = patch;
  const paid = Object.fromEntries(Object.entries(rest).filter(([, v]) => v !== undefined));
  if (!Object.keys(paid).length && paySecret === undefined && plan === undefined && removePlan === undefined) {
    return { ...(await uniqVps<SettingsReply>('/api/admin/settings')), changed: false };
  }
  const r = await uniqVps<SettingsReply>('/api/admin/settings', {
    ...(Object.keys(paid).length ? { paid } : {}),
    ...(paySecret !== undefined ? { paySecret } : {}),
    ...(plan !== undefined ? { plan } : {}),
    ...(removePlan !== undefined ? { removePlan } : {}),
  });
  return {
    plans: r.plans, paid: r.paid, webhook: r.webhook, changed: true, by: actor,
    note: 'сразу: тарифы, цены в ссылке Продамуса и лимиты считает сервер уникализатора, кабинет и токены не трогаются',
  };
}

export async function uniqSetFreePlan(actor: string, patch: Partial<FreePlan>) {
  const clean = Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined)) as Partial<FreePlan>;
  if (!Object.keys(clean).length) return { free: await freePlan(), changed: false };
  const free = await saveFreePlan(clean, actor);
  return {
    free, changed: true, maxPerWeek: freeWeekMax(free),
    note: 'применяется к токенам, выданным после изменения (до 60 с кэша + до 2 ч жизни старого токена); requireChannel сразу на входе',
  };
}

export async function uniqGetSettings() {
  const free = await freePlan();
  const seller = (process.env.UNIQ_SELLER_TG || 'belyjsneg').replace(/^@/, '');
  let paid: unknown;
  try {
    const s = await uniqVps<SettingsReply>('/api/admin/settings');
    paid = {
      plans: s.plans ?? [],
      payUrl: s.paid.payUrl || `пусто: оплата закрыта, кнопка ведёт в чат ${seller ? `@${seller}` : '(кнопка скрыта)'}`,
      prodamus: 'оплата через Продамус Саши: ссылку собирает сервер уникализатора из тарифов, уведомление приходит в кабинет и пересылается на сервер',
      ownWebhook: s.webhook.own ? `свой сервис включён (секрет из ${s.webhook.from === 'env' ? '/etc/uniq.env' : 'uniq_set_plan'})` : 'своего сервиса нет (необязательно)',
      manualGrantLimits: { perDay: s.paid.d || 'без лимита', versions: s.paid.v, priority: !!s.paid.p, days: s.paid.days },
    };
  } catch (e) {
    paid = `не получилось спросить сервер уникализатора: ${e instanceof Error ? e.message : e}`;
  }
  return {
    paid,
    free: { ...free, maxPerWeek: freeWeekMax(free) },
    course: 'Новый уровень т2/т3, бронь 360, админы: без лимита, 5 версий, без очереди',
    offers: 'какой оффер показывать бесплатным, выбирает страница: репо uniq, web/src/offers.ts',
    notices: `отзывы со страницы и алерты «сервер не отвечает» идут в Телеграм id ${UNIQ_OWNER_TG}`,
    change: 'uniq_set_plan (платный: тарифы plan / removePlan, ссылка оплаты, секрет своего вебхука), uniq_set_free_plan (бесплатный)',
  };
}
