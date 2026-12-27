// «Первоисточники» for carousels: whole workshop and course texts, Telegram channel
// posts and our own published carousels (for the repeat check). Read-only here;
// the table is filled by GSD-BRAND clients/sasha/studio-sources/sync (see README there).
// Rows are big (a workshop is ~30k chars), so they live outside studio_library,
// which is loaded whole on every call.

import { prisma } from '@/lib/prisma';
import { StudioError } from '@/lib/studio/store';

export type SourceKind = 'urok' | 'tg' | 'karusel';
export const SOURCE_KINDS: SourceKind[] = ['urok', 'tg', 'karusel'];

interface Row { kind: string; code: string; title: string; date: Date | null; body: string; meta: Record<string, unknown> }

const day = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : null);

/** A window of text around the first hit, so the model sees why it matched. */
function snippet(body: string, q: string, width = 220): string {
  const i = q ? body.toLowerCase().indexOf(q.toLowerCase()) : -1;
  const from = i < 0 ? 0 : Math.max(0, i - width / 2);
  const s = body.slice(from, from + width).replace(/\s+/g, ' ').trim();
  return (from > 0 ? '…' : '') + s + (from + width < body.length ? '…' : '');
}

/** Words of the query must all appear (title or body), any order. */
export async function searchSources(opts: { query?: string; kind?: SourceKind; limit?: number }) {
  const words = (opts.query ?? '').toLowerCase().split(/\s+/).filter((w) => w.length > 1).slice(0, 6);
  const limit = Math.max(1, Math.min(opts.limit ?? 15, 50));
  const rows = await prisma.$queryRaw<Row[]>`
    SELECT kind, code, title, date, body, meta FROM studio_sources
    WHERE (${opts.kind ?? null}::text IS NULL OR kind = ${opts.kind ?? null})
    ORDER BY date DESC NULLS LAST`;
  const hits = rows.filter((r) => {
    const t = `${r.title}\n${r.body}`.toLowerCase();
    return words.every((w) => t.includes(w));
  });
  return {
    total: hits.length,
    sources: hits.slice(0, limit).map((r) => ({
      code: r.code, kind: r.kind, title: r.title, date: day(r.date), chars: r.body.length, snippet: snippet(r.body, words[0] ?? ''),
    })),
  };
}

/** Whole text. Long ones come in parts: offset/next_offset in characters. */
export async function getSource(code: string, offset = 0, size = 40_000) {
  const rows = await prisma.$queryRaw<Row[]>`SELECT kind, code, title, date, body, meta FROM studio_sources WHERE code = ${code} LIMIT 1`;
  const r = rows[0];
  if (!r) throw new StudioError('первоисточник не найден: проверь code через search_sources');
  const part = r.body.slice(offset, offset + size);
  const next = offset + size < r.body.length ? offset + size : null;
  return { code: r.code, kind: r.kind, title: r.title, date: day(r.date), meta: r.meta, chars: r.body.length, offset, next_offset: next, text: part };
}

/** Our carousels for the repeat check: one short line each, newest first. */
export async function nashiKaruseli(opts: { query?: string; limit?: number }) {
  const words = (opts.query ?? '').toLowerCase().split(/\s+/).filter((w) => w.length > 1).slice(0, 6);
  const rows = await prisma.$queryRaw<Row[]>`
    SELECT kind, code, title, date, body, meta FROM studio_sources WHERE kind = 'karusel' ORDER BY date DESC NULLS LAST`;
  const hits = rows.filter((r) => {
    const t = `${r.title}\n${String(r.meta.mysl ?? '')}`.toLowerCase();
    return words.every((w) => t.includes(w));
  });
  const limit = Math.max(1, Math.min(opts.limit ?? 300, 400));
  // One compact line each: 200 carousels as objects were ~80k chars, too much for a small context.
  const n = (v: unknown) => (typeof v === 'number' ? v.toFixed(2).replace(/0$/, '') : '—');
  return {
    total: hits.length,
    format: 'дата | обложка | главная мысль | x (залёт от 2) | своим (понравилась от 1,4) | code',
    karuseli: hits.slice(0, limit).map((r) =>
      `${day(r.date)} | ${r.title} | ${String(r.meta.mysl ?? '—')} | ${n(r.meta.x)}${r.meta.zalet ? ' залёт' : ''} | ${n(r.meta.svoim)} | ${r.code}`),
  };
}
