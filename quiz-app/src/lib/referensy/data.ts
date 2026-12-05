import { prisma } from '@/lib/prisma';

export type RefGroup = { code: string; title: string; descr?: string; example?: string };
export type RefItem = { id: string; grp: string; source: string; link: string; vote: number | null };
export type RefSetView = { slug: string; title: string; intro: string; groups: RefGroup[]; items: RefItem[] };

export async function listRefSets(): Promise<{ slug: string; title: string }[]> {
  return prisma.adminRefSet.findMany({ orderBy: { updatedAt: 'desc' }, select: { slug: true, title: true } });
}

export async function getRefSet(slug: string): Promise<RefSetView | null> {
  const set = await prisma.adminRefSet.findUnique({ where: { slug } });
  if (!set) return null;
  const items = await prisma.adminRef.findMany({
    where: { setSlug: slug },
    orderBy: [{ grp: 'asc' }, { sort: 'asc' }],
    select: { id: true, grp: true, source: true, link: true, vote: true },
  });
  const groups = (Array.isArray(set.groups) ? set.groups : []) as RefGroup[];
  return { slug: set.slug, title: set.title, intro: set.intro, groups, items };
}

export async function setVote(id: string, vote: number | null): Promise<void> {
  const v = vote === 1 || vote === -1 ? vote : null;
  await prisma.adminRef.update({ where: { id }, data: { vote: v, votedAt: v === null ? null : new Date() } });
}

export async function getRefImage(id: string): Promise<{ img: Buffer; mime: string } | null> {
  const row = await prisma.adminRef.findUnique({ where: { id }, select: { img: true, mime: true } });
  return row ? { img: Buffer.from(row.img), mime: row.mime } : null;
}
