// «Материалы»: все материалы кабинета одним списком, разложенные по 8 частям
// метода 360, и поиск по ним своими словами.
//
// Список собирается из карты материалов бота (lib/kb/map.ts) плюс приложения.
// Поиск идёт по названиям, заголовкам блоков, расшифровкам уроков
// (content/materialy/chunks.json, собирает scripts/materialy-chunks.mjs)
// и конспектам созвонов. Только сервер: внутри приватные разборы и созвоны.

import { buildMap, isOpen, type AccessRule, type MapEntry } from '@/lib/kb/map';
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

/** tl: времена строк внутри куска, плоско [смещение в text, секунда, ...]. */
interface Chunk { id: string; t?: string; tl?: number[]; text: string; words: string[] }

let chunkCache: Chunk[] | null = null;

function fmtTime(sec: number): string {
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const z = (n: number) => String(n).padStart(2, '0');
  return h ? `${h}:${z(m)}:${z(sec % 60)}` : `${z(m)}:${z(sec % 60)}`;
}

function htmlText(html: string): string {
  return html
    .replace(/<(style|script)\b[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&quot;/g, '"').replace(/&#39;|&rsquo;|&lsquo;/g, '’')
    .replace(/&laquo;/g, '«').replace(/&raquo;/g, '»').replace(/&mdash;/g, '—').replace(/&ndash;/g, '–')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Конспект созвона → куски по секциям. У секции в шапке таймкод начала
 * (<span class="ts">03:49 · 09:24</span>): по нему ссылка отматывает запись,
 * и по нему же страница созвона подсвечивает эту секцию.
 */
function sozvonChunks(slug: string, html: string): Chunk[] {
  const out: Chunk[] = [];
  const re = /<section\b[^>]*>([\s\S]*?)<\/section>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html)) !== null) {
    const ts = /<span class="ts">([^<]*)<\/span>/.exec(m[1]);
    const tm = ts ? /(\d{1,2}):(\d{2})(?::(\d{2}))?/.exec(ts[1]) : null;
    const sec = tm ? (tm[3] !== undefined ? +tm[1] * 3600 + +tm[2] * 60 + +tm[3] : +tm[1] * 60 + +tm[2]) : undefined;
    // Номер и таймкод из шапки секции в тексте куска только мешают.
    const text = htmlText(m[1].replace(/<span class="(?:ts|sec-num)">[^<]*<\/span>/g, ' '));
    // Куски по ~600 знаков с нахлёстом, границы по пробелу: слово не рвём.
    for (let i = 0; i < text.length; i += 600) {
      const from = i === 0 ? 0 : text.indexOf(' ', i) + 1;
      if (i > 0 && from <= 0) break;
      const end = text.indexOf(' ', i + 650);
      const piece = text.slice(from, end < 0 ? text.length : end).trim();
      if (!piece) continue;
      out.push({
        id: `sozvony:${slug}`, text: piece, words: words(piece),
        ...(sec !== undefined ? { t: fmtTime(sec), tl: [0, sec] } : {}),
      });
    }
  }
  return out;
}

