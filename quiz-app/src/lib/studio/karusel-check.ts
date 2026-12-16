// Check of a carousel draft before it goes to Sasha (analysis 16.12): carousels with a short cover and a text
// that doesn't repeat our own carousels of the last 90 days broke out to non-followers 2-3 times more often.
// Similarity reproduces sklearn TfidfVectorizer(ngram_range=(1, 2), min_df=2, max_df=0.5, token_pattern
// r'(?u)\b\w\w+\b') + cosine, the way the analysis measured it. Pure: no database.

export interface OurText {
  code: string;
  ts: string | Date;
  cover: string;
  body: string;
}

export type CoverVerdict = 'коротко' | 'на грани' | 'длинно';
export type TextVerdict = 'новое' | 'похоже' | 'повтор';

export interface DraftCheck {
  coverWords: number;
  coverVerdict: CoverVerdict;
  top: { code: string; ts: string; cover: string; sim: number }[];
  maxSim: number;
  verdict: TextVerdict;
}

const WINDOW_MS = 90 * 86_400_000;
// Python's unicode \w is letters, numbers and the underscore.
const WORD = /[\p{L}\p{N}_]+/gu;
const TOKEN = /[\p{L}\p{N}_]{2,}/gu;

export function coverVerdict(cover: string): { words: number; verdict: CoverVerdict } {
  const words = (cover.match(WORD) ?? []).length;
  return { words, verdict: words <= 5 ? 'коротко' : words === 6 ? 'на грани' : 'длинно' };
}

/** Unigrams and bigrams of lowercased tokens of 2+ word characters (sklearn's word analyzer). */
function terms(text: string): string[] {
  const t = text.toLowerCase().match(TOKEN) ?? [];
  return [...t, ...t.slice(1).map((w, i) => `${t[i]} ${w}`)];
}

/** L2-normalized tf-idf vectors over docs: min_df=2, max_df=0.5, smooth idf = ln((1+n)/(1+df)) + 1. */
export function tfidf(docs: string[]): Map<string, number>[] {
  const counts = docs.map((d) => {
    const c = new Map<string, number>();
    for (const w of terms(d)) c.set(w, (c.get(w) ?? 0) + 1);
    return c;
  });
  const df = new Map<string, number>();
  for (const c of counts) for (const w of c.keys()) df.set(w, (df.get(w) ?? 0) + 1);
  const n = docs.length;
  const idf = new Map<string, number>();
  for (const [w, k] of df) if (k >= 2 && k <= 0.5 * n) idf.set(w, Math.log((1 + n) / (1 + k)) + 1);
  return counts.map((c) => {
    const v = new Map<string, number>();
    for (const [w, k] of c) {
      const i = idf.get(w);
      if (i) v.set(w, k * i);
    }
    const norm = Math.sqrt([...v.values()].reduce((s, x) => s + x * x, 0));
    if (norm) for (const [w, x] of v) v.set(w, x / norm);
    return v;
  });
}

export function cosine(a: Map<string, number>, b: Map<string, number>): number {
  const [small, big] = a.size <= b.size ? [a, b] : [b, a];
  let s = 0;
  for (const [w, x] of small) s += x * (big.get(w) ?? 0);
  return s;
}

export const textVerdict = (sim: number): TextVerdict => (sim < 0.2 ? 'новое' : sim < 0.35 ? 'похоже' : 'повтор');

const iso = (ts: string | Date) => new Date(ts).toISOString();

/** Cover length and the 3 closest of our carousels published within 90 days before now (vectorizer fit on the whole corpus + draft). */
export function checkDraft(draft: { cover: string; body: string }, corpus: OurText[], now: Date = new Date()): DraftCheck {
  const { words, verdict: cv } = coverVerdict(draft.cover);
  const vecs = tfidf([...corpus.map((r) => r.body), draft.body]);
  const me = vecs[corpus.length];
  const top = corpus
    .map((r, i) => ({ r, i, age: now.getTime() - new Date(r.ts).getTime() }))
    .filter(({ age }) => age >= 0 && age <= WINDOW_MS)
    .map(({ r, i }) => ({ code: r.code, ts: iso(r.ts), cover: r.cover, sim: Math.round(cosine(me, vecs[i]) * 1000) / 1000 }))
    .filter((x) => x.sim > 0)
    .sort((a, b) => b.sim - a.sim)
    .slice(0, 3);
  const maxSim = top[0]?.sim ?? 0;
  return { coverWords: words, coverVerdict: cv, top, maxSim, verdict: textVerdict(maxSim) };
}
