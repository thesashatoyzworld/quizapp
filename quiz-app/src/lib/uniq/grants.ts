// Server-only. Paid «Безлимит» in the Уникализатор: Danya takes the money by hand and grants
// N days through the Studio MCP (uniq_grant). Grants are rows in events:
//   type 'uniq_grant'  metadata {uid, untilMs, days, rub, by, note}
//   type 'uniq_revoke' metadata {uid, by, note?}
// Active grant = the latest grant for uid with untilMs > now and no revoke after it.
// telegram_id is filled too, so lookups by person use it; metadata.uid is the contract field.
import { prisma } from '@/lib/prisma';

import { pickActive, nextUntil, type Grant, type GrantEvent } from './grant-rules';
export * from './grant-rules';

type Row = { type: string; at: string; metadata: unknown };

async function eventsFor(uid: number): Promise<GrantEvent[]> {
  const rows = await prisma.$queryRaw<Row[]>`
    SELECT type, created_at::text AS at, metadata
      FROM events
     WHERE type IN ('uniq_grant', 'uniq_revoke') AND telegram_id = ${BigInt(uid)}
     ORDER BY created_at DESC
     LIMIT 50`;
  return rows.map((r) => ({ type: r.type, at: r.at, meta: (r.metadata || {}) as never }) as GrantEvent);
}

export async function activeGrant(uid: number, nowMs: number = Date.now()): Promise<Grant | null> {
  return pickActive(await eventsFor(uid), nowMs);
}

/** Has this person ever had a grant (active or expired)? Used to allow replies to buyers. */
export async function hadGrant(uid: number): Promise<boolean> {
  const n = await prisma.event.count({ where: { type: 'uniq_grant', telegramId: BigInt(uid) } });
  return n > 0;
}

export async function writeGrant(uid: number, days: number, rub: number, by: string, note?: string | null): Promise<Grant> {
  const now = Date.now();
  const untilMs = nextUntil(await activeGrant(uid, now), days, now);
  const metadata = { uid, untilMs, days, rub, by, note: note || null };
  await prisma.event.create({ data: { type: 'uniq_grant', source: 'uniq', telegramId: BigInt(uid), metadata } });
  return { ...metadata, at: new Date(now).toISOString() };
}

export async function writeRevoke(uid: number, by: string, note?: string | null): Promise<void> {
  await prisma.event.create({ data: { type: 'uniq_revoke', source: 'uniq', telegramId: BigInt(uid), metadata: { uid, by, note: note || null } } });
}

export async function allGrantEvents(): Promise<(GrantEvent & { uid: number })[]> {
  const rows = await prisma.$queryRaw<(Row & { uid: string })[]>`
    SELECT type, created_at::text AS at, metadata, telegram_id::text AS uid
      FROM events
     WHERE type IN ('uniq_grant', 'uniq_revoke') AND telegram_id IS NOT NULL
     ORDER BY created_at DESC`;
  return rows.map((r) => ({ type: r.type, at: r.at, meta: (r.metadata || {}) as never, uid: Number(r.uid) }) as GrantEvent & { uid: number });
}
