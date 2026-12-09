'use client';

import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { waitForTelegramWebApp } from '@/lib/telegram-ready';
import { trackSection } from '@/lib/cabinet-track';
import OpenInBrowser from '@/components/OpenInBrowser';
import { DEMO, INTRO_TEMPLATE, demoApi } from './demo';

// Сообщество — форум кабинета по образцу Skool. Каждый запрос — своя ветка,
// обсуждение идёт комментариями под ней. Сервер: /api/cabinet/forum.
//
// Опознание: в Mini App шлём подписанную initData заголовком x-tg-init-data,
// в браузере работает сессия-cookie после Login Widget.

interface Author { id: string; name: string; username: string | null; isAdmin: boolean; level?: number }
interface LeaderRow { rank: number; points: number; author: Author }
interface Leaders {
  levels: number[]; all: LeaderRow[]; month: LeaderRow[];
  mine: { points: number; monthPoints: number; level: number; next: number | null; rankAll: number | null; rankMonth: number | null } | null;
}
interface Category { key: string; label: string; emoji: string; adminOnly?: boolean }
interface Card {
  id: string; category: string; title: string; excerpt: string;
  images: string[]; imageCount: number; pinned: boolean; solved: boolean;
  commentCount: number; createdAt: string; lastActivityAt: string; waiting: boolean;
  author: Author; repliers: Author[]; likeCount: number; liked: boolean;
}
interface Notif {
  id: string; kind: 'comment' | 'reply' | 'like'; postId: string; commentId: string | null;
  excerpt: string; read: boolean; createdAt: string; postTitle: string; actor: Author;
}
interface Post {
  id: string; category: string; title: string; body: string; images: string[];
  pinned: boolean; solved: boolean; createdAt: string; commentCount: number;
  waiting: boolean; author: Author; likeCount: number; liked: boolean;
}
interface Comment {
  id: string; parentId: string | null; createdAt: string; deleted: boolean;
  body: string; images: string[]; author: Author; likeCount: number; liked: boolean;
}
interface Me { id: string; isAdmin: boolean }
/** Онбординг новичка: шаг 2..6 текущий, 7 — пройден. introId — закреп «Кто ты, воин?». */
interface Onboarding { step: number; introId: string }
interface Upload { key: string; id?: string; preview: string; failed?: boolean }

type TgApp = {
  initData?: string;
  openLink?: (u: string) => void;
  BackButton?: { show: () => void; hide: () => void; onClick: (f: () => void) => void; offClick: (f: () => void) => void };
  HapticFeedback?: { notificationOccurred: (t: string) => void };
};

const BOT_URL = 'https://t.me/testtoyzbot';
const ALL = 'all';
const WAITING = 'waiting';
const MINE = 'mine';

const FALLBACK_CATEGORIES: Category[] = [
  { key: 'question', label: 'Вопрос', emoji: '❓' },
  { key: 'review', label: 'На проверку', emoji: '👀' },
  { key: 'win', label: 'Победа', emoji: '🏆' },
  { key: 'report', label: 'Отчёт', emoji: '📈' },
  { key: 'announce', label: 'Анонс', emoji: '📣', adminOnly: true },
];

/** Для чего каждая категория: подсказка в форме новой ветки и в онбординге. */
const CATEGORY_HINT: Record<string, string> = {
  question: 'Застрял или не понимаешь, как сделать. Ответят Саша и участники.',
  review: 'Скинь сценарий, рилс, оффер или профиль: разберём и скажем, что поправить.',
  win: 'Залёт, заявка, продажа. Чтобы было видно, что работает, и другим было на что опереться.',
  report: 'Что сделал по заданию недели и что получилось.',
  announce: 'Новости и созвоны от Саши.',
};

/** Заголовок для фильтров во множественном числе. */
const PLURAL: Record<string, string> = {
  question: 'Вопросы', review: 'На проверку', win: 'Победы', report: 'Отчёты', announce: 'Анонсы',
};

let initDataRaw = '';

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  if (DEMO) return demoApi(path, init) as Promise<T>;
  const headers = new Headers(init?.headers);
  if (initDataRaw) headers.set('x-tg-init-data', initDataRaw);
  const res = await fetch(path, { ...init, headers, credentials: 'same-origin' });
  return res.json() as Promise<T>;
}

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
  return <div ref={ref} className="sq-tg-login" />;
}

// ─── мелочи отображения ───────────────────────────────────────

function ago(iso: string): string {
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 60) return 'только что';
  if (s < 3600) return `${Math.floor(s / 60)} мин назад`;
  if (s < 86400) return `${Math.floor(s / 3600)} ч назад`;
  const d = Math.floor(s / 86400);
  if (d === 1) return 'вчера';
  if (d < 7) return `${d} дн назад`;
  const M = ['янв', 'фев', 'мар', 'апр', 'мая', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек'];
  const dt = new Date(iso);
  return `${dt.getDate()} ${M[dt.getMonth()]}`;
}

function plural(n: number, one: string, few: string, many: string) {
  const a = n % 10, b = n % 100;
  if (a === 1 && b !== 11) return one;
  if (a >= 2 && a <= 4 && (b < 12 || b > 14)) return few;
  return many;
}

const HUES = [25, 52, 95, 150, 190, 235, 285, 330];
function hueOf(id: string) {
  let h = 0;
  for (const ch of id) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return HUES[h % HUES.length];
}

/**
 * Лайки, уровни и рейтинг собраны, но пока выключены (Саша 09.12: «лишний
 * функционал на данном этапе»). Включить = true.
 */
const GAME = false;

/** Аватарки, которых нет в Телеграме: второй раз не просим. */
const noPhoto = new Set<string>();

function Avatar({ a, size = 36, badge = size >= 32 }: { a: Author; size?: number; badge?: boolean }) {
  const [failed, setFailed] = useState(noPhoto.has(a.id));
  const letters = a.name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join('').toUpperCase() || '·';
  const style = a.isAdmin
    ? { width: size, height: size, fontSize: size * 0.38, background: 'var(--sq-text)', color: 'var(--sq-bg)' }
    : { width: size, height: size, fontSize: size * 0.38, background: `oklch(0.90 0.06 ${hueOf(a.id)})`, color: `oklch(0.38 0.10 ${hueOf(a.id)})` };
  return (
    <span className="sq-ava" style={style} aria-hidden>
      {letters}
      {!failed && /^\d+$/.test(a.id) && (
        // eslint-disable-next-line @next/next/no-img-element
        <img className="sq-ava-img" src={`/api/cabinet/forum/avatar?id=${a.id}`} alt="" loading="lazy"
          onError={() => { noPhoto.add(a.id); setFailed(true); }} />
      )}
      {GAME && badge && !!a.level && <span className="sq-lvl" title={`Уровень ${a.level}`}>{a.level}</span>}
    </span>
  );
}

function Name({ a }: { a: Author }) {
  return (
    <span className="sq-name">
      {a.name}
      {a.isAdmin && <span className="sq-admin">автор курса</span>}
    </span>
  );
}

/** Лайк как в Skool: очко автору. Себе поставить нельзя — кнопка только счётчик. */
function LikeButton(props: {
  kind: 'post' | 'comment'; id: string; count: number; liked: boolean; own: boolean;
  onChange?: (count: number, liked: boolean) => void;
}) {
  return GAME ? <LikeButtonInner {...props} /> : null;
}

function LikeButtonInner({ kind, id, count, liked, own, onChange }: {
  kind: 'post' | 'comment'; id: string; count: number; liked: boolean; own: boolean;
  onChange?: (count: number, liked: boolean) => void;
}) {
  const [state, setState] = useState({ count, liked });
  useEffect(() => { setState({ count, liked }); }, [count, liked]);
  const [busy, setBusy] = useState(false);
  async function toggle(e: React.MouseEvent) {
    e.stopPropagation();
    if (own || busy) return;
    const next = { count: state.count + (state.liked ? -1 : 1), liked: !state.liked };
    setState(next); setBusy(true);
    try {
      const res = await api<{ success: boolean; count?: number; liked?: boolean }>('/api/cabinet/forum', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'like', kind, id, value: next.liked }),
      });
      if (res.success && res.count != null) {
        setState({ count: res.count, liked: !!res.liked });
        onChange?.(res.count, !!res.liked);
      } else setState(state);
    } catch { setState(state); } finally { setBusy(false); }
  }
  return (
    <button type="button" className={`sq-like ${state.liked ? 'on' : ''} ${own ? 'own' : ''}`} onClick={toggle}
      aria-pressed={state.liked} aria-label={own ? `Лайков: ${state.count}` : state.liked ? 'Убрать лайк' : 'Лайк'}
      title={own ? 'Себе лайк не ставится' : undefined}>
      👍{state.count > 0 && <span>{state.count}</span>}
    </button>
  );
}

