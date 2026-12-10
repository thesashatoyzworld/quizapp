// «Материалы»: все материалы кабинета одним списком, разложенные по 8 частям
// метода 360, и поиск по ним своими словами.
//
// Список собирается из карты материалов бота (lib/kb/map.ts) плюс приложения.
// Поиск идёт по названиям, заголовкам блоков, расшифровкам уроков
// (content/materialy/chunks.json, собирает scripts/materialy-chunks.mjs)
// и конспектам созвонов. Только сервер: внутри приватные разборы и созвоны.

import { buildMap, isOpen, materialText, type AccessRule, type MapEntry } from '@/lib/kb/map';
import { SOZVONY } from '@/content/sozvony';
import { MATERIAL_PARTS, type PartKey } from '@/content/materialy/parts';
import chunksJson from '@/content/materialy/chunks.json';

export type Kind = 'урок' | 'воркшоп' | 'разбор' | 'созвон' | 'промпт' | 'приложение';

export interface Material {
  /** section:slug, у приложений app:<path> */
  id: string;
  kind: Kind;
  title: string;
  /** название под замком: у созвонов в названии цитаты участников, их не показываем */
  lockedTitle: string;
  note: string;
  parts: PartKey[];
  /** куда вести: путь кабинета или полный адрес библиотеки воркшопов */
  href: string;
  /** раздел для трекинга (cabinet-track Section) */
  section: string;
  slug: string;
  /** пусто = открыто всем */
  access: AccessRule[];
  lockedNote: string;
  /** то, по чему ищем, кроме текста: заголовки блоков, теги */
  meta: string;
}

const WORKSHOPS_HOST = 'https://kabinet.thesashatoyz.com';

const KIND: Record<string, Kind> = {
  kurs: 'урок', formula: 'урок', neyronki: 'урок', prompty: 'промпт',
  workshops: 'воркшоп', razbory: 'разбор', sozvony: 'созвон',
};

/** Порядок разделов внутри части: от основы курса к записям встреч. */
const ORDER = ['kurs', 'prompty', 'app', 'workshops', 'formula', 'neyronki', 'razbory', 'sozvony'];

const LOCKED_T23 = 'Доступно на тарифах 2 и 3.';
const LOCKED_NOTE: Record<string, string> = {
  kurs: 'Открыто ученикам «Нового уровня контента».',
  prompty: 'Открыто ученикам «Нового уровня контента».',
  formula: 'Открыто ученикам «Нового уровня контента».',
  workshops: LOCKED_T23, razbory: LOCKED_T23, sozvony: LOCKED_T23, neyronki: LOCKED_T23,
};

const MONTHS = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня',
  'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'];
function ruDate(iso: string): string {
  const [, m, d] = iso.split('-').map(Number);
  return `${d} ${MONTHS[m - 1]}`;
}

function href(e: MapEntry): string {
  if (e.external) return `${WORKSHOPS_HOST}${e.path}`;
  if (e.section === 'formula') return `/formula?p=${encodeURIComponent(e.slug)}`;
  if (['kurs', 'razbory', 'sozvony', 'neyronki'].includes(e.section)) {
    return `${e.path}?open=${encodeURIComponent(e.slug)}`;
  }
  return e.path;
}

/** Убираем приставку раздела из названия: вид материала показывает значок. */
function shortTitle(e: MapEntry): string {
  return e.title
    .replace(/^Формула вирусного контента · /, 'Формула · ')
    .replace(/^(Воркшоп|Разбор|Нейронки) · /, '')
    .replace(/^Групповой созвон \S+ · /, '');
}

let cached: Material[] | null = null;

