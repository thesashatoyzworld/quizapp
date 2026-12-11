// «Мне нужно» по карте: текущая ступень + задачи ближайшей открытой недели.
// Одна функция и для API (/api/cabinet/materialy), и для подборщика материалов
// (scripts/materialy-picks.mts): отпечаток запроса у них обязан совпадать,
// иначе API сочтёт сохранённый подбор устаревшим.

import { createHash } from 'node:crypto';
import { currentStepPosition } from '@/lib/roadmap';
import { classify } from '@/content/materialy/classify';
import { isPartKey, type PartKey } from '@/content/materialy/parts';
import { catalog, type Material } from '@/lib/materialy/catalog';

/** Что грузить из карты: только строки, открытые клиенту. */
export const NEED_INCLUDE = {
  steps: { where: { visibility: 'shared' }, orderBy: { position: 'asc' as const } },
  tasks: { where: { visibility: 'shared' }, orderBy: { position: 'asc' as const } },
};

interface StepRow { position: number; status: string; title: string; evidence: string | null; part: string | null }
interface TaskRow {
  title: string; why: string | null; status: string; dueOn: Date | null; part: string | null;
  linkUrl: string | null; linkLabel: string | null;
}

export interface NeedBase {
  step: StepRow | undefined;
  /** открытые задачи ближайшей недели */
  now: TaskRow[];
  parts: PartKey[];
  /** шаг и задачи недели одной строкой */
  query: string;
}

/**
 * Часть текущей ступени + части задач ближайшей открытой недели. Все
 * открытые задачи месяца брать нельзя: они покрывают 5-6 частей из 8.
 */
export function needOf(roadmap: { steps: StepRow[]; tasks: TaskRow[] }): NeedBase {
  const parts: PartKey[] = [];
  const add = (p: PartKey | undefined) => { if (p && !parts.includes(p)) parts.push(p); };

  const pos = currentStepPosition(roadmap.steps);
  const step = roadmap.steps.find((s) => s.position === pos);
  if (step) add(isPartKey(step.part) ? step.part : classify(`${step.title} ${step.evidence ?? ''}`)[0]);

  const open = roadmap.tasks.filter((t) => t.status !== 'done' && t.status !== 'dropped');
  const due = (t: { dueOn: Date | null }) => t.dueOn?.getTime() ?? Infinity;
  const nearest = Math.min(...open.map(due));
  const now = open.filter((t) => due(t) === nearest);
  for (const t of now) add(isPartKey(t.part) ? t.part : classify(`${t.title} ${t.why ?? ''}`)[0]);

  const query = [step?.title ?? '', ...now.map((t) => t.title)].filter(Boolean).join('. ').slice(0, 300);
  return { step, now, parts, query };
}

/**
 * Версия подбора в отпечатке: v2 = целые основные материалы вместо кусков
 * созвонов. Старые строки с кусками из-за неё считаются устаревшими.
 */
const PICK_VERSION = 'v2-main';

/**
 * Отпечаток запроса и доступа: подбор пересчитываем, когда сменились шаг,
 * задачи недели или тарифы (продлил доступ = открылись материалы).
 */
export function queryHash(query: string, tiers: Record<string, number>): string {
  const access = Object.keys(tiers).sort().map((k) => `${k}${tiers[k]}`).join(',');
  return createHash('sha1').update(`${PICK_VERSION}|${query}|${access}`).digest('hex').slice(0, 16);
}

/**
 * Материал, который подобрала нейронка на первый экран: id, «зачем тебе это»,
 * по желанию место внутри (t/s), сейчас не заполняется.
 */
export interface Pick { id: string; why: string; t?: string; s?: number }

/** Подпись ссылки в карте = полное название материала из карты материалов. */
function sameTitle(label: string, m: Material): boolean {
  return label.endsWith(m.title.replace(/^Формула · /, ''));
}

/** Ссылка задачи карты → материал: по подписи, иначе по адресу (?open=, ?p=, /w/<slug>). */
export function linkedIds(tasks: { linkUrl: string | null; linkLabel: string | null }[]): string[] {
  const all = catalog();
  const out = new Set<string>();
  for (const t of tasks) {
    // Подпись точнее адреса: у промптов один адрес /prompty на всех.
    let hit = t.linkLabel ? all.find((m) => sameTitle(t.linkLabel!, m)) : undefined;
    if (!hit && t.linkUrl) {
      try {
        const u = new URL(t.linkUrl, 'https://world.thesashatoyz.com');
        const key = u.searchParams.get('open') ?? u.searchParams.get('p');
        hit = all.find((m) => {
          const h = new URL(m.href, 'https://world.thesashatoyz.com');
          const hKey = h.searchParams.get('open') ?? h.searchParams.get('p');
          // Ссылка на раздел целиком (/prompty, /formula) материал не называет.
          return h.pathname === u.pathname && (key ? hKey === key : !hKey);
        });
      } catch { /* битая ссылка */ }
    }
    if (hit) out.add(hit.id);
  }
  return [...out];
}
