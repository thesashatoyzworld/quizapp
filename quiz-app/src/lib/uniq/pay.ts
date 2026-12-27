// Server-only. Relay of a paid «Безлимит» order to the uniq server. Formats: ./pay-rules.ts.
import { uniqRelay } from './pay-rules';

const UNIQ_URL = () => process.env.UNIQ_URL || 'https://uniq.thesashatoyz.com';

export type RelayResult =
  | { ok: true; granted: boolean; held: string | null; untilMs: number | null; duplicate: boolean }
  | { ok: false; error: string };

/** POST the paid order to the uniq server; one retry. The server is idempotent by ref, so a retry is safe. */
export async function relayUniqPayment(p: { uid: string; rub: number; ref: string; plan: string }): Promise<RelayResult> {
  const secret = process.env.UNIQ_SECRET || '';
  if (!secret) return { ok: false, error: 'UNIQ_SECRET не настроен' };
  const { raw, signature } = uniqRelay(p, secret);
  let error = '';
  for (let attempt = 0; attempt < 2; attempt++) {
    if (attempt) await new Promise((r) => setTimeout(r, 1500));
    try {
      const res = await fetch(`${UNIQ_URL()}/api/pay/webhook`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Pay-Signature': signature },
        body: raw, cache: 'no-store', signal: AbortSignal.timeout(6000),
      });
      const data = (await res.json().catch(() => ({}))) as { untilMs?: number; duplicate?: boolean; granted?: boolean; held?: string; error?: string };
      if (res.ok) {
        return { ok: true, granted: data.granted !== false, held: data.held ?? null, untilMs: data.untilMs ?? null, duplicate: !!data.duplicate };
      }
      error = `${res.status}${data.error ? ` ${data.error}` : ''}`;
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    }
  }
  return { ok: false, error };
}
