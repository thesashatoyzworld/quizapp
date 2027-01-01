// «Залёты ниши»: behaviour and error events, one row in `events` each (type zalety_ev / zalety_error).
// The page sends UI events through POST /api/cabinet/zalety {ev, meta}; the server logs its own steps
// and failures here. /admin/zalety reads them, /api/cron-zalety-watch alerts Sasha on errors.

import { prisma } from '@/lib/prisma';

/** Events the page may send. Anything else is dropped, so a stray client cannot fill the table. */
export const UI_EVENTS = [
  'open',          // page opened with a niche (meta.src: pn = Monday message, ref, …)
  'picker',        // niche picker shown (meta.first)
  'niche_blocked', // tried to change the niche before nextChange
  'card_view',     // a reel card scrolled into view (meta.i: place in the person's carousel, pos: number in the bank, code)
  'card_next',     // «Следующий залёт →» under the card (meta.to: which card of the week it moves to)
  'week_end',      // the last card of the week reached: the «новые в понедельник» block shown (meta.count)
  'pick_open',     // «Разбор →» / the cover in the feed: the full breakdown opened (meta.pos, code)
  'speech_open',   // «Текст ролика» unfolded (meta.code)
  'prompt_copy',   // «Скопировать промпт» inside the breakdown (meta.code)
  'reel_open',     // «Смотреть рилс» or the cover (meta.pos, code)
  'ref_view',      // referral screen opened (meta.from: top | bottom | done)
  'ref_copy',      // «Скопировать ссылку»
  'ref_share',     // share button pressed
  'cta_view',      // offer seen (meta.offer)
  'cta_click',     // offer pressed (meta.offer)
  'week_switch',   // paid: archive week (meta.week)
  'sub_screen',    // subscribe screen shown
  'sub_click',     // «Подписаться на канал» pressed (the card after the one open hit)
  'sub_retry',     // «Я подписался» pressed
  'soon_view',     // a «скоро» tool opened (meta.f: insta | prodaj | karuseli)
  'soon_want',     // «Сообщить, когда запустим» (meta.f): notify these people at launch
  'js_error',      // window error / unhandled rejection (meta.msg)
  'api_error',     // a call to the cabinet failed (meta.status, path)
  'time',          // engaged time since the last ping (meta.ms): page on screen and a touch/scroll in the last 15 s
] as const;
export type UiEvent = (typeof UI_EVENTS)[number];

const clean = (meta: unknown): Record<string, string | number | boolean> => {
  const out: Record<string, string | number | boolean> = {};
  if (!meta || typeof meta !== 'object') return out;
  for (const [k, v] of Object.entries(meta as Record<string, unknown>).slice(0, 8)) {
    if (!/^[a-z_]{1,20}$/.test(k)) continue;
    if (typeof v === 'string') out[k] = v.slice(0, 300);
    else if (typeof v === 'number' && Number.isFinite(v)) out[k] = v;
    else if (typeof v === 'boolean') out[k] = v;
  }
  return out;
};

export async function logZ(telegramId: number | null, ev: string, meta: unknown = {}) {
  try {
    const isError = ev === 'js_error' || ev === 'api_error' || ev === 'server_error';
    await prisma.event.create({
      data: {
        type: isError ? 'zalety_error' : 'zalety_ev',
        source: 'zalety',
        telegramId: telegramId ? BigInt(telegramId) : null,
        metadata: { ev, ...clean(meta) },
      },
    });
  } catch (err) {
    console.error('[zalety] event failed:', err);
  }
}