/** Расшифровки уроков и разборов плюс конспекты созвонов по секциям. */
function chunks(): Chunk[] {
  if (chunkCache) return chunkCache;
  const raw = chunksJson as { id: string; t?: string; tl?: number[]; text: string }[];
  const out: Chunk[] = raw.map((c) => ({ ...c, words: words(c.text) }));
  for (const s of SOZVONY) out.push(...sozvonChunks(s.slug, s.html));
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

/** Где в тексте первое совпадение со словом запроса (-1 = нет). */
function firstMatch(text: string, groups: string[][]): number {
  const low = norm(text);
  let at = -1;
  for (const s of groups.flat()) {
    const re = s.endsWith('$')
      ? new RegExp(`(^|[^\\p{L}])${s.slice(0, -1)}(?![\\p{L}])`, 'u')
      : new RegExp(`(^|[^\\p{L}])${s}`, 'u');
    const m = re.exec(low);
    if (m && (at < 0 || m.index < at)) at = m.index;
  }
  return at;
}

/** Кусок текста вокруг первого совпадения. */
function snippet(text: string, at: number): string {
  const from = Math.max(0, at - 80);
  const to = Math.min(text.length, from + 240);
  let s = text.slice(from, to).trim();
  if (from > 0) s = `…${s.replace(/^\S*\s/, '')}`;
  if (to < text.length) s = `${s.replace(/\s\S*$/, '')}…`;
  return s;
}

/** Секунда строки, где слово запроса, на 3 секунды раньше: фраза не обрезана. */
function momentOf(c: Chunk, at: number): number | undefined {
  if (!c.tl || c.tl.length < 2) return undefined;
  let sec = c.tl[1];
  for (let i = 0; i < c.tl.length; i += 2) {
    if (c.tl[i] <= Math.max(0, at)) sec = c.tl[i + 1]; else break;
  }
  return Math.max(0, sec - 3);
}

export interface Snip { t?: string; s?: number; text: string }

/** rank: группы по важности, кусок встаёт на самое важное найденное слово. */
function toSnip(c: Chunk, groups: string[][], rank?: string[][]): Snip {
  let at = -1;
  for (const g of rank ?? []) { at = firstMatch(c.text, [g]); if (at >= 0) break; }
  if (at < 0) at = firstMatch(c.text, groups);
  const s = momentOf(c, at);
  return { ...(s !== undefined ? { t: fmtTime(s), s } : {}), text: snippet(c.text, at) };
}

export interface Hit {
  material: Material;
  score: number;
  snippets: Snip[];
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
      .map((x) => toSnip(x.c, groups));

    out.push({ material: m, score, snippets });
  }

  out.sort((a, b) => b.score - a.score);
  return out.slice(0, limit);
}

/**
 * «Мне нужно»: самый подходящий кусок записи под шаг человека, по одному на
 * материал. Только куски со временем (есть куда отмотать). Слова весят по
 * редкости: «продукт» и «клиент» есть почти везде, «оффер» и «цена» нет.
 * Показываем несколько лучших на всю вкладку, а не кусок в каждой карточке:
 * слабое совпадение шагу не помогает.
 */
export function pieces(q: string, ids: Set<string>, max = 6): Map<string, Snip> {
  const groups = queryStems(q);
  const out = new Map<string, Snip>();
  if (!groups.length) return out;
  const all = chunks();
  const df = groups.map(() => 0);
  const found = all.map((c) => {
    const f = hits(c.words, groups);
    f.forEach((i) => { df[i] += 1; });
    return f;
  });
  const idf = df.map((d) => Math.log(all.length / (d + 1)));
  const best = new Map<string, { c: Chunk; score: number; n: number }>();
  all.forEach((c, k) => {
    if (!ids.has(c.id) || !c.tl || found[k].size < Math.min(2, groups.length)) return;
    const score = [...found[k]].reduce((sum, i) => sum + idf[i], 0);
    const b = best.get(c.id);
    if (!b || score > b.score) best.set(c.id, { c, score, n: found[k].size });
  });
  const top = [...best.entries()].sort((a, b) => b[1].score - a[1].score);
  const bar = Math.max(PIECE_MIN, (top[0]?.[1].score ?? 0) * 0.6);
  for (const [id, b] of top.slice(0, max)) {
    if (b.score < bar) break;
    const rank = [...found[all.indexOf(b.c)]].sort((x, y) => idf[y] - idf[x]).map((i) => groups[i]);
    out.set(id, toSnip(b.c, groups, rank));
  }
  return out;
}

/** Ниже этой суммы редкостей совпадение случайное. */
const PIECE_MIN = 6;

export interface Candidate {
  id: string;
  materialTitle: string;
  kind: Kind;
  t?: string;
  s?: number;
  /** ~500 знаков вокруг совпадения, по границам слов: это читает нейронка */
  text: string;
  /** короткий кусок для карточки (как в поиске) */
  snip: string;
  /** номер куска в chunks(): по нему pieceAt() переносит кусок на цитату */
  chunk: number;
}

/**
 * Кусок карточки, начиная с цитаты, которую нейронка назвала самым полезным
 * местом: и текст, и время отмотки встают на неё. null = цитаты в куске нет
 * (нейронка перефразировала), тогда остаётся кусок по совпадению слов.
 */
