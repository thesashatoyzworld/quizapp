'use client';

import { Fragment, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { waitForTelegramWebApp, type TelegramWebAppLike } from '@/lib/telegram-ready';
import { previewAs } from '@/lib/uniq/preview';
import OpenInBrowser from '@/components/OpenInBrowser';

// «Залёты ниши»: pick a niche once, every Monday the 3 reels that took off in it, with why and
// which hook to take. Data: /api/cabinet/zalety (picks come from the bank of donors).

const BOT_URL = 'https://t.me/testtoyzbot';
// 17.12: the agent's fence was tested with this line (za/fence-test).
// Microsoft Clarity is loaded for the whole site (components/ClarityTag); this page only adds tags.
type ClarityFn = (...args: unknown[]) => void;

type Sub = { id: string; title: string };
type Niche = { id: string; title: string; subs: Sub[] };
type Pick = { pos: number; code: string; author: string; url: string; plays: number; median: number; x: number; posted: string | null; why: string; zahod: string; sub: string | null; near?: boolean;
  about?: string | null; hook?: string | null; steps?: string[] | null; structure?: { name: string; sec: string; what: string }[] | null; speech?: string | null; duration?: number | null };
const ALL_SUBS = 'all';
type Offer = 'potok' | '360';
type Ref = { link: string; invited: number; credited: number };
type Data = {
  niches: Niche[]; choice: { niche: string | null; sub: string | null; custom: string | null; nextChange: string | null; notify?: boolean } | null;
  view: string | null; week: string | null; weeks: string[]; picks: Pick[];
  more: number; paid: boolean; unlocked?: boolean; all: boolean; bonus?: number; base?: number; member: boolean; channel: string | null; ref: Ref | null; offer: Offer | null;
};

// A/B offer under the free top-3. One per person (the cabinet picks it by id); utm_medium tells them apart.
const OFFERS: Record<Offer, { file: string; title: (more: number) => string; text: (more: number) => string; cta: string; note: string; url: string; bar: string; barNote: string[]; barCta: string }> = {
  potok: {
    file: 'поток_спроса.exe',
    title: () => 'Заход есть. Теперь налей в него свой смысл',
    text: () => 'В «Потоке Спроса» показываю, как брать заход, который уже залетел в твоей нише, и превращать его в свой рилс, а не в копию.',
    cta: 'Забрать «Поток Спроса»',
    note: 'сначала видео на 6 минут, потом решаешь',
    url: 'https://thesashatoyz.com/potok-sprosa?utm_source=kabinet&utm_medium=zalety_a&utm_campaign=potok',
    bar: 'Увеличить твои охваты за следующие 7 дней',
    barNote: [],
    barCta: 'Забрать',
  },
  '360': {
    file: 'личный_бренд_360.exe',
    title: () => 'Личный бренд на 360',
    text: () => 'Выведем твой контент, продукт и продажи на новый уровень. Через 3 месяца есть результат под твой запрос или вернём деньги.',
    cta: 'Встать в лист ожидания',
    note: 'напишу лично, когда открою набор',
    url: 'https://thesashatoyz.com/360?from=zalety-b&utm_source=kabinet&utm_medium=zalety_b&utm_campaign=360',
    bar: 'Личный бренд на 360',
    barNote: [],
    barCta: 'В лист',
  },
};

type Track = (ev: string, meta?: Record<string, string | number | boolean>) => void;

/** Our own pages (landing, payment) open in the same Mini App window: tg.openLink would throw the
 *  person out to the external browser, away from Telegram and their login. */
type Haptic = 'select' | 'light' | 'medium' | 'success' | 'error';
/** Telegram vibration: selection for chips, light for taps, medium for the main action, success/error for results. */
function haptic(tg: unknown, kind: Haptic) {
  const h = (tg as { HapticFeedback?: { selectionChanged?: () => void; impactOccurred?: (s: string) => void; notificationOccurred?: (s: string) => void } } | null)?.HapticFeedback;
  if (!h) return;
  try {
    if (kind === 'select') h.selectionChanged?.();
    else if (kind === 'success' || kind === 'error') h.notificationOccurred?.(kind);
    else h.impactOccurred?.(kind);
  } catch { /* old client */ }
}

function goInside(url: string) {
  window.location.href = url;
}

function OfferCard({ kind, onTrack }: { kind: Offer; onTrack: Track }) {
  const o = OFFERS[kind];
  useEffect(() => {
    try {
      const k = `zl:view:${kind}`;
      if (sessionStorage.getItem(k)) return;
      sessionStorage.setItem(k, '1');
    } catch { /* private mode: count every view */ }
    onTrack('cta_view', { offer: kind });
  }, [kind, onTrack]);
  return (
    <aside className="zl-bar" aria-label={o.bar}>
      <div className="zl-bar-in">
        <div className="zl-bar-txt"><b>{o.bar}</b>{o.barNote.length > 0 && <span>{o.barNote.map((n, i) => <Fragment key={n}>{i > 0 ? ' · ' : ''}<i>{n}</i></Fragment>)}</span>}</div>
        <a className="zl-bar-cta" href={o.url} target="_blank" rel="noopener"
          onClick={(e) => { haptic((window as unknown as { Telegram?: { WebApp?: unknown } }).Telegram?.WebApp, 'medium'); onTrack('cta_click', { offer: kind }); e.preventDefault(); goInside(o.url); }}>{o.barCta} →</a>
      </div>
    </aside>
  );
}

const plural = (n: number, one: string, few: string, many: string) => {
  const a = n % 10, b = n % 100;
  return a === 1 && b !== 11 ? one : a >= 2 && a <= 4 && (b < 12 || b > 14) ? few : many;
};
function views(n: number) {
  if (n >= 1e6) return `${(n / 1e6).toFixed(1).replace('.', ',').replace(',0', '')} млн`;
  if (n >= 1e3) return `${Math.round(n / 1e3)} тыс.`;
  return String(n);
}
const times = (x: number) => (x >= 10 ? Math.round(x) : Math.round(x * 10) / 10).toString().replace('.', ',');
const ddmm = (iso: string | null) => (iso ? `${iso.slice(8, 10)}.${iso.slice(5, 7)}` : '');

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
  return <div ref={ref} className="zl-tg-login" />;
}

// 02.12 Sasha: a ready prompt to paste into ChatGPT/Claude and get one's own reel built on this hit.
function reelPrompt(p: Pick, niche: string) {
  return [
    `Ты сценарист коротких вертикальных видео (Reels). Помоги мне снять свой рилс по примеру ролика, который недавно залетел в нише «${niche}».`,
    '',
    'ПРИМЕР',
    p.about ? `О чём: ${p.about}` : null,
    `Цифры: ${p.plays.toLocaleString('ru-RU')} просмотров, обычно у автора ${p.median.toLocaleString('ru-RU')} (×${String(p.x).replace('.', ',')} к обычному).`,
    p.hook ? `Первые секунды: «${p.hook.replace(/^[«"]|[»"]$/g, '')}»` : null,
    p.structure && p.structure.length ? `Структура по блокам:\n${p.structure.map((b, i) => `${i + 1}. ${b.name}${b.sec ? ` (${b.sec} с)` : ''}: ${b.what}`).join('\n')}` : null,
    p.why ? `Почему залетел: ${p.why}` : null,
    p.zahod ? `Заход: ${p.zahod}` : null,
    p.speech ? `Текст ролика: ${p.speech.slice(0, 2500)}` : null,
    '',
    'ОБО МНЕ',
    `Моя ниша: ${niche}. Чем я занимаюсь и кому помогаю: [напиши 1-2 предложения]`,
    'Пример из моей работы, история клиента или частый вопрос: [напиши]',
    '',
    'ЗАДАЧА',
    'Сначала задай мне 3 коротких вопроса, если чего-то не хватает. Потом напиши сценарий моего рилса на 30-45 секунд по тому же заходу, но про мою работу:',
    '1) первая фраза, которая останавливает ленту, 3 варианта;',
    p.structure && p.structure.length ? '2) текст ролика по тем же блокам, что в примере (название блока и секунды), разговорно, как я говорю вслух;' : '2) текст ролика по секундам, разговорно, как я говорю вслух;',
    '3) что показывать в кадре и текст на экране;',
    '4) подпись к рилсу и призыв в конце.',
    'Не копируй пример дословно: бери механику, а не слова.',
  ].filter((x) => x !== null).join('\n');
}

function PromptBlock({ p, niche, onTrack }: { p: Pick; niche: string; onTrack: Track }) {
  const [done, setDone] = useState(false);
  const text = reelPrompt(p, niche);
  const copy = async () => {
    haptic((window as unknown as { Telegram?: { WebApp?: unknown } }).Telegram?.WebApp, 'success');
    onTrack('prompt_copy', { code: p.code });
    try { await navigator.clipboard.writeText(text); setDone(true); }
    catch { window.prompt('Скопируй промпт', text); }
  };
  return (
    <div className="zl-prompt">
      <div className="zl-h">Собрать свой рилс через нейросеть</div>
      <p>Скопируй промпт и вставь в ChatGPT или Claude. Нейросеть спросит про твою работу и напишет сценарий по этому заходу.</p>
      <button type="button" className="zl-cta" onClick={() => { void copy(); }}>{done ? 'Промпт скопирован ✓' : 'Скопировать промпт'}</button>
    </div>
  );
}

