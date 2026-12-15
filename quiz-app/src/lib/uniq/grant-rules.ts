// Pure rules for paid «Безлимит» grants (no DB, unit-tested). Storage lives in grants.ts.

export type Grant = { uid: number; untilMs: number; days: number; rub: number; by: string; note?: string | null; at: string };
export type GrantEvent =
  | { type: 'uniq_grant'; at: string; meta: { uid: number | string; untilMs: number; days: number; rub: number; by: string; note?: string | null } }
  | { type: 'uniq_revoke'; at: string; meta: { uid: number | string; by: string; note?: string | null } };

export const DAY_MS = 864e5;
export const GRANT_DAYS_MAX = 366;
export const GRANT_RUB_MAX = 100_000;

/**
 * Pure: the active grant among one person's events. `at` is created_at as text
 * ("YYYY-MM-DD HH:MM:SS..."), which sorts lexicographically.
 */
export function pickActive(events: GrantEvent[], nowMs: number = Date.now()): Grant | null {
  const sorted = [...events].sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
  for (const e of sorted) {
    if (e.type === 'uniq_revoke') return null;
    if (Number(e.meta.untilMs) > nowMs) {
      return { uid: Number(e.meta.uid), untilMs: Number(e.meta.untilMs), days: Number(e.meta.days) || 0, rub: Number(e.meta.rub) || 0, by: String(e.meta.by || ''), note: e.meta.note ?? null, at: e.at };
    }
  }
  return null;
}

/** Pure: a new grant extends the current one instead of overlapping it. */
export function nextUntil(current: Grant | null, days: number, nowMs: number = Date.now()): number {
  const from = current && current.untilMs > nowMs ? current.untilMs : nowMs;
  return from + days * DAY_MS;
}

export type PaidRow = { uid: number; untilMs: number; active: boolean; revoked: boolean; rubTotal: number; grants: number; lastAt: string; by: string; note: string | null };

/** Pure: per person summary of grants and revokes, newest first. */
export function summarize(events: (GrantEvent & { uid: number })[], nowMs: number = Date.now()): PaidRow[] {
  const by = new Map<number, (GrantEvent & { uid: number })[]>();
  for (const e of events) by.set(e.uid, [...(by.get(e.uid) || []), e]);
  const out: PaidRow[] = [];
  for (const [uid, evs] of by) {
    const grants = evs.filter((e) => e.type === 'uniq_grant') as Extract<GrantEvent, { type: 'uniq_grant' }>[];
    if (!grants.length) continue;
    const last = [...grants].sort((a, b) => (a.at < b.at ? 1 : -1))[0];
    const lastRevoke = evs.filter((e) => e.type === 'uniq_revoke').sort((a, b) => (a.at < b.at ? 1 : -1))[0];
    const active = pickActive(evs, nowMs);
    out.push({
      uid,
      untilMs: Math.max(...grants.map((g) => Number(g.meta.untilMs) || 0)),
      active: !!active,
      revoked: !!lastRevoke && lastRevoke.at > last.at,
      rubTotal: grants.reduce((s, g) => s + (Number(g.meta.rub) || 0), 0),
      grants: grants.length,
      lastAt: last.at,
      by: String(last.meta.by || ''),
      note: last.meta.note ?? null,
    });
  }
  return out.sort((a, b) => (a.lastAt < b.lastAt ? 1 : -1));
}
