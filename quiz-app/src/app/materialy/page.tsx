'use client';

import { Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { waitForTelegramWebApp } from '@/lib/telegram-ready';
import { trackSection, trackMaterial } from '@/lib/cabinet-track';
import { PARTS, type PartKey } from '@/content/materialy/parts';
import { momentHref } from '@/lib/materialy/moment';
import { TourBubble, TourSkip, TourStyles, TourToast, useTourToast } from '@/components/tour/Tour';
import {
  loadTourProgress, resetTourProgress, saveTourProgress, takeTourParam, type TourProgress,
} from '@/components/tour/progress';

// Раздел «Материалы». Первый экран открывает по одному: «Начни с этого»,
// 1-2 основных материала целиком под шаг человека в карте (урок, воркшоп,
// промпт, приложение; подбирает нейронка, куски созвонов сюда не идут),
// поиск своими словами (там куски записей остаются) и
// ссылка «Все материалы» на полный каталог по 8 частям метода 360
// (?view=all, чтобы кнопка «назад» возвращала на первый экран). Список и
// поиск приходят с сервера (/api/cabinet/materialy): приватных текстов в
// клиентском бандле нет.

interface Item {
  id: string;
  kind: string;
  title: string;
  note: string;
  parts: PartKey[];
  href: string;
  section: string;
  slug: string;
  locked: boolean;
  lockedNote: string;
  snippets?: Snip[];
}

/** кусок записи: s = секунда, на которую отматываем */
interface Snip { t?: string; s?: number; text: string }

/** материал под шаг: why = зачем он тебе; t/s = место внутри, если подборщик его дал */
interface Pick { id: string; why: string; t?: string; s?: number }

interface Need {
  hasRoadmap: boolean; step: string; query?: string; picks?: Pick[];
}

/** Разделы кабинета, которые умеют открываться на куске (?t=, ?q=). */
const MOMENT_SECTIONS = ['kurs', 'razbory', 'sozvony', 'neyronki'];

const BOT_URL = 'https://t.me/testtoyzbot';

// День 4 онбординга: три шага по настоящим элементам страницы.
// Нет подборки «Начни с этого» — первый шаг выпадает, остаётся «Шаг 1 из 2».
const TOUR_PAGE = 'materialy-day4';
type TourStep = 'pick' | 'search' | 'all';
const TOUR_TEXT: Record<TourStep, string> = {
  pick: 'Это главное под твой шаг из карты. Открой.',
  search: 'Если ищешь что-то своё, пиши своими словами: «не покупают», «страшно снимать».',
  all: 'Здесь всё остальное по тем же 8 частям, что в твоей карте. Загляни.',
};
const TOUR_DONE = '🎉 День 4 пройден';
/** Сколько карточек одного вида показываем в части каталога до «Показать ещё». */
const FOLD = 5;

const KIND_ORDER = ['урок', 'промпт', 'приложение', 'воркшоп', 'разбор', 'созвон'];
const KIND_GROUP: Record<string, string> = {
  'урок': 'Уроки', 'промпт': 'Промпты', 'приложение': 'Приложения',
  'воркшоп': 'Воркшопы', 'разбор': 'Разборы', 'созвон': 'Групповые созвоны',
};

function TelegramLoginButton() {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el || el.childElementCount > 0) return;
    const s = document.createElement('script');
    s.src = 'https://telegram.org/js/telegram-widget.js?22';
    s.async = true;
    s.setAttribute('data-telegram-login', 'testtoyzbot');
    s.setAttribute('data-size', 'large');
    s.setAttribute('data-radius', '10');
    s.setAttribute('data-auth-url', 'https://world.thesashatoyz.com/api/cabinet/auth-telegram');
    el.appendChild(s);
  }, []);
  return <div ref={ref} className="mt-tg-login" />;
}

