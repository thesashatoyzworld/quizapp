// Pure rules of the «Безлимит» payment through Sasha's Prodamus (no DB, no fetch): tested without env.
// The uniq server (Danya's repo, pay.js prodamusLink) builds the Prodamus link from its plans catalog with
// order_id uniq_<plan>_<tg>_<base36 ms> and urlNotification = our /api/prodamus-webhook. The webhook checks the
// Prodamus signature, records the sale and relays {uid, rub, ref, plan} to the uniq server POST /api/pay/webhook,
// signed X-Pay-Signature = hex HMAC-SHA256(raw body, UNIQ_SECRET). The uniq server checks the sum against the plan.
import { createHmac } from 'node:crypto';

export const UNIQ_PRODUCT_SLUG = 'uniq-bezlimit';
export const UNIQ_PRODUCT_NAME = 'Безлимит в Уникализаторе';

const ORDER_RE = /^uniq_([a-z0-9]{1,20})_(\d{3,15})_[0-9a-z]+$/;

/** {plan, uid} from uniq_<plan>_<tg>_<tail>, else null. */
export function parseUniqOrderId(orderId: unknown): { plan: string; uid: string } | null {
  if (typeof orderId !== 'string') return null;
  const m = ORDER_RE.exec(orderId);
  return m ? { plan: m[1], uid: m[2] } : null;
}

export const isUniqOrderId = (orderId: unknown): boolean => typeof orderId === 'string' && orderId.startsWith('uniq_');

/** Raw body + signature of the relay to the uniq server. days omitted: the server takes them from the plan. */
export function uniqRelay(p: { uid: string; rub: number; ref: string; plan: string }, secret: string): { raw: string; signature: string } {
  if (!secret) throw new Error('UNIQ_SECRET is not set');
  const raw = JSON.stringify({ uid: p.uid, rub: p.rub, ref: p.ref, plan: p.plan });
  return { raw, signature: createHmac('sha256', secret).update(raw).digest('hex') };
}
