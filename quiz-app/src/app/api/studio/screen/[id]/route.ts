// Screenshot of a library entry («Истории и пруфы»). Studio session (cookie) or
// the personal key in ?key= (so an MCP client can fetch the link it was given).
// ?dl=1 → download with the original file name.

import { NextRequest, NextResponse } from 'next/server';
import { actorForKey } from '@/lib/studio/keys';
import { currentActor, getScreen } from '@/lib/studio/store';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const actor = (await currentActor()) ?? actorForKey(req.nextUrl.searchParams.get('key'));
  if (!actor) return new NextResponse(null, { status: 401 });
  const { id } = await params;
  const img = await getScreen(actor, id);
  if (!img) return new NextResponse(null, { status: 404 });
  const dl = req.nextUrl.searchParams.get('dl') === '1';
  return new NextResponse(Buffer.from(img.data), {
    headers: {
      'content-type': img.mime,
      'cache-control': 'private, max-age=86400',
      'content-disposition': `${dl ? 'attachment' : 'inline'}; filename*=UTF-8''${encodeURIComponent(img.name)}`,
    },
  });
}
