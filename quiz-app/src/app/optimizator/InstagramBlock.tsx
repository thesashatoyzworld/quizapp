'use client';

import { useCallback, useEffect, useState } from 'react';

// «Instagram» block of the optimizator (tariffs 2 and 3): connect the account via
// Meta once, then the server reads the student's own reels stats.

type Media = {
  id: string; caption: string; permalink: string | null; timestamp: string; mediaType?: string; productType: string | null;
  insights: { views?: number; reach?: number; saved?: number; shares?: number };
};
type Data = { allowed?: boolean; connected?: boolean; expired?: boolean; username?: string | null; media?: Media[]; error?: string };
type TgLink = { Telegram?: { WebApp?: { initData?: string; openLink?: (url: string) => void } } };

const REASON: Record<string, string> = {
  denied: 'Вход в Instagram отменён.',
  no_account: 'Не нашёл профессиональный аккаунт Instagram. Переключи аккаунт на «Автор» или «Бизнес» и выбери его при входе.',
  tier: 'Подключение открыто на тарифах 2 и 3.',
  login: 'Сначала войди в кабинет через Telegram.',
};

const num = (v?: number) => (typeof v === 'number' ? v.toLocaleString('ru-RU') : '·');
const day = (iso: string) => new Date(iso).toLocaleDateString('ru-RU', { day: 'numeric', month: 'short' });
const title = (m: Media) => (m.caption.split('\n').map((l) => l.trim()).find(Boolean) || 'Без подписи').slice(0, 60);

type Kind = 'reels' | 'carousels';
const isKind = (m: Media, k: Kind) => (k === 'reels' ? m.productType === 'REELS' : m.mediaType === 'CAROUSEL_ALBUM');
const median = (xs: number[]) => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const h = s.length >> 1;
  return s.length % 2 ? s[h] : (s[h - 1] + s[h]) / 2;
};
const OUTLIER = 3;
const roundNice = (v: number) => (v >= 1000 ? Math.round(v / 100) * 100 : v >= 100 ? Math.round(v / 10) * 10 : Math.round(v));
const per1k = (part?: number, views?: number) => (views ? ((part ?? 0) / views) * 1000 : 0);
const ratioLabel = (r: number) => `×${r >= 10 ? Math.round(r) : r.toFixed(1).replace('.', ',')}`;

/** Posts with zero views (hidden, archived, not yet counted) say nothing about the author and are left out. */
function analyse(media: Media[], kind: Kind) {
  const list = media.filter((m) => isKind(m, kind));
  const live = list.filter((m) => (m.insights.views ?? 0) > 0);
  const usual = median(live.map((m) => m.insights.views ?? 0));
  const usualSaved = median(live.map((m) => m.insights.saved ?? 0));
  const ratio = (m: Media) => (usual ? (m.insights.views ?? 0) / usual : 0);
  const hits = live.filter((m) => ratio(m) >= OUTLIER).sort((a, b) => ratio(b) - ratio(a)).slice(0, 3);
  // Saves and shares per 1000 views, among posts that got at least half of the usual reach.
  const fair = live.filter((m) => (m.insights.views ?? 0) >= usual / 2);
  const best = (k: 'saved' | 'shares') => [...fair].sort((a, b) => per1k(b.insights[k], b.insights.views) - per1k(a.insights[k], a.insights.views))[0];
  const topSaved = best('saved');
  const topShared = best('shares');
  return { list, live, usual, usualSaved, ratio, hits, topSaved, topShared };
}