// compact (02.12 Sasha): in the feed only the cover, numbers and the start of «Заход себе»; the full breakdown opens inside.
function PickCard({ p, onOpen, onTrack, subTitle, onMore, niche, place }: { p: Pick; onOpen: (url: string) => void; onTrack: Track; subTitle?: string; onMore?: () => void; niche?: string; place?: number }) {
  const ref = useRef<HTMLElement>(null);
  // One card_view per card and session: shows how far down people actually scroll.
  // 25.12: p.pos is the number in the bank, and for a person with a sub the cards are re-ranked
  // (their sub first), so the first card can be №7. meta.i is the place in the person's own
  // carousel: only it answers «сколько людей дошли до второй и третьей карточки».
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver((es) => {
      if (!es.some((e) => e.isIntersecting)) return;
      io.disconnect();
      try { const k = `zl:seen:${p.code}`; if (sessionStorage.getItem(k)) return; sessionStorage.setItem(k, '1'); } catch { /* count anyway */ }
      onTrack('card_view', place ? { pos: p.pos, code: p.code, i: place } : { pos: p.pos, code: p.code });
    }, { threshold: 0.5 });
    io.observe(el);
    return () => io.disconnect();
  }, [p.code, p.pos, place, onTrack]);
  const open = (where: string) => { haptic((window as unknown as { Telegram?: { WebApp?: unknown } }).Telegram?.WebApp, 'light'); onTrack('reel_open', { pos: p.pos, code: p.code, where }); onOpen(p.url); };
  return (
    <article className="zl-pick" ref={ref}>
      <button type="button" className="zl-cover" onClick={() => (onMore ? onMore() : open('cover'))} aria-label={onMore ? `Разбор рилса @${p.author}` : `Открыть рилс @${p.author}`}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={`/api/zalety/cover/${encodeURIComponent(p.code)}`} alt="" loading="lazy" />
        <span className="zl-x">×{times(p.x)}</span>
      </button>
      <div className="zl-body">
        <div className="zl-meta">
          <b>{views(p.plays)} {p.plays >= 1000 ? 'просмотров' : plural(p.plays, 'просмотр', 'просмотра', 'просмотров')}</b>
          <span>обычно у автора {views(p.median)}</span>
        </div>
        <div className="zl-author">@{p.author}{p.posted ? ` · ${ddmm(p.posted)}` : ''}</div>
        {p.near && subTitle && <div className="zl-near">Соседнее направление: {subTitle.toLowerCase()}. Заход переносится</div>}
        {onMore ? (
          <>
            {(p.about || p.why) && (
              <div className="zl-block zl-clamp">
                <div className="zl-h">О чём ролик</div>
                <p>{p.about || p.why}</p>
              </div>
            )}
            <button type="button" className="zl-open" onClick={onMore}>Разбор →</button>
          </>
        ) : (<>
        {p.about && (
          <div className="zl-block">
            <div className="zl-h">О чём ролик</div>
            <p>{p.about}</p>
          </div>
        )}
        {p.hook && (
          <div className="zl-block">
            <div className="zl-h">Первые секунды</div>
            <p>«{p.hook.replace(/^[«"]|[»"]$/g, '')}»</p>
          </div>
        )}
        {p.structure && p.structure.length > 0 && (
          <div className="zl-block">
            <div className="zl-h">Структура ролика</div>
            <ol className="zl-struct">{p.structure.map((b, i) => (
              <li key={i}><div className="zl-struct-top"><b>{b.name}</b>{b.sec && <span>{b.sec} с</span>}</div><p>{b.what}</p></li>
            ))}</ol>
          </div>
        )}
        {p.why && (
          <div className="zl-block">
            <div className="zl-h">Почему залетел</div>
            <p>{p.why}</p>
          </div>
        )}
        {p.zahod && (
          <div className="zl-block zl-zahod">
            <div className="zl-h">Заход себе</div>
            <p>{p.zahod}</p>
          </div>
        )}
        {p.steps && p.steps.length > 0 && (
          <div className="zl-block">
            <div className="zl-h">Как повторить у себя</div>
            <ol className="zl-steps-list">{p.steps.map((x) => <li key={x}>{x}</li>)}</ol>
          </div>
        )}
        {p.speech && (
          <details className="zl-speech" onToggle={(e) => { if ((e.target as HTMLDetailsElement).open) onTrack('speech_open', { code: p.code }); }}>
            <summary>Текст ролика{p.duration ? ` · ${p.duration} с` : ''}</summary>
            <p>{p.speech}</p>
          </details>
        )}
        {niche && <PromptBlock p={p} niche={niche} onTrack={onTrack} />}
        <button type="button" className="zl-open" onClick={() => open('button')}>Смотреть рилс →</button>
        </>)}
      </div>
    </article>
  );
}

/** Before the channel: one hit is open, the rest of the week waits behind the subscription. */
function SubCard({ more, open, onSubscribe, onRetry, onSeen, busy, note }: { more: number; open: number; onSubscribe: () => void; onRetry: () => void; onSeen: () => void; busy: boolean; note: string | null }) {
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof IntersectionObserver === 'undefined') { onSeen(); return; }
    const io = new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting)) { io.disconnect(); onSeen(); } }, { threshold: 0.5 });
    io.observe(el);
    return () => io.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <section className="zl-card zl-subcard" id="zl-subcard" ref={ref}>
      <div className="zl-title">Подпишись на канал и открой ещё {open} {plural(open, 'залёт', 'залёта', 'залётов')}</div>
      <p className="zl-p">Подпишись на мой канал и нажми «Я подписался».</p>
      <button type="button" className="zl-cta" onClick={onSubscribe}>Подписаться на канал</button>
      <button type="button" className="zl-ghost" disabled={busy} onClick={onRetry}>{busy ? 'Проверяю…' : 'Я подписался'}</button>
      {note && <div className="zl-error" role="status">{note}</div>}
    </section>
  );
}

function LockedCard({ more, onOpen }: { more: number; onOpen: () => void }) {
  return (
    <button type="button" className="zl-locked" onClick={onOpen}>
      <span className="zl-locked-ico" aria-hidden="true">🔒</span>
      <b>Ещё {more} {plural(more, 'залёт', 'залёта', 'залётов')} этой недели</b>
      <span>Каждый друг открывает +1 залёт каждую неделю →</span>
    </button>
  );
}

// 02.12 Sasha: reel cards swipe sideways, so what comes after them (subscribe, referral, «скоро») is one
// screen away instead of three. Scroll-snap, the next card peeks out; dots + «N из M» under the row.
// 17.12: the dots were the only hint that the week has more than one hit, and people scroll down, not
// sideways: «N из M» next to them and a full-width «Следующий залёт →» right under the card.
// 01.01: on the last card the row just ended silently, and the week's whole product is over in
// 27-39 s. In place of «Следующий залёт →» there is now the promise of the next Monday.
function PickCarousel({ children, count, onTrack, tail }: { children: React.ReactNode; count: number; onTrack: Track; tail?: React.ReactNode }) {
  const row = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState(0);
  const last = at >= count - 1;
  useEffect(() => {
    if (!last || count < 2) return;
    try { if (sessionStorage.getItem('zl:weekend')) return; sessionStorage.setItem('zl:weekend', '1'); } catch { /* count anyway */ }
    onTrack('week_end', { count });
  }, [last, count, onTrack]);
  const onScroll = () => {
    const el = row.current; if (!el) return;
    const w = (el.firstElementChild as HTMLElement | null)?.offsetWidth || el.clientWidth;
    const i = Math.round(el.scrollLeft / (w + 10));
    if (i !== at) { setAt(i); haptic((window as unknown as { Telegram?: { WebApp?: unknown } }).Telegram?.WebApp, 'select'); }
  };
  const go = (i: number) => {
    const el = row.current; const card = el?.children[i] as HTMLElement | undefined;
    if (el && card) el.scrollTo({ left: card.offsetLeft - el.offsetLeft - 16, behavior: 'smooth' });
  };
  if (count < 2) return <>{children}</>;
  return (
    <div className="zl-car">
      <div className="zl-car-nav">
        <div className="zl-dots">{Array.from({ length: count }, (_, i) => (
          <button key={i} type="button" aria-label={`Залёт ${i + 1}`} className={i === at ? 'zl-dot zl-dot-on' : 'zl-dot'} onClick={() => go(i)} />
        ))}</div>
        <span className="zl-car-of">{at + 1} из {count}</span>
      </div>
      <div className="zl-car-row" ref={row} onScroll={onScroll}>{children}</div>
      {last ? tail : (
        <button type="button" className="zl-car-next" onClick={() => {
          haptic((window as unknown as { Telegram?: { WebApp?: unknown } }).Telegram?.WebApp, 'light');
          onTrack('card_next', { to: at + 2 });
          go(at + 1);
        }}>Следующий залёт →</button>
      )}
    </div>
  );
}

