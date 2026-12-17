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


const clip = (s: string, n: number) => (s.length <= n ? s : s.slice(0, s.lastIndexOf(' ', n) > n / 2 ? s.lastIndexOf(' ', n) : n).replace(/[.,;:]$/, '') + '…');
const dm = (iso: string) => `${iso.slice(8, 10)}.${iso.slice(5, 7)}`;
const VERDICT: Record<string, string> = { kept: 'оставили', reverted: 'откатили', 'no-effect': 'без эффекта' };

// The agent's week for the Monday digest: measurements it closed, changes it made, what it is waiting for.
export async function agentWeek(esc: (s: string) => string, now = Date.now()) {
  const weekAgo = now - 7 * 86400e3;
  const all = await listJournal(50);
  const closed = all.filter((j: JournalEntry) => j.closedAt && Date.parse(j.closedAt) > weekAgo);
  const made = all.filter((j: JournalEntry) => Date.parse(j.at) > weekAgo);
  const waiting = all.filter((j: JournalEntry) => !j.verdict && !made.includes(j));
  const lines: string[] = [];
  for (const j of closed) lines.push(`✔︎ ${esc(clip(j.change, 200))}\n   итог: ${VERDICT[j.verdict ?? ''] ?? j.verdict}. ${esc(clip(j.result ?? '', 400))}`);
  for (const j of made) lines.push(`➕ ${dm(j.at)}: ${esc(clip(j.change, 260))}\n   смотрю: ${esc(clip(j.metric, 160))}, было: ${esc(clip(j.baseline, 200))}. Замер ${dm(j.checkAt)}`);
  for (const j of waiting) lines.push(`⏳ ${esc(clip(j.change, 160))}: замер ${dm(j.checkAt)}`);
  return lines.length ? ['🤖 <b>Агент за неделю</b>', ...lines].join('\n') : '🤖 Агент за неделю ничего не менял и не замерял.';
}
