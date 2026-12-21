// Cover of a picked reel, stored by the bank on sync (Instagram CDN links expire in days).
import { coverJpeg } from '@/lib/zalety/store';

export const runtime = 'nodejs';

export async function GET(_req: Request, { params }: { params: Promise<{ code: string }> }) {
  const { code } = await params;
  const jpeg = await coverJpeg(code).catch(() => null);
  if (!jpeg) return new Response('not found', { status: 404 });
  return new Response(new Uint8Array(jpeg), {
    headers: { 'Content-Type': 'image/jpeg', 'Cache-Control': 'public, max-age=604800, immutable' },
  });
}
