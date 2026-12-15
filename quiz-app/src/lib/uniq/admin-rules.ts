// Pure rules for the Уникализатор admin tools in the Studio MCP (no DB, unit-tested).
// Danya runs the paid «Безлимит» himself; Sasha has the same tools.

export const UNIQ_TOOL_ACTORS = ['sasha', 'danya'] as const;
export const canUseUniqTools = (actor: string | null | undefined): boolean =>
  !!actor && (UNIQ_TOOL_ACTORS as readonly string[]).includes(actor);

export const REPLY_PREFIX = 'Ты оставлял(а) обратную связь в «Уникализаторе» Саши Тойза, вот ответ:';
export const REPLY_MAX_PER_DAY = 5;
export const REPLY_TEXT_MAX = 3000;
export const CONTACT_DAYS = 30;

export type UserRef = { id: number } | { username: string };

/** «788334680», «@name» or «name» → id or username. Null for anything else. */
export function parseUserRef(raw: string): UserRef | null {
  const s = String(raw || '').trim();
  if (/^\d{3,15}$/.test(s)) return { id: Number(s) };
  const m = /^@?([A-Za-z][A-Za-z0-9_]{3,31})$/.exec(s);
  return m ? { username: m[1] } : null;
}

/** Why a reply is not allowed, or null. */
export function replyBlocked(p: { contact: boolean; grant: boolean; repliesToday: number; text: string }): string | null {
  const t = p.text.trim();
  if (!t) return 'пустой текст';
  if (t.length > REPLY_TEXT_MAX) return `текст длиннее ${REPLY_TEXT_MAX} символов`;
  if (!p.contact && !p.grant) return `этот человек не писал в уникализатор за ${CONTACT_DAYS} дней и не покупал безлимит: писать первым нельзя`;
  if (p.repliesToday >= REPLY_MAX_PER_DAY) return `лимит ${REPLY_MAX_PER_DAY} ответов этому человеку за сутки исчерпан`;
  return null;
}

export const GRANT_DAYS_MIN = 1;
export const GRANT_DAYS_MAX = 366;
export const GRANT_RUB_MAX = 100_000;

export function grantBlocked(days: number, rub: number): string | null {
  if (!Number.isInteger(days) || days < GRANT_DAYS_MIN || days > GRANT_DAYS_MAX) return `days: целое от ${GRANT_DAYS_MIN} до ${GRANT_DAYS_MAX}`;
  if (!Number.isInteger(rub) || rub < 0 || rub > GRANT_RUB_MAX) return `rub: целое от 0 до ${GRANT_RUB_MAX}`;
  return null;
}

/** 50/50 between Danya and Sasha; an odd ruble goes to Danya. */
export function splitRevenue(rub: number): { danya: number; sasha: number } {
  const sasha = Math.floor(rub / 2);
  return { danya: rub - sasha, sasha };
}

/** DD.MM by Moscow time (UTC+3, no DST) for a JS ms timestamp. Never for DB created_at. */
export function ddmm(ms: number, withYear = false): string {
  const d = new Date(ms + 3 * 3600e3);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getUTCDate())}.${p(d.getUTCMonth() + 1)}${withYear ? `.${d.getUTCFullYear()}` : ''}`;
}

/** Revenue sums from grant rows (at = created_at::text). month = "YYYY-MM". */
export function revenue(grants: { at: string; rub: number }[], month: string) {
  const total = grants.reduce((s, g) => s + (Number(g.rub) || 0), 0);
  const thisMonth = grants.filter((g) => g.at.startsWith(month)).reduce((s, g) => s + (Number(g.rub) || 0), 0);
  return { total, totalSplit: splitRevenue(total), month, thisMonth, monthSplit: splitRevenue(thisMonth) };
}

type Num = number | undefined | null;
type StatDay = {
  date?: string; jobs?: Num; users?: Num; versions?: Num; procSec?: Num; maxWaitSec?: Num;
  rejects?: Record<string, Num>; free?: { opened?: Num; subscribed?: Num; uploaded?: Num; downloaded?: Num }; cta?: Record<string, Num>;
};
export type VpsStats = { days?: StatDay[]; totals?: Record<string, unknown>; queue?: { length?: Num; running?: boolean | Num } };

const n = (v: Num) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const mins = (sec: Num) => (n(sec) >= 90 ? `${Math.round(n(sec) / 60)} мин` : `${Math.round(n(sec))} с`);
const kv = (o: Record<string, Num> | undefined) => Object.entries(o || {}).filter(([, v]) => n(v) > 0).map(([k, v]) => `${k} ${n(v)}`).join(', ');

/** Readable Russian summary of GET /api/admin/stats. */
export function formatStats(s: VpsStats): string {
  const days = s.days || [];
  const out: string[] = [];
  const q = s.queue || {};
  out.push(`Сейчас: в очереди ${n(q.length)}, ${q.running ? 'обработка идёт' : 'обработка стоит'}.`);
  const sum = (f: (d: StatDay) => Num) => days.reduce((a, d) => a + n(f(d)), 0);
  out.push(`За ${days.length} дн.: роликов ${sum((d) => d.jobs)}, версий ${sum((d) => d.versions)}, людей по дням в сумме ${sum((d) => d.users)}.`);
  for (const d of days) {
    const parts = [`роликов ${n(d.jobs)}`, `людей ${n(d.users)}`, `версий ${n(d.versions)}`, `обработка ${mins(d.procSec)}`, `макс. ожидание ${mins(d.maxWaitSec)}`];
    const f = d.free;
    if (f) parts.push(`бесплатные: открыли ${n(f.opened)}, подписались ${n(f.subscribed)}, загрузили ${n(f.uploaded)}, скачали ${n(f.downloaded)}`);
    const rj = kv(d.rejects);
    if (rj) parts.push(`отказы: ${rj}`);
    const cta = kv(d.cta);
    if (cta) parts.push(`кнопки: ${cta}`);
    out.push(`${d.date || '?'}: ${parts.join('; ')}`);
  }
  return out.join('\n');
}
