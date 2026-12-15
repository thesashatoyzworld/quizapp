// Who sees the Уникализатор tab while it is in beta. No DB here: imported by the rooms route.
//
// UNIQ_OPEN=1  → everyone (the paid lock is drawn by the cabinet and enforced by /api/cabinet/uniq)
// otherwise    → Sasha, tier 3 of «Новый уровень» (личка and group) and UNIQ_TESTERS (comma-separated Telegram ids)

export const UNIQ_ADMINS = new Set([788334680, 6013902004]);
/** Beta tab visibility: Sasha only, he checks it by hand before opening it to others. */
export const UNIQ_BETA_VIEWERS = new Set([788334680]);

export function uniqTesters(raw: string = process.env.UNIQ_TESTERS || ''): Set<number> {
  return new Set(raw.split(',').map((s) => Number(s.trim())).filter((n) => Number.isFinite(n) && n > 0));
}

export function uniqTabVisible(
  telegramId: number | null,
  env: { open?: string; testers?: string } = { open: process.env.UNIQ_OPEN, testers: process.env.UNIQ_TESTERS },
  tiers: Record<string, number> = {},
): boolean {
  if (env.open === '1') return true;
  if (telegramId == null) return false;
  if ((tiers.uroven ?? 0) >= 3) return true;
  return UNIQ_BETA_VIEWERS.has(telegramId) || uniqTesters(env.testers || '').has(telegramId);
}

/** Unlimited: «Новый уровень» tier 2 and 3, the 360 booking (role bron360), admins. Everyone else is on the free plan. */
export function uniqPaid(telegramId: number, tiers: Record<string, number>): boolean {
  return UNIQ_ADMINS.has(telegramId) || (tiers.uroven ?? 0) >= 2 || tiers.bron360 !== undefined;
}

export const FREE_VERSIONS = 2;
export const FREE_WEEK_BASE = 1;
export const FREE_WEEK_MAX = 5;

/**
 * Limits signed into the VPS token: w videos per rolling 7 days (0 = unlimited), v versions per video,
 * d videos per rolling 24 h (absent = no daily cap), p = 1 for the priority queue.
 */
export type UniqPlan = { w: number; v: number; d?: number; p?: 1 };
/** Paid «Безлимит» limits Danya can change (uniq_set_plan): d videos a day, v versions each. */
export type PaidLimits = { d: number; v: number };
export const PAID_PLAN_DEFAULT: PaidLimits = { d: 5, v: 5 };
export const PAID_D_MAX = 20;
export const PAID_V_MAX = 5;

const clampInt = (n: unknown, lo: number, hi: number, dflt: number) => {
  const x = Math.round(Number(n));
  return Number.isFinite(x) ? Math.min(hi, Math.max(lo, x)) : dflt;
};

export function clampPaidPlan(p: Partial<PaidLimits> | null | undefined): PaidLimits {
  return { d: clampInt(p?.d, 1, PAID_D_MAX, PAID_PLAN_DEFAULT.d), v: clampInt(p?.v, 1, PAID_V_MAX, PAID_PLAN_DEFAULT.v) };
}

/**
 * course: «Новый уровень» t2/t3, bron360, admins → unlimited, 5 versions, priority.
 * grant:  paid «Безлимит» (uniq_grant) → d videos a day × v versions, priority.
 * free:   1 video a week + 1 per friend (up to 5), 2 versions.
 */
export function uniqPlan(kind: 'course' | 'grant' | 'free', friends = 0, paid: PaidLimits = PAID_PLAN_DEFAULT): UniqPlan {
  if (kind === 'course') return { w: 0, v: 5, p: 1 };
  if (kind === 'grant') { const l = clampPaidPlan(paid); return { w: 0, v: l.v, d: l.d, p: 1 }; }
  return { w: Math.min(FREE_WEEK_MAX, FREE_WEEK_BASE + Math.max(0, friends)), v: FREE_VERSIONS };
}
