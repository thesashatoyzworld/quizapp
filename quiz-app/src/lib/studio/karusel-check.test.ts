import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkDraft, cosine, coverVerdict, textVerdict, tfidf } from './karusel-check';

const DOCS = [
  'Охваты падают, когда текст повторяет старые карусели',
  'Старые карусели и охваты: почему текст повторяет сам себя',
  'Сильный донор даёт обложку, а тело отвечает на обещание',
  'Обложка короткая, тело отвечает на обещание донора',
  'Ёлка 2026 и новый год_план: охваты растут',
  'Текст повторяет старые карусели, охваты падают снова',
];
const NOW = new Date('2026-12-20T12:00:00Z');
const day = (n: number) => new Date(NOW.getTime() - n * 86_400_000).toISOString();
const corpus = DOCS.slice(0, 5).map((body, i) => ({ code: `C${i}`, ts: day(10 + i), cover: `обложка ${i}`, body }));

test('coverVerdict: up to 5 words short, 6 borderline, 7+ long', () => {
  assert.deepEqual(coverVerdict('рынку нечего покупать'), { words: 3, verdict: 'коротко' });
  assert.deepEqual(coverVerdict('я в 30 лет понял одну вещь'), { words: 7, verdict: 'длинно' });
  assert.equal(coverVerdict('раз два три четыре пять шесть').verdict, 'на грани');
  assert.equal(coverVerdict('раз, два - три! четыре пять').verdict, 'коротко');
});

test('tfidf + cosine reproduce sklearn TfidfVectorizer(ngram 1-2, min_df=2, max_df=0.5)', () => {
  const v = tfidf(DOCS);
  // python: cosine_similarity(TfidfVectorizer(...).fit_transform(DOCS))[-1]
  const expected = [0.937646, 0.79846, 0, 0, 0, 1];
  expected.forEach((e, i) => assert.ok(Math.abs(cosine(v[5], v[i]) - e) < 1e-6, `doc ${i}: ${cosine(v[5], v[i])} vs ${e}`));
});

test('checkDraft: top similar of the last 90 days, verdict by thresholds', () => {
  const r = checkDraft({ cover: 'охваты падают', body: DOCS[5] }, corpus, NOW);
  assert.equal(r.coverWords, 2);
  assert.equal(r.coverVerdict, 'коротко');
  assert.deepEqual(r.top.map((x) => [x.code, x.sim]), [['C0', 0.938], ['C1', 0.798]]);
  assert.equal(r.maxSim, 0.938);
  assert.equal(r.verdict, 'повтор');
});

test('checkDraft: rows older than 90 days or after now are not ranked, but still shape the vectorizer', () => {
  const old = corpus.map((r, i) => (i === 0 ? { ...r, ts: day(91) } : i === 1 ? { ...r, ts: day(-1) } : r));
  const r = checkDraft({ cover: 'x', body: DOCS[5] }, old, NOW);
  assert.deepEqual(r.top, []);
  assert.equal(r.maxSim, 0);
  assert.equal(r.verdict, 'новое');
});

test('checkDraft: no shared terms = 0; verdict thresholds 0.2 and 0.35', () => {
  assert.equal(checkDraft({ cover: 'a', body: 'совсем другое про тренировки' }, corpus, NOW).maxSim, 0);
  assert.equal(checkDraft({ cover: 'a', body: '' }, [], NOW).verdict, 'новое');
  assert.deepEqual([0, 0.199, 0.2, 0.349, 0.35, 1].map(textVerdict), ['новое', 'новое', 'похоже', 'похоже', 'повтор', 'повтор']);
});
