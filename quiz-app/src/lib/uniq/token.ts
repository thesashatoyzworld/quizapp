// Server-only: the secret never reaches the browser. Do not import from 'use client' files.
//
// Token for the Уникализатор VPS (uniq.thesashatoyz.com). Format is fixed by the VPS:
//   base64url(JSON.stringify({uid, name?, exp})) + "." + base64url(HMAC_SHA256(payloadPart, UNIQ_SECRET))
// where payloadPart is the base64url string itself and exp is unix seconds.

import { createHmac, timingSafeEqual } from 'node:crypto';

export const UNIQ_TOKEN_TTL_S = 2 * 60 * 60;

// plan: limits the VPS enforces, w videos per rolling 7 days (0 = unlimited) and v versions per video.
// d videos per rolling 24 h (absent = no daily cap), p = 1 priority queue. adm = 1 only on MCP admin tokens.
export type UniqTokenPlan = { w: number; v: number; d?: number; p?: 1 };
export type UniqPayload = { uid: string; name?: string; plan?: UniqTokenPlan; adm?: 1; exp: number };

const b64u = (buf: Buffer | string) => Buffer.from(buf).toString('base64url');

export function signUniqToken(
  user: { uid: string | number; name?: string; plan?: UniqTokenPlan },
  secret: string,
  nowS: number = Math.floor(Date.now() / 1000),
): string {
  if (!secret) throw new Error('UNIQ_SECRET is not set');
  const payload: UniqPayload = { uid: String(user.uid), exp: nowS + UNIQ_TOKEN_TTL_S };
  if (user.name) payload.name = user.name;
  if (user.plan) payload.plan = user.plan;
  const p = b64u(JSON.stringify(payload));
  return `${p}.${b64u(createHmac('sha256', secret).update(p).digest())}`;
}

/** Short-lived admin token for the VPS admin API (GET /api/admin/stats): {uid:"mcp", adm:1, exp}. */
export function signUniqAdminToken(secret: string, nowS: number = Math.floor(Date.now() / 1000), ttlS = 300): string {
  if (!secret) throw new Error('UNIQ_SECRET is not set');
  const p = b64u(JSON.stringify({ uid: 'mcp', adm: 1, exp: nowS + ttlS }));
  return `${p}.${b64u(createHmac('sha256', secret).update(p).digest())}`;
}

/** Mirror of the VPS check. Used by tests; returns null on any problem. */
export function verifyUniqToken(
  token: string,
  secret: string,
  nowS: number = Math.floor(Date.now() / 1000),
): UniqPayload | null {
  if (!token || !secret) return null;
  const [p, s, extra] = token.split('.');
  if (!p || !s || extra !== undefined) return null;
  const want = createHmac('sha256', secret).update(p).digest();
  const got = Buffer.from(s, 'base64url');
  if (got.length !== want.length || !timingSafeEqual(got, want)) return null;
  let data: UniqPayload;
  try { data = JSON.parse(Buffer.from(p, 'base64url').toString('utf8')); } catch { return null; }
  if (!data || typeof data.uid !== 'string' || !data.uid) return null;
  if (!(Number(data.exp) > nowS)) return null;
  return data;
}