export default function InstagramBlock({ initData }: { initData: string }) {
  const [data, setData] = useState<Data | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [kind, setKind] = useState<Kind>('reels');

  const headers = useCallback((): Record<string, string> => (initData ? { 'x-tg-init-data': initData } : {}), [initData]);

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/cabinet/instagram', { headers: headers(), credentials: 'same-origin', cache: 'no-store' });
      setData(await res.json());
    } catch { setData({ allowed: true, connected: false, error: 'Не получилось загрузить Instagram.' }); }
  }, [headers]);

  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    const ig = q.get('ig');
    if (ig) {
      setNote(ig === 'connected' ? 'Instagram подключён.' : REASON[q.get('reason') || ''] || 'Не получилось подключить Instagram. Попробуй ещё раз.');
      q.delete('ig'); q.delete('reason');
      window.history.replaceState(null, '', `/optimizator${q.toString() ? `?${q}` : ''}`);
    }
    load();
    // In Telegram the Meta login opens in the outside browser: refresh on return.
    const onFocus = () => { if (document.visibilityState === 'visible') load(); };
    document.addEventListener('visibilitychange', onFocus);
    return () => document.removeEventListener('visibilitychange', onFocus);
  }, [load]);

  async function connect() {
    setBusy(true);
    try {
      const res = await fetch('/api/cabinet/instagram/connect?json=1', { headers: headers(), credentials: 'same-origin' });
      const r = await res.json();
      if (!r.url) { setNote(REASON[r.error] || 'Не получилось начать подключение.'); return; }
      const tg = (window as unknown as TgLink).Telegram?.WebApp;
      if (tg?.initData && tg.openLink) tg.openLink(r.url);
      else window.location.href = r.url;
    } catch { setNote('Связь оборвалась. Попробуй ещё раз.'); } finally { setBusy(false); }
  }

  async function disconnect() {
    if (!window.confirm('Отключить Instagram? Доступ и сохранённые данные удалятся.')) return;
    setBusy(true);
    try {
      await fetch('/api/cabinet/instagram', { method: 'DELETE', headers: headers(), credentials: 'same-origin' });
      setNote('Instagram отключён. Чтобы убрать доступ совсем, удали приложение SASHA TOYZ Stats в настройках Instagram или Facebook.');
      await load();
    } finally { setBusy(false); }
  }

  if (!data?.allowed) return null;
  const media = data.media || [];
  const a = analyse(media, kind);
  const hasCarousels = media.some((m) => isKind(m, 'carousels'));
  const noun = kind === 'reels' ? 'рилс' : 'карусель';
  const usualWord = kind === 'reels' ? 'обычный' : 'обычная';
  const picks = [
    a.topSaved && { label: 'Больше всего сохраняют', m: a.topSaved, v: per1k(a.topSaved.insights.saved, a.topSaved.insights.views), what: 'сохранений' },
    a.topShared && { label: 'Больше всего пересылают', m: a.topShared, v: per1k(a.topShared.insights.shares, a.topShared.insights.views), what: 'репостов' },
  ].filter(Boolean) as { label: string; m: Media; v: number; what: string }[];
  const link = (m: Media) => (m.permalink ? <a href={m.permalink} target="_blank" rel="noopener noreferrer">{title(m)}</a> : title(m));

  return (
    <section className="op-card ig-card">
      <div className="ig-head">
        <h2 className="op-h2">Instagram</h2>
        {data.connected && <span className="ig-user">@{data.username || 'аккаунт'}</span>}
      </div>
      {note && <p className="op-p ig-note">{note}</p>}

      {!data.connected && (
        <>
          <p className="op-p">
            {data.expired ? 'Доступ к Instagram закончился. Подключи заново, чтобы снова видеть цифры.' :
              'Подключи свой Instagram, и здесь появятся просмотры, охват, сохранения и репосты твоих рилсов. Только чтение, публиковать ничего не будем.'}
          </p>
          <div className="op-row">
            <button type="button" className="op-copy op-copy-primary" onClick={connect} disabled={busy}>
              {busy ? 'Открываю…' : 'Подключить Instagram'}
            </button>
          </div>
        </>
      )}

      {data.connected && (
        <>
          {data.error && <div className="op-error">{data.error}</div>}
          {hasCarousels && (
            <div className="ig-tabs" role="tablist">
              <button type="button" role="tab" aria-selected={kind === 'reels'} className={kind === 'reels' ? 'on' : ''} onClick={() => setKind('reels')}>Рилсы</button>
              <button type="button" role="tab" aria-selected={kind === 'carousels'} className={kind === 'carousels' ? 'on' : ''} onClick={() => setKind('carousels')}>Карусели</button>
            </div>
          )}

          {a.live.length >= 3 && (
            <div className="ig-sum">
              <p className="ig-usual">
                Твой {usualWord} {noun}: <b>~{num(roundNice(a.usual))}</b> просмотров, <b>{num(roundNice(a.usualSaved))}</b> сохранений.
                <span> Залёт = в {OUTLIER}+ раза больше.</span>
              </p>

              {a.hits.length > 0 ? (
                <div className="ig-hits">
                  <div className="ig-label">Твои залёты</div>
                  {a.hits.map((m) => (
                    <div key={m.id} className="ig-hit">
                      <span className="ig-x">{ratioLabel(a.ratio(m))}</span>
                      <span className="ig-hit-t">{link(m)}<span className="ig-date">{day(m.timestamp)} · {num(m.insights.views)} просмотров</span></span>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="op-p op-muted">Залётов среди последних публикаций нет: {kind === 'reels' ? 'ни один рилс не набрал' : 'ни одна карусель не набрала'} в {OUTLIER} раза больше обычного.</p>
              )}

              {picks.length > 0 && (
                <div className="ig-picks">
                  {picks.map((p) => (
                    <div key={p.label} className="ig-pick">
                      <div className="ig-label">{p.label}</div>
                      <div className="ig-pick-t">{link(p.m)}</div>
                      <div className="ig-date">{p.v.toFixed(1).replace('.', ',')} {p.what} на 1000 просмотров</div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {a.list.length > 0 ? (
            <div className="ig-scroll">
              <table className="ig-table">
                <thead>
                  <tr><th>{kind === 'reels' ? 'Рилс' : 'Карусель'}</th><th>Просм.</th><th>Охват</th><th>Сохр.</th><th>Репосты</th></tr>
                </thead>
                <tbody>
                  {a.list.map((m) => {
                    const r = a.ratio(m);
                    const hit = r >= OUTLIER;
                    return (
                      <tr key={m.id} className={hit ? 'ig-row-hit' : (m.insights.views ?? 0) === 0 ? 'ig-row-zero' : ''}>
                        <td className="ig-reel">
                          <span className="ig-date">{day(m.timestamp)}{hit && <b className="ig-x-s">{ratioLabel(r)}</b>}</span>
                          {link(m)}
                        </td>
                        <td>{num(m.insights.views)}</td>
                        <td>{num(m.insights.reach)}</td>
                        <td>{num(m.insights.saved)}</td>
                        <td>{num(m.insights.shares)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ) : !data.error && <p className="op-p op-muted">{kind === 'reels' ? 'Рилсов' : 'Каруселей'} среди последних публикаций пока нет.</p>}
          <div className="op-row">
            <button type="button" className="op-copy" onClick={disconnect} disabled={busy}>Отключить</button>
          </div>
        </>
      )}

      <style>{`
        .ig-head { display: flex; align-items: baseline; justify-content: space-between; gap: 10px; }
        .ig-head .op-h2 { margin: 0; }
        .ig-user { font-size: 13px; font-weight: 700; color: var(--op-accent); }
        .ig-note { color: var(--op-muted); }
        .ig-scroll { overflow-x: auto; margin-top: 12px; }
        .ig-table { width: 100%; border-collapse: collapse; font-size: 13px; }
        .ig-table th { text-align: right; font-size: 11.5px; font-weight: 700; color: var(--op-muted); padding: 0 0 6px 8px; white-space: nowrap; }
        .ig-table th:first-child { text-align: left; padding-left: 0; }
        .ig-table td { text-align: right; padding: 8px 0 8px 8px; border-top: 1px solid var(--op-line); font-variant-numeric: tabular-nums; white-space: nowrap; }
        .ig-table td.ig-reel { text-align: left; padding-left: 0; white-space: normal; min-width: 140px; line-height: 1.35; }
        .ig-reel a { color: var(--op-text); text-decoration: none; }
        .ig-reel a:hover { color: var(--op-accent); }
        .ig-date { display: block; font-size: 11.5px; color: var(--op-muted); }
        .ig-tabs { display: inline-flex; gap: 4px; margin-top: 12px; padding: 3px; border-radius: 10px; background: var(--op-line); }
        .ig-tabs button { border: 0; background: transparent; padding: 6px 12px; border-radius: 8px; font: inherit; font-size: 13px; font-weight: 600; color: var(--op-muted); cursor: pointer; }
        .ig-tabs button.on { background: var(--op-surface); color: var(--op-text); box-shadow: 0 1px 2px rgba(0,0,0,.08); }
        .ig-sum { margin-top: 14px; display: grid; gap: 14px; }
        .ig-usual { margin: 0; font-size: 13.5px; line-height: 1.45; color: var(--op-text); }
        .ig-usual span { color: var(--op-muted); }
        .ig-label { font-size: 11.5px; font-weight: 700; letter-spacing: .02em; text-transform: uppercase; color: var(--op-muted); margin-bottom: 6px; }
        .ig-hits { display: grid; gap: 8px; }
        .ig-hit { display: grid; grid-template-columns: 56px 1fr; gap: 10px; align-items: center; }
        .ig-x { display: inline-flex; justify-content: center; padding: 5px 0; border-radius: 8px; background: var(--op-accent); color: #fff; font-weight: 800; font-size: 14px; font-variant-numeric: tabular-nums; }
        .ig-hit-t, .ig-pick-t { font-size: 13.5px; line-height: 1.35; }
        .ig-hit-t a, .ig-pick-t a { color: var(--op-text); text-decoration: none; }
        .ig-hit-t a:hover, .ig-pick-t a:hover { color: var(--op-accent); }
        .ig-picks { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
        .ig-pick { padding: 10px 12px; border: 1px solid var(--op-line); border-radius: 10px; }
        @media (max-width: 420px) { .ig-picks { grid-template-columns: 1fr; } }
        .ig-x-s { margin-left: 6px; color: var(--op-accent); font-weight: 800; }
        .ig-row-hit td { background: var(--op-accent-soft); }
        .ig-row-zero td { color: var(--op-muted); }
      `}</style>
    </section>
  );
}