// 02.12 Sasha: the next tools, shown as «скоро» screens; «Сообщить, когда запустим» measures who wants which.
type Soon = 'insta' | 'prodaj' | 'karuseli';
const SOON: Record<Soon, { title: string; short: string; text: string; points: string[] }> = {
  insta: {
    title: 'Подключение Instagram',
    short: 'Анализ твоего профиля',
    text: 'Подключаешь свой Instagram одной кнопкой, и я разбираю твой профиль: какие рилсы залетели и почему, что из них повторять, а что не работает.',
    points: ['Твой обычный охват и залёты на его фоне', 'Что сохраняют и пересылают чаще', 'Только чтение: публиковать ничего не будем'],
  },
  prodaj: {
    title: 'Продающий контент',
    short: 'Рилсы, которые приводят клиентов',
    text: 'Не просто залёты по просмотрам, а рилсы твоей ниши, после которых люди пишут и покупают: по комментариям и заявкам под ними.',
    points: ['Рилсы, под которыми спрашивают цену и пишут «хочу»', 'Какой заход ведёт к заявке', 'Каждую неделю по твоей нише'],
  },
  karuseli: {
    title: 'Карусели',
    short: 'Залёты каруселей в твоей нише',
    text: 'То же, что залёты рилсов, только для каруселей: какие карусели в твоей нише залетели на этой неделе и какой заход взять себе.',
    points: ['Обложки, которые залетели', 'Почему их сохраняют', 'Каждую неделю по твоей нише'],
  },
};

function SoonList({ onOpen }: { onOpen: (k: Soon) => void }) {
  return (
    <section className="zl-soon">
      <div className="zl-soon-h">Скоро в залётах</div>
      {(Object.keys(SOON) as Soon[]).map((k) => (
        <button key={k} type="button" className="zl-soon-row" onClick={() => onOpen(k)}>
          <span><b>{SOON[k].title}</b><span>{SOON[k].short}</span></span>
          <span className="zl-soon-tag">скоро</span>
        </button>
      ))}
    </section>
  );
}

function SoonScreen({ k, inTg, wanted, onWant, onBack }: { k: Soon; inTg: boolean; wanted: boolean; onWant: () => void; onBack: () => void }) {
  const f = SOON[k];
  return (
    <section className="zl-refs">
      {!inTg && <button type="button" className="zl-back zl-back-btn" onClick={onBack}>‹ К залётам</button>}
      <div className="zl-soon-top"><span className="zl-soon-tag">в разработке</span></div>
      <h1 className="zl-refs-h">{f.title}</h1>
      <p className="zl-p">{f.text}</p>
      <div className="zl-soon-points">{f.points.map((x) => <div key={x}>{x}</div>)}</div>
      {wanted
        ? <p className="zl-p zl-soon-done">Готово. Напишу в бот, как только запустим.</p>
        : <button type="button" className="zl-cta" onClick={onWant}>Сообщить, когда запустим</button>}
      <button type="button" className="zl-ghost" onClick={onBack}>К залётам</button>
    </section>
  );
}

function RefScreen({ refInfo, more, open, onShare, onCopy, copied, onBack }: {
  refInfo: Ref; more: number; all: boolean; open: number; onShare: () => void; onCopy: () => void; copied: boolean; onBack: () => void;
}) {
  return (
    <section className="zl-refs">
      <button type="button" className="zl-back zl-back-btn" onClick={onBack}>‹ К залётам</button>
      <h1 className="zl-refs-h">+1 залёт в неделю за каждого друга</h1>
      <p className="zl-p">Сейчас тебе открыто {open} {plural(open, 'залёт', 'залёта', 'залётов')} в неделю.{more > 0 ? ` На этой неделе за замком ещё ${more}.` : ''} Каждый друг, который начнёт смотреть залёты своей ниши, навсегда добавляет тебе +1 залёт каждую неделю.</p>
      <ol className="zl-steps">
        <li><b>Отправь другу ссылку</b><span>кнопкой ниже, в любой чат Телеграма</span></li>
        <li><b>Друг открывает залёты</b><span>подписывается на канал и выбирает свою нишу</span></li>
        <li><b>Тебе +1 залёт каждую неделю</b><span>бот напишет, что друг засчитан</span></li>
      </ol>
      <button type="button" className="zl-cta" onClick={onShare}>Отправить ссылку другу</button>
      <button type="button" className="zl-ghost" onClick={onCopy}>{copied ? 'Ссылка скопирована' : 'Скопировать ссылку'}</button>
      <div className="zl-refs-stat">
        <div><b>{refInfo.invited}</b><span>пришли по ссылке</span></div>
        <div><b>+{refInfo.credited}</b><span>залётов в неделю за друзей</span></div>
      </div>
      {refInfo.invited > refInfo.credited && (
        <p className="zl-note">Пришедший засчитается, когда подпишется на канал и выберет нишу.</p>
      )}
    </section>
  );
}

