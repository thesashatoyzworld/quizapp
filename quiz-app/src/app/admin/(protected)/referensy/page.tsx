import { getRefSet, listRefSets } from '@/lib/referensy/data';
import ReferensyClient from './ReferensyClient';

export const dynamic = 'force-dynamic';

type PageProps = { searchParams: Promise<{ s?: string }> };

export default async function ReferensyPage({ searchParams }: PageProps) {
  const sp = await searchParams;
  const sets = await listRefSets();
  const slug = sp.s ?? sets[0]?.slug;
  const set = slug ? await getRefSet(slug) : null;
  if (!set) return <p style={{ opacity: 0.6 }}>Наборов референсов пока нет.</p>;
  return <ReferensyClient sets={sets} initial={set} />;
}
