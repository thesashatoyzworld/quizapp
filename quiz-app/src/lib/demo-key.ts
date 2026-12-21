import crypto from 'node:crypto';

// Preview-only demo key: lets the owner look at closed cabinet sections on a
// Vercel preview domain, where Telegram login does not work. Only the SHA-256
// of the key lives in code. In production (VERCEL_ENV = production) it never
// opens anything.

const DEMO_KEY_SHA256 = 'ecbf8d42fe5a5e5256902d36e05aa869ae23bba413372091b76e266b58680cfa';

export function demoKeyOk(key: string | null): boolean {
  if (process.env.VERCEL_ENV === 'production') return false;
  if (process.env.VERCEL_ENV !== 'preview' && process.env.NODE_ENV === 'production') return false;
  if (!key) return false;
  const got = crypto.createHash('sha256').update(key).digest();
  const want = Buffer.from(DEMO_KEY_SHA256, 'hex');
  return got.length === want.length && crypto.timingSafeEqual(got, want);
}