function ZaletyInner() {
  const [state, setState] = useState<'load' | 'guest' | 'closed' | 'subscribe' | 'broken' | 'ok'>('load');
  const [data, setData] = useState<Data | null>(null);
  const [channel, setChannel] = useState('https://t.me/sashatoyz');
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [picking, setPicking] = useState(false);
  const [view, setView] = useState<'main' | 'ref' | 'soon' | 'pick'>('main');
  const [soon, setSoon] = useState<Soon>('insta');
  const [pickCode, setPickCode] = useState<string | null>(null);
  const [wanted, setWanted] = useState<Soon[]>([]);
  // Back from the referral or a «скоро» screen lands where the person was in the feed, not at the top.
  const feedY = useRef<number | null>(null);
  useEffect(() => {
    if (view !== 'main' || feedY.current === null) return;
    const y = feedY.current; feedY.current = null;
    requestAnimationFrame(() => window.scrollTo({ top: y }));
  }, [view]);
  const [copied, setCopied] = useState(false);
  const [other, setOther] = useState(false);
  const [custom, setCustom] = useState('');
  const [saved, setSaved] = useState(false);
  const [pending, setPending] = useState<string | null>(null);
  const [subNote, setSubNote] = useState<string | null>(null);   // niche picked, its sub not yet
  const initData = useRef('');
  const tgRef = useRef<TelegramWebAppLike | null>(null);
  const [inTg, setInTg] = useState(false);

  const headers = useCallback((): Record<string, string> => ({
    'Content-Type': 'application/json',
    ...(initData.current ? { 'x-tg-init-data': initData.current } : {}),
  }), []);

  const checked = useRef(false);
  const qs = useCallback((extra: Record<string, string> = {}) => {
    const p = new URLSearchParams(extra);
    if (previewAs()) p.set('as', 'free');
    if (checked.current) p.set('checked', '1');   // «Я подписался» pressed: keep it for every later call
    // ?cta=potok|360|full on the page URL forces an offer (Sasha's check, campaign links).
    try { const c = new URLSearchParams(window.location.search).get('cta'); if (c) p.set('cta', c); } catch { /* noop */ }
    return p.toString() ? `?${p}` : '';
  }, []);

  const track: Track = useCallback((ev, meta = {}) => {
    void fetch(`/api/cabinet/zalety${qs()}`, { method: 'POST', headers: headers(), credentials: 'same-origin', body: JSON.stringify({ ev, meta }), keepalive: true }).catch(() => {});
  }, [headers, qs]);

  // Telegram's own back arrow everywhere inside Telegram (our «‹ Кабинет» link only in a browser):
  // referral screen → feed, sub step → niches, niche picker → feed, feed → cabinet.
  useEffect(() => {
    const bb = (tgRef.current as unknown as { BackButton?: { show: () => void; hide: () => void; onClick: (f: () => void) => void; offClick: (f: () => void) => void } } | null)?.BackButton;
    if (!bb || !inTg) return;
    const back = () => {
      haptic(tgRef.current, 'light');
      if (view === 'ref' || view === 'soon' || view === 'pick') setView('main');
      else if (pending) setPending(null);
      else if (picking && data?.choice?.niche) setPicking(false);
      else window.location.href = '/dostup';
    };
    bb.show(); bb.onClick(back);
    return () => { bb.offClick(back); };
  }, [view, pending, picking, inTg, data?.choice?.niche]);

  // Light or dark like the person's Telegram (outside Telegram: like the phone); follows a change on the fly.
  useEffect(() => {
    const tg = tgRef.current as (TelegramWebAppLike & { colorScheme?: string; onEvent?: (e: string, f: () => void) => void; offEvent?: (e: string, f: () => void) => void; setHeaderColor?: (c: string) => void; setBackgroundColor?: (c: string) => void; setBottomBarColor?: (c: string) => void }) | null;
    const applyTheme = () => {
      let dark = false;
      if (inTg && tg?.colorScheme) dark = tg.colorScheme === 'dark';
      else { try { dark = window.matchMedia('(prefers-color-scheme: dark)').matches; } catch { /* light */ } }
      document.documentElement.dataset.zlTheme = dark ? 'dark' : 'light';
      const bg = dark ? '#1b1917' : '#f7f4f0';
      try { tg?.setHeaderColor?.(bg); tg?.setBackgroundColor?.(bg); tg?.setBottomBarColor?.(dark ? '#25221f' : '#ffffff'); } catch { /* old client */ }
    };
    applyTheme();
    tg?.onEvent?.('themeChanged', applyTheme);
    return () => { tg?.offEvent?.('themeChanged', applyTheme); };
  }, [inTg]);

  // Clarity tags: filter recordings by niche, tariff, offer variant and whether the referral opened everything.
  useEffect(() => {
    if (state !== 'ok' || !data) return;
    const c = (window as unknown as { clarity?: unknown }).clarity;
    if (typeof c !== 'function') return;   // not loaded yet, blocked, or Clarity switched itself off (bots)
    const set = c as ClarityFn;
    try {
      set('set', 'niche', data.choice?.niche ?? 'none');
      set('set', 'tier', data.paid ? 'paid' : data.all ? 'friend' : 'free');
      set('set', 'offer', data.offer ?? 'none');
    } catch { /* analytics only */ }
  }, [state, data]);

  // Engaged time: counts only while the page is on screen and the person touched or scrolled in the
  // last 15 s (a minimised Mini App is not «reading»). Flushed when the page leaves the screen and once
  // a minute, so a killed app still loses at most a minute.
  useEffect(() => {
    if (state !== 'ok') return;
    const IDLE = 15_000;
    let lastAct = Date.now(), lastTick = Date.now(), acc = 0;
    const act = () => { lastAct = Date.now(); };
    const tick = () => {
      const now = Date.now();
      if (document.visibilityState === 'visible' && now - lastAct < IDLE) acc += Math.min(now - lastTick, IDLE);
      lastTick = now;
    };
    const flush = () => { tick(); if (acc >= 1000) { track('time', { ms: Math.round(acc) }); acc = 0; } };
    const onVis = () => { if (document.visibilityState === 'hidden') flush(); else { lastTick = Date.now(); act(); } };
    const evs = ['pointerdown', 'scroll', 'keydown', 'touchstart'] as const;
    evs.forEach((e) => window.addEventListener(e, act, { passive: true }));
    document.addEventListener('visibilitychange', onVis);
    window.addEventListener('pagehide', flush);
    const t1 = window.setInterval(tick, 1000);
    const t2 = window.setInterval(flush, 60_000);
    return () => {
      flush();
      evs.forEach((e) => window.removeEventListener(e, act));
      document.removeEventListener('visibilitychange', onVis);
      window.removeEventListener('pagehide', flush);
      window.clearInterval(t1); window.clearInterval(t2);
    };
  }, [state, track]);

  // Errors in the page itself: the watcher (/api/cron-zalety-watch) sends them to Sasha.
  useEffect(() => {
    let sent = 0;
    const onErr = (msg: string) => { if (sent++ < 3) track('js_error', { msg: msg.slice(0, 300) }); };
    const a = (e: ErrorEvent) => onErr(`${e.message} @${e.filename}:${e.lineno}`);
    const b = (e: PromiseRejectionEvent) => onErr(String((e.reason as Error)?.message || e.reason));
    window.addEventListener('error', a);
    window.addEventListener('unhandledrejection', b);
    return () => { window.removeEventListener('error', a); window.removeEventListener('unhandledrejection', b); };
  }, [track]);

  const apply = useCallback(async (res: Response) => {
    const d = await res.json().catch(() => ({}));
    if (d.channel) setChannel(String(d.channel));
    if (res.status === 401) { setState('guest'); return; }
    if (res.status === 403) { if (d.code === 'subscribe') track('sub_screen'); setState(d.code === 'subscribe' ? 'subscribe' : 'closed'); return; }
    if (!res.ok) {
      if (res.status >= 500) track('api_error', { status: res.status, msg: String(d.error || '') });
      setMsg(d.error || 'Не получилось. Обнови страницу.'); if (!data) setState('broken'); return;
    }
    // One «open» per session for people with a niche; src = where they came from (?src=pn — the Monday message).
    if ((d as Data).choice?.niche) {
      try {
        if (!sessionStorage.getItem('zl:open')) {
          sessionStorage.setItem('zl:open', '1');
          track('open', { src: new URLSearchParams(window.location.search).get('src') || '', all: !!(d as Data).all, paid: !!(d as Data).paid });
        }
      } catch { /* noop */ }
    }
    setData(d as Data);
    setState('ok');
  }, [data, track]);

  const load = useCallback(async (extra: Record<string, string> = {}) => {
    if (extra.checked) checked.current = true;
    const res = await fetch(`/api/cabinet/zalety${qs(extra)}`, { headers: headers(), credentials: 'same-origin', cache: 'no-store' });
    const d = res.ok ? ((await res.clone().json().catch(() => null)) as Data | null) : null;
    await apply(res);
    return d;
  }, [apply, headers, qs]);

  useEffect(() => {
    let stop = false;
    (async () => {
      const tg = await waitForTelegramWebApp();
      if (stop) return;
      tgRef.current = tg;
      if (tg) { try { tg.ready(); tg.expand(); } catch { /* noop */ } }
      { const raw = (tg as unknown as { initData?: unknown } | null)?.initData; initData.current = typeof raw === 'string' ? raw : ''; }
      // telegram-web-app.js loads in a plain browser too (colorScheme 'light', no initData): only signed data means Telegram
      setInTg(!!initData.current);
      try { await load(); } catch (e) { track('api_error', { status: 0, msg: String((e as Error)?.message || e) }); if (!stop) setState('guest'); }
    })();
    return () => { stop = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function save(body: { niche?: string; sub?: string; custom?: string; notify?: boolean }) {
    setBusy(true); setMsg(null);
    try {
      const res = await fetch(`/api/cabinet/zalety${qs()}`, { method: 'POST', headers: headers(), credentials: 'same-origin', body: JSON.stringify(body) });
      await apply(res);
      haptic(tgRef.current, res.ok ? 'success' : 'error');
      if (res.ok) {
        if (body.niche) { setPicking(false); setPending(null); setOther(false); window.scrollTo({ top: 0 }); }
        if (body.custom) { setSaved(true); setCustom(''); }
      }
    } catch (e) {
      track('api_error', { status: 0, msg: String((e as Error)?.message || e) });
      setMsg('Нет связи. Попробуй ещё раз.');
    } finally {
      setBusy(false);
    }
  }

  function openRef(from: string) {
    haptic(tgRef.current, 'light');
    track('ref_view', { from, more: data?.more ?? 0, all: !!data?.all });
    feedY.current = window.scrollY;
    setView('ref'); setCopied(false); window.scrollTo({ top: 0 });
  }

  async function copyLink() {
    const link = data?.ref?.link;
    if (!link) return;
    track('ref_copy');
    try { await navigator.clipboard.writeText(link); setCopied(true); }
    catch { window.prompt('Скопируй ссылку', link); }
  }

  function share() {
    const link = data?.ref?.link;
    if (!link) return;
    track('ref_share', { all: !!data?.all });
    const text = 'Рилсы, которые залетели в твоей нише на этой неделе: о чём они, структура и какой заход взять себе. Бесплатно';
    const url = `https://t.me/share/url?url=${encodeURIComponent(link)}&text=${encodeURIComponent(text)}`;
    const tg = tgRef.current as (TelegramWebAppLike & { openTelegramLink?: (u: string) => void }) | null;
    if (tg?.openTelegramLink) tg.openTelegramLink(url);
    else window.open(url, '_blank', 'noopener');
  }

  function openLink(url: string) {
    const tg = tgRef.current;
    if (tg?.openLink) tg.openLink(url);
    else window.open(url, '_blank', 'noopener');
  }

  const choice = data?.choice?.niche ? data.niches.find((n) => n.id === data.choice?.niche) ?? null : null;
  const latest = data?.weeks?.[0] ?? data?.week ?? null;
  const showPicker = state === 'ok' && data && (!choice || picking);
  const locked = !!data?.choice?.nextChange && !data?.unlocked;
  // the niche whose sub is asked: picked just now in the picker, or the person's niche from before subs existed
  const askNiche = pending ? data?.niches.find((n) => n.id === pending) ?? null
    : choice && !picking && choice.subs.length > 0 && data?.choice?.sub === null ? choice : null;
  const mySub = choice?.subs.find((x) => x.id === data?.choice?.sub) ?? null;
  const subTitles = Object.fromEntries((choice?.subs ?? []).map((x) => [x.id, x.title]));
  function pickNiche(n: Niche) {
    if (n.subs.length === 0) { void save({ niche: n.id, sub: ALL_SUBS }); return; }
    setPending(n.id); setMsg(null); track('picker', { step: 'sub', niche: n.id });
  }

  return (
    <main className="zl-wrap">
      <link rel="preconnect" href="https://fonts.googleapis.com" />
      <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="anonymous" />
      <link href="https://fonts.googleapis.com/css2?family=Archivo:wght@700;800;900&family=Manrope:wght@400;500;600;700&subset=cyrillic,latin&display=swap"
        rel="stylesheet" media="print"
        onLoad={(e) => { (e.currentTarget as HTMLLinkElement).media = 'all'; }} />

      {view === 'main' && <header className="zl-top">
        {!inTg && <a className="zl-back" href="/dostup">‹ Кабинет</a>}
        <div className="zl-brand">Залёты ниши</div>
        {choice && !picking ? (
          <div className="zl-nrow">
            <span>{choice.title}{mySub ? ` · ${mySub.title.toLowerCase()}` : ''}</span>
            <button type="button" className="zl-link" onClick={() => {
              setPicking(true); setMsg(null);
              track(data?.choice?.nextChange && !data?.unlocked ? 'niche_blocked' : 'picker', { first: false });
            }}>сменить</button>
          </div>
        ) : (
          <div className="zl-sub">Каждый понедельник 3 рилса, которые залетели в твоей нише: почему и какой заход взять себе</div>
        )}
        <OpenInBrowser path="/zalety" className="zl-browser" />
      </header>}

      {state === 'load' && <div className="zl-state"><div className="zl-spinner" /><p>Загрузка…</p></div>}

      {state === 'guest' && (
        <div className="zl-card">
          <div className="zl-title">Вход</div>
          <p className="zl-p">Ниша привязывается к твоему Telegram. Войди, и залёты откроются.</p>
          <TelegramLoginButton />
          <a className="zl-alt" href={BOT_URL} target="_blank" rel="noopener noreferrer">Или открыть в боте →</a>
        </div>
      )}

      {state === 'closed' && (
        <div className="zl-card"><div className="zl-title">Скоро откроется</div><p className="zl-p">Раздел ещё собирается. Как откроем, напишу в боте.</p></div>
      )}

      {state === 'subscribe' && (
        <div className="zl-card">
          <div className="zl-title">Сначала подпишись на канал</div>
          <p className="zl-p">Залёты бесплатные для подписчиков моего канала. Подпишись и возвращайся сюда.</p>
          <button type="button" className="zl-cta" onClick={() => {
            const tg = tgRef.current as (TelegramWebAppLike & { openTelegramLink?: (u: string) => void }) | null;
            if (tg?.openTelegramLink) tg.openTelegramLink(channel); else window.open(channel, '_blank', 'noopener');
          }}>Подписаться на канал</button>
          <button type="button" className="zl-ghost" onClick={() => { track('sub_retry'); void load({ checked: '1' }); }}>Я подписался</button>
        </div>
      )}

      {state === 'broken' && <div className="zl-card"><div className="zl-error" role="alert">{msg}</div></div>}

      {askNiche && data && (
        <section className="zl-card">
          <div className="zl-title">А ты про что?</div>
          <p className="zl-p">Сначала будут залёты твоего направления, потом остальные в нише «{askNiche.title}».</p>
          <div className="zl-chips">
            {askNiche.subs.map((x) => (
              <button key={x.id} type="button"
                disabled={busy || (locked && askNiche.id === choice?.id && !!data.choice?.sub && data.choice.sub !== x.id)}
                className={`zl-chip${choice?.id === askNiche.id && data.choice?.sub === x.id ? ' zl-chip-on' : ''}`}
                onClick={() => { haptic(tgRef.current, 'select'); void save({ niche: askNiche.id, sub: x.id }); }}>
                {x.title}
              </button>
            ))}
            <button type="button" disabled={busy || (locked && askNiche.id === choice?.id && !!data.choice?.sub && data.choice.sub !== ALL_SUBS)}
              className={`zl-chip zl-chip-other${choice?.id === askNiche.id && data.choice?.sub === ALL_SUBS ? ' zl-chip-on' : ''}`}
              onClick={() => { haptic(tgRef.current, 'select'); void save({ niche: askNiche.id, sub: ALL_SUBS }); }}>
              Всё подряд
            </button>
          </div>
          {pending && <button type="button" className="zl-ghost" onClick={() => setPending(null)}>‹ Другая ниша</button>}
          {msg && <div className="zl-error" role="alert">{msg}</div>}
        </section>
      )}

      {showPicker && data && !pending && (
        <section className="zl-card">
          <div className="zl-title">{choice ? 'Сменить нишу' : 'Какая у тебя ниша?'}</div>
          <p className="zl-p">{choice && data.choice?.nextChange && !data.unlocked
            ? `Сменить нишу можно будет ${ddmm(data.choice.nextChange)}. Пока остаётся «${choice.title}».`
            : 'Выбери один раз, дальше залёты будут приходить по ней. Менять можно раз в 30 дней.'}</p>
          <div className="zl-chips">
            {data.niches.map((n) => (
              <button key={n.id} type="button" disabled={busy || (!!choice && !!data.choice?.nextChange && !data.unlocked && n.id !== choice.id)}
                className={`zl-chip${choice?.id === n.id ? ' zl-chip-on' : ''}`}
                onClick={() => { haptic(tgRef.current, 'select'); pickNiche(n); }}>
                {n.title}
              </button>
            ))}
            <button type="button" className={`zl-chip zl-chip-other${other ? ' zl-chip-on' : ''}`} onClick={() => { setOther((v) => !v); setSaved(false); }}>
              Моей нет
            </button>
          </div>
          {other && (
            <div className="zl-other">
              {saved ? (
                <p className="zl-ok">Записал. Когда наберётся достаточно людей с такой нишей, добавлю её. Пока выбери самую близкую.</p>
              ) : (
                <form onSubmit={(e) => { e.preventDefault(); if (custom.trim()) void save({ custom }); }}>
                  <input className="zl-input" value={custom} maxLength={120} onChange={(e) => setCustom(e.target.value)}
                    placeholder="Например: стоматология, недвижимость" aria-label="Твоя ниша" />
                  <button type="submit" className="zl-cta" disabled={busy || !custom.trim()}>Отправить</button>
                </form>
              )}
            </div>
          )}
          {choice && picking && <button type="button" className="zl-ghost" onClick={() => { setPicking(false); setPending(null); }}>Оставить «{choice.title}»</button>}
          {msg && <div className="zl-error" role="alert">{msg}</div>}
        </section>
      )}

      {state === 'ok' && data && choice && !picking && view === 'ref' && data.ref && (
        <RefScreen refInfo={data.ref} more={data.more} all={data.all} open={(data.base ?? 3) + (data.bonus ?? 0)} onShare={share} onCopy={() => { void copyLink(); }} copied={copied} onBack={() => setView('main')} />
      )}

      {state === 'ok' && data && choice && !picking && view === 'pick' && (() => {
        const p = data.picks.find((x) => x.code === pickCode);
        if (!p) return null;
        return (
          <section className="zl-pickview">
            {!inTg && <button type="button" className="zl-back zl-back-btn" onClick={() => setView('main')}>‹ К залётам</button>}
            <PickCard p={p} onOpen={openLink} onTrack={track} subTitle={p.sub ? subTitles[p.sub] : undefined}
              niche={choice.title + (p.sub && subTitles[p.sub] ? ` (${subTitles[p.sub].toLowerCase()})` : '')} />
            <button type="button" className="zl-ghost" onClick={() => setView('main')}>К залётам</button>
          </section>
        );
      })()}

      {state === 'ok' && data && choice && !picking && view === 'soon' && (
        <SoonScreen k={soon} inTg={inTg} wanted={wanted.includes(soon)} onBack={() => setView('main')}
          onWant={() => { haptic(tgRef.current, 'success'); track('soon_want', { f: soon }); setWanted((w) => [...w, soon]); }} />
      )}

      {state === 'ok' && data && choice && !picking && view === 'main' && (
        <>
          {data.paid && data.weeks.length > 1 && (
            <div className="zl-full">
              <div className="zl-full-label">Архив недель</div>
              <div className="zl-weeks">
                {data.weeks.map((w) => (
                  <button key={w} type="button" className={`zl-wk${w === data.week ? ' zl-wk-on' : ''}`}
                    onClick={() => { track('week_switch', { week: w }); void load(w === latest ? {} : { week: w }); }}>
                    {ddmm(w)}
                  </button>
                ))}
              </div>
            </div>
          )}
          {data.week && (
            <div className="zl-week">
              <span>Неделя от {ddmm(data.week)}</span>
              {!data.member && data.more > 0 ? (
                <button type="button" className="zl-link" onClick={() => document.getElementById('zl-subcard')?.scrollIntoView({ behavior: 'smooth', block: 'center' })}>
                  {data.picks.length} из {data.picks.length + data.more} · открыть ещё
                </button>
              ) : data.ref && !data.all && data.more > 0 ? (
                <button type="button" className="zl-link" onClick={() => openRef('top')}>
                  {data.picks.length} из {data.picks.length + data.more} · открыть ещё
                </button>
              ) : (
                <span>{data.week === latest ? 'следующие в понедельник' : ''}</span>
              )}
            </div>
          )}
          {data.picks.length === 0 ? (
            <div className="zl-card"><p className="zl-p">На этой неделе по этой нише не нашлось залётов, которые стоит брать. Мусор не присылаю, следующие будут в понедельник.</p></div>
          ) : (
            <PickCarousel count={data.picks.length} onTrack={track} tail={data.week === latest ? (
              <div className="zl-car-end">
                <b>Это все залёты этой недели</b>
                {data.choice?.notify === false ? (
                  <>
                    <span>Следующие {data.picks.length} по нише «{choice.title}» будут в понедельник, но уведомления у тебя выключены</span>
                    <button type="button" className="zl-car-end-cta" disabled={busy}
                      onClick={() => { haptic(tgRef.current, 'light'); void save({ notify: true }); }}>Напомнить в понедельник</button>
                  </>
                ) : (
                  <span>Следующие {data.picks.length} по нише «{choice.title}» будут в понедельник</span>
                )}
              </div>
            ) : undefined}>
              {data.picks.map((p, i) => <PickCard key={p.code} p={p} place={i + 1} onOpen={openLink} onTrack={track} subTitle={p.sub ? subTitles[p.sub] : undefined}
                onMore={() => { haptic(tgRef.current, 'light'); track('pick_open', { pos: p.pos, code: p.code }); feedY.current = window.scrollY; setPickCode(p.code); setView('pick'); window.scrollTo({ top: 0 }); }} />)}
            </PickCarousel>
          )}
          {data.choice && (
            <div className="zl-week">
              <span>{data.choice.notify === false ? 'Уведомления в бот выключены' : 'Новые пришлю в бот в понедельник'}</span>
              <button type="button" className="zl-link" disabled={busy}
                onClick={() => void save({ notify: data.choice?.notify === false })}>
                {data.choice.notify === false ? 'включить' : 'отписаться'}
              </button>
            </div>
          )}
          {!data.member && data.more > 0 && (
            <SubCard more={data.more} open={Math.min(data.more, (data.base ?? 3) - data.picks.length)} onSubscribe={() => {
              track('sub_click');
              const tg = tgRef.current as (TelegramWebAppLike & { openTelegramLink?: (u: string) => void }) | null;
              if (tg?.openTelegramLink) tg.openTelegramLink(channel); else window.open(channel, '_blank', 'noopener');
            }} onRetry={() => {
              track('sub_retry'); setBusy(true); setSubNote(null);
              void load({ checked: '1' }).then((d) => {
                if (d && (d as Data).member === false) setSubNote('Пока не вижу подписку. Подпишись на канал и нажми ещё раз.');
              }).finally(() => setBusy(false));
            }} onSeen={() => track('sub_screen', { more: data.more })} busy={busy} note={subNote} />
          )}
          {data.ref && !data.all && data.more > 0 && <LockedCard more={data.more} onOpen={() => openRef('bottom')} />}
          {data.ref && !data.all && data.more === 0 && (
            <button type="button" className="zl-ghost" onClick={() => openRef('done')}>+1 залёт в неделю за каждого друга</button>
          )}
          <SoonList onOpen={(k) => { haptic(tgRef.current, 'light'); track('soon_view', { f: k }); feedY.current = window.scrollY; setSoon(k); setView('soon'); window.scrollTo({ top: 0 }); }} />
          {data.offer && <OfferCard kind={data.offer} onTrack={track} />}
        </>
      )}

      <style>{`
        html, body {
          background: oklch(0.97 0.006 75) !important;
        }
        html[data-zl-theme="dark"], html[data-zl-theme="dark"] body { background: oklch(0.19 0.008 60) !important; }
        html, body {
          height: auto !important; min-height: 100% !important;
          overflow-y: auto !important; position: static !important;
        }
        .zl-wrap {
          --zl-bg: oklch(0.97 0.006 75); --zl-text: oklch(0.16 0.015 55);
          --zl-muted: oklch(0.46 0.012 55); --zl-accent: oklch(0.60 0.19 52);
          --zl-accent-soft: oklch(0.93 0.04 52); --zl-surface: oklch(1 0 0);
          --zl-line: oklch(0.90 0.008 75); --zl-good: oklch(0.55 0.13 150); --zl-good-soft: oklch(0.95 0.04 150);
          --zl-on-accent: oklch(1 0 0); --zl-bad: oklch(0.56 0.19 28); --zl-shadow: oklch(0.16 0.015 55 / 0.06);
          max-width: 540px; margin: 0 auto; padding: 26px 16px 60px;
          font-family: 'Manrope', system-ui, sans-serif; color: var(--zl-text);
          background: var(--zl-bg); min-height: 100svh;
        }
        .zl-wrap * { box-sizing: border-box; }
        html[data-zl-theme="dark"] .zl-wrap {
          --zl-bg: oklch(0.19 0.008 60); --zl-text: oklch(0.95 0.006 75);
          --zl-muted: oklch(0.74 0.01 70); --zl-accent: oklch(0.70 0.17 52);
          --zl-accent-soft: oklch(0.32 0.06 52); --zl-surface: oklch(0.235 0.009 60);
          --zl-line: oklch(0.32 0.01 60); --zl-good: oklch(0.76 0.13 150); --zl-good-soft: oklch(0.30 0.05 150);
          --zl-on-accent: oklch(0.16 0.015 55); --zl-bad: oklch(0.72 0.16 28); --zl-shadow: oklch(0 0 0 / 0.35);
        }
        .zl-top { margin-bottom: 16px; }
        .zl-back { display: inline-flex; align-items: center; min-height: 44px; text-decoration: none; color: var(--zl-muted); font-size: 14px; font-weight: 600; margin-bottom: 2px; }
        .zl-brand { font-family: 'Archivo', system-ui, sans-serif; font-weight: 900; font-size: 28px; letter-spacing: -0.025em; line-height: 1.1; }
        .zl-sub { color: var(--zl-muted); font-size: 13px; margin-top: 5px; line-height: 1.4; text-wrap: pretty; }
        .zl-browser {
          display: inline-block; margin-top: 12px; cursor: pointer; background: none;
          border: 1px solid var(--zl-line); color: var(--zl-muted); font-family: inherit;
          font-weight: 600; font-size: 13px; padding: 8px 13px; border-radius: 10px;
        }
        .zl-card { background: var(--zl-surface); border: 1px solid var(--zl-line); border-radius: 18px; padding: 18px; margin-bottom: 12px; }
        .zl-title { font-family: 'Archivo', system-ui, sans-serif; font-weight: 800; font-size: 20px; letter-spacing: -0.015em; margin: 0 0 6px; }
        .zl-p { margin: 0 0 14px; font-size: 15.5px; line-height: 1.45; color: var(--zl-muted); text-wrap: pretty; }
        .zl-alt { display: block; margin-top: 12px; color: var(--zl-accent); font-weight: 700; font-size: 14px; text-decoration: none; }
        .zl-tg-login { min-height: 48px; }

        .zl-chips { display: flex; flex-wrap: wrap; gap: 8px; }
        .zl-chip {
          min-height: 44px; padding: 0 15px; border-radius: 999px; cursor: pointer;
          font-family: inherit; font-weight: 700; font-size: 15px; color: var(--zl-text);
          background: var(--zl-bg); border: 1px solid var(--zl-line);
          transition: background-color .15s, border-color .15s, transform .1s;
        }
        .zl-chip:active { transform: scale(0.97); }
        .zl-chip:disabled { opacity: .6; cursor: default; }
        .zl-chip-on { background: var(--zl-accent); border-color: var(--zl-accent); color: var(--zl-on-accent); }
        .zl-chip-other { border-style: dashed; color: var(--zl-muted); }
        .zl-near { margin: 6px 0 0; font-size: 12.5px; font-weight: 600; color: var(--zl-muted); }
        .zl-chip-other.zl-chip-on { background: var(--zl-accent-soft); color: var(--zl-accent); border-color: var(--zl-accent); }
        .zl-other { margin-top: 14px; }
        .zl-input {
          width: 100%; min-height: 48px; padding: 0 14px; border-radius: 12px; border: 1px solid var(--zl-line);
          font-family: inherit; font-size: 16px; color: var(--zl-text); background: var(--zl-bg);
        }
        .zl-input:focus { outline: 2px solid var(--zl-accent); outline-offset: 1px; }
        .zl-ok { margin: 0; padding: 12px 14px; border-radius: 12px; background: var(--zl-good-soft); color: var(--zl-good); font-weight: 600; font-size: 14px; line-height: 1.45; }

        .zl-cta, .zl-ghost {
          display: flex; align-items: center; justify-content: center; width: 100%; min-height: 50px;
          cursor: pointer; border-radius: 12px; font-family: 'Archivo', system-ui, sans-serif; font-weight: 800; font-size: 16px;
        }
        .zl-cta { margin-top: 10px; border: none; background: var(--zl-accent); color: var(--zl-on-accent); }
        .zl-cta:disabled { background: var(--zl-line); color: var(--zl-muted); cursor: default; }
        .zl-ghost { margin-top: 10px; background: none; border: 1px solid var(--zl-line); color: var(--zl-text); }
        .zl-error { margin-top: 12px; color: var(--zl-bad); font-size: 14px; font-weight: 600; }

        .zl-niche {
          display: flex; align-items: center; justify-content: space-between; gap: 12px;
          background: var(--zl-surface); border: 1px solid var(--zl-line); border-radius: 18px; padding: 14px 16px; margin-bottom: 10px;
        }
        .zl-niche-label { font-size: 12px; font-weight: 700; color: var(--zl-muted); }
        .zl-niche-name { font-family: 'Archivo', system-ui, sans-serif; font-weight: 800; font-size: 19px; letter-spacing: -0.01em; margin-top: 2px; }
        .zl-change {
          min-height: 40px; padding: 0 14px; border-radius: 10px; cursor: pointer; background: var(--zl-bg);
          border: 1px solid var(--zl-line); font-family: inherit; font-weight: 700; font-size: 13.5px; color: var(--zl-text);
        }
        .zl-week { display: flex; justify-content: space-between; align-items: center; gap: 10px; font-size: 13px; color: var(--zl-muted); margin: 0 2px 12px; }
        .zl-nrow { display: flex; align-items: center; gap: 10px; margin-top: 6px; }
        .zl-nrow span { font-family: 'Archivo', system-ui, sans-serif; font-weight: 800; font-size: 18px; letter-spacing: -0.01em; }
        .zl-link { background: none; border: none; padding: 0 2px; min-height: 44px; display: inline-flex; align-items: center; touch-action: manipulation; cursor: pointer; font-family: inherit; font-weight: 700; font-size: 13.5px; color: var(--zl-accent); text-decoration: underline; text-underline-offset: 3px; }
        .zl-wrap:has(.zl-bar) { padding-bottom: 150px; }
        /* 02.12: a floating card above the bottom edge, clear of the phone's rounded corners and the home bar
           (Telegram gives its own inset; inside the WebView env() is often 0) */
        .zl-bar {
          position: fixed; left: 10px; right: 10px; z-index: 20;
          bottom: calc(14px + max(env(safe-area-inset-bottom), var(--tg-safe-area-inset-bottom, 0px), var(--tg-content-safe-area-inset-bottom, 0px)));
          background: var(--zl-surface); border: 1px solid var(--zl-line); border-radius: 20px;
          padding: 12px 12px 12px 16px;
          box-shadow: 0 8px 28px var(--zl-shadow), 0 2px 6px var(--zl-shadow);
        }
        .zl-bar-in { max-width: 540px; margin: 0 auto; display: flex; align-items: center; gap: 12px; }
        .zl-bar-txt { flex: 1; min-width: 0; }
        .zl-bar-txt b { display: block; font-size: 15px; line-height: 1.25; }
        .zl-bar-txt span { display: block; font-size: 12px; color: var(--zl-muted); margin-top: 2px; }
        .zl-bar-txt i { font-style: normal; white-space: nowrap; }
        .zl-bar-cta {
          flex: none; display: inline-flex; align-items: center; min-height: 44px; padding: 0 16px; border-radius: 12px;
          background: var(--zl-accent); color: var(--zl-on-accent); text-decoration: none;
          font-family: 'Archivo', system-ui, sans-serif; font-weight: 800; font-size: 15px; white-space: nowrap;
        }

        .zl-pick { background: var(--zl-surface); border: 1px solid var(--zl-line); border-radius: 18px; overflow: hidden; margin-bottom: 14px; }
        .zl-cover { position: relative; display: block; width: 100%; aspect-ratio: 4 / 5; padding: 0; border: none; cursor: pointer; background: var(--zl-line); }
        .zl-cover img { width: 100%; height: 100%; object-fit: cover; display: block; }
        .zl-x {
          position: absolute; left: 12px; top: 12px; padding: 6px 10px; border-radius: 999px;
          background: var(--zl-accent); color: var(--zl-on-accent); font-family: 'Archivo', system-ui, sans-serif;
          font-weight: 900; font-size: 15px; font-variant-numeric: tabular-nums;
        }
        .zl-body { padding: 16px; }
        .zl-meta { display: flex; flex-wrap: wrap; align-items: baseline; gap: 4px 10px; }
        .zl-meta b { font-family: 'Archivo', system-ui, sans-serif; font-weight: 800; font-size: 18px; font-variant-numeric: tabular-nums; }
        .zl-meta span { font-size: 13px; color: var(--zl-muted); }
        .zl-author { font-size: 13px; color: var(--zl-muted); margin-top: 3px; }
        .zl-block { margin-top: 14px; }
        .zl-h { font-size: 12px; font-weight: 800; letter-spacing: 0.02em; color: var(--zl-muted); margin-bottom: 4px; }
        .zl-block p { margin: 0; font-size: 16px; line-height: 1.5; text-wrap: pretty; }
        .zl-zahod { padding: 12px 14px; border-radius: 12px; background: var(--zl-accent-soft); }
        .zl-zahod .zl-h { color: var(--zl-accent); }
        .zl-open {
          margin-top: 14px; width: 100%; min-height: 46px; border-radius: 12px; cursor: pointer;
          background: none; border: 1px solid var(--zl-line); font-family: inherit; font-weight: 700; font-size: 14.5px; color: var(--zl-text);
        }

        .zl-full { background: var(--zl-surface); border: 1px solid var(--zl-line); border-radius: 18px; padding: 14px 16px; margin-bottom: 10px; }
        .zl-full-label { display: block; font-size: 12px; font-weight: 700; color: var(--zl-muted); margin-bottom: 8px; }
        .zl-select {
          width: 100%; min-height: 46px; padding: 0 12px; border-radius: 12px; border: 1px solid var(--zl-line);
          font-family: inherit; font-size: 16px; font-weight: 600; color: var(--zl-text); background: var(--zl-bg);
        }
        .zl-weeks { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 10px; }
        .zl-wk {
          min-height: 38px; padding: 0 12px; border-radius: 999px; cursor: pointer; font-family: inherit; font-weight: 700;
          font-size: 13.5px; background: var(--zl-bg); border: 1px solid var(--zl-line); color: var(--zl-text); font-variant-numeric: tabular-nums;
        }
        .zl-wk-on { background: var(--zl-text); border-color: var(--zl-text); color: var(--zl-bg); }

        .zl-ref { margin: 18px 0 0; padding: 16px; border-radius: 16px; background: var(--zl-surface); border: 1.5px dashed var(--zl-accent); }
        .zl-ref b { display: block; font-family: 'Archivo', system-ui, sans-serif; font-weight: 800; font-size: 17px; line-height: 1.25; text-wrap: balance; }
        .zl-ref p { margin: 6px 0 0; font-size: 14px; line-height: 1.45; color: var(--zl-muted); text-wrap: pretty; }
        .zl-ref-done { border-style: solid; border-color: var(--zl-good); background: var(--zl-good-soft); }
        .zl-ref-done b { color: var(--zl-good); }
        .zl-unlock {
          display: flex; align-items: center; gap: 8px; width: 100%; min-height: 50px; margin: 0 0 10px; padding: 0 16px;
          border: none; border-radius: 14px; cursor: pointer; background: var(--zl-text); color: var(--zl-bg);
          font-family: 'Archivo', system-ui, sans-serif; font-weight: 800; font-size: 15.5px; text-align: left;
        }
        .zl-unlock em { margin-left: auto; font-style: normal; font-family: 'Manrope', system-ui, sans-serif; font-weight: 700; font-size: 13px; opacity: .75; white-space: nowrap; }
        .zl-locked {
          display: flex; flex-direction: column; align-items: center; gap: 4px; width: 100%; padding: 22px 16px; margin: 0 0 14px;
          border-radius: 18px; border: 1.5px dashed var(--zl-accent); background: var(--zl-surface); cursor: pointer; font-family: inherit; color: var(--zl-text);
        }
        .zl-locked-ico { font-size: 22px; }
        .zl-locked b { font-family: 'Archivo', system-ui, sans-serif; font-weight: 800; font-size: 17px; }
        .zl-locked span:last-child { color: var(--zl-accent); font-weight: 700; font-size: 14px; }
        .zl-refs { padding-top: 4px; }
        .zl-back-btn { background: none; border: none; cursor: pointer; font-family: inherit; }
        .zl-car { margin: 0 -16px 6px; }
        .zl-car-row { display: flex; gap: 10px; overflow-x: auto; scroll-snap-type: x mandatory; padding: 0 16px 4px;
          scroll-padding: 0 16px; overscroll-behavior-x: contain; scrollbar-width: none; align-items: stretch; }
        .zl-car-row::-webkit-scrollbar { display: none; }
        .zl-car-row > .zl-pick { flex: 0 0 calc(100% - 44px); scroll-snap-align: start; margin-bottom: 0; display: flex; flex-direction: column; }
        .zl-car-row > .zl-pick .zl-cover { aspect-ratio: 1 / 1; flex: none; height: auto; overflow: hidden; }
        .zl-car-row > .zl-pick .zl-cover img { object-position: top; }
        .zl-car-row > .zl-pick .zl-body { flex: 1; display: flex; flex-direction: column; }
        .zl-car-row > .zl-pick .zl-open { margin-top: auto; }
        .zl-car-row > .zl-pick .zl-zahod { margin-bottom: 14px; }
        .zl-car-nav { display: flex; align-items: center; justify-content: space-between; padding: 0 16px 2px; font-size: 14px; color: var(--zl-muted); }
        .zl-car-of { font-weight: 700; font-size: 13px; font-variant-numeric: tabular-nums; }
        .zl-car-next {
          display: flex; align-items: center; justify-content: center; width: calc(100% - 32px); margin: 10px 16px 0;
          min-height: 48px; border-radius: 12px; cursor: pointer; background: var(--zl-accent-soft);
          border: 1px solid var(--zl-accent); color: var(--zl-accent);
          font-family: 'Archivo', system-ui, sans-serif; font-weight: 800; font-size: 15px; touch-action: manipulation;
        }
        .zl-car-end {
          margin: 10px 16px 0; padding: 14px 16px; border-radius: 12px;
          background: var(--zl-surface); border: 1px dashed var(--zl-line);
        }
        .zl-car-end b { display: block; font-family: 'Archivo', system-ui, sans-serif; font-weight: 800; font-size: 15.5px; line-height: 1.25; }
        .zl-car-end span { display: block; margin-top: 4px; font-size: 13.5px; line-height: 1.4; color: var(--zl-muted); text-wrap: pretty; }
        .zl-car-end-cta {
          display: flex; align-items: center; justify-content: center; width: 100%; min-height: 46px; margin-top: 10px;
          border-radius: 12px; cursor: pointer; background: var(--zl-accent-soft); border: 1px solid var(--zl-accent);
          color: var(--zl-accent); font-family: 'Archivo', system-ui, sans-serif; font-weight: 800; font-size: 15px;
        }
        .zl-dots { display: flex; }
        .zl-dot { width: 22px; height: 44px; padding: 0; border: none; background: none; cursor: pointer; position: relative; touch-action: manipulation; }
        .zl-dot::after { content: ''; position: absolute; left: 7px; top: 19px; width: 7px; height: 7px; border-radius: 50%; background: var(--zl-line); }
        .zl-dot-on::after { background: var(--zl-accent); }
        .zl-struct { list-style: none; margin: 8px 0 0; padding: 0; display: grid; gap: 0; counter-reset: zs; }
        .zl-struct li { position: relative; padding: 0 0 14px 30px; counter-increment: zs; }
        .zl-struct li::before { content: counter(zs); position: absolute; left: 0; top: 0; width: 22px; height: 22px; border-radius: 50%;
          background: var(--zl-accent); color: var(--zl-on-accent); font-size: 12px; font-weight: 700; display: grid; place-items: center; }
        .zl-struct li:not(:last-child)::after { content: ''; position: absolute; left: 10.5px; top: 26px; bottom: 4px; width: 1px; background: var(--zl-line); }
        .zl-struct-top { display: flex; align-items: baseline; gap: 8px; }
        .zl-struct-top b { font-size: 16px; }
        .zl-struct-top span { font-size: 13px; color: var(--zl-muted); }
        .zl-struct p { margin: 2px 0 0; font-size: 15.5px; line-height: 1.45; }
        .zl-steps-list { margin: 6px 0 0; padding-left: 22px; list-style: decimal; display: grid; gap: 6px; font-size: 16px; line-height: 1.45; }
        .zl-speech { margin: 4px 0 14px; border: 1px solid var(--zl-line); border-radius: 14px; padding: 0 14px; }
        .zl-speech summary { min-height: 48px; display: flex; align-items: center; font-weight: 700; font-size: 15px; cursor: pointer; list-style: none; }
        .zl-speech summary::after { content: '▾'; margin-left: auto; color: var(--zl-muted); }
        .zl-speech[open] summary::after { content: '▴'; }
        .zl-speech p { margin: 0 0 14px; font-size: 15px; line-height: 1.5; color: var(--zl-muted); white-space: pre-wrap; }
        .zl-prompt { margin: 4px 0 14px; padding: 16px; border-radius: 16px; background: var(--zl-surface); border: 1.5px dashed var(--zl-accent); }
        .zl-prompt p { margin: 6px 0 12px; font-size: 15px; line-height: 1.45; }
        .zl-prompt .zl-cta { margin-top: 0; }
        .zl-clamp p { display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden; }
        .zl-pickview .zl-pick { margin-top: 8px; }
        .zl-soon { margin-top: 28px; }
        .zl-soon-h { font-size: 13px; font-weight: 700; letter-spacing: .04em; text-transform: uppercase; color: var(--zl-muted); margin-bottom: 10px; }
        .zl-soon-row { display: flex; width: 100%; align-items: center; justify-content: space-between; gap: 12px; min-height: 60px;
          padding: 12px 16px; margin-bottom: 8px; background: var(--zl-surface); border: 1px solid var(--zl-line); border-radius: 16px;
          color: var(--zl-text); font-family: inherit; text-align: left; cursor: pointer; touch-action: manipulation; }
        .zl-soon-row > span:first-child { display: flex; flex-direction: column; gap: 2px; }
        .zl-soon-row b { font-size: 16px; }
        .zl-soon-row > span:first-child > span { font-size: 14px; color: var(--zl-muted); }
        .zl-soon-tag { flex: none; font-size: 12px; font-weight: 700; padding: 4px 9px; border-radius: 99px; background: var(--zl-accent-soft); color: var(--zl-accent); }
        .zl-soon-top { margin: 10px 0 12px; }
        .zl-soon-points { margin: 14px 0 20px; font-size: 16px; line-height: 1.45; display: grid; gap: 8px; }
        .zl-soon-points > div { position: relative; padding-left: 20px; }
        .zl-soon-points > div::before { content: ''; position: absolute; left: 4px; top: .55em; width: 7px; height: 7px; border-radius: 50%; background: var(--zl-accent); }
        .zl-soon-done { color: var(--zl-good); font-weight: 600; }
        .zl-refs-h { font-family: 'Archivo', system-ui, sans-serif; font-weight: 900; font-size: 26px; line-height: 1.12; letter-spacing: -0.02em; margin: 6px 0 10px; text-wrap: balance; }
        .zl-steps { list-style: none; counter-reset: s; margin: 6px 0 8px; padding: 0; display: flex; flex-direction: column; gap: 10px; }
        .zl-steps li { counter-increment: s; position: relative; padding: 12px 14px 12px 52px; border-radius: 14px; background: var(--zl-surface); border: 1px solid var(--zl-line); }
        .zl-steps li::before {
          content: counter(s); position: absolute; left: 14px; top: 12px; width: 26px; height: 26px; border-radius: 50%;
          display: grid; place-items: center; background: var(--zl-accent); color: var(--zl-on-accent); font-family: 'Archivo', system-ui, sans-serif; font-weight: 900; font-size: 14px;
        }
        .zl-steps b { display: block; font-size: 15px; }
        .zl-steps span { display: block; font-size: 13.5px; color: var(--zl-muted); margin-top: 2px; }
        .zl-refs-stat { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; margin-top: 16px; }
        .zl-refs-stat div { background: var(--zl-surface); border: 1px solid var(--zl-line); border-radius: 14px; padding: 12px 14px; }
        .zl-refs-stat b { display: block; font-family: 'Archivo', system-ui, sans-serif; font-weight: 900; font-size: 24px; font-variant-numeric: tabular-nums; }
        .zl-refs-stat span { font-size: 12.5px; color: var(--zl-muted); }
        .zl-note { font-size: 13px; color: var(--zl-muted); margin: 10px 2px 0; }
        .zl-offer { margin: 0 0 12px; border: 1.5px solid var(--zl-text); border-radius: 14px; overflow: hidden; background: var(--zl-accent-soft); box-shadow: 4px 4px 0 var(--zl-text); }
        .zl-offer-bar { display: flex; justify-content: space-between; align-items: center; padding: 7px 12px; background: var(--zl-text); color: var(--zl-bg); font-size: 12.5px; font-weight: 700; letter-spacing: 0.02em; }
        .zl-offer-bar i { font-style: normal; opacity: .7; letter-spacing: 0.15em; }
        .zl-offer-body { padding: 14px 16px 12px; }
        .zl-offer h2 { font-family: 'Archivo', system-ui, sans-serif; font-weight: 900; font-size: 18px; line-height: 1.15; letter-spacing: -0.02em; margin: 0 0 8px; text-wrap: balance; }
        .zl-offer p { margin: 0 0 12px; font-size: 13.5px; line-height: 1.5; text-wrap: pretty; }
        .zl-offer-cta {
          display: flex; align-items: center; justify-content: center; min-height: 52px; border-radius: 12px;
          background: var(--zl-accent); color: var(--zl-on-accent); text-decoration: none;
          font-family: 'Archivo', system-ui, sans-serif; font-weight: 900; font-size: 16px;
        }
        .zl-offer-cta:active { transform: translateY(1px); }
        .zl-offer-note { margin-top: 8px; text-align: center; font-size: 12.5px; font-weight: 600; color: var(--zl-muted); }

        .zl-state { text-align: center; padding: 48px 0; color: var(--zl-muted); }
        .zl-spinner { width: 28px; height: 28px; margin: 0 auto 12px; border-radius: 50%; border: 3px solid var(--zl-line); border-top-color: var(--zl-accent); animation: zl-spin 0.8s linear infinite; }
        @keyframes zl-spin { to { transform: rotate(360deg); } }
        @media (prefers-reduced-motion: reduce) { .zl-spinner { animation-duration: 2.4s; } .zl-chip:active { transform: none; } }
      `}</style>
    </main>
  );
}

export default function ZaletyPage() {
  return (
    <Suspense fallback={null}>
      <ZaletyInner />
    </Suspense>
  );
}
