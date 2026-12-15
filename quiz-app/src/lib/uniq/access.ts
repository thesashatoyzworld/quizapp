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
  if (n === null || n === undefined || n === '') return dflt;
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
export function uniqPlan(kind: 'course' | 'grant' | 'free', friends = 0, paid: PaidLimits = PAID_PLAN_DEFAULT, free: FreePlan = FREE_PLAN_DEFAULT): UniqPlan {
  if (kind === 'course') return { w: 0, v: 5, p: 1 };
  if (kind === 'grant') { const l = clampPaidPlan(paid); return { w: 0, v: l.v, d: l.d, p: 1 }; }
  const f = clampFreePlan(free);
  // w is never 0 here: 0 would mean «no weekly limit» on the VPS.
  return { w: f.perWeek + f.friendBonus * Math.min(f.friendCap, Math.max(0, friends)), v: f.versions };
}

/**
 * Free plan settings Danya can change (MCP uniq_set_free_plan): perWeek videos a week, versions per
 * video, friendBonus extra videos a week per counted friend, friendCap friends that count at most,
 * requireChannel = free users must follow the channel. Defaults are the plan as it was launched.
 */
export type FreePlan = { perWeek: number; versions: number; friendBonus: number; friendCap: number; requireChannel: boolean };
export const FREE_PLAN_DEFAULT: FreePlan = { perWeek: FREE_WEEK_BASE, versions: FREE_VERSIONS, friendBonus: 1, friendCap: FREE_WEEK_MAX - FREE_WEEK_BASE, requireChannel: true };
export const FREE_LIMITS = { perWeek: [1, 10], versions: [1, 5], friendBonus: [0, 3], friendCap: [0, 10] } as const;

export function clampFreePlan(p: Partial<FreePlan> | null | undefined): FreePlan {
  const d = FREE_PLAN_DEFAULT, L = FREE_LIMITS;
  return {
    perWeek: clampInt(p?.perWeek, L.perWeek[0], L.perWeek[1], d.perWeek),
    versions: clampInt(p?.versions, L.versions[0], L.versions[1], d.versions),
    friendBonus: clampInt(p?.friendBonus, L.friendBonus[0], L.friendBonus[1], d.friendBonus),
    friendCap: clampInt(p?.friendCap, L.friendCap[0], L.friendCap[1], d.friendCap),
    requireChannel: typeof p?.requireChannel === 'boolean' ? p.requireChannel : d.requireChannel,
  };
}

/** Most videos a week a free user can reach with friends. */
export const freeWeekMax = (f: FreePlan) => f.perWeek + f.friendBonus * f.friendCap;

/** Facts about what the person bought, for the offer on the uniq page (Danya picks the offer there). */
export type Bought = { uroven: number; potok: boolean; r360: boolean };
export const boughtFrom = (tiers: Record<string, number>): Bought => ({
  uroven: tiers.uroven ?? 0, potok: 'potok' in tiers, r360: tiers.bron360 !== undefined,
});
