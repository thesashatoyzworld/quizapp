import { NextRequest, NextResponse } from 'next/server';
import { demoKeyOk } from '@/lib/demo-key';
import { verifyInitData, verifySession, SESSION_COOKIE } from '@/lib/telegram-login';
import { prisma } from '@/lib/prisma';
import { currentStepPosition } from '@/lib/roadmap';
import { tiersForTelegram } from '@/lib/kb/tier';
import { catalog, openFor, pieces, search, type Material, type Snip } from '@/lib/materialy/catalog';
import { classify } from '@/content/materialy/classify';
import { isPartKey, type PartKey } from '@/content/materialy/parts';

export const runtime = 'nodejs';

// «Материалы»: все материалы кабинета по 8 частям метода 360.
//
//   GET /api/cabinet/materialy        → список + что нужно по карте («Мне нужно»)
//   GET /api/cabinet/materialy?q=…    → поиск своими словами
//
// Опознание только подписанное, как в /api/cabinet/soobshchestvo: заголовок
// x-tg-init-data из Mini App (проверяем подпись бота), иначе сессия-cookie.
// Голый ?telegramId не принимаем: поиск отдаёт куски приватных созвонов и
// карту человека, по чужому id их читать нельзя.
// Закрытый материал отдаём только названием и подписью под замком: ни
// сниппетов, ни текста, а созвон без имён и цитат в названии.
//
// ?demo=1 — показ с выдуманной картой. Открыто всё только при локальной
// разработке (NODE_ENV != production). На Vercel (превью и прод) NODE_ENV =
// production: превью открыто по ссылке всем, поэтому там демо видит только
// названия под замком. Исключение только на превью: ?demo=1&key=<ключ>,
// ключ сверяется с отпечатком DEMO_KEY_SHA256. В продакшене не открывает.

interface Need {
  hasRoadmap: boolean;
  step: string;
  parts: PartKey[];
  ids: string[];
  /** шаг и задачи недели одной строкой: по ней ищем куски «Про твой шаг» */
  query: string;
  /** материал → кусок записи про шаг (только открытые) */
  pieces: Record<string, Snip>;
}

const NO_NEED: Need = { hasRoadmap: false, step: '', parts: [], ids: [], query: '', pieces: {} };

const DEMO_NEED: Need = {
  hasRoadmap: true,
  step: 'Собрать оффер на свой продукт',
  parts: ['produkt', 'prodazhi', 'kontent'],
  ids: ['workshops:soldout', 'kurs:07-obshaya-formula'],
  query: 'Собрать оффер на свой продукт. Посчитать цену продукта. Провести продающий созвон с клиентом',
  pieces: {},
};

/** Разделы с записью по таймкодам: в них есть куда отмотать. */
const TIMED = new Set(['kurs', 'razbory', 'sozvony', 'neyronki']);

/** «Про твой шаг»: кусок записи под шаг в каждом открытом материале с видео. */
function withPieces(need: Need, tiers: Record<string, number>): Need {
  if (!need.hasRoadmap || !need.query) return need;
  const ids = new Set(catalog().filter((m) => TIMED.has(m.section) && openFor(m, tiers)).map((m) => m.id));
  return { ...need, pieces: Object.fromEntries(pieces(need.query, ids)) };
}

function viewerId(request: NextRequest): number | null {
  const botToken = process.env.BOT_TOKEN || '';
  const initData = request.headers.get('x-tg-init-data');
  const fromInit = initData ? verifyInitData(initData, botToken) : null;
  if (fromInit) return fromInit;
  return verifySession(request.cookies.get(SESSION_COOKIE)?.value, process.env.SESSION_SECRET || botToken);
}

/** Подпись ссылки в карте = полное название материала из карты материалов. */
function sameTitle(label: string, m: Material): boolean {
  return label.endsWith(m.title.replace(/^Формула · /, ''));
}

/** Ссылка задачи карты → материал: по подписи, иначе по адресу (?open=, ?p=, /w/<slug>). */
function linkedIds(tasks: { linkUrl: string | null; linkLabel: string | null }[]): string[] {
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

/**
 * «Мне нужно»: часть текущей ступени + части задач ближайшей открытой недели +
 * материалы из их ссылок. Все открытые задачи месяца брать нельзя: они
 * покрывают 5-6 частей из 8, и вкладка превращается во «Все».
 */
async function needFor(telegramId: number): Promise<Need> {
  const roadmap = await prisma.roadmap.findFirst({
    where: { telegramId: BigInt(telegramId), clientVisible: true, archived: false },
    include: {
      steps: { where: { visibility: 'shared' }, orderBy: { position: 'asc' } },
      tasks: { where: { visibility: 'shared' }, orderBy: { position: 'asc' } },
    },
  });
  if (!roadmap || (roadmap.steps.length === 0 && roadmap.tasks.length === 0)) return NO_NEED;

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
  return { hasRoadmap: true, step: step?.title ?? '', parts, ids: linkedIds(now), query, pieces: {} };
}

function card(m: Material, open: boolean) {
  return {
    id: m.id, kind: m.kind, title: open ? m.title : m.lockedTitle, note: m.note, parts: m.parts,
    href: open ? m.href : '', section: m.section, slug: m.slug,
    locked: !open, lockedNote: open ? '' : m.lockedNote,
  };
}

export async function GET(request: NextRequest) {
  try {
    const demo = request.nextUrl.searchParams.get('demo') === '1';
    const telegramId = demo ? null : viewerId(request);

    if (!telegramId && !demo) {
      return NextResponse.json({ success: true, identified: false, items: [], need: NO_NEED });
    }

    const tiers: Record<string, number> = demo
      ? (process.env.NODE_ENV !== 'production' || demoKeyOk(request.nextUrl.searchParams.get('key'))
        ? { uroven: 3, opt: 1, sync: 0 }
        : {})
      : await tiersForTelegram(telegramId!);

    const q = (request.nextUrl.searchParams.get('q') ?? '').trim().slice(0, 120);
    if (q) {
      // Закрытое ищем только по названию и подписи: иначе по выдаче можно
      // прощупать, о чём и о ком говорили на чужом созвоне.
      const results = search(q, 10, (m) => openFor(m, tiers)).map((h) => {
        const open = openFor(h.material, tiers);
        return { ...card(h.material, open), snippets: open ? h.snippets : [] };
      });
      return NextResponse.json({ success: true, identified: true, q, results });
    }

    const need = withPieces(demo ? DEMO_NEED : await needFor(telegramId!), tiers);
    return NextResponse.json({
      success: true,
      identified: true,
      demo,
      items: catalog().map((m) => card(m, openFor(m, tiers))),
      need,
    });
  } catch (error) {
    console.error('[Cabinet] materialy error:', error);
    return NextResponse.json({ success: false, error: 'Internal server error' }, { status: 500 });
  }
}
