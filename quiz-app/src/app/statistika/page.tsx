'use client';

import { Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { waitForTelegramWebApp } from '@/lib/telegram-ready';

// «Моя статистика»: ученик т2/т3 подключает свой Instagram (Meta, только чтение)
// и видит свои цифры: обычный уровень, залёты (×3 к своей медиане), что сохраняют
// и пересылают, все последние публикации. Данные: /api/cabinet/instagram.

type Ins = { views?: number; reach?: number; saved?: number; shares?: number };
type Media = {
  id: string; caption: string; permalink: string | null; timestamp: string;
  mediaType?: string; productType: string | null; thumb?: string | null; insights: Ins;
};
type Data = {
  identified?: boolean; allowed?: boolean; connected?: boolean; expired?: boolean;
  username?: string | null; followers?: number | null; picture?: string | null;
  media?: Media[]; error?: string;
};
type Kind = 'reels' | 'carousels';
type TgLink = { Telegram?: { WebApp?: { initData?: string; openLink?: (url: string) => void } } };

const OUTLIER = 3;
const BOT_URL = 'https://t.me/testtoyzbot';

const REASON: Record<string, string> = {
  denied: 'Вход в Instagram отменён.',
  no_account: 'Не нашёл профессиональный аккаунт Instagram. Переключи аккаунт на «Автор» или «Бизнес» и выбери его при входе.',
  tier: 'Подключение открыто на тарифах 2 и 3.',
  login: 'Сначала войди в кабинет через Telegram.',
};

const fmt = (v?: number | null) => (typeof v === 'number' ? v.toLocaleString('ru-RU') : '·');
const nice = (v: number) => (v >= 1000 ? Math.round(v / 100) * 100 : v >= 100 ? Math.round(v / 10) * 10 : Math.round(v));
const day = (iso: string) => new Date(iso).toLocaleDateString('ru-RU', { day: 'numeric', month: 'short' }).replace('.', '');
const title = (m: Media) => (m.caption.split('\n').map((l) => l.trim()).find(Boolean) || 'Без подписи').slice(0, 90);
const per1k = (part?: number, views?: number) => (views ? ((part ?? 0) / views) * 1000 : 0);
const times = (r: number) => `×${r >= 10 ? Math.round(r) : r.toFixed(1).replace('.', ',')}`;
const isKind = (m: Media, k: Kind) => (k === 'reels' ? m.productType === 'REELS' : m.mediaType === 'CAROUSEL_ALBUM');
const median = (xs: number[]) => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const h = s.length >> 1;
  return s.length % 2 ? s[h] : (s[h - 1] + s[h]) / 2;
};
const plural = (n: number, one: string, few: string, many: string) => {
  const a = Math.abs(n) % 100, b = a % 10;
  return a > 10 && a < 20 ? many : b > 1 && b < 5 ? few : b === 1 ? one : many;
};

/** Zero-view posts (hidden, archived, not counted yet) say nothing about the author: left out of the usual level. */
function analyse(media: Media[], kind: Kind) {
  const list = media.filter((m) => isKind(m, kind));
  const live = list.filter((m) => (m.insights.views ?? 0) > 0);
  const usual = median(live.map((m) => m.insights.views ?? 0));
  const usualSaved = median(live.map((m) => m.insights.saved ?? 0));
  const ratio = (m: Media) => (usual ? (m.insights.views ?? 0) / usual : 0);
  const hits = live.filter((m) => ratio(m) >= OUTLIER).sort((a, b) => ratio(b) - ratio(a)).slice(0, 6);
  const fair = live.filter((m) => (m.insights.views ?? 0) >= usual / 2);
  const best = (k: 'saved' | 'shares') =>
    [...fair].sort((a, b) => per1k(b.insights[k], b.insights.views) - per1k(a.insights[k], a.insights.views))[0];
  return { list, live, usual, usualSaved, ratio, hits, topSaved: best('saved'), topShared: best('shares') };
}

