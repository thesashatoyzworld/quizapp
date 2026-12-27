'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { waitForTelegramWebApp } from '@/lib/telegram-ready';

// Интервью брони 360 в кабинете: вопрос на экране, ответ голосом (запись в мини-аппе)
// или текстом, у трёх вопросов короткий ответ кнопкой / полем. Данные: /api/cabinet/intake360.

type Extra =
  | { kind: 'choice'; key: string; label: string; options: string[] }
  | { kind: 'nick'; key: string; label: string; placeholder: string };
type Question = { title: string; body: string; hint?: string; extra: Extra | null };
type Followup = { state: 'followup'; intro: string; questions: Question[]; step: number; answered: number[]; name: string | null };
type Data =
  | { state: 'noaccess'; text: string }
  | { state: 'done'; preamble: string }
  | { state: 'open'; preamble: string; questions: Question[]; step: number; answered: number[]; name: string | null }
  | Followup;

const MAX_REC_SEC = 8 * 60;
const MIME = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/ogg;codecs=opus', 'audio/webm'];

function pickMime(): string | undefined {
  if (typeof MediaRecorder === 'undefined') return undefined;
  return MIME.find((m) => { try { return MediaRecorder.isTypeSupported(m); } catch { return false; } });
}

const mmss = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

function haptic(kind: 'light' | 'success' | 'error') {
  const h = (window as unknown as { Telegram?: { WebApp?: { HapticFeedback?: { impactOccurred?: (s: string) => void; notificationOccurred?: (s: string) => void } } } })
    .Telegram?.WebApp?.HapticFeedback;
  try {
    if (kind === 'light') h?.impactOccurred?.('light');
    else h?.notificationOccurred?.(kind);
  } catch { /* noop */ }
}