const URL_RE = /(https?:\/\/[^\s<]+[^\s<.,:;!?)"'»])/g;

function RichText({ text, onLink }: { text: string; onLink: (u: string) => void }) {
  const parts = text.split(URL_RE);
  return (
    <>
      {parts.map((p, i) => (i % 2 === 1
        ? <a key={i} href={p} className="sq-link" onClick={(e) => { e.preventDefault(); onLink(p); }}>{p.replace(/^https?:\/\//, '').slice(0, 60)}{p.length > 68 ? '…' : ''}</a>
        : <Fragment key={i}>{p}</Fragment>))}
    </>
  );
}

const img = (id: string) => `/api/cabinet/forum/image?id=${id}`;

/** Сжатие на клиенте: длинная сторона до 1600px, JPEG. Фото с телефона весит 4-8 МБ, сюда доезжает 200-400 КБ. */
async function compress(file: File): Promise<{ blob: Blob; width: number; height: number }> {
  const url = URL.createObjectURL(file);
  try {
    const el = await new Promise<HTMLImageElement>((resolve, reject) => {
      const i = new Image();
      i.onload = () => resolve(i);
      i.onerror = reject;
      i.src = url;
    });
    const scale = Math.min(1, 1600 / Math.max(el.naturalWidth, el.naturalHeight));
    const width = Math.round(el.naturalWidth * scale);
    const height = Math.round(el.naturalHeight * scale);
    const canvas = document.createElement('canvas');
    canvas.width = width; canvas.height = height;
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(el, 0, 0, width, height);
    const blob = await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('toBlob'))), 'image/jpeg', 0.85));
    return { blob, width, height };
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** Выбор и загрузка картинок: превью сразу, id — когда сервер принял. */
function useUploads(limit = 10) {
  const [items, setItems] = useState<Upload[]>([]);
  const count = useRef(0);
  useEffect(() => { count.current = items.length; }, [items]);
  const add = useCallback(async (files: FileList | null) => {
    if (!files) return;
    const list = [...files].filter((f) => f.type.startsWith('image/'))
      .slice(0, Math.max(0, limit - count.current));
    count.current += list.length;
    const queued = list.map((f) => ({ f, key: Math.random().toString(36).slice(2), preview: URL.createObjectURL(f) }));
    setItems((cur) => [...cur, ...queued.map(({ key, preview }) => ({ key, preview }))]);
    for (const { f, key } of queued) {
      try {
        const { blob, width, height } = await compress(f);
        const fd = new FormData();
        fd.append('file', blob, 'image.jpg');
        fd.append('width', String(width));
        fd.append('height', String(height));
        const res = await api<{ success: boolean; id?: string }>('/api/cabinet/forum/image', { method: 'POST', body: fd });
        setItems((cur) => cur.map((u) => (u.key === key ? { ...u, id: res.id, failed: !res.success } : u)));
      } catch {
        setItems((cur) => cur.map((u) => (u.key === key ? { ...u, failed: true } : u)));
      }
    }
  }, [limit]);
  const remove = (key: string) => setItems((cur) => cur.filter((u) => u.key !== key));
  const reset = () => setItems([]);
  const busy = items.some((u) => !u.id && !u.failed);
  const ids = items.filter((u) => u.id).map((u) => u.id!) as string[];
  return { items, add, remove, reset, busy, ids };
}

function UploadStrip({ u }: { u: ReturnType<typeof useUploads> }) {
  if (!u.items.length) return null;
  return (
    <div className="sq-up-strip">
      {u.items.map((it) => (
        <div key={it.key} className={`sq-up ${it.failed ? 'sq-up-bad' : ''}`}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={it.preview} alt="" />
          {!it.id && !it.failed && <span className="sq-up-wait"><span className="sq-spinner sq-spinner-sm" /></span>}
          {it.failed && <span className="sq-up-wait">не загрузилась</span>}
          <button type="button" className="sq-up-x" onClick={() => u.remove(it.key)} aria-label="Убрать картинку">×</button>
        </div>
      ))}
    </div>
  );
}

function ImageGrid({ ids, onOpen }: { ids: string[]; onOpen: (i: number) => void }) {
  if (!ids.length) return null;
  return (
    <div className={`sq-grid sq-grid-${Math.min(ids.length, 4)}`}>
      {ids.slice(0, 4).map((id, i) => (
        <button key={id} type="button" className="sq-grid-cell" onClick={() => onOpen(i)}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={img(id)} alt="" loading="lazy" />
          {i === 3 && ids.length > 4 && <span className="sq-grid-more">+{ids.length - 4}</span>}
        </button>
      ))}
    </div>
  );
}

// ─── страница ─────────────────────────────────────────────────

function SoobshchestvoInner() {
  const [phase, setPhase] = useState<'load' | 'guest' | 'locked' | 'soon' | 'ok'>('load');
  const [tier, setTier] = useState(0);
  const [me, setMe] = useState<Me | null>(null);
  const [cats, setCats] = useState<Category[]>(FALLBACK_CATEGORIES);
  const [posts, setPosts] = useState<Card[]>([]);
  const [filter, setFilter] = useState<string>(ALL);
  const [tab, setTab] = useState<'feed' | 'leaders' | 'notif'>('feed');
  // Поиск по веткам и ответам (на сервере, от 2 символов).
  const [query, setQuery] = useState('');
  const [found, setFound] = useState<Card[] | null>(null);
  const [searching, setSearching] = useState(false);
  useEffect(() => {
    const q = query.trim();
    if (q.length < 2) { const t0 = setTimeout(() => { setFound(null); setSearching(false); }, 0); return () => clearTimeout(t0); }
    let stop = false;
    const t = setTimeout(async () => {
      setSearching(true);
      try {
        const data = await api<{ posts?: Card[] }>(`/api/cabinet/forum?q=${encodeURIComponent(q)}`);
        if (!stop) setFound(data.posts || []);
      } catch { if (!stop) setFound([]); } finally { if (!stop) setSearching(false); }
    }, 300);
    return () => { stop = true; clearTimeout(t); };
  }, [query]);
  const [unread, setUnread] = useState(0);
  const [onb, setOnb] = useState<Onboarding | null>(null);
  const [composerOpen, setComposerOpen] = useState(false);
  const clearUnread = useCallback(() => setUnread(0), []);
  const [openId, setOpenId] = useState<string | null>(null);
  const [focusComment, setFocusComment] = useState<string | null>(null);
  const [lightbox, setLightbox] = useState<{ ids: string[]; i: number } | null>(null);
  const tgRef = useRef<TgApp | null>(null);

  const openLink = useCallback((u: string) => {
    const tg = tgRef.current;
    if (tg?.openLink) tg.openLink(u);
    else window.open(u, '_blank', 'noopener');
  }, []);

  const loadFeed = useCallback(async () => {
    const data = await api<{
      identified: boolean; allowed: boolean; soon?: boolean; tier?: number; me?: Me; categories?: Category[]; posts?: Card[]; unread?: number;
      onboarding?: Onboarding | null;
    }>('/api/cabinet/forum');
    setUnread(data.unread ?? 0);
    setOnb(data.onboarding ?? null);
    setTier(data.tier || 0);
    if (!data.identified) { setPhase('guest'); return null; }
    if (!data.allowed) { setPhase(data.soon ? 'soon' : 'locked'); return null; }
    setMe(data.me ?? null);
    if (data.categories) setCats(data.categories);
    setPosts(data.posts || []);
    setPhase('ok');
    return data.me ?? null;
  }, []);

  useEffect(() => {
    let stop = false;
    (async () => {
      const tg = (await waitForTelegramWebApp()) as unknown as (TgApp & { ready: () => void; expand: () => void }) | null;
      if (stop) return;
      if (tg) { try { tg.ready(); tg.expand(); } catch { /* noop */ } }
      tgRef.current = tg;
      initDataRaw = tg?.initData || '';
      try {
        const m = await loadFeed();
        if (stop) return;
        if (m && !DEMO) trackSection('soobshchestvo', Number(m.id));
        // Пришли по кнопке из бота: сразу открываем ветку (и комментарий).
        const qs = new URLSearchParams(window.location.search);
        const p = qs.get('post');
        if (m && p) { setOpenId(p); setFocusComment(qs.get('c')); }
        else if (m && qs.get('tab') === 'notif') setTab('notif');
      } catch {
        if (!stop) setPhase('guest');
      }
    })();
    return () => { stop = true; };
  }, [loadFeed]);

  // Вернулся во вкладку — подтягиваем свежие ответы.
  useEffect(() => {
    const onVis = () => { if (document.visibilityState === 'visible' && phase === 'ok') loadFeed().catch(() => {}); };
    document.addEventListener('visibilitychange', onVis);
    return () => document.removeEventListener('visibilitychange', onVis);
  }, [phase, loadFeed]);

  // Открытая ветка живёт в адресе: «назад» в браузере и системный жест её закрывают.
  const openPost = (id: string) => {
    setOpenId(id); setFocusComment(null);
    const url = new URL(window.location.href);
    url.searchParams.set('post', id); url.searchParams.delete('c');
    window.history.pushState({ post: id }, '', url);
  };
  // Ждём автоответ на знакомство: подтягиваем ленту, чтобы загорелся 🔔.
  useEffect(() => {
    if (onb?.step !== 3) return;
    const t = setInterval(() => { loadFeed().catch(() => {}); }, 3000);
    return () => clearInterval(t);
  }, [onb?.step, loadFeed]);

  // Подсказка внутри ветки по шагу онбординга.
  const openCard = posts.find((p) => p.id === openId);
  const threadHint: ThreadHint | null = !onb || !openId ? null
    : openId === onb.introId && onb.step === 4
      ? { text: '', spot: 'back', bubble: 'Тебе ответили 🎉 Такие ответы потом ищи в 🔔. Нажми «Назад», там следующий шаг' }
    : onb.step === 5 && openCard && openCard.author.id === me?.id
      ? { text: '', spot: 'back', bubble: 'Ветка создана ✅ Ответы придут в 🔔. Нажми «Назад» и загляни в чужие ветки', delay: 1500 }
    : onb.step === 3 && unread > 0
      ? { text: '', spot: 'back', bubble: 'Тебе ответили! Нажми «Назад», потом 🔔', live: true }
      : openId === onb.introId && onb.step === 2
        ? { text: '', prefill: INTRO_TEMPLATE, spot: 'input', bubble: 'Заполни три строки о себе и отправь ↓' }
        : openId === onb.introId && onb.step === 3
          ? { text: '', bubble: 'Отправлено! Ответ придёт через пару секунд, прямо сюда', live: true }
          : (onb.step === 5 || onb.step === 6) && openCard && openCard.author.id !== me?.id && openId !== onb.introId
            ? { text: '', spot: 'input', bubble: 'Ответь автору, даже коротко: как сделал бы сам ↓' }
            : null;
  // Куда тыкать в ленте: 🔔, когда пришёл ответ, и первая чужая ветка на шаге 5.
  const spotBell = !openId && onb?.step === 3 && unread > 0 && tab !== 'notif';
  // «Шаг N из 6» в каждой подсказке: видно, сколько осталось.
  const stepTag = onb && onb.step < 7 ? `Шаг ${onb.step} из ${ONB_STEPS.length} · ` : '';

  // Шаг пройден — короткое подтверждение поверх всего.
  const [toast, setToast] = useState<string | null>(null);
  const lastStep = useRef<number | null>(null);
  useEffect(() => {
    const st = onb?.step ?? null;
    const prev = lastStep.current;
    lastStep.current = st;
    if (prev == null || st == null || st <= prev) return;
    const msg = st >= 7 ? '🎉 Все шаги пройдены!' : `✅ Шаг ${prev} из ${ONB_STEPS.length} пройден`;
    const on = setTimeout(() => setToast(msg), 0);
    const off = setTimeout(() => setToast(null), 2400);
    return () => { clearTimeout(on); clearTimeout(off); };
  }, [onb?.step]);
  const spotPostId = !openId && tab === 'feed' && onb
    ? onb.step === 2 ? onb.introId
      : onb.step === 5 || onb.step === 6 ? posts.find((p) => p.id !== onb.introId && p.author.id !== me?.id)?.id ?? null
        : null
    : null;
  const spotPostLabel = onb?.step === 2 ? '👉 Открой эту ветку и представься' : onb?.step === 6 ? '👉 Ответь в этой ветке' : '👉 Открой ветку другого участника';

  // Пока идёт онбординг, после выхода из ветки поднимаем к карточке шагов:
  // там следующее задание. С задержкой, чтобы перебить восстановление прокрутки.
  const onbRef = useRef(onb);
  useEffect(() => { onbRef.current = onb; }, [onb]);
  const toCard = useCallback(() => {
    if (!onbRef.current) return;
    setTimeout(() => {
      const el = document.querySelector('.sq-wrap > .sq-spot, .sq-wrap .sq-tabs .sq-spot, .sq-wrap article.sq-spot');
      if (el) el.scrollIntoView({ block: 'center', behavior: 'smooth' });
      else window.scrollTo({ top: 0, behavior: 'smooth' });
    }, 350);
  }, []);

  // Первый заход: сразу показываем, куда нажать.
  useEffect(() => { if (phase === 'ok') toCard(); }, [phase, toCard]);

  const closePost = useCallback(() => {
    setOpenId(null);
    toCard();
    const url = new URL(window.location.href);
    if (url.searchParams.has('post')) {
      url.searchParams.delete('post'); url.searchParams.delete('c');
      window.history.replaceState(null, '', url);
    }
    loadFeed().catch(() => {});
  }, [loadFeed, toCard]);
  useEffect(() => {
    const onPop = () => { if (!new URLSearchParams(window.location.search).get('post')) { setOpenId(null); toCard(); } };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, [toCard]);

  // Кнопка «назад» Телеграма в шапке мини-аппа.
  useEffect(() => {
    const bb = tgRef.current?.BackButton;
    if (!bb) return;
    const handler = () => { if (lightbox) setLightbox(null); else closePost(); };
    if (openId || lightbox) { bb.show(); bb.onClick(handler); }
    else bb.hide();
    return () => { bb.offClick(handler); };
  }, [openId, lightbox, closePost]);

  const waitingCount = posts.filter((p) => p.waiting).length;
  const visible = useMemo(() => (found ?? posts).filter((p) => {
    if (filter === ALL) return true;
    if (filter === WAITING) return p.waiting;
    if (filter === MINE) return p.author.id === me?.id;
    return p.category === filter;
  }), [posts, found, filter, me]);

  const catOf = (k: string) => cats.find((c) => c.key === k);

  return (
    <main className="sq-wrap">
      <link rel="preconnect" href="https://fonts.googleapis.com" />
      <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="anonymous" />
      <link href="https://fonts.googleapis.com/css2?family=Archivo:wght@700;800;900&family=Manrope:wght@400;500;600;700&subset=cyrillic,latin&display=swap"
        rel="stylesheet" media="print"
        onLoad={(e) => { (e.currentTarget as HTMLLinkElement).media = 'all'; }} />

      <header className="sq-top">
        <a className="sq-back" href="/dostup">‹ Кабинет</a>
        <div className="sq-brand">Сообщество</div>
        <div className="sq-sub">Свой вопрос или работу выкладывай отдельной веткой. Когда ответят, придёт сообщение в бот, и ответить можно прямо там.</div>
        <OpenInBrowser path="/soobshchestvo" className="sq-browser" />
      </header>

      {phase === 'load' && <div className="sq-state"><div className="sq-spinner" /><p>Загрузка…</p></div>}

      {phase === 'guest' && (
        <div className="sq-card sq-login">
          <div className="sq-login-title">Вход в сообщество</div>
          <div className="sq-login-sub">Сообщество привязано к твоему Telegram. Войди, и раздел откроется, если у тебя тариф 2 или 3.</div>
          <TelegramLoginButton />
          <a className="sq-login-alt" href={BOT_URL} target="_blank" rel="noopener noreferrer">Или открыть в боте →</a>
        </div>
      )}

      {phase === 'locked' && (
        <div className="sq-card">
          <div className="sq-lock-badge">🔒 Закрытый раздел</div>
          <h1 className="sq-lock-h1">Сообщество учеников</h1>
          <p className="sq-lock-p">
            Здесь ученики разбирают свои вопросы и работы с Сашей, у каждой темы своя ветка.
            Раздел открыт на тарифах <b>2</b> и <b>3</b> «Нового уровня контента».
            {tier > 0 && <> Сейчас у тебя тариф {tier}.</>}
          </p>
          <a className="sq-cta" href="https://thesashatoyz.com/uroven">Посмотреть тарифы →</a>
        </div>
      )}

      {phase === 'soon' && (
        <div className="sq-card">
          <div className="sq-lock-badge">🛠 Готовим</div>
          <h1 className="sq-lock-h1">Сообщество скоро откроется</h1>
          <p className="sq-lock-p">
            Здесь у каждого вопроса и каждой работы будет своя ветка, а ответы будут приходить в бот.
            Как только откроем, напишем в группе.
          </p>
        </div>
      )}

      {DEMO && phase === 'ok' && (
        <div className="sq-demo">Демо: ты новенький, ничего не сохраняется. Обнови страницу, чтобы начать заново.</div>
      )}

      {phase === 'ok' && me && onb && tab !== 'notif' && (
        <OnboardingCard step={onb.step} unread={unread} onHide={() => setOnb(null)} />
      )}

      {phase === 'ok' && me && (
        <div className="sq-tabs" role="tablist">
          <button role="tab" aria-selected={tab === 'feed'} className={tab === 'feed' ? 'on' : ''} onClick={() => setTab('feed')}>Ветки</button>
          {GAME && <button role="tab" aria-selected={tab === 'leaders'} className={tab === 'leaders' ? 'on' : ''} onClick={() => setTab('leaders')}>🏆 Рейтинг</button>}
          <button role="tab" aria-selected={tab === 'notif'} className={`sq-tab-bell ${tab === 'notif' ? 'on' : ''} ${spotBell ? 'sq-spot' : ''}`} onClick={() => setTab('notif')}
            aria-label={`Уведомления${unread ? `, новых: ${unread}` : ''}`}>
            🔔{unread > 0 && <span className="sq-tab-n">{unread > 99 ? '99+' : unread}</span>}
          </button>
          {spotBell && <span className="sq-coach sq-coach-right" role="status">{stepTag}Тебе ответили! Нажми 🔔</span>}        </div>
      )}

      {GAME && phase === 'ok' && me && tab === 'leaders' && <LeadersView me={me} />}

      {phase === 'ok' && me && tab === 'notif' && (
        <NotifView onRead={clearUnread} spot={onb?.step === 3} stepTag={stepTag} onOpen={(n) => {
          setTab('feed'); openPost(n.postId); if (n.commentId) setFocusComment(n.commentId);
        }} />
      )}

      {phase === 'ok' && me && tab === 'feed' && (
        <>
          <Composer me={me} cats={cats} stepTag={stepTag} spot={onb?.step === 4 && composerOpen} spotClosed={!openId && onb?.step === 4 && !composerOpen}
            onOpenChange={setComposerOpen} onDone={async (id) => { await loadFeed(); openPost(id); }} />

          <div className="sq-search">
            <span className="sq-search-ico" aria-hidden>🔎</span>
            <input type="search" className="sq-input sq-search-input" placeholder="Поиск по веткам и ответам"
              value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Поиск по сообществу" />
            {query && <button type="button" className="sq-search-x" onClick={() => setQuery('')} aria-label="Очистить поиск">×</button>}
          </div>
          {found && (
            <div className="sq-search-meta">
              {searching ? 'Ищу…' : found.length ? `Нашлось: ${found.length} ${plural(found.length, 'ветка', 'ветки', 'веток')}` : ''}
            </div>
          )}

          <nav className="sq-filters" aria-label="Фильтр веток">
            {me.isAdmin && (
              <button className={`sq-chip sq-chip-wait ${filter === WAITING ? 'on' : ''}`} onClick={() => setFilter(WAITING)}>
                Ждут ответа{waitingCount > 0 && <span className="sq-chip-n">{waitingCount}</span>}
              </button>
            )}
            <button className={`sq-chip ${filter === ALL ? 'on' : ''}`} onClick={() => setFilter(ALL)}>Все</button>
            {cats.map((c) => (
              <button key={c.key} className={`sq-chip ${filter === c.key ? 'on' : ''}`} onClick={() => setFilter(c.key)}>
                {c.emoji} {PLURAL[c.key] ?? c.label}
              </button>
            ))}
            {!me.isAdmin && (
              <button className={`sq-chip ${filter === MINE ? 'on' : ''}`} onClick={() => setFilter(MINE)}>Мои</button>
            )}
          </nav>

          {visible.length === 0 && (
            <div className="sq-card sq-empty">
              {found
                ? `По «${query.trim()}» ничего не нашлось. Задай вопрос своей веткой, так быстрее ответят.`
                : posts.length === 0
                ? 'Пока тихо. Создай первую ветку: вопрос, работу на проверку или свою победу.'
                : filter === WAITING ? 'Все ответы даны 🙌' : 'Здесь пока пусто.'}
            </div>
          )}

          {visible.map((p) => {
            const c = catOf(p.category);
            const mine = p.author.id === me.id;
            return (
              <article key={p.id} className={`sq-card sq-post ${p.pinned ? 'sq-pinned' : ''} ${p.id === spotPostId ? 'sq-spot' : ''}`}
                onClick={() => openPost(p.id)} role="button" tabIndex={0}
                onKeyDown={(e) => { if (e.key === 'Enter') openPost(p.id); }}>
                {p.id === spotPostId && <div className="sq-spot-label">{stepTag}{spotPostLabel}</div>}
                {p.pinned && <div className="sq-pin-label">📌 Закреплено</div>}
                <div className="sq-post-head">
                  <Avatar a={p.author} />
                  <div className="sq-post-meta">
                    <Name a={p.author} />
                    <span className="sq-meta-line">{ago(p.createdAt)} · {c ? `${c.emoji} ${c.label}` : p.category}</span>
                  </div>
                  {p.solved && <span className="sq-badge sq-badge-ok">✓ Решено</span>}
                  {!p.solved && p.waiting && (me.isAdmin || mine) && (
                    <span className="sq-badge sq-badge-wait">{me.isAdmin ? 'Ждёт ответа' : 'Ждём ответа'}</span>
                  )}
                </div>
                <h2 className="sq-post-title">{p.title}</h2>
                {p.excerpt && <p className="sq-post-excerpt">{p.excerpt}</p>}
                {p.images.length > 0 && (
                  <div className="sq-thumbs">
                    {p.images.map((id, i) => (
                      <span key={id} className="sq-thumb">
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img src={img(id)} alt="" loading="lazy" />
                        {i === 3 && p.imageCount > 4 && <span className="sq-grid-more">+{p.imageCount - 4}</span>}
                      </span>
                    ))}
                  </div>
                )}
                <div className="sq-post-foot">
                  <LikeButton kind="post" id={p.id} count={p.likeCount} liked={p.liked} own={mine} />
                  <span className="sq-count">
                    💬 {p.commentCount > 0 ? `${p.commentCount} ${plural(p.commentCount, 'ответ', 'ответа', 'ответов')}` : 'Ответить'}
                  </span>
                  {p.repliers.length > 0 && (
                    <span className="sq-repliers">
                      {p.repliers.map((r) => <Avatar key={r.id} a={r} size={22} />)}
                    </span>
                  )}
                  {p.commentCount > 0 && <span className="sq-last">{ago(p.lastActivityAt)}</span>}
                </div>
              </article>
            );
          })}
        </>
      )}

      {openId && me && (
        <Thread id={openId} me={me} cats={cats} focusComment={focusComment} hint={threadHint} stepTag={stepTag}
          onLoaded={() => { if (onbRef.current) loadFeed().catch(() => {}); }}
          onSent={() => { loadFeed().catch(() => {}); }}
          onClose={() => { if (window.history.state?.post) window.history.back(); else closePost(); }}
          onDeleted={() => { setOpenId(null); closePost(); }}
          onImage={(ids, i) => setLightbox({ ids, i })} onLink={openLink} />
      )}

      {lightbox && (
        <div className="sq-lightbox" onClick={() => setLightbox(null)} role="dialog" aria-modal="true">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={img(lightbox.ids[lightbox.i])} alt="" onClick={(e) => {
            e.stopPropagation();
            setLightbox((l) => (l && l.ids.length > 1 ? { ...l, i: (l.i + 1) % l.ids.length } : null));
          }} />
          {lightbox.ids.length > 1 && <span className="sq-lb-count">{lightbox.i + 1} / {lightbox.ids.length}</span>}
          <button className="sq-lb-x" onClick={() => setLightbox(null)} aria-label="Закрыть">×</button>
        </div>
      )}

      {phase === 'ok' && onb && onb.step < 7 && !openId && !composerOpen && (
        <button type="button" className="sq-skip" onClick={() => {
          if (confirm('Пропустить первые шаги? Подсказки больше не покажем.')) setOnb(null);
        }}>Пропустить обучение</button>
      )}
      {toast && <div className="sq-toast" role="status">{toast}</div>}

      <style>{CSS}</style>
    </main>
  );
}

// ─── рейтинг ──────────────────────────────────────────────────

function LeadersView({ me }: { me: Me }) {
  const [data, setData] = useState<Leaders | null>(null);
  const [err, setErr] = useState(false);
  const [period, setPeriod] = useState<'month' | 'all'>('month');

  useEffect(() => {
    api<{ success: boolean } & Leaders>('/api/cabinet/forum?view=leaders')
      .then((d) => (d.success ? setData(d) : setErr(true)))
      .catch(() => setErr(true));
  }, []);

  if (err) return <div className="sq-card sq-empty">Рейтинг не загрузился, попробуй позже.</div>;
  if (!data) return <div className="sq-state"><div className="sq-spinner" /></div>;

  const rows = period === 'month' ? data.month : data.all;
  const mine = data.mine;
  const progress = mine && mine.next != null
    ? (() => {
        const from = data.levels[mine.level - 1] ?? 0;
        return Math.max(0, Math.min(1, (mine.points - from) / (mine.next - from)));
      })()
    : 1;

  return (
    <>
      {mine && (
        <div className="sq-card sq-me">
          <div className="sq-me-head">
            <Avatar a={{ id: me.id, name: 'Я', username: null, isAdmin: false, level: mine.level }} size={48} />
            <div>
              <div className="sq-me-level">Уровень {mine.level}</div>
              <div className="sq-meta-line">
                {mine.points} {plural(mine.points, 'очко', 'очка', 'очков')} всего
                {mine.rankMonth ? ` · ${mine.rankMonth} место за 30 дней` : ''}
              </div>
            </div>
          </div>
          <div className="sq-bar"><span style={{ width: `${Math.round(progress * 100)}%` }} /></div>
          <div className="sq-me-next">
            {mine.next != null
              ? <>До уровня {mine.level + 1}: ещё {mine.next - mine.points} {plural(mine.next - mine.points, 'лайк', 'лайка', 'лайков')}</>
              : 'Максимальный уровень 🔥'}
          </div>
        </div>
      )}

      <div className="sq-card sq-levels">
        <div className="sq-compose-label">Уровни</div>
        <div className="sq-levels-row">
          {data.levels.map((t, i) => (
            <span key={i} className={`sq-level-cell ${mine && mine.level === i + 1 ? 'on' : ''}`}>
              <b>{i + 1}</b><small>{t >= 1000 ? `${Math.round(t / 1000)}к` : t}+</small>
            </span>
          ))}
        </div>
        <div className="sq-levels-note">Лайк на твою ветку или ответ = 1 очко. Себе лайк не ставится.</div>
      </div>

      <nav className="sq-filters" aria-label="Период">
        <button className={`sq-chip ${period === 'month' ? 'on' : ''}`} onClick={() => setPeriod('month')}>За 30 дней</button>
        <button className={`sq-chip ${period === 'all' ? 'on' : ''}`} onClick={() => setPeriod('all')}>За всё время</button>
      </nav>

      <div className="sq-card sq-board">
        {rows.length === 0 && <div className="sq-empty">Пока никого. Напиши первым и займи первое место.</div>}
        {rows.map((r) => (
          <div key={r.author.id} className={`sq-board-row ${r.author.id === me.id ? 'sq-board-me' : ''}`}>
            <span className={`sq-rank sq-rank-${r.rank}`}>{r.rank <= 3 ? ['🥇', '🥈', '🥉'][r.rank - 1] : r.rank}</span>
            <Avatar a={r.author} size={34} />
            <span className="sq-board-name"><Name a={r.author} /></span>
            <span className="sq-board-pts">{r.points}</span>
          </div>
        ))}
      </div>
    </>
  );
}

// ─── первые шаги ──────────────────────────────────────────────

const ONB_STEPS = [
  'Найти сообщество',
  'Представиться в «Кто ты, воин?»',
  'Получить ответ',
  'Задать свой вопрос веткой',
  'Открыть ветку другого участника',
  'Ответить другому участнику',
];

/**
 * Карточка прогресса. Кнопок-сокращений в ней нет: человек нажимает на
 * настоящие элементы раздела (их подсвечиваем), так он и знакомится с интерфейсом.
 */
function OnboardingCard({ step, unread, onHide }: { step: number; unread: number; onHide: () => void }) {
  if (step >= 7) {
    return (
      <div className="sq-card sq-onb sq-onb-done">
        <div className="sq-onb-title">Готово ✅</div>
        <p className="sq-onb-text">Теперь ты знаешь, как здесь всё устроено: вопросы веткой, ответы в 🔔, помогаешь другим.</p>
        <button className="sq-ghost" onClick={onHide}>Скрыть</button>
      </div>
    );
  }
  const action: Record<number, { text: string }> = {
    2: { text: 'Открой закреплённую ветку «Кто ты, воин?» в ленте ниже и напиши о себе в трёх строках.' },
    3: unread > 0
      ? { text: 'Тебе ответили! Нажми 🔔 наверху раздела.' }
      : { text: 'Ответ придёт через пару секунд: загорится цифра на 🔔.' },
    4: { text: 'Есть вопрос по контенту? Нажми «Создать ветку» над лентой, так ответ не потеряется в общем потоке.' },
    5: { text: 'Посмотри, о чём спрашивают другие. Открой любую ветку другого участника в ленте ниже.' },
    6: { text: 'Ответь автору, даже коротко: как сделал бы сам или что сработало у тебя.' },
  };
  const a = action[step];
  return (
    <div className="sq-card sq-onb">
      <div className="sq-onb-head">
        <span className="sq-onb-title">Первые шаги</span>
        <span className="sq-onb-count">{step - 1} из {ONB_STEPS.length}</span>
      </div>
      <div className="sq-bar"><span style={{ width: `${Math.round(((step - 1) / ONB_STEPS.length) * 100)}%` }} /></div>
      <ol className="sq-onb-list">
        {ONB_STEPS.map((label, i) => {
          const n = i + 1;
          const st = n < step ? 'done' : n === step ? 'now' : 'next';
          return (
            <li key={n} className={`sq-onb-step ${st}`}>
              <span className="sq-onb-mark">{st === 'done' ? '✓' : n}</span>
              <span className="sq-onb-label">{label}</span>
            </li>
          );
        })}
      </ol>
      {a && (
        <div className="sq-onb-now">
          <p className="sq-onb-text">{a.text}</p>
        </div>
      )}
    </div>
  );
}

// ─── уведомления ──────────────────────────────────────────────

function NotifView({ onOpen, onRead, spot = false, stepTag = '' }: { onOpen: (n: Notif) => void; onRead: () => void; spot?: boolean; stepTag?: string }) {
  const [items, setItems] = useState<Notif[] | null>(null);
  const [err, setErr] = useState(false);
  useEffect(() => {
    api<{ success: boolean; items?: Notif[] }>('/api/cabinet/forum?view=notif')
      .then((d) => { if (d.success) { setItems(d.items || []); onRead(); } else setErr(true); })
      .catch(() => setErr(true));
  }, [onRead]);

  if (err) return <div className="sq-card sq-empty">Уведомления не загрузились, попробуй позже.</div>;
  if (!items) return <div className="sq-state"><div className="sq-spinner" /></div>;
  const list = GAME ? items : items.filter((n) => n.kind !== 'like');
  if (!list.length) return <div className="sq-card sq-empty">Пока пусто. Здесь будут ответы на твои ветки и комментарии.</div>;

  // Без рода: «ответил/ответила» по имени не угадать.
  const what = (n: Notif) => (n.kind === 'like'
    ? (n.commentId ? '👍 твоему ответу в ветке' : '👍 твоей ветке')
    : n.kind === 'reply' ? 'ответ на твой комментарий в ветке' : 'новый ответ в ветке');

  return (
    <div className="sq-card sq-notifs">
      {list.map((n, i) => (
        <button key={n.id} type="button" className={`sq-notif ${n.read ? '' : 'new'} ${spot && i === 0 ? 'sq-spot' : ''}`} onClick={() => onOpen(n)}>
          {spot && i === 0 && <span className="sq-coach sq-coach-up sq-coach-left">{stepTag}Здесь живут ответы. Нажми 👇</span>}
          <Avatar a={n.actor} size={36} badge={false} />
          <span className="sq-notif-main">
            <span className="sq-notif-text"><b>{n.actor.name}</b>: {what(n)} «{n.postTitle}»</span>
            {n.excerpt && n.kind !== 'like' && <span className="sq-notif-quote">{n.excerpt}</span>}
            <span className="sq-meta-line">{n.kind === 'like' ? '👍 ' : '💬 '}{ago(n.createdAt)}</span>
          </span>
          {!n.read && <span className="sq-notif-dot" aria-label="новое" />}
        </button>
      ))}
    </div>
  );
}

// ─── новая ветка ──────────────────────────────────────────────

function Composer({ me, cats, onDone, openSignal = 0, spot = false, spotClosed = false, onOpenChange, stepTag = '' }: {
  me: Me; cats: Category[]; onDone: (id: string) => void; openSignal?: number;
  /** онбординг: подсветить раскрытую форму */
  spot?: boolean; onOpenChange?: (open: boolean) => void;
  /** онбординг: подсветить свёрнутую кнопку «Создать ветку» */
  spotClosed?: boolean; stepTag?: string;
}) {
  const [open, setOpenState] = useState(false);
  const setOpen = useCallback((v: boolean) => { setOpenState(v); onOpenChange?.(v); }, [onOpenChange]);
  const rootRef = useRef<HTMLDivElement>(null);
  // Онбординг просит создать ветку — раскрываем форму и подводим к ней.
  useEffect(() => {
    if (!openSignal) return;
    setOpen(true);
    requestAnimationFrame(() => rootRef.current?.scrollIntoView({ block: 'center', behavior: 'smooth' }));
  }, [openSignal, setOpen]);
  // Чаще всего приходят с вопросом: категорию не спрашиваем, её можно сменить.
  const [category, setCategory] = useState('question');
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [err, setErr] = useState('');
  const [sending, setSending] = useState(false);
  const up = useUploads(10);
  const fileRef = useRef<HTMLInputElement>(null);
  // Форма растёт вместе с текстом, чтобы длинное сообщение было видно целиком.
  const bodyRef = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    const a = bodyRef.current;
    if (!a) return;
    const max = Math.round(window.innerHeight * 0.6);
    a.style.height = 'auto';
    a.style.height = `${Math.min(Math.max(a.scrollHeight + 2, 110), max)}px`;
    a.style.overflowY = a.scrollHeight > max ? 'auto' : 'hidden';
  }, [body, open]);
  const meAuthor: Author = { id: me.id, name: me.isAdmin ? 'Саша' : 'Я', username: null, isAdmin: me.isAdmin };

  async function submit() {
    setErr('');
    if (!category) { setErr('Выбери, что это: вопрос, работа на проверку…'); return; }
    if (!body.trim() && !up.ids.length) { setErr('Напиши, что нужно, или приложи картинки'); return; }
    setSending(true);
    try {
      const res = await api<{ success: boolean; id?: string; error?: string }>('/api/cabinet/forum', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'post', category, title, body, images: up.ids }),
      });
      if (!res.success || !res.id) { setErr(res.error || 'Не получилось опубликовать'); return; }
      setOpen(false); setCategory('question'); setTitle(''); setBody(''); up.reset();
      onDone(res.id);
    } catch {
      setErr('Нет связи, попробуй ещё раз');
    } finally {
      setSending(false);
    }
  }

  if (!open) {
    return (
      <button className={`sq-card sq-compose-closed ${spotClosed ? 'sq-spot' : ''}`} onClick={() => setOpen(true)}>
        {spotClosed && <span className="sq-coach sq-coach-up sq-coach-left">{stepTag}Нажми, чтобы создать ветку 👇</span>}
        <Avatar a={meAuthor} />
        <span className="sq-compose-ph">Создать ветку: вопрос, работа, победа…</span>
      </button>
    );
  }

  return (
    <div className={`sq-card sq-compose ${spot ? 'sq-spot' : ''}`} ref={rootRef}>
      <div className="sq-compose-label">{spot ? 'Выбери, что это за ветка:' : 'Что это?'}</div>
      {spot ? (
        // Онбординг: все категории сразу с пояснением, для чего каждая.
        <div className="sq-cat-guide">
          {cats.filter((c) => !c.adminOnly || me.isAdmin).map((c) => (
            <button key={c.key} type="button" className={`sq-cat-opt ${category === c.key ? 'on' : ''}`} onClick={() => setCategory(c.key)}>
              <span className="sq-cat-opt-title">{c.emoji} {c.label}</span>
              <span className="sq-cat-opt-hint">{CATEGORY_HINT[c.key]}</span>
            </button>
          ))}
        </div>
      ) : (
        <>
          <div className="sq-cat-row">
            {cats.filter((c) => !c.adminOnly || me.isAdmin).map((c) => (
              <button key={c.key} type="button" className={`sq-chip ${category === c.key ? 'on' : ''}`} onClick={() => setCategory(c.key)}>
                {c.emoji} {c.label}
              </button>
            ))}
          </div>
          {CATEGORY_HINT[category] && <div className="sq-cat-hint">{CATEGORY_HINT[category]}</div>}
        </>
      )}
      <textarea ref={bodyRef} className="sq-input sq-textarea" rows={5} autoFocus
        placeholder="Что случилось, что делал, в чём вопрос. Ссылки можно вставлять как есть."
        value={body} onChange={(e) => setBody(e.target.value)} />
      <input className="sq-input sq-title-input sq-title-opt" placeholder="Заголовок, если хочешь. Нет — возьмём первую строку" maxLength={140}
        value={title} onChange={(e) => setTitle(e.target.value)} />
      <UploadStrip u={up} />
      {err && <div className="sq-err">{err}</div>}
      <div className="sq-compose-actions">
        <button type="button" className="sq-ghost" onClick={() => fileRef.current?.click()}>📎 Картинки</button>
        <input ref={fileRef} type="file" accept="image/*" multiple hidden
          onChange={(e) => { up.add(e.target.files); e.target.value = ''; }} />
        <span className="sq-flex" />
        <button type="button" className="sq-ghost" onClick={() => setOpen(false)}>Отмена</button>
        <button type="button" className="sq-btn" disabled={sending || up.busy} onClick={submit}>
          {sending ? 'Публикую…' : up.busy ? 'Гружу фото…' : 'Опубликовать'}
        </button>
      </div>
    </div>
  );
}

