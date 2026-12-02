// Bank of donors → «Залёты ниши». Every Monday bank-donorov niche_judge.py posts the top-3 of each
// niche with covers (base64 jpeg) using Sasha's studio key; the server never gets database credentials.
//
//   POST { week: 'YYYY-MM-DD', niches: [{ id, title, picks: [...] }], covers: { code: base64 } }
//   Authorization: Bearer <Sasha's studio key>

import { actorForKey, keyFromRequest } from '@/lib/studio/keys';
import { syncZalety, ZaletyError, type SyncBody } from '@/lib/zalety/store';
import { logZ } from '@/lib/zalety/track';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

export async function POST(request: Request) {
  if (actorForKey(keyFromRequest(request.url, request.headers.get('authorization'))) !== 'sasha') {
    return Response.json({ error: 'Unauthorized' }, { status: 401 });
  }
  const body = (await request.json().catch(() => null)) as SyncBody | null;
  if (!body || typeof body !== 'object') return Response.json({ error: 'нужен JSON' }, { status: 400 });
  try {
    return Response.json({ ok: true, ...(await syncZalety(body)) });
  } catch (e) {
    if (e instanceof ZaletyError) {
      await logZ(null, 'server_error', { where: 'sync', msg: e.message });
      return Response.json({ error: e.message }, { status: 400 });
    }
    console.error('[zalety sync]', e instanceof Error ? e.message : e);
    await logZ(null, 'server_error', { where: 'sync', msg: String((e as Error)?.message || e) });
    return Response.json({ error: 'внутренняя ошибка' }, { status: 500 });
  }
}