export default function IntervyuPage() {
  const [data, setData] = useState<Data | null>(null);
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const [view, setView] = useState<'intro' | 'q' | 'fuintro' | 'fu' | 'done'>('intro');
  const [step, setStep] = useState(0);
  const [maxStep, setMaxStep] = useState(0);
  const initData = useRef('');

  const headers = useCallback((): Record<string, string> => (
    initData.current ? { 'x-tg-init-data': initData.current } : {}
  ), []);

  useEffect(() => {
    (async () => {
      const tg = await waitForTelegramWebApp();
      if (tg) {
        try { tg.ready(); tg.expand(); } catch { /* noop */ }
        const raw = (tg as unknown as { initData?: unknown }).initData;
        initData.current = typeof raw === 'string' ? raw : '';
      }
      try {
        const r = await fetch('/api/cabinet/intake360', { headers: headers(), credentials: 'same-origin', cache: 'no-store' });
        const j = await r.json();
        if (!j.ok) { setLoadErr(j.error || 'Не получилось открыть интервью.'); return; }
        setData(j as Data);
        if (j.state === 'done') setView('done');
        if (j.state === 'followup') { setStep(j.step); setView(j.answered.length ? 'fu' : 'fuintro'); }
        if (j.state === 'open') {
          setStep(j.step); setMaxStep(j.step);
          if (j.step > 0 || j.answered.length) setView('q');
        }
      } catch {
        setLoadErr('Нет связи. Проверь интернет и открой ещё раз.');
      }
    })();
  }, [headers]);

  return (
    <main className="iv-wrap">
      {!data && !loadErr && <div className="iv-load" aria-live="polite">Загружаю…</div>}
      {loadErr && <div className="iv-card"><p className="iv-p">{loadErr}</p></div>}
      {data?.state === 'noaccess' && <div className="iv-card"><p className="iv-p">{data.text}</p></div>}

      {data?.state === 'open' && view === 'intro' && (
        <section className="iv-intro">
          <div className="iv-kicker">Личный бренд на 360</div>
          <h1 className="iv-h1">Интервью к твоей карте</h1>
          {data.preamble.split('\n\n').map((p, i) => <p key={i} className="iv-p">{p}</p>)}
          <button className="iv-main" onClick={() => { haptic('light'); setView('q'); }}>Начать</button>
        </section>
      )}

      {data?.state === 'open' && view === 'q' && (
        <QuestionScreen
          key={step}
          q={data.questions[step]}
          step={step}
          total={data.questions.length}
          headers={headers}
          onBack={step > 0 ? () => setStep(step - 1) : null}
          onForward={step < maxStep ? () => setStep(step + 1) : null}
          onSaved={(r) => {
            if (r.followup) { setData(r.followup); setStep(r.followup.step); setView('fuintro'); window.scrollTo({ top: 0 }); return; }
            if (r.done) { setView('done'); return; }
            const next = step + 1;
            setMaxStep((m) => Math.max(m, next));
            setStep(next);
            window.scrollTo({ top: 0 });
          }}
        />
      )}

      {data?.state === 'followup' && view === 'fuintro' && (
        <section className="iv-intro">
          <div className="iv-kicker">Почти всё</div>
          <h1 className="iv-h1">Пара уточнений</h1>
          <p className="iv-p">{data.intro}</p>
          <p className="iv-p">{data.questions.length === 1 ? 'один вопрос' : `${data.questions.length} вопроса`}, и всё.</p>
          <button className="iv-main" onClick={() => { haptic('light'); setView('fu'); }}>Ответить</button>
        </section>
      )}

      {data?.state === 'followup' && view === 'fu' && (
        <QuestionScreen
          key={'fu' + step}
          q={data.questions[step]}
          step={step}
          total={data.questions.length}
          followup
          headers={headers}
          onBack={null}
          onForward={null}
          onSaved={(r) => {
            if (r.done || typeof r.step !== 'number') { setView('done'); return; }
            setStep(r.step);
            window.scrollTo({ top: 0 });
          }}
        />
      )}

      {view === 'done' && (
        <section className="iv-intro">
          <div className="iv-check" aria-hidden>✓</div>
          <h1 className="iv-h1">Всё, ответы у меня</h1>
          <p className="iv-p">спасибо, что не отписался одной строкой. к старту 19 января соберу по ним твою карту.</p>
          <a className="iv-main" href="/dostup">В кабинет</a>
        </section>
      )}

      <style>{`
        html, body {
          background: oklch(0.97 0.006 75) !important;
          height: auto !important; min-height: 100% !important;
          overflow-y: auto !important; position: static !important;
        }
        .iv-wrap {
          --bg: oklch(0.97 0.006 75); --text: oklch(0.16 0.015 55);
          --muted: oklch(0.46 0.012 55); --accent: oklch(0.60 0.19 52);
          --accent-soft: oklch(0.93 0.04 52); --surface: oklch(1 0 0);
          --line: oklch(0.90 0.008 75); --low: oklch(0.56 0.19 28); --low-soft: oklch(0.95 0.035 28);
          --good: oklch(0.55 0.13 150); --good-soft: oklch(0.95 0.04 150);
          max-width: 540px; margin: 0 auto; padding: 22px 16px 120px;
          font-family: 'Manrope', system-ui, sans-serif; color: var(--text);
          background: var(--bg); min-height: 100svh;
        }
        .iv-wrap * { box-sizing: border-box; }
        .iv-load { color: var(--muted); font-size: 14px; padding: 40px 0; text-align: center; }
        .iv-card { background: var(--surface); border: 1px solid var(--line); border-radius: 18px; padding: 18px; }
        .iv-intro { padding-top: 8vh; }
        .iv-kicker { font-size: 12px; font-weight: 700; color: var(--accent); letter-spacing: .02em; text-transform: uppercase; margin-bottom: 10px; }
        .iv-h1 { font-family: 'Archivo', system-ui, sans-serif; font-weight: 900; font-size: 30px; letter-spacing: -0.025em; line-height: 1.08; margin: 0 0 16px; text-wrap: balance; }
        .iv-p { font-size: 16px; line-height: 1.5; margin: 0 0 12px; text-wrap: pretty; }
        .iv-check { width: 56px; height: 56px; border-radius: 50%; background: var(--good-soft); color: var(--good); display: grid; place-items: center; font-size: 28px; font-weight: 800; margin-bottom: 18px; }

        .iv-main {
          display: flex; align-items: center; justify-content: center; width: 100%; min-height: 54px; margin-top: 22px;
          border: none; border-radius: 14px; cursor: pointer; text-decoration: none;
          background: var(--accent); color: oklch(1 0 0);
          font-family: 'Archivo', system-ui, sans-serif; font-weight: 800; font-size: 17px;
          transition: transform .12s, opacity .15s;
        }
        .iv-main:active { transform: scale(.98); }
        .iv-main:disabled { background: var(--line); color: var(--muted); cursor: default; transform: none; }

        .iv-top { display: flex; align-items: center; justify-content: space-between; margin-bottom: 14px; min-height: 32px; }
        .iv-nav { background: none; border: none; padding: 6px 0; font: inherit; font-size: 14px; font-weight: 600; color: var(--muted); cursor: pointer; }
        .iv-nav:disabled { visibility: hidden; }
        .iv-count { font-size: 13px; font-weight: 700; color: var(--muted); font-variant-numeric: tabular-nums; }
        .iv-bar { height: 6px; border-radius: 99px; background: var(--line); overflow: hidden; margin-bottom: 22px; }
        .iv-bar i { display: block; height: 100%; background: var(--accent); border-radius: 99px; transition: width .3s; }
        .iv-title { font-family: 'Archivo', system-ui, sans-serif; font-weight: 900; font-size: 26px; letter-spacing: -0.02em; line-height: 1.1; margin: 0 0 12px; }
        .iv-body { font-size: 16px; line-height: 1.5; margin: 0 0 22px; color: var(--text); text-wrap: pretty; }
        .iv-body:has(+ .iv-qhint) { margin-bottom: 10px; }
        .iv-qhint { font-size: 14px; line-height: 1.4; font-weight: 600; color: var(--accent); margin: 0 0 20px; }

        .iv-rec {
          display: flex; align-items: center; gap: 14px; width: 100%; min-height: 72px; padding: 12px 16px;
          border-radius: 16px; border: 1px solid var(--line); background: var(--surface); cursor: pointer;
          font: inherit; color: var(--text); text-align: left;
        }
        .iv-rec-dot { flex: none; width: 46px; height: 46px; border-radius: 50%; background: var(--accent); display: grid; place-items: center; }
        .iv-rec-dot svg { width: 20px; height: 20px; fill: oklch(1 0 0); }
        .iv-rec b { display: block; font-family: 'Archivo', system-ui, sans-serif; font-weight: 800; font-size: 17px; }
        .iv-rec-txt { display: block; color: var(--text); }
        .iv-rec-txt span { display: block; font-size: 13px; color: var(--muted); margin-top: 2px; }
        .iv-rec-on { border-color: var(--low); background: var(--low-soft); }
        .iv-rec-on .iv-rec-dot { background: var(--low); animation: iv-pulse 1.2s ease-in-out infinite; }
        .iv-rec-on .iv-rec-dot svg { width: 16px; height: 16px; }
        .iv-rec-has { border-color: var(--good); background: var(--good-soft); cursor: default; }
        .iv-rec-has .iv-rec-dot { background: var(--good); }
        @keyframes iv-pulse { 0%, 100% { box-shadow: 0 0 0 0 oklch(0.56 0.19 28 / .45); } 50% { box-shadow: 0 0 0 10px oklch(0.56 0.19 28 / 0); } }
        .iv-redo { background: none; border: none; font: inherit; font-size: 14px; font-weight: 700; color: var(--accent); cursor: pointer; padding: 10px 0 0; }

        .iv-or { display: block; width: 100%; margin: 16px 0 0; background: none; border: none; font: inherit; font-size: 14px; font-weight: 600; color: var(--muted); cursor: pointer; text-align: left; padding: 6px 0; }
        .iv-text { width: 100%; min-height: 120px; margin-top: 8px; padding: 14px; border-radius: 14px; border: 1px solid var(--line); background: var(--surface); font: inherit; font-size: 16px; line-height: 1.45; color: var(--text); resize: vertical; }
        .iv-text:focus, .iv-nick:focus { outline: 2px solid var(--accent); outline-offset: 1px; border-color: transparent; }

        .iv-extra { margin-top: 24px; padding-top: 20px; border-top: 1px solid var(--line); }
        .iv-label { font-size: 13px; font-weight: 700; color: var(--muted); margin: 0 0 10px; }
        .iv-chips { display: flex; flex-wrap: wrap; gap: 8px; }
        .iv-chip { min-height: 46px; min-width: 52px; padding: 0 16px; border-radius: 12px; border: 1px solid var(--line); background: var(--surface); font: inherit; font-size: 15px; font-weight: 700; color: var(--text); cursor: pointer; font-variant-numeric: tabular-nums; }
        .iv-chip-on { background: var(--accent); border-color: var(--accent); color: oklch(1 0 0); }
        .iv-nick { width: 100%; min-height: 50px; padding: 0 14px; border-radius: 12px; border: 1px solid var(--line); background: var(--surface); font: inherit; font-size: 16px; color: var(--text); }

        .iv-err { margin-top: 14px; padding: 12px 14px; border-radius: 12px; background: var(--low-soft); color: var(--low); font-size: 14px; font-weight: 600; line-height: 1.4; }
        .iv-hint { font-size: 13px; color: var(--muted); margin: 10px 0 0; line-height: 1.4; }
        .iv-foot { position: fixed; left: 0; right: 0; bottom: 0; padding: 12px 16px calc(12px + env(safe-area-inset-bottom)); background: linear-gradient(to top, var(--bg) 70%, transparent); }
        .iv-foot .iv-main { max-width: 508px; margin: 0 auto; }
        @media (prefers-reduced-motion: reduce) { .iv-rec-on .iv-rec-dot { animation: none; } .iv-bar i { transition: none; } }
      `}</style>
    </main>
  );
}

