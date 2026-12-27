// Client-safe. The cabinet /uniq is an opener: after the gate it hands the person to the standalone
// page on uniq.thesashatoyz.com (Danya's repo) with the token and context in the URL hash:
//   https://uniq.thesashatoyz.com/#t=<token>&ctx=<base64url(JSON)>&<original hash: tgWebAppData…>
// The hash never reaches a server. tgWebApp* params are kept so telegram-web-app.js on the new
// page still sees the Mini App launch params.

export const UNIQ_PAGE_URL = 'https://uniq.thesashatoyz.com/';

export type OpenerCtx = {
  free: boolean;
  plan: unknown;
  ref: unknown;
  /** Old cabinet-side pick; the uniq page now picks from bought (web/src/offers.ts). */
  offer: string | null;
  bought?: { uroven: number; potok: boolean; r360: boolean } | null;
  freePlan?: unknown;
  max: number;
  name: string | null;
  src: string | null;
  cta: string | null;
  seller: string;
  as?: 'free';
  until?: number | null;
};

/** base64url of UTF-8 JSON, same in browsers and node (btoa + TextEncoder are in both). */
export function b64uJson(v: unknown): string {
  const bytes = new TextEncoder().encode(JSON.stringify(v));
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export type TgLaunch = { initData?: string; version?: string; platform?: string; themeParams?: unknown } | null | undefined;

/**
 * Original hash params (without t/ctx), plus the Mini App launch params rebuilt from the
 * WebApp object when telegram-web-app.js has already dropped them from the hash.
 */
export function forwardHash(hash: string, tg?: TgLaunch): string {
  const p = new URLSearchParams(hash.replace(/^#/, ''));
  p.delete('t');
  p.delete('ctx');
  if (!p.get('tgWebAppData') && tg?.initData) {
    p.set('tgWebAppData', tg.initData);
    if (tg.version && !p.get('tgWebAppVersion')) p.set('tgWebAppVersion', tg.version);
    if (tg.platform && !p.get('tgWebAppPlatform')) p.set('tgWebAppPlatform', tg.platform);
    if (tg.themeParams && !p.get('tgWebAppThemeParams')) p.set('tgWebAppThemeParams', JSON.stringify(tg.themeParams));
  }
  return p.toString();
}

export function buildOpenerUrl(token: string, ctx: OpenerCtx, hash: string, tg?: TgLaunch, base: string = UNIQ_PAGE_URL): string {
  const rest = forwardHash(hash, tg);
  return `${base}#t=${encodeURIComponent(token)}&ctx=${b64uJson(ctx)}${rest ? `&${rest}` : ''}`;
}