// ─── ветка целиком ────────────────────────────────────────────

/** Подсказка в ветке. spot — что подсветить: кнопку «Назад» или поле ответа. */
interface ThreadHint { text: string; prefill?: string; live?: boolean; spot?: 'back' | 'input'; bubble?: string; delay?: number }

function Thread({ id, me, cats, focusComment, hint, stepTag = '', onSent, onLoaded, onClose, onDeleted, onImage, onLink }: {
  id: string; me: Me; cats: Category[]; focusComment: string | null;
  hint?: ThreadHint | null; stepTag?: string; onSent?: () => void;
  /** ветка открылась (для онбординга: «открыл чужую ветку» засчитывается сразу) */
  onLoaded?: () => void;
  onClose: () => void; onDeleted: () => void;
  onImage: (ids: string[], i: number) => void; onLink: (u: string) => void;
}) {
  const [post, setPost] = useState<Post | null>(null);
  const [comments, setComments] = useState<Comment[]>([]);
  const [missing, setMissing] = useState(false);
  const [replyTo, setReplyTo] = useState<Comment | null>(null);
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [err, setErr] = useState('');
  const up = useUploads(6);
  const fileRef = useRef<HTMLInputElement>(null);
  const areaRef = useRef<HTMLTextAreaElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const focused = useRef(false);

  const load = useCallback(async () => {
    const data = await api<{ success: boolean; post?: Post; comments?: Comment[] }>(`/api/cabinet/forum?post=${id}`);
    if (!data.success || !data.post) { setMissing(true); return; }
    setPost(data.post); setComments(data.comments || []);
  }, [id]);

  const onLoadedRef = useRef(onLoaded);
  useEffect(() => { onLoadedRef.current = onLoaded; }, [onLoaded]);
  useEffect(() => { load().then(() => onLoadedRef.current?.()).catch(() => setMissing(true)); }, [load]);

  // Шаблон в поле ответа (знакомство) — один раз, пока человек сам ничего не набрал.
  const prefill = hint?.prefill;
  useEffect(() => { if (prefill) setText((t) => t || prefill); }, [prefill]);

  // Пришёл новый комментарий, пока ждали ответ, — показываем его и подсвечиваем.
  const seenCount = useRef<number | null>(null);
  useEffect(() => {
    const n = comments.length;
    if (hint?.live && seenCount.current != null && n > seenCount.current) {
      const last = [...comments].sort((a, b) => a.createdAt.localeCompare(b.createdAt)).at(-1);
      const el = last && document.getElementById(`c-${last.id}`);
      if (el) { el.scrollIntoView({ block: 'center', behavior: 'smooth' }); el.classList.add('sq-flash'); }
    }
    seenCount.current = n;
  }, [comments, hint?.live]);

  // «Назад» подсвечиваем не сразу: сначала даём прочитать пришедший ответ.
  const wantBack = hint?.spot === 'back';
  const [backSpot, setBackSpot] = useState(false);
  useEffect(() => {
    if (!wantBack) { setBackSpot(false); return; }
    const t = setTimeout(() => setBackSpot(true), hint?.delay ?? 4000);
    return () => clearTimeout(t);
  }, [wantBack, hint?.delay]);

  // Ждём ответ (автоответ на знакомство) — перечитываем ветку.
  const live = !!hint?.live;
  useEffect(() => {
    if (!live) return;
    const t = setInterval(() => { load().catch(() => {}); }, 2500);
    return () => clearInterval(t);
  }, [live, load]);

  // Пришли по уведомлению — прокручиваем к нужному комментарию и подсвечиваем.
  useEffect(() => {
    if (!focusComment || focused.current || !comments.length) return;
    const el = document.getElementById(`c-${focusComment}`);
    if (el) { focused.current = true; el.scrollIntoView({ block: 'center' }); el.classList.add('sq-flash'); }
  }, [comments, focusComment]);

  // Поле ответа растёт вместе с текстом.
  useEffect(() => {
    const a = areaRef.current;
    if (!a) return;
    // Потолок: почти полэкрана, дальше прокрутка внутри поля. Пересчёт и когда
    // поле только появилось (шаблон знакомства вставлен до загрузки ветки).
    const max = Math.max(180, Math.round(window.innerHeight * 0.45));
    a.style.height = 'auto';
    a.style.height = `${Math.min(a.scrollHeight + 2, max)}px`;
    a.style.overflowY = a.scrollHeight > max ? 'auto' : 'hidden';
  }, [text, post]);

  async function act(payload: Record<string, unknown>) {
    const res = await api<{ success: boolean; error?: string }>('/api/cabinet/forum', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
    });
    if (!res.success) alert(res.error || 'Не получилось');
    return res.success;
  }

  async function send() {
    if ((!text.trim() && !up.ids.length) || sending) return;
    setSending(true); setErr('');
    try {
      const res = await api<{ success: boolean; id?: string; error?: string }>('/api/cabinet/forum', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'comment', postId: id, parentId: replyTo?.id ?? null, body: text, images: up.ids }),
      });
      if (!res.success) { setErr(res.error || 'Не отправилось'); return; }
      setText(''); setReplyTo(null); up.reset();
      await load();
      onSent?.();
      requestAnimationFrame(() => {
        const el = res.id && document.getElementById(`c-${res.id}`);
        if (el) el.scrollIntoView({ block: 'center', behavior: 'smooth' });
      });
    } catch {
      setErr('Нет связи, попробуй ещё раз');
    } finally {
      setSending(false);
    }
  }

  const roots = comments.filter((c) => !c.parentId);
  const childrenOf = (cid: string) => comments.filter((c) => c.parentId === cid);
  const canModerate = (a: Author) => me.isAdmin || a.id === me.id;
  const c = post ? cats.find((x) => x.key === post.category) : null;

  function renderComment(cm: Comment, nested: boolean) {
    return (
      <div key={cm.id} id={`c-${cm.id}`} className={`sq-cm ${nested ? 'sq-cm-nested' : ''}`}>
        <Avatar a={cm.author} size={nested ? 28 : 32} />
        <div className="sq-cm-main">
          <div className="sq-cm-bubble">
            <div className="sq-cm-head"><Name a={cm.author} /><span className="sq-meta-line">{ago(cm.createdAt)}</span></div>
            {cm.deleted
              ? <div className="sq-cm-deleted">Комментарий удалён</div>
              : <>
                  {cm.body && <div className="sq-cm-body"><RichText text={cm.body} onLink={onLink} /></div>}
                  <ImageGrid ids={cm.images} onOpen={(i) => onImage(cm.images, i)} />
                </>}
          </div>
          {!cm.deleted && (
            <div className="sq-cm-actions">
              <LikeButton kind="comment" id={cm.id} count={cm.likeCount} liked={cm.liked} own={cm.author.id === me.id} />
              <button onClick={() => { setReplyTo(cm); areaRef.current?.focus(); }}>Ответить</button>
              {canModerate(cm.author) && (
                <button onClick={async () => {
                  if (confirm('Удалить комментарий?') && await act({ action: 'delete', kind: 'comment', id: cm.id })) load();
                }}>Удалить</button>
              )}
            </div>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="sq-viewer" role="dialog" aria-modal="true" aria-label={post?.title || 'Ветка'}>
      <div className="sq-viewer-bar">
        <button className={`sq-viewer-back ${backSpot ? 'sq-spot' : ''}`} onClick={onClose}><span className="sq-viewer-chev">‹</span> Назад</button>
        {hint?.bubble && backSpot && <span className="sq-coach sq-coach-left" role="status">{stepTag}{hint.bubble}</span>}
        <span className="sq-viewer-title">{post?.title ?? ''}</span>
        <span className="sq-viewer-pad" />
      </div>

      <div className="sq-viewer-scroll" ref={scrollRef}>
        <div className="sq-viewer-inner">
          {hint?.text && <div className="sq-hint">👉 {hint.text}</div>}
          {missing && <div className="sq-card sq-empty">Ветка удалена или ещё не загрузилась.</div>}
          {!post && !missing && <div className="sq-state"><div className="sq-spinner" /></div>}
          {post && (
            <>
              <article className="sq-full">
                <div className="sq-post-head">
                  <Avatar a={post.author} size={40} />
                  <div className="sq-post-meta">
                    <Name a={post.author} />
                    <span className="sq-meta-line">{ago(post.createdAt)} · {c ? `${c.emoji} ${c.label}` : post.category}</span>
                  </div>
                  {post.solved && <span className="sq-badge sq-badge-ok">✓ Решено</span>}
                </div>
                <h1 className="sq-full-title">{post.title}</h1>
                {post.body && <div className="sq-full-body"><RichText text={post.body} onLink={onLink} /></div>}
                <ImageGrid ids={post.images} onOpen={(i) => onImage(post.images, i)} />
                <div className="sq-full-like">
                  <LikeButton kind="post" id={post.id} count={post.likeCount} liked={post.liked} own={post.author.id === me.id} />
                </div>

                {canModerate(post.author) && (
                  <div className="sq-tools">
                    {post.category !== 'announce' && (
                      <button className={`sq-tool ${post.solved ? 'on' : ''}`} onClick={async () => {
                        if (await act({ action: 'solve', id: post.id, value: !post.solved })) load();
                      }}>{post.solved ? '↺ Открыть снова' : '✓ Вопрос решён'}</button>
                    )}
                    {me.isAdmin && (
                      <button className={`sq-tool ${post.pinned ? 'on' : ''}`} onClick={async () => {
                        if (await act({ action: 'pin', id: post.id, value: !post.pinned })) load();
                      }}>{post.pinned ? 'Открепить' : '📌 Закрепить'}</button>
                    )}
                    <button className="sq-tool sq-tool-danger" onClick={async () => {
                      if (confirm('Удалить ветку целиком?') && await act({ action: 'delete', kind: 'post', id: post.id })) onDeleted();
                    }}>Удалить</button>
                  </div>
                )}
              </article>

              <div className="sq-cm-title">
                {comments.filter((x) => !x.deleted).length
                  ? `${comments.filter((x) => !x.deleted).length} ${plural(comments.filter((x) => !x.deleted).length, 'ответ', 'ответа', 'ответов')}`
                  : 'Ответов пока нет'}
              </div>
              <div className="sq-cms">
                {roots.map((r) => (
                  <Fragment key={r.id}>
                    {renderComment(r, false)}
                    {childrenOf(r.id).map((ch) => renderComment(ch, true))}
                  </Fragment>
                ))}
              </div>
            </>
          )}
        </div>
      </div>

      {post && (
        <div className={`sq-reply ${hint?.spot === 'input' ? 'sq-ring' : ''}`}>
          {(hint?.spot === 'input' || (hint?.bubble && !hint.spot)) && <span className="sq-coach sq-coach-up sq-coach-left" role="status">{hint.spot === 'input' ? stepTag : ''}{hint.bubble ?? 'Напиши здесь и отправь ↓'}</span>}
          {replyTo && (
            <div className="sq-reply-to">
              <span>↩︎ Ответ <b>{replyTo.author.name}</b>{replyTo.body ? `: ${replyTo.body.slice(0, 60)}${replyTo.body.length > 60 ? '…' : ''}` : ''}</span>
              <button onClick={() => setReplyTo(null)} aria-label="Не отвечать на комментарий">×</button>
            </div>
          )}
          <UploadStrip u={up} />
          {err && <div className="sq-err">{err}</div>}
          <div className="sq-reply-row">
            <button className="sq-attach" onClick={() => fileRef.current?.click()} aria-label="Приложить картинки">📎</button>
            <input ref={fileRef} type="file" accept="image/*" multiple hidden
              onChange={(e) => { up.add(e.target.files); e.target.value = ''; }} />
            <textarea ref={areaRef} className="sq-input sq-reply-area" rows={1} placeholder="Написать ответ…"
              value={text} onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) send(); }} />
            <button className="sq-send" disabled={sending || up.busy || (!text.trim() && !up.ids.length)} onClick={send} aria-label="Отправить">
              {sending ? '…' : '↑'}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

const CSS = `
  html, body {
    background: oklch(0.97 0.006 75) !important;
    height: auto !important; min-height: 100% !important;
    overflow-y: auto !important; position: static !important;
  }
  .sq-wrap {
    --sq-bg: oklch(0.97 0.006 75); --sq-text: oklch(0.16 0.015 55);
    --sq-muted: oklch(0.46 0.012 55); --sq-accent: oklch(0.60 0.19 52);
    --sq-accent-soft: oklch(0.93 0.04 52); --sq-surface: oklch(1 0 0);
    --sq-line: oklch(0.90 0.008 75); --sq-ok: oklch(0.50 0.13 155); --sq-ok-soft: oklch(0.94 0.05 155);
    --sq-warn: oklch(0.55 0.15 60); --sq-warn-soft: oklch(0.95 0.05 80);
    max-width: 620px; margin: 0 auto; padding: 26px 16px 60px;
    font-family: 'Manrope', system-ui, sans-serif; color: var(--sq-text);
    background: var(--sq-bg); min-height: 100svh;
  }
  .sq-wrap * { box-sizing: border-box; }
  .sq-wrap button { font-family: inherit; }
  .sq-top { margin-bottom: 18px; }
  .sq-back { display: inline-block; text-decoration: none; color: var(--sq-muted); font-size: 13px; font-weight: 600; margin-bottom: 10px; }
  .sq-back:hover { color: var(--sq-accent); }
  .sq-brand { font-family: 'Archivo', system-ui, sans-serif; font-weight: 900; font-size: 28px; letter-spacing: -0.025em; }
  .sq-sub { color: var(--sq-muted); font-size: 13px; margin-top: 3px; line-height: 1.45; max-width: 46ch; }
  .sq-browser {
    display: inline-block; margin-top: 12px; cursor: pointer; background: none; border: 1px solid var(--sq-line);
    color: var(--sq-muted); font-weight: 600; font-size: 13px; padding: 8px 13px; border-radius: 10px;
  }
  .sq-card {
    display: block; width: 100%; text-align: left; background: var(--sq-surface);
    border: 1px solid var(--sq-line); border-radius: 18px; padding: 16px; margin-bottom: 12px; color: inherit;
  }

  /* аватар и имя */
  .sq-ava {
    flex: 0 0 auto; display: inline-flex; align-items: center; justify-content: center; border-radius: 50%;
    font-family: 'Archivo', system-ui, sans-serif; font-weight: 800; letter-spacing: -0.02em; line-height: 1;
  }
  .sq-ava { position: relative; }
  .sq-ava-img { position: absolute; inset: 0; width: 100%; height: 100%; border-radius: 50%; object-fit: cover; }
  .sq-lvl {
    position: absolute; right: -3px; bottom: -3px; min-width: 17px; height: 17px; padding: 0 4px; border-radius: 999px;
    background: var(--sq-accent); color: #fff; border: 2px solid var(--sq-surface);
    font-family: 'Archivo', system-ui, sans-serif; font-size: 10px; font-weight: 800; line-height: 13px; text-align: center;
  }
  .sq-tabs {
    display: flex; gap: 4px; padding: 4px; margin-bottom: 12px; background: var(--sq-surface);
    border: 1px solid var(--sq-line); border-radius: 14px;
  }
  .sq-tabs button {
    flex: 1; cursor: pointer; border: none; background: none; color: var(--sq-muted); padding: 9px 10px; border-radius: 10px;
    font-family: 'Archivo', system-ui, sans-serif !important; font-weight: 800; font-size: 14px;
  }
  .sq-tabs button.on { background: var(--sq-text); color: var(--sq-bg); }
  .sq-demo {
    font-size: 12.5px; font-weight: 600; color: var(--sq-warn); background: var(--sq-warn-soft);
    border-radius: 12px; padding: 9px 12px; margin-bottom: 12px; line-height: 1.4;
  }
  .sq-onb { border-color: var(--sq-accent); }
  .sq-onb-head { display: flex; align-items: baseline; justify-content: space-between; }
  .sq-onb-title { font-family: 'Archivo', system-ui, sans-serif; font-weight: 900; font-size: 18px; letter-spacing: -0.01em; }
  .sq-onb-count { font-size: 12.5px; font-weight: 700; color: var(--sq-muted); }
  .sq-onb .sq-bar { margin-top: 10px; }
  .sq-onb-list { list-style: none; margin: 14px 0 0; padding: 0; display: flex; flex-direction: column; gap: 7px; }
  .sq-onb-step { display: flex; align-items: center; gap: 10px; font-size: 14px; }
  .sq-onb-mark {
    flex: 0 0 auto; width: 22px; height: 22px; border-radius: 50%; display: inline-flex; align-items: center; justify-content: center;
    font-size: 11.5px; font-weight: 800; background: var(--sq-bg); color: var(--sq-muted); border: 1px solid var(--sq-line);
  }
  .sq-onb-step.done .sq-onb-mark { background: var(--sq-ok-soft); color: var(--sq-ok); border-color: transparent; }
  .sq-onb-step.done .sq-onb-label { color: var(--sq-muted); text-decoration: line-through; }
  .sq-onb-step.now .sq-onb-mark { background: var(--sq-accent); color: #fff; border-color: transparent; }
  .sq-onb-step.now .sq-onb-label { font-weight: 700; }
  .sq-onb-step.next .sq-onb-label { color: var(--sq-muted); }
  .sq-onb-now { margin-top: 14px; padding-top: 12px; border-top: 1px solid var(--sq-line); display: flex; flex-direction: column; gap: 10px; align-items: flex-start; }
  .sq-onb-text { margin: 0; font-size: 14px; line-height: 1.5; }
  .sq-hint {
    background: var(--sq-accent-soft); color: var(--sq-text); border-radius: 12px; padding: 10px 13px;
    font-size: 13.5px; font-weight: 600; line-height: 1.45; margin-bottom: 12px;
  }
  /* подсветка «нажми сюда» в онбординге: кольцо видно и без анимации */
  /* Прожектор: всё вокруг уходит в тёмный градиент, светлым остаётся только то,
     куда нажать. Размытая огромная тень = мягкий край затемнения. */
  .sq-spot {
    position: relative; z-index: 50;
    box-shadow: 0 0 0 3px var(--sq-accent), 0 0 90px 200vmax oklch(0.1 0.01 55 / .6) !important;
    animation: sq-pulse 1.3s ease-in-out infinite;
  }
  /* Только рамка, без затемнения: там, где надо читать вокруг (ветка, на которую отвечаешь). */
  .sq-ring { position: relative; z-index: 50; box-shadow: 0 -2px 0 var(--sq-accent), 0 -10px 30px oklch(0.6 0.19 52 / .25) !important; }
  @keyframes sq-pulse {
    0%, 100% { box-shadow: 0 0 0 3px var(--sq-accent), 0 0 90px 200vmax oklch(0.1 0.01 55 / .6); }
    50% { box-shadow: 0 0 0 6px var(--sq-accent), 0 0 90px 200vmax oklch(0.1 0.01 55 / .6); }
  }
  .sq-coach {
    position: absolute; top: calc(100% + 10px); z-index: 60; width: max-content; max-width: min(320px, calc(100vw - 32px)); white-space: normal; line-height: 1.35; pointer-events: none;
    background: var(--sq-text); color: var(--sq-bg); font-size: 13px; font-weight: 700;
    padding: 8px 12px; border-radius: 10px; box-shadow: 0 6px 20px oklch(0.16 0.015 55 / .25);
    animation: sq-bob 1.3s ease-in-out infinite;
  }
  .sq-coach::before {
    content: ''; position: absolute; top: -6px; width: 12px; height: 12px; background: var(--sq-text); transform: rotate(45deg); border-radius: 2px;
  }
  .sq-coach-right { right: 8px; }
  .sq-coach-right::before { right: 22px; }
  .sq-coach-left { left: 8px; }
  .sq-coach-left::before { left: 26px; }
  .sq-coach-up { top: auto; bottom: calc(100% + 12px); }
  .sq-coach-up::before { top: auto; bottom: -6px; }
  .sq-reply { position: relative; }
  .sq-reply > .sq-coach-left { left: max(8px, calc(50% - 302px)); margin: 0; max-width: min(320px, calc(100vw - 32px)); }
  .sq-notif.sq-spot { overflow: visible; }
  @keyframes sq-bob { 0%, 100% { transform: translateY(0); } 50% { transform: translateY(3px); } }
  .sq-notif-tip { padding: 8px 10px 2px; }
  .sq-skip {
    position: fixed; z-index: 1200; left: 50%; transform: translateX(-50%); bottom: max(14px, env(safe-area-inset-bottom));
    cursor: pointer; border: 1px solid oklch(1 0 0 / .35); background: oklch(0.16 0.015 55 / .85); color: #fff;
    font-size: 12.5px; font-weight: 700; padding: 8px 12px; border-radius: 999px; white-space: nowrap;
  }
  .sq-toast {
    position: fixed; z-index: 1300; left: 50%; top: 40vh; transform: translateX(-50%);
    background: var(--sq-ok); color: #fff; font-weight: 800; font-size: 14px; padding: 10px 16px; border-radius: 999px;
    box-shadow: 0 8px 24px oklch(0.16 0.015 55 / .3); animation: sq-fade .2s ease; white-space: nowrap;
  }
  .sq-search { position: relative; margin: 0 0 10px; }
  .sq-search-ico { position: absolute; left: 13px; top: 50%; transform: translateY(-50%); font-size: 14px; opacity: .7; }
  .sq-search .sq-search-input { padding-left: 40px; padding-right: 38px; border-radius: 14px; background: var(--sq-surface); }
  .sq-search-input::-webkit-search-cancel-button { display: none; }
  .sq-search-x { position: absolute; right: 8px; top: 50%; transform: translateY(-50%); border: none; background: none; cursor: pointer; font-size: 20px; color: var(--sq-muted); padding: 2px 6px; }
  .sq-search-meta { font-size: 12.5px; color: var(--sq-muted); font-weight: 600; margin: -2px 2px 10px; min-height: 0; }
  .sq-cat-hint { font-size: 12.5px; color: var(--sq-muted); line-height: 1.4; margin: -2px 2px 10px; }
  .sq-cat-guide { display: flex; flex-direction: column; gap: 6px; margin-bottom: 12px; }
  .sq-cat-opt {
    display: flex; flex-direction: column; gap: 2px; text-align: left; cursor: pointer; padding: 10px 12px; border-radius: 12px;
    border: 1px solid var(--sq-line); background: var(--sq-surface); color: var(--sq-text);
  }
  .sq-cat-opt.on { border-color: var(--sq-text); box-shadow: inset 0 0 0 1px var(--sq-text); background: var(--sq-bg); }
  .sq-cat-opt-title { font-weight: 800; font-size: 14px; }
  .sq-cat-opt-hint { font-size: 12.5px; color: var(--sq-muted); line-height: 1.4; }
  .sq-spot-label { font-size: 12.5px; font-weight: 800; color: var(--sq-accent); margin-bottom: 10px; }
  .sq-tabs { position: relative; }
  .sq-viewer-bar { position: relative; }
  .sq-viewer-back.sq-spot { border-radius: 10px; padding: 4px 8px; }
  @media (prefers-reduced-motion: reduce) { .sq-spot, .sq-coach { animation: none; } }
  .sq-tabs .sq-tab-bell { flex: 0 0 64px; position: relative; }
  .sq-tab-n {
    position: absolute; top: 3px; right: 6px; min-width: 18px; height: 18px; padding: 0 5px; border-radius: 999px;
    background: var(--sq-accent); color: #fff; font-size: 10.5px; line-height: 18px; font-weight: 800;
  }
  .sq-like {
    display: inline-flex; align-items: center; gap: 5px; cursor: pointer; border: 1px solid var(--sq-line);
    background: var(--sq-surface); color: var(--sq-muted); font-weight: 700; font-size: 12.5px;
    padding: 4px 10px; border-radius: 999px; line-height: 1.2;
  }
  .sq-like:hover { border-color: var(--sq-accent); }
  .sq-like.on { background: var(--sq-accent-soft); border-color: var(--sq-accent); color: var(--sq-accent); }
  .sq-like.own { cursor: default; border-color: transparent; background: none; padding-left: 0; }
  .sq-cm-actions .sq-like { padding: 2px 8px; font-size: 12px; }
  .sq-cm-actions .sq-like.own { padding-left: 0; }
  .sq-full-like { margin-top: 14px; }
  .sq-notifs { padding: 6px; }
  .sq-notif {
    display: flex; width: 100%; gap: 11px; align-items: flex-start; text-align: left; cursor: pointer; border: none;
    background: none; color: inherit; padding: 11px 10px; border-radius: 12px;
  }
  .sq-notif + .sq-notif { margin-top: 2px; }
  .sq-notif.new { background: var(--sq-accent-soft); }
  .sq-notif:hover { background: var(--sq-bg); }
  .sq-notif-main { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 3px; }
  .sq-notif-text { font-size: 14px; line-height: 1.4; }
  .sq-notif-quote { font-size: 13px; color: var(--sq-muted); line-height: 1.4; overflow: hidden; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; }
  .sq-notif-dot { flex: 0 0 auto; width: 9px; height: 9px; border-radius: 50%; background: var(--sq-accent); margin-top: 6px; }
  .sq-me-head { display: flex; align-items: center; gap: 12px; }
  .sq-me-level { font-family: 'Archivo', system-ui, sans-serif; font-weight: 900; font-size: 20px; letter-spacing: -0.02em; }
  .sq-bar { height: 8px; border-radius: 999px; background: var(--sq-line); margin-top: 14px; overflow: hidden; }
  .sq-bar span { display: block; height: 100%; background: var(--sq-accent); border-radius: 999px; }
  .sq-me-next { font-size: 13px; font-weight: 600; color: var(--sq-muted); margin-top: 8px; }
  .sq-levels-row { display: grid; grid-template-columns: repeat(9, 1fr); gap: 4px; }
  .sq-level-cell {
    display: flex; flex-direction: column; align-items: center; gap: 2px; padding: 7px 0; border-radius: 9px; background: var(--sq-bg);
  }
  .sq-level-cell b { font-family: 'Archivo', system-ui, sans-serif; font-size: 14px; }
  .sq-level-cell small { font-size: 10px; color: var(--sq-muted); font-weight: 600; }
  .sq-level-cell.on { background: var(--sq-accent); color: #fff; }
  .sq-level-cell.on small { color: #fff; opacity: .85; }
  .sq-levels-note { font-size: 12px; color: var(--sq-muted); margin-top: 10px; }
  .sq-board { padding: 6px 8px; }
  .sq-board-row { display: flex; align-items: center; gap: 10px; padding: 9px 8px; border-radius: 12px; }
  .sq-board-row + .sq-board-row { margin-top: 2px; }
  .sq-board-me { background: var(--sq-accent-soft); }
  .sq-rank { width: 26px; text-align: center; font-family: 'Archivo', system-ui, sans-serif; font-weight: 800; font-size: 14px; color: var(--sq-muted); }
  .sq-rank-1, .sq-rank-2, .sq-rank-3 { font-size: 19px; }
  .sq-board-name { flex: 1; min-width: 0; overflow: hidden; }
  .sq-board-pts { font-family: 'Archivo', system-ui, sans-serif; font-weight: 800; font-size: 15px; }
  .sq-name { font-weight: 700; font-size: 14px; display: inline-flex; align-items: center; gap: 6px; flex-wrap: wrap; }
  .sq-admin {
    font-size: 10.5px; font-weight: 700; color: var(--sq-accent); background: var(--sq-accent-soft);
    padding: 2px 7px; border-radius: 999px;
  }
  .sq-meta-line { color: var(--sq-muted); font-size: 12px; }

  /* создание ветки */
  .sq-compose-closed { display: flex; align-items: center; gap: 12px; cursor: pointer; transition: border-color .12s; }
  .sq-compose-closed:hover { border-color: var(--sq-accent); }
  .sq-compose-ph { color: var(--sq-muted); font-size: 14.5px; font-weight: 500; }
  .sq-compose-label { font-size: 12px; font-weight: 700; color: var(--sq-muted); margin-bottom: 8px; }
  .sq-cat-row { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 12px; }
  .sq-input {
    width: 100%; font-family: inherit; font-size: 15px; color: var(--sq-text); background: var(--sq-bg);
    border: 1px solid var(--sq-line); border-radius: 12px; padding: 11px 13px;
  }
  .sq-input:focus { outline: none; border-color: var(--sq-accent); }
  .sq-title-input { font-weight: 700; margin-bottom: 8px; }
  .sq-title-opt { font-weight: 400; margin: 8px 0 0; }
  .sq-textarea { resize: vertical; min-height: 110px; max-height: 60vh; line-height: 1.5; }
  .sq-compose-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin-top: 12px; }
  .sq-compose-actions .sq-btn { white-space: nowrap; margin-left: auto; }
  .sq-flex { flex: 1; }
  .sq-ghost {
    background: none; border: none; cursor: pointer; color: var(--sq-muted); font-weight: 600; font-size: 13.5px;
    padding: 9px 8px; border-radius: 9px; white-space: nowrap;
  }
  .sq-ghost:hover { color: var(--sq-text); background: var(--sq-bg); }
  .sq-btn {
    border: none; cursor: pointer; background: var(--sq-accent); color: oklch(1 0 0);
    font-family: 'Archivo', system-ui, sans-serif !important; font-weight: 800; font-size: 14.5px; padding: 10px 18px; border-radius: 11px;
  }
  .sq-btn:disabled { opacity: .55; cursor: default; }
  .sq-err { color: oklch(0.55 0.18 25); font-size: 13px; margin-top: 10px; }

  /* загрузка картинок */
  .sq-up-strip { display: flex; gap: 8px; overflow-x: auto; margin-top: 10px; padding-bottom: 2px; }
  .sq-up { position: relative; flex: 0 0 auto; width: 72px; height: 72px; border-radius: 10px; overflow: hidden; background: var(--sq-line); }
  .sq-up img { width: 100%; height: 100%; object-fit: cover; display: block; }
  .sq-up-bad img { opacity: .35; }
  .sq-up-wait {
    position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; text-align: center;
    background: oklch(1 0 0 / .55); font-size: 10px; font-weight: 700; color: oklch(0.55 0.18 25); padding: 4px;
  }
  .sq-up-x {
    position: absolute; top: 3px; right: 3px; width: 22px; height: 22px; border-radius: 50%; border: none; cursor: pointer;
    background: oklch(0.16 0.015 55 / .75); color: #fff; font-size: 15px; line-height: 1; padding: 0;
  }

  /* фильтры */
  .sq-filters {
    display: flex; gap: 6px; overflow-x: auto; margin: 4px -16px 12px; padding: 2px 16px 4px;
    scrollbar-width: none;
  }
  .sq-filters::-webkit-scrollbar { display: none; }
  .sq-chip {
    flex: 0 0 auto; display: inline-flex; align-items: center; gap: 6px; cursor: pointer; white-space: nowrap;
    background: var(--sq-surface); border: 1px solid var(--sq-line); color: var(--sq-text);
    font-weight: 600; font-size: 13px; padding: 7px 12px; border-radius: 999px; transition: border-color .12s, background .12s;
  }
  .sq-chip:hover { border-color: var(--sq-accent); }
  .sq-chip.on { background: var(--sq-text); border-color: var(--sq-text); color: var(--sq-bg); }
  .sq-chip-wait { border-color: var(--sq-accent); color: var(--sq-accent); }
  .sq-chip-wait.on { background: var(--sq-accent); border-color: var(--sq-accent); color: #fff; }
  .sq-chip-n {
    min-width: 19px; height: 19px; border-radius: 999px; background: var(--sq-accent); color: #fff;
    font-size: 11px; font-weight: 800; display: inline-flex; align-items: center; justify-content: center; padding: 0 5px;
  }
  .sq-chip-wait.on .sq-chip-n { background: #fff; color: var(--sq-accent); }

  /* карточка ветки */
  .sq-post { cursor: pointer; transition: border-color .12s, transform .12s; }
  .sq-post:hover { border-color: oklch(0.80 0.06 52); }
  .sq-post:active { transform: translateY(1px); }
  .sq-pinned { border-color: oklch(0.85 0.07 52); background: oklch(0.995 0.008 75); }
  .sq-pin-label { font-size: 11.5px; font-weight: 700; color: var(--sq-accent); margin-bottom: 10px; }
  .sq-post-head { display: flex; align-items: center; gap: 10px; }
  .sq-post-meta { display: flex; flex-direction: column; gap: 1px; flex: 1; min-width: 0; }
  .sq-badge { flex: 0 0 auto; font-size: 11.5px; font-weight: 700; padding: 4px 9px; border-radius: 999px; white-space: nowrap; }
  .sq-badge-ok { background: var(--sq-ok-soft); color: var(--sq-ok); }
  .sq-badge-wait { background: var(--sq-warn-soft); color: var(--sq-warn); }
  .sq-post-title {
    font-family: 'Archivo', system-ui, sans-serif; font-weight: 800; font-size: 17.5px; letter-spacing: -0.015em;
    line-height: 1.22; margin: 12px 0 0; text-wrap: pretty;
  }
  .sq-post-excerpt {
    color: var(--sq-muted); font-size: 14px; line-height: 1.5; margin: 6px 0 0;
    display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden;
  }
  .sq-thumbs { display: grid; grid-template-columns: repeat(4, 1fr); gap: 6px; margin-top: 12px; }
  .sq-thumb { position: relative; aspect-ratio: 1; border-radius: 10px; overflow: hidden; background: var(--sq-line); }
  .sq-thumb img { width: 100%; height: 100%; object-fit: cover; display: block; }
  .sq-post-foot { display: flex; align-items: center; gap: 10px; margin-top: 14px; padding-top: 12px; border-top: 1px solid var(--sq-line); }
  .sq-count { font-size: 13px; font-weight: 700; color: var(--sq-text); white-space: nowrap; }
  .sq-repliers { display: inline-flex; }
  .sq-repliers .sq-ava { border: 2px solid var(--sq-surface); margin-left: -6px; }
  .sq-repliers .sq-ava:first-child { margin-left: 0; }
  .sq-last { margin-left: auto; color: var(--sq-muted); font-size: 12px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; min-width: 0; }
  .sq-empty { color: var(--sq-muted); font-size: 14px; line-height: 1.5; }

  /* ветка целиком */
  .sq-viewer {
    position: fixed; inset: 0; z-index: 1000; display: flex; flex-direction: column;
    background: var(--sq-bg); animation: sq-fade .16s ease;
  }
  @keyframes sq-fade { from { opacity: 0; } to { opacity: 1; } }
  .sq-viewer-bar {
    flex: 0 0 auto; display: flex; align-items: center; gap: 10px; padding: 10px 12px;
    padding-top: max(10px, env(safe-area-inset-top)); background: var(--sq-surface); border-bottom: 1px solid var(--sq-line);
  }
  .sq-viewer-back {
    flex: 0 0 auto; display: inline-flex; align-items: center; gap: 2px; cursor: pointer; border: none; background: none;
    color: var(--sq-accent); font-family: 'Archivo', system-ui, sans-serif !important; font-weight: 800; font-size: 15px; padding: 4px 2px;
  }
  .sq-viewer-chev { font-size: 22px; line-height: 1; margin-top: -1px; }
  .sq-viewer-title {
    flex: 1; min-width: 0; text-align: center; font-family: 'Archivo', system-ui, sans-serif; font-weight: 800;
    font-size: 14.5px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
  }
  .sq-viewer-pad { flex: 0 0 auto; width: 60px; }
  .sq-viewer-scroll { flex: 1 1 auto; overflow-y: auto; -webkit-overflow-scrolling: touch; }
  .sq-viewer-inner { max-width: 620px; margin: 0 auto; padding: 18px 16px 24px; }
  .sq-full { background: var(--sq-surface); border: 1px solid var(--sq-line); border-radius: 18px; padding: 18px; }
  .sq-full-title {
    font-family: 'Archivo', system-ui, sans-serif; font-weight: 900; font-size: 22px; letter-spacing: -0.02em;
    line-height: 1.18; margin: 14px 0 0; text-wrap: pretty;
  }
  .sq-full-body { font-size: 15px; line-height: 1.6; margin-top: 10px; white-space: pre-wrap; overflow-wrap: anywhere; }
  .sq-link { color: var(--sq-accent); text-decoration: underline; text-underline-offset: 2px; word-break: break-all; }
  .sq-grid { display: grid; gap: 6px; margin-top: 12px; border-radius: 12px; overflow: hidden; }
  .sq-grid-1 { grid-template-columns: 1fr; }
  .sq-grid-2, .sq-grid-4 { grid-template-columns: 1fr 1fr; }
  .sq-grid-3 { grid-template-columns: 1fr 1fr 1fr; }
  .sq-grid-cell { position: relative; border: none; padding: 0; cursor: zoom-in; background: var(--sq-line); aspect-ratio: 1; overflow: hidden; }
  .sq-grid-1 .sq-grid-cell { aspect-ratio: auto; max-height: 520px; }
  .sq-grid-cell img { width: 100%; height: 100%; object-fit: cover; display: block; }
  .sq-grid-1 .sq-grid-cell img { object-fit: contain; background: var(--sq-bg); max-height: 520px; }
  .sq-grid-more {
    position: absolute; inset: 0; display: flex; align-items: center; justify-content: center;
    background: oklch(0.16 0.015 55 / .5); color: #fff; font-family: 'Archivo', system-ui, sans-serif; font-weight: 800; font-size: 20px;
  }
  .sq-tools { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 16px; padding-top: 14px; border-top: 1px solid var(--sq-line); }
  .sq-tool {
    cursor: pointer; background: var(--sq-bg); border: 1px solid var(--sq-line); color: var(--sq-text);
    font-weight: 600; font-size: 12.5px; padding: 7px 11px; border-radius: 9px;
  }
  .sq-tool.on { background: var(--sq-ok-soft); border-color: transparent; color: var(--sq-ok); }
  .sq-tool-danger { color: oklch(0.55 0.18 25); margin-left: auto; }
  .sq-cm-title { font-family: 'Archivo', system-ui, sans-serif; font-weight: 800; font-size: 14px; margin: 22px 2px 12px; }
  .sq-cms { display: flex; flex-direction: column; gap: 12px; }
  .sq-cm { display: flex; gap: 9px; align-items: flex-start; border-radius: 14px; transition: background .6s; }
  .sq-cm-nested { margin-left: 41px; }
  .sq-cm-main { flex: 1; min-width: 0; }
  .sq-cm-bubble { background: var(--sq-surface); border: 1px solid var(--sq-line); border-radius: 4px 14px 14px 14px; padding: 9px 12px 11px; }
  .sq-cm-head { display: flex; align-items: baseline; gap: 8px; flex-wrap: wrap; }
  .sq-cm-body { font-size: 14.5px; line-height: 1.55; margin-top: 3px; white-space: pre-wrap; overflow-wrap: anywhere; }
  .sq-cm-deleted { color: var(--sq-muted); font-size: 13px; font-style: italic; margin-top: 3px; }
  .sq-cm-actions { display: flex; gap: 14px; padding: 4px 4px 0; }
  .sq-cm-actions button {
    background: none; border: none; cursor: pointer; padding: 2px 0; color: var(--sq-muted); font-size: 12.5px; font-weight: 700;
  }
  .sq-cm-actions button:hover { color: var(--sq-accent); }
  .sq-flash .sq-cm-bubble { border-color: var(--sq-accent); box-shadow: 0 0 0 3px var(--sq-accent-soft); }

  /* поле ответа */
  .sq-reply {
    flex: 0 0 auto; background: var(--sq-surface); border-top: 1px solid var(--sq-line);
    padding: 10px 12px; padding-bottom: max(10px, env(safe-area-inset-bottom));
  }
  .sq-reply > * { max-width: 620px; margin-left: auto; margin-right: auto; }
  .sq-reply-to {
    display: flex; align-items: center; gap: 8px; font-size: 12.5px; color: var(--sq-muted);
    background: var(--sq-bg); border-radius: 10px; padding: 7px 10px; margin-bottom: 8px;
  }
  .sq-reply-to span { flex: 1; min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .sq-reply-to button { background: none; border: none; cursor: pointer; font-size: 18px; color: var(--sq-muted); line-height: 1; padding: 0 2px; }
  .sq-reply-row { display: flex; align-items: flex-end; gap: 8px; }
  .sq-reply-area { resize: none; line-height: 1.45; padding: 10px 13px; border-radius: 20px; min-height: 42px; max-height: 45vh; overflow-y: hidden; }
  @media (pointer: fine) { .sq-reply-area { resize: vertical; border-radius: 16px; } }
  .sq-attach {
    flex: 0 0 auto; width: 42px; height: 42px; border-radius: 50%; border: 1px solid var(--sq-line);
    background: var(--sq-bg); cursor: pointer; font-size: 17px;
  }
  .sq-send {
    flex: 0 0 auto; width: 42px; height: 42px; border-radius: 50%; border: none; cursor: pointer;
    background: var(--sq-accent); color: #fff; font-size: 20px; font-weight: 800;
  }
  .sq-send:disabled { opacity: .4; cursor: default; }

  /* просмотр картинки */
  .sq-lightbox {
    position: fixed; inset: 0; z-index: 1100; background: oklch(0.1 0.01 55 / .94);
    display: flex; align-items: center; justify-content: center; padding: 16px; animation: sq-fade .14s ease;
  }
  .sq-lightbox img { max-width: 100%; max-height: 100%; object-fit: contain; border-radius: 6px; }
  .sq-lb-count { position: absolute; bottom: max(18px, env(safe-area-inset-bottom)); color: #fff; font-size: 13px; font-weight: 700; opacity: .8; }
  .sq-lb-x {
    position: absolute; top: max(12px, env(safe-area-inset-top)); right: 12px; width: 40px; height: 40px; border-radius: 50%;
    border: none; background: oklch(1 0 0 / .14); color: #fff; font-size: 24px; cursor: pointer;
  }

  /* вход и замок */
  .sq-login-title { font-family: 'Archivo', system-ui, sans-serif; font-weight: 800; font-size: 16px; }
  .sq-login-sub { color: var(--sq-muted); font-size: 12.5px; margin: 4px 0 12px; line-height: 1.4; }
  .sq-tg-login { margin-top: 4px; min-height: 46px; }
  .sq-login-alt { display: inline-block; margin-top: 12px; text-decoration: none; color: var(--sq-muted); font-size: 13px; font-weight: 600; }
  .sq-lock-badge {
    display: inline-block; font-size: 12px; font-weight: 700; color: var(--sq-muted);
    background: var(--sq-bg); border: 1px solid var(--sq-line); padding: 5px 10px; border-radius: 999px;
  }
  .sq-lock-h1 { font-family: 'Archivo', system-ui, sans-serif; font-weight: 900; font-size: 24px; letter-spacing: -0.02em; margin: 12px 0 8px; }
  .sq-lock-p { font-size: 14.5px; line-height: 1.55; margin: 0 0 18px; }
  .sq-cta {
    display: block; text-align: center; text-decoration: none; background: var(--sq-accent); color: #fff;
    font-family: 'Archivo', system-ui, sans-serif; font-weight: 800; font-size: 15px; padding: 13px 18px; border-radius: 11px;
  }
  .sq-state { text-align: center; padding: 48px 16px; }
  .sq-state p { color: var(--sq-muted); margin: 0; }
  .sq-spinner {
    width: 24px; height: 24px; border: 3px solid var(--sq-line); border-top-color: var(--sq-accent);
    border-radius: 50%; margin: 0 auto 12px; animation: sq-spin .8s linear infinite; display: inline-block;
  }
  .sq-spinner-sm { width: 18px; height: 18px; border-width: 2px; margin: 0; }
  @keyframes sq-spin { to { transform: rotate(360deg); } }
  @media (prefers-reduced-motion: reduce) { .sq-viewer, .sq-lightbox { animation: none; } }
`;

export default function SoobshchestvoPage() {
  return <SoobshchestvoInner />;
}
