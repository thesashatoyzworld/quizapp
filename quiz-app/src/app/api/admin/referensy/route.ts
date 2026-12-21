import { NextRequest, NextResponse } from 'next/server';
import { getAdminSession } from '@/lib/admin-auth';
import { setVote } from '@/lib/referensy/data';

export const dynamic = 'force-dynamic';

/** { id, vote: 1 | -1 | null } — отметка референса. */
export async function POST(request: NextRequest) {
  if (!(await getAdminSession())) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const body = (await request.json().catch(() => null)) as { id?: string; vote?: number | null } | null;
  if (!body?.id) return NextResponse.json({ error: 'нет id' }, { status: 400 });
  try {
    await setVote(body.id, body.vote ?? null);
    return NextResponse.json({ ok: true });
  } catch (error) {
    console.error('[Admin Referensy]', error);
    return NextResponse.json({ error: String(error) }, { status: 500 });
  }
}
