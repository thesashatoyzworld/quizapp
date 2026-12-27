// Server-only. Free plan settings of the Уникализатор, changeable by Danya (MCP uniq_set_free_plan)
// without a deploy. Stored as events type 'uniq_free_plan' metadata {perWeek, versions, friendBonus,
// friendCap, requireChannel, by}; the latest row wins. Cached 60 s per instance.
import { prisma } from '@/lib/prisma';
import { FREE_PLAN_DEFAULT, clampFreePlan, type FreePlan } from './access';

let cache: { at: number; plan: FreePlan } | null = null;
const TTL_MS = 60_000;

export async function freePlan(): Promise<FreePlan> {
  if (cache && Date.now() - cache.at < TTL_MS) return cache.plan;
  let plan: FreePlan = FREE_PLAN_DEFAULT;
  try {
    const row = await prisma.event.findFirst({ where: { type: 'uniq_free_plan' }, orderBy: { createdAt: 'desc' }, select: { metadata: true } });
    if (row?.metadata) plan = clampFreePlan(row.metadata as Partial<FreePlan>);
  } catch (err) {
    console.error('[uniq] free plan read failed:', err);
  }
  cache = { at: Date.now(), plan };
  return plan;
}

export async function saveFreePlan(next: Partial<FreePlan>, by: string): Promise<FreePlan> {
  const plan = clampFreePlan({ ...(await freePlan()), ...next });
  await prisma.event.create({ data: { type: 'uniq_free_plan', source: 'uniq', metadata: { ...plan, by } } });
  cache = { at: Date.now(), plan };
  return plan;
}
