// Server-only. Logic behind the Уникализатор tools of the Studio MCP (uniq_*), for Danya and Sasha.
// Reads and writes only uniq rows of events and sends bot messages to people who wrote to the
// uniq feedback or bought «Безлимит». No other student data leaves here.
import { prisma } from '@/lib/prisma';
import { sendBotMessage } from '@/lib/telegram';
import { StudioError } from '@/lib/studio/store';
import { signUniqAdminToken } from './token';
import { activeGrant, allGrantEvents, hadGrant, summarize, writeGrant, writeRevoke } from './grants';
import { paidLimits, savePaidLimits } from './paid-plan';
import { freePlan, saveFreePlan } from './free-plan';
import { freeWeekMax, type FreePlan } from './access';
import { UNIQ_OWNER_TG } from './owner';
import {
  CONTACT_DAYS, REPLY_PREFIX, ddmm, formatStats, grantBlocked, parseUserRef, replyBlocked, revenue, type VpsStats,
} from './admin-rules';

const UNIQ_URL = () => process.env.UNIQ_URL || 'https://uniq.thesashatoyz.com';
const OPEN_BUTTON = { inline_keyboard: [[{ text: 'Открыть уникализатор', web_app: { url: 'https://world.thesashatoyz.com/uniq' } }]] };

export async function uniqStats(days: number): Promise<{ text: string; raw: VpsStats }> {
  const secret = process.env.UNIQ_SECRET || '';
  if (!secret) throw new StudioError('UNIQ_SECRET не настроен');
  let res: Response;
  try {
    res = await fetch(`${UNIQ_URL()}/api/admin/stats?days=${days}`, {
      headers: { Authorization: `Bearer ${signUniqAdminToken(secret)}` }, cache: 'no-store', signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw new StudioError('сервер уникализатора не ответил');
  }
  if (!res.ok) throw new StudioError(`сервер уникализатора ответил ${res.status}`);
  const raw = (await res.json().catch(() => ({}))) as VpsStats;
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
            OR (type = 'bot_inbox' AND metadata->>'text' ILIKE '%уник%'))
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

export async function uniqReply(actor: string, uidRaw: string, text: string) {
  const ref = parseUserRef(uidRaw);
  if (!ref || !('id' in ref)) throw new StudioError('uid: Telegram id цифрами (из uniq_feedback)');
  const uid = ref.id;
  const tg = BigInt(uid);
  const [contact, repliesToday, grant] = await Promise.all([
    prisma.$queryRaw<{ n: number }[]>`
      SELECT count(*)::int AS n FROM events
       WHERE telegram_id = ${tg} AND created_at > (now() AT TIME ZONE 'UTC') - make_interval(days => ${CONTACT_DAYS}::int)
         AND (type = 'uniq_feedback' OR (type = 'bot_inbox' AND metadata->>'text' ILIKE '%уник%'))`,
    prisma.$queryRaw<{ n: number }[]>`
      SELECT count(*)::int AS n FROM events
       WHERE telegram_id = ${tg} AND type = 'uniq_reply' AND created_at > (now() AT TIME ZONE 'UTC') - interval '1 day'`,
    hadGrant(uid),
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

export async function uniqGrant(actor: string, user: string, days: number, rub: number, note?: string) {
  const why = grantBlocked(days, rub);
  if (why) throw new StudioError(why);
  const who = await resolveUser(user);
  const g = await writeGrant(who.id, days, rub, actor, note?.trim() || null);
  const lim = await paidLimits();
  const r = await sendBotMessage(
    who.id,
    `Безлимит в Уникализаторе включён до ${ddmm(g.untilMs)}.\n\nДо ${lim.d} роликов в день по ${lim.v} версий, без очереди.`,
    OPEN_BUTTON,
    null,
  );
  return { ok: true, user: who.label, until: ddmm(g.untilMs, true), rub, notified: r.ok, ...(r.blocked ? { warning: 'человек не запускал бота или заблокировал его: уведомление не дошло, напиши ему сам' } : {}) };
}

export async function uniqRevoke(actor: string, user: string, note?: string) {
  const who = await resolveUser(user);
  const was = await activeGrant(who.id);
  await writeRevoke(who.id, actor, note?.trim() || null);
  return { ok: true, user: who.label, wasActive: !!was, ...(was ? { wasUntil: ddmm(was.untilMs, true) } : {}) };
}

export async function uniqPaidList() {
  const now = Date.now();
  const events = await allGrantEvents();
  const rows = summarize(events, now).filter((r) => r.active || r.untilMs > now - 60 * 864e5);
  const ids = rows.map((r) => BigInt(r.uid));
  const users = ids.length ? await prisma.user.findMany({ where: { telegramId: { in: ids } }, select: { telegramId: true, firstName: true, username: true } }) : [];
  const byId = new Map(users.map((u) => [Number(u.telegramId), u]));
  const grants = events.filter((e) => e.type === 'uniq_grant').map((e) => ({ at: e.at, rub: Number((e.meta as { rub?: number }).rub) || 0 }));
  const month = new Date(now).toISOString().slice(0, 7);
  return {
    people: rows.map((r) => ({
      user: label(r.uid, byId.get(r.uid) ?? null), status: r.active ? 'активен' : r.revoked ? 'отключён' : 'истёк',
      until: ddmm(r.untilMs, true), rubTotal: r.rubTotal, payments: r.grants, lastPayment: r.lastAt.slice(0, 10), by: r.by, note: r.note,
    })),
    active: rows.filter((r) => r.active).length,
    revenue: revenue(grants, month),
    split: 'danya = доля Дани, sasha = доля Саши (50/50)',
  };
}

export async function uniqSetPlan(actor: string, d?: number, v?: number) {
  if (d === undefined && v === undefined) return { plan: await paidLimits(), changed: false };
  const plan = await savePaidLimits({ ...(d !== undefined ? { d } : {}), ...(v !== undefined ? { v } : {}) }, actor);
  return { plan, changed: true, note: 'новые лимиты применяются к токенам, выданным после изменения (до 60 с кэша + до 2 ч жизни старого токена)' };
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
  const [paid, free] = await Promise.all([paidLimits(), freePlan()]);
  const seller = (process.env.UNIQ_SELLER_TG || 'belyjsneg').replace(/^@/, '');
  return {
    paid: { perDay: paid.d, versions: paid.v, priority: true, seller: seller ? `@${seller}` : 'кнопка скрыта', price: 'цена и текст кнопки на странице (репо uniq, web/src/App.tsx PaidCard)' },
    free: { ...free, maxPerWeek: freeWeekMax(free) },
    course: 'Новый уровень т2/т3, бронь 360, админы: без лимита, 5 версий, без очереди',
    offers: 'какой оффер показывать бесплатным, выбирает страница: репо uniq, web/src/offers.ts',
    notices: `отзывы со страницы и алерты «сервер не отвечает» идут в Телеграм id ${UNIQ_OWNER_TG}`,
    change: 'uniq_set_plan (платный), uniq_set_free_plan (бесплатный)',
  };
}
