import { NextRequest, NextResponse } from 'next/server';
import { getAdminSession } from '@/lib/admin-auth';
import { getRefImage } from '@/lib/referensy/data';

export const dynamic = 'force-dynamic';

/** ?id=… → картинка референса (хранится в базе, чужие картинки не кладём в публичный репозиторий). */
export async function GET(request: NextRequest) {
  if (!(await getAdminSession())) return new NextResponse('Unauthorized', { status: 401 });
  const row = await getRefImage(request.nextUrl.searchParams.get('id') ?? '');
  if (!row) return new NextResponse('not found', { status: 404 });
  return new NextResponse(new Uint8Array(row.img), {
    headers: { 'Content-Type': row.mime, 'Cache-Control': 'private, max-age=31536000, immutable' },
  });
}
