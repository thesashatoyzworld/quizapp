'use client';

// Прогресс обучения по страницам кабинета (коучмарки дней онбординга 360).
// Пока живёт в localStorage браузера: этого хватает для демо и превью.
// Серверный прогресс онбординга подключается в одном месте: saveTourProgress
// (и loadTourProgress для чтения). Страницы ходят только через эти функции.

export interface TourProgress {
  /** id пройденных шагов */
  done: string[];
  /** весь день пройден или обучение пропущено */
  finished?: boolean;
  skipped?: boolean;
  /** «Шаг пройден», который не успели показать: человек ушёл со страницы по шагу */
  pendingToast?: string;
}

const key = (page: string) => `tour:${page}:v1`;

export function loadTourProgress(page: string): TourProgress | null {
  try {
    const raw = localStorage.getItem(key(page));
    if (!raw) return null;
    const p = JSON.parse(raw) as TourProgress;
    return Array.isArray(p?.done) ? p : null;
  } catch {
    return null;
  }
}

/** Единственная точка записи. Сюда же потом встанет отправка на сервер. */
export function saveTourProgress(page: string, p: TourProgress): void {
  try { localStorage.setItem(key(page), JSON.stringify(p)); } catch { /* приватный режим */ }
  // TODO(onboarding-server): POST прогресса дня онбординга на сервер.
}

export function resetTourProgress(page: string): void {
  try { localStorage.removeItem(key(page)); } catch { /* noop */ }
}

/**
 * Читает ?tour= из адреса и убирает его, чтобы возврат на страницу
 * не сбрасывал прогресс заново. '1' = запустить, 'reset' = с нуля.
 */
export function takeTourParam(): '1' | 'reset' | null {
  const url = new URL(window.location.href);
  const t = url.searchParams.get('tour');
  if (t !== '1' && t !== 'reset') return null;
  url.searchParams.delete('tour');
  window.history.replaceState(window.history.state, '', url);
  return t;
}