function QuestionScreen({ q, step, total, followup = false, headers, onBack, onForward, onSaved }: {
  q: Question; step: number; total: number; followup?: boolean;
  headers: () => Record<string, string>;
  onBack: (() => void) | null; onForward: (() => void) | null;
  onSaved: (r: { done?: boolean; step?: number; followup?: Followup }) => void;
}) {
  const [rec, setRec] = useState<'idle' | 'on' | 'has'>('idle');
  const [sec, setSec] = useState(0);
  const [blob, setBlob] = useState<Blob | null>(null);
  const [showText, setShowText] = useState(false);
  const [text, setText] = useState('');
  const [extra, setExtra] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const mr = useRef<MediaRecorder | null>(null);
  const chunks = useRef<Blob[]>([]);
  const timer = useRef<number | null>(null);
  const started = useRef(0);
  const canRecord = typeof window !== 'undefined' && !!navigator.mediaDevices?.getUserMedia && typeof MediaRecorder !== 'undefined';

  const stopTimer = () => { if (timer.current) { window.clearInterval(timer.current); timer.current = null; } };
  useEffect(() => () => { stopTimer(); try { mr.current?.stop(); } catch { /* noop */ } }, []);

  const start = async () => {
    setErr(null);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mime = pickMime();
      const r = new MediaRecorder(stream, { ...(mime ? { mimeType: mime } : {}), audioBitsPerSecond: 32000 });
      chunks.current = [];
      r.ondataavailable = (e) => { if (e.data.size) chunks.current.push(e.data); };
      r.onstop = () => {
        stream.getTracks().forEach((t) => t.stop());
        const b = new Blob(chunks.current, { type: r.mimeType || mime || 'audio/webm' });
        setBlob(b.size ? b : null);
        setRec(b.size ? 'has' : 'idle');
      };
      r.start(1000);
      mr.current = r;
      started.current = Date.now();
      setSec(0); setRec('on'); haptic('light');
      timer.current = window.setInterval(() => {
        const s = (Date.now() - started.current) / 1000;
        setSec(s);
        if (s >= MAX_REC_SEC) stop();
      }, 250);
    } catch {
      setErr('Телеграм не дал доступ к микрофону. Разреши микрофон в настройках или ответь текстом.');
      setShowText(true);
    }
  };
  const stop = () => { stopTimer(); try { mr.current?.stop(); } catch { /* noop */ } haptic('light'); };
  const redo = () => { setBlob(null); setSec(0); setRec('idle'); };

  const needExtra = !!q.extra;
  const ready = (!!blob || text.trim().length > 0) && (!needExtra || extra.trim().length > 0) && rec !== 'on';

  const send = async () => {
    if (!ready || busy) return;
    setBusy(true); setErr(null);
    const f = new FormData();
    f.set(followup ? 'fu' : 'step', String(step));
    if (text.trim()) f.set('text', text.trim());
    if (extra.trim()) f.set('extra', extra.trim());
    if (blob) {
      const ext = blob.type.includes('mp4') ? 'm4a' : blob.type.includes('ogg') ? 'ogg' : 'webm';
      f.set('audio', blob, `answer.${ext}`);
      f.set('duration', String(Math.round(sec)));
    }
    try {
      const r = await fetch('/api/cabinet/intake360', { method: 'POST', body: f, headers: headers(), credentials: 'same-origin' });
      const j = await r.json().catch(() => ({ ok: false, error: 'Не получилось отправить, попробуй ещё раз.' }));
      if (!j.ok) { setErr(j.error || 'Не получилось отправить, попробуй ещё раз.'); haptic('error'); setBusy(false); return; }
      haptic('success');
      onSaved(j);
    } catch {
      setErr('Нет связи. Ответ не потерян: проверь интернет и нажми ещё раз.');
      haptic('error'); setBusy(false);
    }
  };

  return (
    <section>
      <div className="iv-top">
        <button className="iv-nav" onClick={onBack ?? undefined} disabled={!onBack || busy}>‹ назад</button>
        <span className="iv-count">{followup ? 'уточнение' : 'вопрос'} {step + 1} из {total}</span>
        <button className="iv-nav" onClick={onForward ?? undefined} disabled={!onForward || busy}>вперёд ›</button>
      </div>
      <div className="iv-bar"><i style={{ width: `${(step / total) * 100}%` }} /></div>

      <h1 className="iv-title">{q.title}</h1>
      <p className="iv-body">{q.body}</p>
      {q.hint && <p className="iv-qhint">{q.hint}</p>}

      {canRecord && rec === 'idle' && (
        <button className="iv-rec" onClick={start} disabled={busy}>
          <span className="iv-rec-dot" aria-hidden><svg viewBox="0 0 24 24"><path d="M12 15a3 3 0 0 0 3-3V6a3 3 0 1 0-6 0v6a3 3 0 0 0 3 3Zm5-3a5 5 0 0 1-10 0H5a7 7 0 0 0 6 6.9V21h2v-2.1A7 7 0 0 0 19 12h-2Z" /></svg></span>
          <span className="iv-rec-txt"><b>Записать голосом</b><span>нажми, говори, нажми ещё раз</span></span>
        </button>
      )}
      {rec === 'on' && (
        <button className="iv-rec iv-rec-on" onClick={stop}>
          <span className="iv-rec-dot" aria-hidden><svg viewBox="0 0 24 24"><rect x="5" y="5" width="14" height="14" rx="2" /></svg></span>
          <span className="iv-rec-txt"><b>Идёт запись {mmss(sec)}</b><span>нажми, чтобы закончить</span></span>
        </button>
      )}
      {rec === 'has' && (
        <>
          <div className="iv-rec iv-rec-has">
            <span className="iv-rec-dot" aria-hidden><svg viewBox="0 0 24 24"><path d="M9.5 16.2 5.3 12l-1.4 1.4 5.6 5.6L20.1 8.4 18.7 7z" /></svg></span>
            <span className="iv-rec-txt"><b>Голосовое записано, {mmss(sec)}</b><span>отправится, когда нажмёшь «дальше»</span></span>
          </div>
          <button className="iv-redo" onClick={redo} disabled={busy}>Перезаписать</button>
        </>
      )}

      {!showText && canRecord && (
        <button className="iv-or" onClick={() => setShowText(true)}>или ответить текстом</button>
      )}
      {(showText || !canRecord) && (
        <textarea className="iv-text" value={text} onChange={(e) => setText(e.target.value)} placeholder="твой ответ" disabled={busy} />
      )}

      {q.extra && (
        <div className="iv-extra">
          <p className="iv-label">{q.extra.label}</p>
          {q.extra.kind === 'choice' ? (
            <div className="iv-chips">
              {q.extra.options.map((o) => (
                <button key={o} className={`iv-chip${extra === o ? ' iv-chip-on' : ''}`} onClick={() => { setExtra(o); haptic('light'); }} disabled={busy} aria-pressed={extra === o}>{o}</button>
              ))}
            </div>
          ) : (
            <input className="iv-nick" value={extra} onChange={(e) => setExtra(e.target.value)} placeholder={q.extra.placeholder} autoCapitalize="none" autoCorrect="off" spellCheck={false} disabled={busy} />
          )}
        </div>
      )}

      {err && <div className="iv-err" role="alert">{err}</div>}
      {busy && (blob || (!followup && step + 1 === total)) && <p className="iv-hint" aria-live="polite">{!followup && step + 1 === total ? (blob ? 'Расшифровываю и читаю твои ответы, это до минуты…' : 'Читаю твои ответы, это до минуты…') : 'Расшифровываю голосовое, это до минуты…'}</p>}

      <div className="iv-foot">
        <button className="iv-main" onClick={send} disabled={!ready || busy}>
          {busy ? 'Отправляю…' : step + 1 === total ? 'Отправить ответы' : 'Дальше →'}
        </button>
      </div>
    </section>
  );
}
