'use client';

// Коучмарки онбординга: тот же вид, что в обучении сообщества (день 1).
// Цель шага помечается на странице атрибутом data-tour="<id>" и классом:
//   tour-spot  всё вокруг затемнено, светлой остаётся только цель;
//   tour-ring  только рамка, без затемнения (там, где надо читать или печатать).
// Пузырь стоит рядом с целью (под ней, если не влезает, то над ней)
// и никогда не вылезает за край экрана.

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';

export function TourBubble({ target, children }: { target: string; children: React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ top: number; left: number; arrow: number; up: boolean } | null>(null);

  useLayoutEffect(() => {
    let raf = 0;
    let last = '';
    const tick = () => {
      raf = requestAnimationFrame(tick);
      const el = document.querySelector(`[data-tour="${target}"]`);
      const box = ref.current;
      if (!el || !box) { if (last !== 'none') { last = 'none'; setPos(null); } return; }
      const r = el.getBoundingClientRect();
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const w = box.offsetWidth;
      const h = box.offsetHeight;
      const gap = 12;
      // Цель за экраном: пузырь прячем, иначе он повиснет у края без смысла.
      if (r.bottom < 0 || r.top > vh) { if (last !== 'none') { last = 'none'; setPos(null); } return; }
      const up = r.bottom + gap + h > vh - 8 && r.top - gap - h > 8;
      const top = up ? r.top - gap - h : Math.min(r.bottom + gap, vh - h - 8);
      const left = Math.max(12, Math.min(r.left + 8, vw - w - 12));
      const arrow = Math.max(14, Math.min(r.left + Math.min(r.width / 2, 40) - left, w - 26));
      const key = `${Math.round(top)}|${Math.round(left)}|${Math.round(arrow)}|${up}`;
      if (key !== last) { last = key; setPos({ top, left, arrow, up }); }
    };
    tick();
    return () => cancelAnimationFrame(raf);
  }, [target]);

  return (
    <div ref={ref} role="status"
      className={`tour-coach ${pos?.up ? 'tour-coach-up' : ''}`}
      style={{
        top: pos?.top ?? -9999, left: pos?.left ?? 0, visibility: pos ? 'visible' : 'hidden',
        ['--tour-arrow' as string]: `${pos?.arrow ?? 20}px`,
      }}>
      {children}
    </div>
  );
}

/** Короткое «Шаг пройден» поверх всего. */
export function TourToast({ text }: { text: string | null }) {
  if (!text) return null;
  return <div className="tour-toast" role="status">{text}</div>;
}

export function TourSkip({ onSkip }: { onSkip: () => void }) {
  return (
    <button type="button" className="tour-skip" onClick={() => {
      if (confirm('Пропустить обучение? Подсказки больше не покажем.')) onSkip();
    }}>Пропустить обучение</button>
  );
}

/** Показать тост на 2.4 с. */
export function useTourToast(): [string | null, (msg: string) => void] {
  const [toast, setToast] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);
  const show = useCallback((msg: string) => {
    if (timer.current) clearTimeout(timer.current);
    setToast(msg);
    timer.current = setTimeout(() => setToast(null), 2400);
  }, []);
  return [toast, show];
}

export function TourStyles() {
  return <style>{TOUR_CSS}</style>;
}

const TOUR_CSS = `
  :root {
    --tour-text: oklch(0.16 0.015 55); --tour-bg: oklch(0.97 0.006 75);
    --tour-accent: oklch(0.60 0.19 52); --tour-ok: oklch(0.50 0.13 155);
  }
  /* Прожектор: всё вокруг уходит в тень, светлой остаётся только цель. */
  .tour-spot {
    position: relative; z-index: 50;
    box-shadow: 0 0 0 3px var(--tour-accent), 0 0 90px 200vmax oklch(0.1 0.01 55 / .6) !important;
    animation: tour-pulse 1.3s ease-in-out infinite;
  }
  /* Только рамка: там, где человек печатает или читает. position не трогаем (sticky). */
  .tour-ring {
    z-index: 50;
    box-shadow: 0 0 0 3px var(--tour-accent), 0 6px 30px oklch(0.6 0.19 52 / .25) !important;
    animation: tour-ring 1.3s ease-in-out infinite;
  }
  @keyframes tour-pulse {
    0%, 100% { box-shadow: 0 0 0 3px var(--tour-accent), 0 0 90px 200vmax oklch(0.1 0.01 55 / .6); }
    50% { box-shadow: 0 0 0 6px var(--tour-accent), 0 0 90px 200vmax oklch(0.1 0.01 55 / .6); }
  }
  @keyframes tour-ring {
    0%, 100% { box-shadow: 0 0 0 3px var(--tour-accent), 0 6px 30px oklch(0.6 0.19 52 / .25); }
    50% { box-shadow: 0 0 0 5px var(--tour-accent), 0 6px 30px oklch(0.6 0.19 52 / .25); }
  }
  .tour-coach {
    position: fixed; z-index: 60; width: max-content; max-width: min(320px, calc(100vw - 24px));
    white-space: normal; line-height: 1.35; pointer-events: none;
    background: var(--tour-text); color: var(--tour-bg); font-family: inherit; font-size: 13px; font-weight: 700;
    padding: 8px 12px; border-radius: 10px; box-shadow: 0 6px 20px oklch(0.16 0.015 55 / .25);
    animation: tour-bob 1.3s ease-in-out infinite;
  }
  .tour-coach::before {
    content: ''; position: absolute; top: -6px; left: var(--tour-arrow, 20px); width: 12px; height: 12px;
    background: var(--tour-text); transform: rotate(45deg); border-radius: 2px;
  }
  .tour-coach-up::before { top: auto; bottom: -6px; }
  @keyframes tour-bob { 0%, 100% { translate: 0 0; } 50% { translate: 0 3px; } }
  .tour-skip {
    position: fixed; z-index: 1200; left: 50%; transform: translateX(-50%); bottom: max(14px, env(safe-area-inset-bottom));
    cursor: pointer; border: 1px solid oklch(1 0 0 / .35); background: oklch(0.16 0.015 55 / .85); color: #fff;
    font-family: inherit; font-size: 12.5px; font-weight: 700; padding: 8px 12px; border-radius: 999px; white-space: nowrap;
  }
  .tour-toast {
    position: fixed; z-index: 1300; left: 50%; top: 40vh; transform: translateX(-50%);
    background: var(--tour-ok); color: #fff; font-family: inherit; font-weight: 800; font-size: 14px;
    padding: 10px 16px; border-radius: 999px; white-space: nowrap;
    box-shadow: 0 8px 24px oklch(0.16 0.015 55 / .3); animation: tour-fade .2s ease;
  }
  @keyframes tour-fade { from { opacity: 0; } to { opacity: 1; } }
  @media (prefers-reduced-motion: reduce) { .tour-spot, .tour-ring, .tour-coach { animation: none; } }
`;