export function catalog(): Material[] {
  if (cached) return cached;
  const map = buildMap();
  const tags = new Map(SOZVONY.map((s) => [s.slug, s.tags]));
  const out: Material[] = [];

  for (const e of map) {
    // Файлы «Потока спроса» живут одной карточкой приложения ниже.
    if (e.section === 'potok') continue;
    // Страница «Формулы» без содержимого («материал скоро»).
    if (e.section === 'formula' && /материал скоро/.test(e.note)) continue;
    const id = `${e.section}:${e.slug}`;
    const s = e.section === 'sozvony' ? SOZVONY.find((x) => x.slug === e.slug) : null;
    out.push({
      id,
      kind: KIND[e.section] ?? 'урок',
      title: shortTitle(e),
      lockedTitle: s ? 'Групповой созвон' : shortTitle(e),
      note: s
        ? `Созвон ${ruDate(s.date)} · ${s.tags.slice(0, 3).join(', ')}`
        : e.note.replace(/\s+/g, ' ').trim(),
      parts: MATERIAL_PARTS[id] ?? ['kontent'],
      href: href(e),
      section: e.section,
      slug: e.slug,
      access: e.access,
      lockedNote: LOCKED_NOTE[e.section] ?? LOCKED_T23,
      meta: [e.note, ...e.headings, ...(tags.get(e.slug) ?? [])].join(' \n '),
    });
  }

  const potokAccess = map.find((e) => e.section === 'potok')?.access ?? [];
  const apps: Omit<Material, 'kind' | 'parts' | 'section' | 'slug' | 'lockedTitle'>[] = [
    {
      id: 'app:/optimizator', title: 'Оптимизатор рилсов', href: '/optimizator',
      note: 'Вставляешь текст рилса до съёмки: есть ли спрос, досмотрят ли, 3 главные правки.',
      access: [{ role: 'uroven', minTier: 1 }, { role: 'opt', minTier: 1 }],
      lockedNote: 'Открыт ученикам курса «Новый уровень контента» и с брони 360 на второй неделе.',
      meta: 'сценарий текст рилса хук досмотр сохранения спрос на тему разбор до съёмки',
    },
    {
      id: 'app:/zalety', title: 'Залёты твоей ниши', href: '/zalety',
      note: 'Каждый понедельник 3 рилса, которые залетели в твоей нише, и какой заход взять себе.',
      access: [], lockedNote: '',
      meta: 'ниша залетевшие рилсы референсы заходы идеи для рилсов',
    },
    {
      id: 'app:/uniq', title: 'Уникализатор', href: '/uniq',
      note: 'Загружаешь ролик, получаешь несколько разных версий для пробных рилсов.',
      access: [], lockedNote: '',
      meta: 'пробные рилсы версии ролика перезалив уникализация видео',
    },
    {
      id: 'app:/potok', title: 'Поток спроса', href: '/potok',
      note: 'Методичка и правила для нейронки: программа находит заходы, которые уже собрали реакцию.',
      access: potokAccess,
      lockedNote: 'Открыт с курсом «Новый уровень контента» или с «Потоком спроса».',
      meta: map.filter((e) => e.section === 'potok').map((e) => e.note).join(' \n ')
        + ' заходы референсы спрос claude нейронка',
    },
  ];
  for (const a of apps) {
    out.push({ ...a, lockedTitle: a.title, kind: 'приложение', parts: MATERIAL_PARTS[a.id] ?? ['kontent'], section: 'app', slug: a.href });
  }

  // Порядок курса: раздел, затем порядок внутри карты (созвоны там новые сверху).
  const pos = new Map(out.map((m, i) => [m.id, i]));
  out.sort((a, b) => ORDER.indexOf(a.section) - ORDER.indexOf(b.section) || pos.get(a.id)! - pos.get(b.id)!);
  cached = out;
  return out;
}

export function openFor(m: Material, tiers: Record<string, number>): boolean {
  return m.access.length === 0 || isOpen({ access: m.access } as MapEntry, tiers);
}

// ── поиск ────────────────────────────────────────────────────────────────────

