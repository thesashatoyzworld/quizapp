// CORS for the standalone Уникализатор page on https://uniq.thesashatoyz.com: it refreshes its token
// (GET /api/cabinet/uniq?refresh=1 with x-tg-init-data) and sends feedback (Bearer uniq token).
// No cookies cross origins: identity is the initData header or the signed uniq token.
export const UNIQ_PAGE_ORIGIN = 'https://uniq.thesashatoyz.com';

export function uniqCorsHeaders(origin: string | null, methods = 'GET, POST, OPTIONS'): Record<string, string> {
  if (origin !== UNIQ_PAGE_ORIGIN) return {};
  return {
    'Access-Control-Allow-Origin': UNIQ_PAGE_ORIGIN,
    'Access-Control-Allow-Methods': methods,
    'Access-Control-Allow-Headers': 'x-tg-init-data, authorization, content-type',
    'Access-Control-Max-Age': '600',
    Vary: 'Origin',
  };
}

/** Copies the CORS headers onto a response (no-op for other origins). */
export function withUniqCors<R extends { headers: Headers }>(origin: string | null, res: R): R {
  for (const [k, v] of Object.entries(uniqCorsHeaders(origin))) res.headers.set(k, v);
  return res;
}

export function uniqPreflight(origin: string | null, methods?: string): Response {
  return new Response(null, { status: 204, headers: uniqCorsHeaders(origin, methods) });
}