export function pieceAt(chunk: number, quote: string): Snip | null {
  const c = chunks()[chunk];
  const q = norm(quote).replace(/[«»"“”…]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!c || q.length < 12) return null;
  // Ищем по тексту без кавычек и лишних пробелов, но помним смещения в исходном.
  const map: number[] = [];
  let flat = '';
  const low = norm(c.text);
  for (let i = 0; i < low.length; i++) {
    const ch = /[«»"“”…]/.test(low[i]) || /\s/.test(low[i]) ? ' ' : low[i];
    if (ch === ' ' && flat.endsWith(' ')) continue;
    flat += ch; map.push(i);
  }
  const k = flat.indexOf(q.slice(0, 60));
  if (k < 0) return null;
  const at = map[k];
  const to = Math.min(c.text.length, at + 240);
  let text = c.text.slice(at, to).trim();
  if (to < c.text.length) text = `${text.replace(/\s\S*$/, '')}…`;
  if (at > 0) text = `…${text}`;
  const sec = momentOf(c, at);
  return { ...(sec !== undefined ? { t: fmtTime(sec), s: sec } : {}), text };
}

/** Окно ~size знаков вокруг at, границы по пробелу: слово не рвём. */
function windowAround(text: string, at: number, size = 520): string {
  if (text.length <= size + 80) return text;
  let from = Math.max(0, Math.min(at - 150, text.length - size));
  let to = Math.min(text.length, from + size);
  if (from > 0) from = text.indexOf(' ', from) + 1 || from;
  if (to < text.length) { const sp = text.lastIndexOf(' ', to); if (sp > from) to = sp; }
  return `${from > 0 ? '…' : ''}${text.slice(from, to).trim()}${to < text.length ? '…' : ''}`;
}

/**
 * Кандидаты для подборщика кусков «Про твой шаг» (scripts/materialy-picks.mts):
 * ключевые слова только собирают широкий круг, решает нейронка. Все материалы
 * с текстом (уроки, разборы, созвоны, нейронки, воркшопы, формула), не больше
 * perMaterial кусков на материал, слова весят по редкости.
 * boost: слова (имя человека), кусок с которыми поднимаем: свои созвоны важнее.
 */
export function candidates(
  q: string, canSee: (m: Material) => boolean = () => true, max = 25, perMaterial = 3, boost: string[] = [],
): Candidate[] {
  const groups = queryStems(q);
  if (!groups.length) return [];
  const byId = new Map(catalog().map((m) => [m.id, m]));
  const all = chunks();
  const df = groups.map(() => 0);
  const found = all.map((c) => {
    const f = hits(c.words, groups);
    f.forEach((i) => { df[i] += 1; });
    return f;
  });
  const idf = df.map((d) => Math.log(all.length / (d + 1)));
  const boostStems = boost.map((w) => norm(w)).filter((w) => w.length >= 3).map(stem);
  const scored: { k: number; score: number }[] = [];
  all.forEach((c, k) => {
    const m = byId.get(c.id);
    if (!m || !canSee(m) || !found[k].size) return;
    // Одно слово засчитываем, только если оно редкое: «контент» есть везде.
    const sum = [...found[k]].reduce((s, i) => s + idf[i], 0);
    if (found[k].size < 2 && sum < 4) return;
    const own = boostStems.length && c.words.some((w) => boostStems.some((b) => w.startsWith(b))) ? 3 : 0;
    scored.push({ k, score: sum + own });
  });
  scored.sort((a, b) => b.score - a.score);
  // Созвонов больше всего текста: без потолка они вытесняют уроки и разборы.
  const kindCap = Math.ceil(max / 2);
  const per = new Map<string, number>();
  const perKind = new Map<string, number>();
  const out: Candidate[] = [];
  for (const { k } of scored) {
    if (out.length >= max) break;
    const c = all[k];
    const n = per.get(c.id) ?? 0;
    const kind = byId.get(c.id)!.kind;
    if (n >= perMaterial || (perKind.get(kind) ?? 0) >= kindCap) continue;
    per.set(c.id, n + 1);
    perKind.set(kind, (perKind.get(kind) ?? 0) + 1);
    const rank = [...found[k]].sort((x, y) => idf[y] - idf[x]).map((i) => groups[i]);
    const snip = toSnip(c, groups, rank);
    let at = -1;
    for (const g of rank) { at = firstMatch(c.text, [g]); if (at >= 0) break; }
    const m = byId.get(c.id)!;
    out.push({
      id: c.id, materialTitle: m.title, kind: m.kind,
      ...(snip.t !== undefined ? { t: snip.t, s: snip.s } : {}),
      text: windowAround(c.text, Math.max(0, at)), snip: snip.text, chunk: k,
    });
  }
  return out;
}
