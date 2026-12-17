// Reading the agent's journal (events type zalety_journal). Writes go through /api/zalety-agent/journal.
import { prisma } from '@/lib/prisma';

export const JOURNAL_TYPE = 'zalety_journal';

export type JournalEntry = {
  id: string; at: string; noticed: string; hypothesis: string; change: string; pr: string | null;
  metric: string; baseline: string; checkAt: string; result: string | null; verdict: string | null; closedAt: string | null;
};

export async function listJournal(limit = 50): Promise<JournalEntry[]> {
  const rows = await prisma.event.findMany({ where: { type: JOURNAL_TYPE }, orderBy: { createdAt: 'desc' }, take: limit });
  return rows.map((r: { id: string; createdAt: Date; metadata: unknown }) => ({ ...(r.metadata as Omit<JournalEntry, 'id' | 'at'>), id: r.id, at: r.createdAt.toISOString() }));
}