function MaterialyInner() {
  const [state, setState] = useState<'load' | 'guest' | 'ok'>('load');
  const [items, setItems] = useState<Item[]>([]);
  const [need, setNeed] = useState<Need>({ hasRoadmap: false, step: '' });
  const [tgId, setTgId] = useState<number | null>(null);
  const [demo, setDemo] = useState(false);
  const [view, setView] = useState<'home' | 'all'>('home');
  const [openParts, setOpenParts] = useState<Set<PartKey>>(new Set());
  const [unfolded, setUnfolded] = useState<Set<string>>(new Set());
  const [q, setQ] = useState('');
  const [results, setResults] = useState<Item[] | null>(null);
  const [searching, setSearching] = useState(false);
  // Подписанный initData Mini App: сервер верит только ему или сессии-cookie.
  const initData = useRef('');
  const demoKey = useRef('');
  const authHeaders = () => (initData.current ? { 'x-tg-init-data': initData.current } : undefined);
  // Обучение: null = не идёт. hold = пауза после шага, чтобы увидеть тост и результат.
  const [tour, setTour] = useState<TourProgress | null>(null);
  const [tourHold, setTourHold] = useState(false);
  const [toast, showToast] = useTourToast();

  // Каталог живёт на ?view=all: системная «назад» возвращает на первый экран.
  useEffect(() => {
    const sync = () => setView(new URLSearchParams(window.location.search).get('view') === 'all' ? 'all' : 'home');
    sync();
    window.addEventListener('popstate', sync);
    return () => window.removeEventListener('popstate', sync);
  }, []);

  function goView(next: 'home' | 'all') {
    const url = new URL(window.location.href);
    if (next === 'all') {
      url.searchParams.set('view', 'all');
      window.history.pushState({ mtView: 'all' }, '', url);
    } else if ((window.history.state as { mtView?: string } | null)?.mtView === 'all') {
      // Пришли в каталог с первого экрана: обычный шаг назад по истории.
      window.history.back();
      return;
    } else {
      url.searchParams.delete('view');
      window.history.replaceState(null, '', url);
    }
    setView(next);
    window.scrollTo(0, 0);
  }

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const isDemo = params.get('demo') === '1';
    demoKey.current = isDemo ? params.get('key') ?? '' : '';
    setDemo(isDemo);
    // В демо обучение стартует само; ?tour=1 запускает, ?tour=reset начинает с нуля.
    const tp = takeTourParam();
    // «Шаг пройден», не показанный до ухода со страницы: покажем, когда она загрузится.
    let pendingToast = '';
    if (tp === 'reset') resetTourProgress(TOUR_PAGE);
    let prog = loadTourProgress(TOUR_PAGE);
    if (tp === '1' && prog?.finished) prog = null;
    if (!prog && (isDemo || tp)) prog = { done: [] };
    if (prog && !prog.finished) {
      if (prog.pendingToast) {
        pendingToast = prog.pendingToast;
        prog = { ...prog, pendingToast: undefined };
        saveTourProgress(TOUR_PAGE, prog);
      }
      setTour(prog);
    }
    let stop = false;
    (async () => {
      const tg = await waitForTelegramWebApp();
      if (stop) return;
      if (tg) { try { tg.ready(); tg.expand(); } catch { /* noop */ } }
      const id = tg?.initDataUnsafe?.user?.id ?? null;
      initData.current = typeof tg?.initData === 'string' ? tg.initData : '';
      setTgId(id);
      try {
        const qs = new URLSearchParams();
        if (isDemo) qs.set('demo', '1');
        if (demoKey.current) qs.set('key', demoKey.current);
        const res = await fetch(`/api/cabinet/materialy${qs.toString() ? `?${qs}` : ''}`, { headers: authHeaders() });
        const data = await res.json();
        if (stop) return;
        if (!data.identified) { setState('guest'); return; }
        setItems(data.items || []);
        setNeed(data.need);
        if (data.demoTg) setTgId(data.demoTg);
        setState('ok');
        if (pendingToast) showToast(pendingToast);
        trackSection('materialy', id);
      } catch {
        if (!stop) setState('guest');
      }
    })();
    return () => { stop = true; };
  }, [showToast]);

  // Поиск: ждём паузу в наборе, старый ответ не перетирает новый.
  useEffect(() => {
    const query = q.trim();
    if (query.length < 3) { setResults(null); setSearching(false); return; }
    setSearching(true);
    const ctrl = new AbortController();
    const t = setTimeout(async () => {
      try {
        const qs = new URLSearchParams({ q: query });
        if (demo) qs.set('demo', '1');
        if (demoKey.current) qs.set('key', demoKey.current);
        const res = await fetch(`/api/cabinet/materialy?${qs}`, { signal: ctrl.signal, headers: authHeaders() });
        const data = await res.json();
        setResults(data.results || []);
      } catch {
        // Отменённый запрос молчит: следующий уже в пути.
        if (ctrl.signal.aborted) return;
        setResults([]);
      }
      setSearching(false);
    }, 300);
    return () => { clearTimeout(t); ctrl.abort(); };
  }, [q, tgId, demo]);

  // «Начни с этого»: 1-2 материала, сервер уже отсеял закрытые по тарифу.
  const picks = useMemo(() => (need.picks ?? [])
    .map((p) => ({ it: items.find((x) => x.id === p.id), pick: p }))
    .filter((p): p is { it: Item; pick: Pick } => !!p.it && !p.it.locked)
    .slice(0, 2), [need, items]);

  const tourSteps: TourStep[] = picks.length > 0 ? ['pick', 'search', 'all'] : ['search', 'all'];
  const tourStep: TourStep | null = state === 'ok' && tour && !tour.finished
    ? tourSteps.find((s) => !tour.done.includes(s)) ?? null : null;
  const tourShow = tourStep && !tourHold && view === 'home' ? tourStep : null;

  /** Шаг сделан: тост, сохранить (до ухода со страницы), пауза перед следующим. */
  function tourComplete(step: TourStep) {
    if (!tour || tourStep !== step) return;
    const idx = tourSteps.indexOf(step);
    const last = idx === tourSteps.length - 1;
    const msg = last ? TOUR_DONE : `✅ Шаг ${idx + 1} из ${tourSteps.length} пройден`;
    const next: TourProgress = { done: [...tour.done, step], finished: last || undefined };
    // Если человек уходит по ссылке, тост покажем по возвращении.
    saveTourProgress(TOUR_PAGE, { ...next, pendingToast: last ? undefined : msg });
    // Остались на странице: тост уже показан, убираем его из «на потом».
    setTimeout(() => {
      const cur = loadTourProgress(TOUR_PAGE);
      if (cur?.pendingToast === msg) saveTourProgress(TOUR_PAGE, { ...cur, pendingToast: undefined });
    }, 2400);
    setTour(next);
    showToast(msg);
    trackMaterial('materialy', `tour-day4:${step}`, `Обучение, день 4: ${step}`, tgId);
    if (!last) {
      setTourHold(true);
      setTimeout(() => setTourHold(false), 2000);
    }
  }

  // Шаг 2 засчитан, когда по запросу пришли результаты; шаг 3, когда открыт каталог.
  const tourDoneNow: TourStep | null =
    tourStep === 'search' && !searching && !!results && results.length > 0 ? 'search'
      : tourStep === 'all' && view === 'all' ? 'all' : null;
  useEffect(() => {
    if (!tourDoneNow) return;
    const t = setTimeout(() => tourComplete(tourDoneNow), 0);
    return () => clearTimeout(t);
  });
  // Новый шаг: подводим экран к цели.
  useEffect(() => {
    if (!tourShow || tourShow === 'search') return;
    const t = setTimeout(() => {
      document.querySelector(`[data-tour="${tourShow}"]`)?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    }, 150);
    return () => clearTimeout(t);
  }, [tourShow]);

  /** Адрес материала, открытого на куске: время, слова запроса, откуда пришли. */
  function hrefAt(it: Item, snip?: Snip, from: 'search' | 'need' = 'search'): string {
    if (!snip || !MOMENT_SECTIONS.includes(it.section)) return it.href;
    const words = from === 'need' ? need.query ?? '' : q.trim();
    return momentHref(it.href, snip.s, words, from);
  }

  function open(it: Item, snip?: Snip, from: 'search' | 'need' = 'search') {
    if (it.locked || !it.href) return;
    const href = hrefAt(it, snip, from);
    trackMaterial('materialy', it.id, it.title, tgId);
    // Библиотека воркшопов живёт на своём домене и опознаёт по ?tg=; её открываем
    // в полном браузере, как в /dostup. Разделы кабинета — обычной навигацией.
    if (it.href.startsWith('http')) {
      const url = tgId ? `${it.href}${it.href.includes('?') ? '&' : '?'}tg=${tgId}` : it.href;
      const tgApp = (window as unknown as { Telegram?: { WebApp?: { openLink?: (u: string) => void } } }).Telegram?.WebApp;
      if (tgApp?.openLink) tgApp.openLink(url);
      else window.open(url, '_blank', 'noopener');
      return;
    }
    // Demo on a preview domain: Telegram login is not allowed there, so open the
    // material on the production cabinet, where the owner is signed in.
    if (demo && window.location.hostname !== 'world.thesashatoyz.com') {
      // Курс, разборы, созвоны, нейронки на превью открываются здесь же по
      // демо-ключу: так видно новый переход на кусок до выкатки в прод.
      if (demoKey.current && MOMENT_SECTIONS.includes(it.section)) {
        window.location.href = `${href}&preview=1&key=${encodeURIComponent(demoKey.current)}`;
        return;
      }
      window.open(`https://world.thesashatoyz.com${href}`, '_blank', 'noopener');
      return;
    }
    window.location.href = href;
  }

  const searchOn = q.trim().length >= 3;

  function toggle<T>(set: Set<T>, key: T, setter: (s: Set<T>) => void) {
    const next = new Set(set);
    if (next.has(key)) next.delete(key); else next.add(key);
    setter(next);
  }

  function Card({ it }: { it: Item }) {
    const snips = it.snippets ?? [];
    return (
      <div className={`mt-mat${it.locked ? ' mt-mat-locked' : ''}`}>
        <button type="button" className="mt-mat-main" onClick={() => open(it, snips[0])}
          disabled={it.locked} aria-label={it.locked ? `${it.title}, закрыто` : it.title}>
          <span className="mt-mat-top">
            <span className="mt-kind">{it.kind}</span>
          </span>
          <span className="mt-mat-row">
            <span className="mt-mat-body">
              <span className="mt-mat-title">{it.title}</span>
              <span className="mt-mat-note">{it.locked ? it.lockedNote : it.note}</span>
            </span>
            <span className="mt-mat-arr" aria-hidden>{it.locked ? '\u{1F512}' : '›'}</span>
          </span>
        </button>
        {!it.locked && snips.length > 0 && (
          <span className="mt-snips">
            {snips.map((s, i) => {
              const jump = s.s !== undefined && MOMENT_SECTIONS.includes(it.section);
              return (
                <a className="mt-snip" key={i} href={hrefAt(it, s)}
                  onClick={(e) => { e.preventDefault(); open(it, s); }}>
                  {s.t && <span className="mt-time">{jump ? `\u25B6 ${s.t}` : s.t}</span>}
                  {s.text}
                </a>
              );
            })}
          </span>
        )}
      </div>
    );
  }

  /** Материал под шаг: зачем он тебе крупно, что это за материал мелко. */
  function PickCard({ it, pick, spot }: { it: Item; pick: Pick; spot?: boolean }) {
    const at = pick.s !== undefined ? { t: pick.t, s: pick.s, text: '' } : undefined;
    return (
      <a className={`mt-pick${spot ? ' tour-spot' : ''}`} href={hrefAt(it, at, 'need')}
        data-tour={spot ? 'pick' : undefined}
        onClick={(e) => { e.preventDefault(); if (spot) tourComplete('pick'); open(it, at, 'need'); }}>
        {pick.why && <span className="mt-pick-why">{pick.why}</span>}
        <span className="mt-pick-src">
          <span className="mt-pick-kind">{it.kind}</span>
          <span className="mt-pick-title">{it.title}</span>
          <span className="mt-pick-arr" aria-hidden>›</span>
        </span>
        {it.note && <span className="mt-pick-note">{it.note}</span>}
      </a>
    );
  }

  function PartBlock({ partKey }: { partKey: PartKey }) {
    const part = PARTS.find((p) => p.key === partKey)!;
    const list = items.filter((it) => it.parts.includes(partKey));
    const expanded = openParts.has(partKey);
    const num = PARTS.indexOf(part) + 1;
    return (
      <section className="mt-part">
        <button type="button" className="mt-part-head" aria-expanded={expanded}
          onClick={() => toggle(openParts, partKey, setOpenParts)}>
          <span className="mt-part-num">{num}</span>
          <span className="mt-part-titles">
            <span className="mt-part-label">{part.label}</span>
            <span className="mt-part-meaning">{part.meaning}</span>
          </span>
          <span className="mt-part-count">{list.length}</span>
          <span className={`mt-chev${expanded ? ' mt-chev-open' : ''}`} aria-hidden>›</span>
        </button>
        {expanded && (
          <div className="mt-part-body">
            {KIND_ORDER.map((kind) => {
              const group = list.filter((it) => it.kind === kind);
              if (!group.length) return null;
              const key = `${partKey}:${kind}`;
              const shown = unfolded.has(key) ? group : group.slice(0, FOLD);
              return (
                <div className="mt-group" key={kind}>
                  <div className="mt-subhead">{KIND_GROUP[kind]}</div>
                  {shown.map((it) => <Card it={it} key={it.id} />)}
                  {group.length > FOLD && (
                    <button type="button" className="mt-more" onClick={() => toggle(unfolded, key, setUnfolded)}>
                      {unfolded.has(key) ? 'Свернуть' : `Показать ещё ${group.length - FOLD}`}
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>
    );
  }


  return (
    <main className="mt-wrap">
      <link rel="preconnect" href="https://fonts.googleapis.com" />
      <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="anonymous" />
      <link href="https://fonts.googleapis.com/css2?family=Archivo:wght@700;800;900&family=Manrope:wght@400;500;600;700&subset=cyrillic,latin&display=swap"
        rel="stylesheet" media="print"
        onLoad={(e) => { (e.currentTarget as HTMLLinkElement).media = 'all'; }} />
      <noscript>
        <link href="https://fonts.googleapis.com/css2?family=Archivo:wght@700;800;900&family=Manrope:wght@400;500;600;700&subset=cyrillic,latin&display=swap" rel="stylesheet" />
      </noscript>

      <header className="mt-top">
        {view === 'all' && state === 'ok' ? (
          <>
            <button type="button" className="mt-back" onClick={() => goView('home')}>‹ Назад</button>
            <div className="mt-brand">Все материалы</div>
            <div className="mt-sub">{items.length} материалов по 8 частям метода 360</div>
          </>
        ) : (
          <>
            <a className="mt-back" href="/dostup">‹ Кабинет</a>
            <div className="mt-brand">Материалы</div>
            <div className="mt-sub">Под твой шаг в карте</div>
            {state === 'ok' && need.hasRoadmap && need.step && (
              <div className="mt-step">Шаг: {need.step}</div>
            )}
          </>
        )}
      </header>

      {demo && state === 'ok' && view === 'home' && (
        <div className="mt-demo">Демо: карта выдуманная.</div>
      )}

      {state === 'load' && (
        <div className="mt-state"><div className="mt-spinner" /><p>Загрузка…</p></div>
      )}

      {state === 'guest' && (
        <div className="mt-card">
          <div className="mt-login-title">Вход в раздел</div>
          <div className="mt-login-sub">Материалы привязаны к твоему Telegram. Войди, и откроется всё, что есть на твоём тарифе.</div>
          <TelegramLoginButton />
          <a className="mt-login-alt" href={BOT_URL} target="_blank" rel="noopener noreferrer">Или открыть в боте →</a>
        </div>
      )}

      {state === 'ok' && view === 'all' && (
        <div className="mt-parts">
          {PARTS.map((p) => <PartBlock partKey={p.key} key={p.key} />)}
        </div>
      )}

      {state === 'ok' && view === 'home' && (
        <>
          {!searchOn && (
            !need.hasRoadmap ? (
              <div className="mt-note">Карта появится после интервью. Пока можно искать своими словами.</div>
            ) : picks.length > 0 ? (
              <>
                <div className="mt-search-label">Начни с этого</div>
                <div className="mt-picks">
                  {picks.map(({ it, pick }, i) => (
                    <PickCard it={it} pick={pick} key={it.id} spot={i === 0 && tourShow === 'pick'} />
                  ))}
                </div>
              </>
            ) : (
              <div className="mt-note">Подборка под твой шаг появится скоро.</div>
            )
          )}

          <div className="mt-search-label">Найди своими словами</div>
          <div className={`mt-search${tourShow === 'search' ? ' tour-ring' : ''}`}
            data-tour={tourShow === 'search' ? 'search' : undefined}>
            <span className="mt-search-icon" aria-hidden>⌕</span>
            <input className="mt-search-input" type="search" value={q} onChange={(e) => setQ(e.target.value)}
              placeholder="Например: «не покупают»" aria-label="Поиск по материалам"
              enterKeyHint="search" />
            {q && <button type="button" className="mt-search-clear" onClick={() => setQ('')} aria-label="Очистить">×</button>}
          </div>

          {searchOn && (
            <div className="mt-results">
              {searching && !results && <div className="mt-hint">Ищу…</div>}
              {results && results.length === 0 && !searching && (
                <div className="mt-hint">Ничего не нашлось. Попробуй сказать по-другому, или задай вопрос в сообществе.</div>
              )}
              {results?.map((it) => <Card it={it} key={it.id} />)}
            </div>
          )}

          <button type="button" className={`mt-all${tourShow === 'all' ? ' tour-spot' : ''}`}
            data-tour={tourShow === 'all' ? 'all' : undefined} onClick={() => goView('all')}>
            <span>Все материалы</span>
            <span className="mt-all-count">{items.length} →</span>
          </button>
        </>
      )}

      {tourShow && (
        <TourBubble target={tourShow}>
          Шаг {tourSteps.indexOf(tourShow) + 1} из {tourSteps.length}. {TOUR_TEXT[tourShow]}
        </TourBubble>
      )}
      {tourStep && !tourHold && (
        <TourSkip onSkip={() => {
          const next: TourProgress = { done: tour?.done ?? [], finished: true, skipped: true };
          saveTourProgress(TOUR_PAGE, next);
          setTour(next);
        }} />
      )}
      <TourToast text={toast} />
      {tour && <TourStyles />}

      <style>{`
        html, body {
          background: oklch(0.97 0.006 75) !important;
          height: auto !important; min-height: 100% !important;
          overflow-y: auto !important; position: static !important;
        }
        .mt-wrap {
          --mt-bg: oklch(0.97 0.006 75); --mt-text: oklch(0.16 0.015 55);
          --mt-muted: oklch(0.46 0.012 55); --mt-accent: oklch(0.60 0.19 52);
          --mt-accent-soft: oklch(0.93 0.04 52); --mt-surface: oklch(1 0 0);
          --mt-line: oklch(0.90 0.008 75);
          max-width: 540px; margin: 0 auto; padding: 26px 16px 60px;
          font-family: 'Manrope', system-ui, sans-serif; color: var(--mt-text);
          background: var(--mt-bg); min-height: 100svh;
        }
        .mt-wrap * { box-sizing: border-box; }
        .mt-top { margin-bottom: 16px; }
        .mt-back { display: inline-block; text-decoration: none; background: none; border: none; padding: 0; cursor: pointer; font-family: inherit; color: var(--mt-muted); font-size: 13px; font-weight: 600; margin-bottom: 10px; }
        .mt-back:hover { color: var(--mt-accent); }
        .mt-brand { font-family: 'Archivo', system-ui, sans-serif; font-weight: 900; font-size: 28px; letter-spacing: -0.025em; }
        .mt-sub { color: var(--mt-muted); font-size: 13px; margin-top: 3px; line-height: 1.4; }
        .mt-step {
          display: inline-block; margin-top: 8px; font-size: 12px; font-weight: 700; line-height: 1.35;
          color: var(--mt-accent); background: var(--mt-accent-soft); padding: 4px 10px; border-radius: 999px;
        }
        .mt-note { color: var(--mt-muted); font-size: 14px; line-height: 1.45; margin: 4px 2px 22px; }

        .mt-picks { display: grid; grid-template-columns: minmax(0, 1fr); gap: 10px; margin-bottom: 26px; }
        .mt-pick {
          display: flex; flex-direction: column; gap: 9px; min-width: 0; text-decoration: none; color: inherit;
          background: var(--mt-surface); border: 1px solid var(--mt-line); border-radius: 16px; padding: 15px 15px 14px;
          transition: border-color .12s;
        }
        .mt-pick:hover { border-color: var(--mt-accent); }
        .mt-pick:active { transform: translateY(1px); }
        .mt-pick-why {
          font-family: 'Archivo', system-ui, sans-serif; font-weight: 800; font-size: 17px;
          line-height: 1.28; letter-spacing: -0.01em; text-wrap: pretty;
        }
        .mt-pick-src { display: flex; align-items: center; gap: 7px; min-width: 0; font-size: 13px; }
        .mt-pick-kind {
          flex: 0 0 auto; font-size: 11px; font-weight: 700; background: var(--mt-accent-soft); color: var(--mt-accent);
          padding: 2px 7px; border-radius: 999px;
        }
        .mt-pick-title { flex: 1; min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; font-weight: 700; }
        .mt-pick-arr { flex: 0 0 auto; color: var(--mt-accent); font-size: 20px; line-height: 1; font-weight: 700; }
        .mt-pick-note {
          font-size: 13px; line-height: 1.45; color: var(--mt-muted);
          white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
        }
        .mt-search-label {
          font-size: 11px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.06em;
          color: var(--mt-muted); margin: 0 2px 8px;
        }
        .mt-all {
          display: flex; align-items: center; justify-content: space-between; width: 100%; margin-top: 18px;
          background: none; border: 1px solid var(--mt-line); border-radius: 14px; padding: 14px 16px; cursor: pointer;
          font-family: 'Archivo', system-ui, sans-serif; font-weight: 800; font-size: 15px; color: var(--mt-text);
        }
        .mt-all:hover { border-color: var(--mt-accent); }
        .mt-all-count { color: var(--mt-accent); font-size: 14px; }
        .mt-demo {
          background: var(--mt-accent-soft); border-radius: 10px; padding: 7px 11px;
          font-size: 12px; margin-bottom: 14px; line-height: 1.4;
        }
        .mt-card {
          background: var(--mt-surface); border: 1px solid var(--mt-line); border-radius: 18px;
          padding: 18px; margin-bottom: 14px;
        }
        .mt-login-title { font-family: 'Archivo', system-ui, sans-serif; font-weight: 800; font-size: 16px; }
        .mt-login-sub { color: var(--mt-muted); font-size: 13px; margin: 5px 0 0; line-height: 1.45; }
        .mt-tg-login { margin-top: 12px; min-height: 46px; }
        .mt-login-alt { display: inline-block; margin-top: 12px; text-decoration: none; color: var(--mt-muted); font-size: 13px; font-weight: 600; }

        .mt-search {
          position: sticky; top: 8px; z-index: 5; display: flex; align-items: center; gap: 8px;
          background: var(--mt-surface); border: 1px solid var(--mt-line); border-radius: 14px;
          padding: 0 6px 0 13px; margin-bottom: 12px; box-shadow: 0 4px 14px oklch(0.16 0.015 55 / 0.05);
        }
        .mt-search:focus-within { border-color: var(--mt-accent); }
        .mt-search-icon { color: var(--mt-muted); font-size: 18px; line-height: 1; }
        .mt-search-input {
          flex: 1; min-width: 0; border: none; outline: none; background: none; color: var(--mt-text);
          font-family: inherit; font-size: 16px; padding: 13px 0;
        }
        .mt-search-input::-webkit-search-cancel-button { display: none; }
        .mt-search-clear {
          flex: 0 0 auto; width: 34px; height: 34px; border: none; background: none; cursor: pointer;
          color: var(--mt-muted); font-size: 22px; line-height: 1; border-radius: 10px;
        }

        .mt-hint { color: var(--mt-muted); font-size: 13.5px; line-height: 1.45; margin: 0 2px 12px; }
        .mt-hint b { color: var(--mt-text); font-weight: 700; }

        .mt-part {
          background: var(--mt-surface); border: 1px solid var(--mt-line); border-radius: 18px;
          margin-bottom: 10px; overflow: hidden;
        }
        .mt-part-head {
          display: flex; align-items: center; gap: 12px; width: 100%; text-align: left;
          background: none; border: none; padding: 15px 16px; color: inherit; font-family: inherit; cursor: pointer;
        }
        .mt-part-head:disabled { cursor: default; }
        .mt-part-num {
          flex: 0 0 auto; width: 28px; height: 28px; border-radius: 9px; display: grid; place-items: center;
          background: var(--mt-accent-soft); color: var(--mt-accent);
          font-family: 'Archivo', system-ui, sans-serif; font-weight: 900; font-size: 14px;
        }
        .mt-part-titles { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
        .mt-part-label { font-family: 'Archivo', system-ui, sans-serif; font-weight: 800; font-size: 16.5px; letter-spacing: -0.01em; line-height: 1.2; }
        .mt-part-meaning { color: var(--mt-muted); font-size: 12.5px; line-height: 1.35; }
        .mt-part-count { flex: 0 0 auto; color: var(--mt-muted); font-size: 12.5px; font-weight: 700; }
        .mt-chev { flex: 0 0 auto; font-size: 22px; color: var(--mt-muted); line-height: 1; transition: transform .15s; }
        .mt-chev-open { transform: rotate(90deg); color: var(--mt-accent); }
        .mt-part-body { display: grid; gap: 8px; padding: 0 12px 14px; }
        .mt-group { display: grid; gap: 8px; }
        .mt-subhead {
          font-size: 11px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.06em;
          color: var(--mt-muted); margin: 8px 4px 0;
        }
        .mt-more {
          justify-self: start; border: none; background: none; cursor: pointer; padding: 4px 4px;
          color: var(--mt-accent); font-family: inherit; font-weight: 700; font-size: 13px;
        }

        .mt-results { display: grid; gap: 9px; }
        .mt-results .mt-mat { background: var(--mt-surface); }
        .mt-mat {
          display: flex; flex-direction: column; gap: 9px; width: 100%;
          background: var(--mt-bg); border: 1px solid var(--mt-line); border-radius: 13px; padding: 12px 13px;
          transition: border-color .12s;
        }
        .mt-mat:has(.mt-mat-main:hover:not(:disabled)) { border-color: var(--mt-accent); }
        .mt-mat-main {
          display: flex; flex-direction: column; gap: 7px; width: 100%; text-align: left; padding: 0;
          background: none; border: none; color: inherit; font-family: inherit; cursor: pointer;
        }
        .mt-mat-main:active:not(:disabled) { transform: translateY(1px); }
        .mt-mat-main:disabled { cursor: default; }
        .mt-mat-locked { opacity: 0.72; }
        .mt-mat-top { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
        .mt-kind {
          font-size: 11px; font-weight: 700; background: var(--mt-accent-soft); color: var(--mt-accent);
          padding: 3px 8px; border-radius: 999px;
        }
        .mt-mat-locked .mt-kind { background: oklch(0.93 0.004 75); color: var(--mt-muted); }
        .mt-mat-row { display: flex; align-items: flex-start; gap: 10px; }
        .mt-mat-body { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 3px; }
        .mt-mat-title {
          font-weight: 700; font-size: 14.5px; line-height: 1.3; overflow-wrap: anywhere;
          display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden;
        }
        .mt-mat-note {
          color: var(--mt-muted); font-size: 12.5px; line-height: 1.4;
          display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden;
        }
        .mt-mat-arr { flex: 0 0 auto; color: var(--mt-accent); font-size: 20px; line-height: 1.1; }
        .mt-mat-locked .mt-mat-arr { font-size: 13px; }
        .mt-snips { display: grid; gap: 6px; }
        .mt-snip {
          display: block; font-size: 12.5px; line-height: 1.45; color: var(--mt-text); text-decoration: none;
          background: var(--mt-bg); border-left: 3px solid var(--mt-accent-soft); border-radius: 4px 8px 8px 4px;
          padding: 8px 10px; cursor: pointer; transition: border-color .12s, background-color .12s;
        }
        .mt-results .mt-snip, .mt-part .mt-snip { background: oklch(0.985 0.004 75); }
        .mt-snip:hover { border-left-color: var(--mt-accent); }
        .mt-snip:active { background: var(--mt-accent-soft); }
        .mt-time {
          display: inline-block; margin-right: 7px; font-weight: 800; font-size: 11.5px; color: var(--mt-accent);
          font-variant-numeric: tabular-nums; background: var(--mt-accent-soft); padding: 1px 7px; border-radius: 999px;
        }
        .mt-state { text-align: center; padding: 48px 16px; }
        .mt-state p { color: var(--mt-muted); margin: 0; }
        .mt-spinner {
          width: 24px; height: 24px; border: 3px solid var(--mt-line); border-top-color: var(--mt-accent);
          border-radius: 50%; margin: 0 auto 12px; animation: mt-spin .8s linear infinite; display: inline-block;
        }
        @keyframes mt-spin { to { transform: rotate(360deg); } }
        @media (prefers-reduced-motion: reduce) {
          .mt-chev, .mt-mat, .mt-snip, .mt-pick { transition: none; }
          .mt-spinner { animation-duration: 2s; }
        }
      `}</style>
    </main>
  );
}

export default function MaterialyPage() {
  return <Suspense fallback={null}><MaterialyInner /></Suspense>;
}