const STOP = new Set([
  'как', 'что', 'это', 'для', 'где', 'про', 'мне', 'меня', 'мой', 'моя', 'мои', 'чтобы', 'если', 'или',
  'над', 'под', 'при', 'без', 'через', 'так', 'там', 'тут', 'его', 'она', 'они', 'все', 'всё', 'уже',
  'нет', 'есть', 'был', 'быть', 'кто', 'чем', 'почему', 'зачем', 'когда', 'какой', 'какая', 'какие',
]);

function norm(s: string): string {
  return s.toLowerCase().replace(/ё/g, 'е');
}

function words(s: string): string[] {
  return norm(s).split(/[^\p{L}\p{N}]+/u).filter(Boolean);
}

/** Грубая основа русского слова: окончание отбрасываем, короткие слова почти целиком. */
function stem(w: string): string {
  const n = w.length <= 5 ? Math.max(3, w.length - 1) : Math.max(4, w.length - 2);
  return w.slice(0, n);
}

/**
 * Слова, которыми одно и то же говорят по-разному. Совпадение любой основы
 * группы засчитывается как совпадение слова из запроса. Знак $ в конце =
 * только это слово целиком: «день» по основе ловил бы «деньги».
 */
const SYNONYMS: string[][] = [
  ['день$', 'дня$', 'дней$', 'днем$', 'ежеднев'],
  ['нейрон', 'нейрос', 'claude', 'клод', 'chatgpt', 'gpt'],
  ['сай', 'лендинг'],
  ['страш', 'страх', 'боюс', 'бояться', 'боит'],
  ['подня', 'подним', 'повыс', 'повыш'],
  ['хук'],
  // «цен» по основе ловит «ценность»
  ['цена$', 'цены$', 'цену$', 'ценой$', 'цене$', 'ценник', 'прайс'],
  ['покупа', 'купят', 'купил', 'покупк'],
];

/** Слово запроса → группа основ, любая из которых засчитывается. */
export function queryStems(q: string): string[][] {
  const ws = words(q).filter((w) => w.length >= 3 && !STOP.has(w));
  const seen = new Set<string>();
  const out: string[][] = [];
  for (const w of ws) {
    const st = stem(w);
    if (seen.has(st)) continue;
    seen.add(st);
    const group = SYNONYMS.find((g) => g.some((x) => (x.endsWith('$')
      ? w === x.slice(0, -1)
      : st.startsWith(x) || x.startsWith(st))));
    if (!group) out.push([st]);
    // Группа точных слов заменяет основу: она и была слишком широкой.
    else out.push(group.some((x) => x.endsWith('$')) ? group : [...new Set([st, ...group])]);
  }
  return out;
}

/** «не покупают» → «не покупа»: отрицание меняет смысл, ищем его фразой. */
function negations(q: string): string[] {
  const ws = words(q);
  const out: string[] = [];
  for (let i = 0; i + 1 < ws.length; i++) if (ws[i] === 'не') out.push(`не ${stem(ws[i + 1])}`);
  return out;
}

interface Chunk { id: string; t?: string; text: string; words: string[] }

let chunkCache: Chunk[] | null = null;

/** Расшифровки уроков плюс конспекты созвонов, у которых расшифровки нет. */
function chunks(): Chunk[] {
  if (chunkCache) return chunkCache;
  const raw = chunksJson as { id: string; t?: string; text: string }[];
  const out: Chunk[] = raw.map((c) => ({ ...c, words: words(c.text) }));
  for (const e of buildMap()) {
    if (e.section !== 'sozvony') continue;
    const text = materialText(e).replace(/\s+/g, ' ');
    // Куски по ~600 знаков с нахлёстом, границы по пробелу: слово не рвём.
    for (let i = 0; i < text.length; i += 600) {
      const from = i === 0 ? 0 : text.indexOf(' ', i) + 1;
      if (from <= 0) break;
      const end = text.indexOf(' ', i + 650);
      const piece = text.slice(from, end < 0 ? text.length : end).trim();
      if (piece) out.push({ id: `sozvony:${e.slug}`, text: piece, words: words(piece) });
    }
  }
  chunkCache = out;
  return out;
}

