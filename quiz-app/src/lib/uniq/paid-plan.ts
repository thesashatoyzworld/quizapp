// Server-only. Limits of the paid «Безлимит», changeable by Danya (MCP uniq_set_plan) without a deploy.
// Stored as events type 'uniq_plan' metadata {d, v, by}; the latest row wins. Cached 60 s per instance.
import { prisma } from '@/lib/prisma';
import { PAID_PLAN_DEFAULT, clampPaidPlan, type PaidLimits } from './access';

let cache: { at: number; plan: PaidLimits } | null = null;
const TTL_MS = 60_000;

export async function paidLimits(): Promise<PaidLimits> {
  if (cache && Date.now() - cache.at < TTL_MS) return cache.plan;
  let plan: PaidLimits = PAID_PLAN_DEFAULT;
  try {
    const row = await prisma.event.findFirst({ where: { type: 'uniq_plan' }, orderBy: { createdAt: 'desc' }, select: { metadata: true } });
    if (row?.metadata) plan = clampPaidPlan(row.metadata as Partial<PaidLimits>);
  } catch (err) {
    console.error('[uniq] paid plan read failed:', err);
  }
  cache = { at: Date.now(), plan };
  return plan;
}

export async function savePaidLimits(next: Partial<PaidLimits>, by: string): Promise<PaidLimits> {
  const plan = clampPaidPlan({ ...(await paidLimits()), ...next });
  await prisma.event.create({ data: { type: 'uniq_plan', source: 'uniq', metadata: { ...plan, by } } });
  cache = { at: Date.now(), plan };
  return plan;
}