function Thumb({ m, className }: { m: Media; className: string }) {
  const [broken, setBroken] = useState(false);
  if (!m.thumb || broken) return <span className={`${className} st-thumb-empty`} aria-hidden />;
  // eslint-disable-next-line @next/next/no-img-element
  return <img className={className} src={m.thumb} alt="" loading="lazy" referrerPolicy="no-referrer" onError={() => setBroken(true)} />;
}

function Out({ m, children, className }: { m: Media; children: React.ReactNode; className: string }) {
  return m.permalink
    ? <a className={className} href={m.permalink} target="_blank" rel="noopener noreferrer">{children}</a>
    : <div className={className}>{children}</div>;
}

function Inner() {
  const [data, setData] = useState<Data | null>(null);
  const [kind, setKind] = useState<Kind>('reels');
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const initData = useRef('');

  const headers = useCallback((): Record<string, string> => (initData.current ? { 'x-tg-init-data': initData.current } : {}), []);

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/cabinet/instagram', { headers: headers(), credentials: 'same-origin', cache: 'no-store' });
      setData(await res.json());
    } catch { setData({ identified: true, allowed: true, connected: false, error: 'Не получилось загрузить Instagram. Обнови страницу.' }); }
  }, [headers]);

  useEffect(() => {
    let stop = false;
    (async () => {
      const q = new URLSearchParams(window.location.search);
      const ig = q.get('ig');
      if (ig) {
        setNote(ig === 'connected' ? null : REASON[q.get('reason') || ''] || 'Не получилось подключить Instagram. Попробуй ещё раз.');
        window.history.replaceState(null, '', '/statistika');
      }
      const tg = await waitForTelegramWebApp();
      if (stop) return;
      if (tg) { try { tg.ready(); tg.expand(); } catch { /* noop */ } }
      initData.current = typeof tg?.initData === 'string' ? tg.initData : '';
      await load();
    })();
    // In Telegram the Meta login opens in the outside browser: refresh on return.
    const onFocus = () => { if (document.visibilityState === 'visible' && !stop) load(); };
    document.addEventListener('visibilitychange', onFocus);
    return () => { stop = true; document.removeEventListener('visibilitychange', onFocus); };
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

  const media = data?.media || [];
  const a = analyse(media, kind);
  const hasCarousels = media.some((m) => isKind(m, 'carousels'));
  const isReels = kind === 'reels';

  return (
    <main className="st-wrap">
      <link rel="preconnect" href="https://fonts.googleapis.com" />
      <link href="https://fonts.googleapis.com/css2?family=Archivo:wght@700;800;900&family=Manrope:wght@400;500;600;700;800&subset=cyrillic,latin&display=swap" rel="stylesheet" />

      <header className="st-top">
        <a className="st-back" href="/cabinet">‹ Кабинет</a>
        <h1 className="st-h1">Моя статистика</h1>
        {data?.connected && (
          <div className="st-who">
            {data.picture
              // eslint-disable-next-line @next/next/no-img-element
              ? <img className="st-ava" src={data.picture} alt="" referrerPolicy="no-referrer" />
              : <span className="st-ava st-thumb-empty" aria-hidden />}
            <span className="st-user">@{data.username || 'аккаунт'}</span>
            {typeof data.followers === 'number' && (
              <span className="st-fol">{fmt(data.followers)} {plural(data.followers, 'подписчик', 'подписчика', 'подписчиков')}</span>
            )}
          </div>
        )}
      </header>

      {note && <p className="st-note">{note}</p>}

      {!data && (
        <div className="st-skel" aria-busy="true" aria-label="Загружаю цифры">
          <span /><span /><span />
        </div>
      )}

      {data && !data.identified && (
        <section className="st-empty">
          <p>Статистика открывается из кабинета в Telegram.</p>
          <a className="st-btn" href={BOT_URL}>Открыть бота</a>
        </section>
      )}

      {data?.identified && !data.allowed && (
        <section className="st-empty"><p>Подключение Instagram открыто на тарифах 2 и 3.</p></section>
      )}

      {data?.allowed && !data.connected && (
        <section className="st-empty">
          <p>
            {data.expired ? 'Доступ к Instagram закончился. Подключи заново, чтобы снова видеть цифры.'
              : 'Подключи свой Instagram: покажу твой обычный уровень, залёты и что у тебя сохраняют и пересылают. Только чтение, публиковать ничего не будем.'}
          </p>
          <button type="button" className="st-btn" onClick={connect} disabled={busy}>{busy ? 'Открываю…' : 'Подключить Instagram'}</button>
          {data.error && <p className="st-err">{data.error}</p>}
        </section>
      )}

      {data?.connected && (
        <>
          {hasCarousels && (
            <div className="st-seg-bar">
              <div className="st-seg" role="tablist" aria-label="Тип публикаций">
                <button type="button" role="tab" aria-selected={isReels} onClick={() => setKind('reels')}>Рилсы</button>
                <button type="button" role="tab" aria-selected={!isReels} onClick={() => setKind('carousels')}>Карусели</button>
              </div>
            </div>
          )}

          {data.error && <p className="st-err">{data.error}</p>}

          {a.live.length >= 3 ? (
            <section className="st-usual">
              <p className="st-usual-line">
                {isReels ? 'Твой обычный рилс' : 'Твоя обычная карусель'} набирает <b>{fmt(nice(a.usual))}</b> просмотров
                и <b>{fmt(nice(a.usualSaved))}</b> {plural(nice(a.usualSaved), 'сохранение', 'сохранения', 'сохранений')}.
              </p>
              <p className="st-usual-sub">Залёт: от {fmt(nice(a.usual * OUTLIER))} просмотров, это в {OUTLIER} раза больше обычного.</p>
            </section>
          ) : a.list.length > 0 ? (
            <p className="st-muted">Пока мало {isReels ? 'рилсов' : 'каруселей'}, чтобы посчитать твой обычный уровень.</p>
          ) : null}

          {a.live.length >= 3 && (
            <section className="st-sec">
              <h2 className="st-h2">Залёты{a.hits.length > 0 && <span className="st-count">{a.hits.length}</span>}</h2>
              {a.hits.length > 0 ? (
                <div className={`st-hits ${isReels ? 'is-reels' : 'is-car'}`}>
                  {a.hits.map((m) => (
                    <Out key={m.id} m={m} className="st-hit">
                      <span className="st-hit-img">
                        <Thumb m={m} className="st-hit-pic" />
                        <span className="st-x">{times(a.ratio(m))}</span>
                      </span>
                      <span className="st-hit-t">{title(m)}</span>
                      <span className="st-hit-m">{fmt(m.insights.views)} · {day(m.timestamp)}</span>
                    </Out>
                  ))}
                </div>
              ) : (
                <p className="st-muted">
                  Среди последних {isReels ? 'рилсов' : 'каруселей'} залётов нет: {isReels ? 'ни один не набрал' : 'ни одна не набрала'} в {OUTLIER} раза больше обычного.
                </p>
              )}
            </section>
          )}

          {a.live.length >= 3 && (a.topSaved || a.topShared) && (
            <section className="st-sec">
              <h2 className="st-h2">Что работает</h2>
              <div className="st-best">
                {[
                  a.topSaved && { k: 'Чаще всего сохраняют', m: a.topSaved, v: per1k(a.topSaved.insights.saved, a.topSaved.insights.views), u: 'сохранений' },
                  a.topShared && { k: 'Чаще всего пересылают', m: a.topShared, v: per1k(a.topShared.insights.shares, a.topShared.insights.views), u: 'репостов' },
                ].filter(Boolean).map((p) => {
                  const b = p as { k: string; m: Media; v: number; u: string };
                  return (
                    <Out key={b.k} m={b.m} className="st-best-row">
                      <Thumb m={b.m} className="st-best-pic" />
                      <span className="st-best-txt">
                        <span className="st-kicker">{b.k}</span>
                        <span className="st-best-t">{title(b.m)}</span>
                        <span className="st-best-v"><b>{b.v.toFixed(1).replace('.', ',')}</b> {b.u} на 1000 просмотров</span>
                      </span>
                    </Out>
                  );
                })}
              </div>
            </section>
          )}

          {a.list.length > 0 && (
            <section className="st-sec">
              <h2 className="st-h2">Все {isReels ? 'рилсы' : 'карусели'}<span className="st-count">{a.list.length}</span></h2>
              <ol className="st-list">
                {a.list.map((m) => {
                  const r = a.ratio(m);
                  const zero = (m.insights.views ?? 0) === 0;
                  const hit = r >= OUTLIER;
                  // Bar: the usual level sits at 25%, ×4 and more fill the track.
                  const w = Math.min(1, r / 4) * 100;
                  return (
                    <li key={m.id} className={`st-row${hit ? ' is-hit' : ''}${zero ? ' is-zero' : ''}`}>
                      <Out m={m} className="st-row-a">
                        <Thumb m={m} className="st-row-pic" />
                        <span className="st-row-main">
                          <span className="st-row-t">{title(m)}</span>
                          <span className="st-bar" aria-hidden><span className="st-bar-fill" style={{ width: `${w}%` }} /><span className="st-bar-usual" /></span>
                          <span className="st-row-m">
                            {day(m.timestamp)} · сохр. {fmt(m.insights.saved)} · реп. {fmt(m.insights.shares)}
                          </span>
                        </span>
                        <span className="st-row-v">
                          <b>{zero ? '0' : fmt(m.insights.views)}</b>
                          <small>{zero ? 'нет данных' : hit ? times(r) : 'просм.'}</small>
                        </span>
                      </Out>
                    </li>
                  );
                })}
              </ol>
              <p className="st-legend"><span className="st-legend-mark" /> отметка на полоске = твой обычный уровень</p>
            </section>
          )}

          <footer className="st-foot">
            <button type="button" className="st-link" onClick={disconnect} disabled={busy}>Отключить Instagram</button>
          </footer>
        </>
      )}

      <style>{CSS}</style>
    </main>
  );
}

export default function StatistikaPage() {
  return <Suspense fallback={null}><Inner /></Suspense>;
}

const CSS = `
  html, body { background: oklch(0.97 0.006 75) !important; height: auto !important; min-height: 100% !important; overflow-y: auto !important; position: static !important; }
  .st-wrap {
    --bg: oklch(0.97 0.006 75); --text: oklch(0.16 0.015 55); --muted: oklch(0.46 0.012 55);
    --faint: oklch(0.62 0.01 60); --accent: oklch(0.60 0.19 52); --accent-soft: oklch(0.93 0.04 52);
    --surface: oklch(0.995 0.002 75); --line: oklch(0.90 0.008 75); --track: oklch(0.92 0.008 75);
    max-width: 560px; margin: 0 auto; padding: 22px 16px 64px;
    font-family: 'Manrope', system-ui, sans-serif; color: var(--text); background: var(--bg); min-height: 100svh;
    font-variant-numeric: tabular-nums;
  }
  .st-wrap * { box-sizing: border-box; }
  .st-top { margin-bottom: 18px; }
  .st-back { display: inline-block; text-decoration: none; color: var(--muted); font-size: 13px; font-weight: 600; margin-bottom: 8px; }
  .st-back:hover { color: var(--accent); }
  .st-h1 { margin: 0; font-family: 'Archivo', system-ui, sans-serif; font-weight: 900; font-size: 28px; letter-spacing: -0.025em; line-height: 1.1; }
  .st-who { display: flex; align-items: center; gap: 8px; margin-top: 10px; font-size: 14px; }
  .st-ava { width: 26px; height: 26px; border-radius: 50%; object-fit: cover; flex: none; }
  .st-user { font-weight: 700; }
  .st-fol { color: var(--muted); }
  .st-fol::before { content: '·'; margin-right: 8px; color: var(--faint); }

  .st-note { margin: 0 0 14px; padding: 10px 12px; border-radius: 12px; background: var(--accent-soft); font-size: 13.5px; line-height: 1.45; }
  .st-err { color: oklch(0.52 0.18 28); font-size: 13.5px; margin: 10px 0 0; }
  .st-muted { color: var(--muted); font-size: 14px; line-height: 1.5; margin: 0; }

  .st-empty { padding: 20px 0; }
  .st-empty p { margin: 0 0 16px; font-size: 15px; line-height: 1.55; max-width: 44ch; }
  .st-btn {
    display: inline-flex; align-items: center; justify-content: center; min-height: 46px; padding: 0 20px;
    border: 0; border-radius: 12px; background: var(--accent); color: oklch(0.99 0.005 60);
    font: inherit; font-weight: 700; font-size: 15px; text-decoration: none; cursor: pointer;
    transition: transform .15s cubic-bezier(.22,1,.36,1), background .15s;
  }
  .st-btn:hover { background: oklch(0.56 0.19 52); }
  .st-btn:active { transform: scale(.98); }
  .st-btn:disabled { opacity: .6; cursor: default; }
  .st-btn:focus-visible, .st-seg button:focus-visible, .st-link:focus-visible, .st-wrap a:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }

  .st-skel { display: grid; gap: 12px; }
  .st-skel span { display: block; height: 56px; border-radius: 12px; background: var(--track); animation: st-pulse 1.2s ease-in-out infinite alternate; }
  .st-skel span:nth-child(2) { height: 180px; }
  @keyframes st-pulse { to { opacity: .45; } }

  .st-seg-bar { position: sticky; top: 0; z-index: 5; margin: 0 -16px 18px; padding: 8px 16px; background: var(--bg); }
  .st-seg { display: grid; grid-template-columns: 1fr 1fr; padding: 3px; border-radius: 12px; background: var(--track); }
  .st-seg button {
    min-height: 38px; border: 0; border-radius: 9px; background: transparent; color: var(--muted);
    font: inherit; font-size: 14px; font-weight: 700; cursor: pointer; transition: background .15s, color .15s;
  }
  .st-seg button[aria-selected='true'] { background: var(--surface); color: var(--text); box-shadow: 0 1px 2px oklch(0.2 0.02 55 / .1); }

  .st-usual { margin-bottom: 28px; }
  .st-usual-line { margin: 0; font-size: 19px; line-height: 1.4; font-weight: 500; letter-spacing: -0.01em; max-width: 30ch; }
  .st-usual-line b { font-weight: 800; }
  .st-usual-sub { margin: 8px 0 0; color: var(--muted); font-size: 13.5px; }

  .st-sec { margin-bottom: 30px; }
  .st-h2 { display: flex; align-items: baseline; gap: 8px; margin: 0 0 12px; font-family: 'Archivo', system-ui, sans-serif; font-weight: 800; font-size: 18px; letter-spacing: -0.01em; }
  .st-count { font-family: 'Manrope', system-ui, sans-serif; font-size: 13px; font-weight: 700; color: var(--faint); }

  .st-hits { display: grid; grid-auto-flow: column; gap: 10px; overflow-x: auto; scroll-snap-type: x mandatory; scroll-padding-inline: 16px; margin: 0 -16px; padding: 0 16px 4px; scrollbar-width: none; }
  .st-hits::-webkit-scrollbar { display: none; }
  .st-hits.is-reels { grid-auto-columns: 132px; }
  .st-hits.is-car { grid-auto-columns: 150px; }
  .st-hit { scroll-snap-align: start; display: grid; gap: 6px; align-content: start; text-decoration: none; color: inherit; }
  .st-hit-img { position: relative; display: block; border-radius: 12px; overflow: hidden; background: var(--track); box-shadow: inset 0 0 0 1px oklch(0.2 0.02 55 / .08); }
  .st-hit-img::after, .st-thumb-frame::after { content: ''; position: absolute; inset: 0; border-radius: inherit; box-shadow: inset 0 0 0 1px oklch(0.2 0.02 55 / .08); pointer-events: none; }
  .is-reels .st-hit-img { aspect-ratio: 9 / 16; }
  .is-car .st-hit-img { aspect-ratio: 4 / 5; }
  .st-hit-pic { width: 100%; height: 100%; object-fit: cover; display: block; transition: transform .25s cubic-bezier(.22,1,.36,1); }
  .st-hit:hover .st-hit-pic { transform: scale(1.03); }
  .st-x { position: absolute; left: 8px; top: 8px; padding: 3px 8px; border-radius: 8px; background: var(--accent); color: oklch(0.99 0.005 60); font-weight: 800; font-size: 15px; }
  .st-hit-t { font-size: 13px; line-height: 1.3; font-weight: 600; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
  .st-hit-m { font-size: 12px; color: var(--muted); }

  .st-best { display: grid; border-top: 1px solid var(--line); }
  .st-best-row { display: grid; grid-template-columns: 48px 1fr; gap: 12px; align-items: center; padding: 12px 0; border-bottom: 1px solid var(--line); text-decoration: none; color: inherit; }
  .st-best-pic { width: 48px; height: 60px; border-radius: 8px; object-fit: cover; display: block; background: var(--track); outline: 1px solid oklch(0.2 0.02 55 / .08); outline-offset: -1px; }
  .st-best-txt { display: grid; gap: 3px; min-width: 0; }
  .st-kicker { font-size: 12px; font-weight: 700; color: var(--muted); }
  .st-best-t { font-size: 14px; font-weight: 600; line-height: 1.3; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .st-best-v { font-size: 13px; color: var(--muted); }
  .st-best-v b { font-size: 15px; font-weight: 800; color: var(--accent); }

  .st-list { list-style: none; margin: 0; padding: 0; border-top: 1px solid var(--line); }
  .st-row { border-bottom: 1px solid var(--line); }
  .st-row-a { display: grid; grid-template-columns: 40px 1fr auto; gap: 12px; align-items: center; padding: 10px 0; text-decoration: none; color: inherit; }
  .st-row-a:hover .st-row-t { color: var(--accent); }
  .st-row-pic { width: 40px; height: 50px; border-radius: 7px; object-fit: cover; display: block; background: var(--track); outline: 1px solid oklch(0.2 0.02 55 / .08); outline-offset: -1px; }
  .st-thumb-empty { display: block; background: var(--track); }
  .st-row-main { display: grid; gap: 5px; min-width: 0; }
  .st-row-t { font-size: 14px; font-weight: 600; line-height: 1.25; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; transition: color .15s; }
  .st-bar { position: relative; display: block; height: 4px; border-radius: 2px; background: var(--track); }
  .st-bar-fill { position: absolute; inset: 0 auto 0 0; border-radius: 2px; background: var(--faint); }
  .is-hit .st-bar-fill { background: var(--accent); }
  .st-bar-usual { position: absolute; left: 25%; top: -3px; bottom: -3px; width: 2px; border-radius: 1px; background: var(--text); opacity: .55; }
  .st-row-m { font-size: 12px; color: var(--muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .st-row-v { display: grid; justify-items: end; min-width: 64px; }
  .st-row-v b { font-size: 16px; font-weight: 800; line-height: 1.15; }
  .st-row-v small { font-size: 11.5px; color: var(--muted); font-weight: 600; }
  .is-hit .st-row-v small { color: var(--accent); font-weight: 800; font-size: 12.5px; }
  .is-zero .st-row-t, .is-zero .st-row-v b { color: var(--faint); }
  .st-legend { display: flex; align-items: center; gap: 8px; margin: 10px 0 0; font-size: 12px; color: var(--muted); }
  .st-legend-mark { width: 2px; height: 10px; border-radius: 1px; background: var(--text); opacity: .55; }

  .st-foot { margin-top: 8px; padding-top: 18px; }
  .st-link { border: 0; background: none; padding: 6px 0; font: inherit; font-size: 13px; font-weight: 600; color: var(--muted); text-decoration: underline; text-underline-offset: 3px; cursor: pointer; }
  .st-link:hover { color: var(--text); }

  @media (min-width: 720px) {
    .st-wrap { padding-top: 40px; }
    .st-h1 { font-size: 34px; }
    .st-usual-line { font-size: 22px; }
    .st-hits { grid-auto-flow: row; overflow: visible; margin: 0; padding: 0; }
    .st-hits.is-reels { grid-template-columns: repeat(4, 1fr); }
    .st-hits.is-car { grid-template-columns: repeat(3, 1fr); }
    .st-hits.is-reels, .st-hits.is-car { grid-auto-columns: auto; }
  }
  @media (prefers-reduced-motion: reduce) {
    .st-wrap *, .st-wrap *::before { transition: none !important; animation: none !important; }
  }
`;