/** Слово текста подходит под основу (или под точное слово с $). */
function matches(w: string, s: string): boolean {
  return s.endsWith('$') ? w === s.slice(0, -1) : w.startsWith(s);
}

/** Сколько слов запроса нашлось среди слов текста. */
function hits(ws: string[], groups: string[][]): Set<number> {
  const found = new Set<number>();
  groups.forEach((g, i) => {
    if (ws.some((w) => g.some((s) => matches(w, s)))) found.add(i);
  });
  return found;
}

function hasPhrase(text: string, phrases: string[]): boolean {
  if (!phrases.length) return false;
  const t = words(text).join(' ');
  return phrases.some((p) => t.includes(p));
}

/** Кусок текста вокруг первого совпадения. */
function snippet(text: string, groups: string[][]): string {
  const stems = groups.flat();
  const low = norm(text);
  let at = -1;
  for (const s of stems) {
    const re = s.endsWith('$')
      ? new RegExp(`(^|[^\\p{L}])${s.slice(0, -1)}(?![\\p{L}])`, 'u')
      : new RegExp(`(^|[^\\p{L}])${s}`, 'u');
    const m = re.exec(low);
    if (m && (at < 0 || m.index < at)) at = m.index;
  }
  const from = Math.max(0, at - 80);
  const to = Math.min(text.length, from + 240);
  let s = text.slice(from, to).trim();
  if (from > 0) s = `…${s.replace(/^\S*\s/, '')}`;
  if (to < text.length) s = `${s.replace(/\s\S*$/, '')}…`;
  return s;
}

export interface Hit {
  material: Material;
  score: number;
  snippets: { t?: string; text: string }[];
}

/**
 * canSee: открыт ли материал смотрящему. Закрытый находим только по названию
 * под замком и подписи, без расшифровки и заголовков блоков.
 */
export function search(q: string, limit = 10, canSee: (m: Material) => boolean = () => true): Hit[] {
  const groups = queryStems(q);
  if (groups.length === 0) return [];
  const neg = negations(q);

  const best = new Map<string, { score: number; count: number; list: { c: Chunk; n: number }[] }>();
  for (const c of chunks()) {
    const found = hits(c.words, groups).size;
    if (!found) continue;
    const n = found + (hasPhrase(c.text, neg) ? 1 : 0);
    const b = best.get(c.id) ?? { score: 0, count: 0, list: [] };
    b.list.push({ c, n });
    b.score = Math.max(b.score, n);
    b.count += 1;
    best.set(c.id, b);
  }

  const out: Hit[] = [];
  for (const m of catalog()) {
    const open = canSee(m);
    const inTitle = hits(words(open ? m.title : m.lockedTitle), groups);
    const inMeta = hits(words(open ? m.meta : m.note), groups);
    const text = open ? best.get(m.id) : undefined;
    if (!inTitle.size && !inMeta.size && !text) continue;

    // Лучший кусок решает, остальное добавляет понемногу: слово в названии
    // весит больше, чем в заголовках блоков, а тема, которая проходит через
    // весь урок, выше случайного упоминания.
    const score =
      (text?.score ?? 0)
      + inTitle.size * 1.5
      + [...inMeta].filter((i) => !inTitle.has(i)).length * 0.75
      + (hasPhrase(open ? `${m.title} ${m.meta}` : `${m.lockedTitle} ${m.note}`, neg) ? 1 : 0)
      + Math.min(text?.count ?? 0, 10) * 0.08;

    const snippets = (text?.list ?? [])
      .slice()
      .sort((a, b) => b.n - a.n)
      .slice(0, 2)
      .map((x) => ({ t: x.c.t, text: snippet(x.c.text, groups) }));

    out.push({ material: m, score, snippets });
  }

  out.sort((a, b) => b.score - a.score);
  return out.slice(0, limit);
}
