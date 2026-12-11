import { NextRequest, NextResponse } from 'next/server';
import { demoKeyOk } from '@/lib/demo-key';
import { verifyInitData, verifySession, SESSION_COOKIE } from '@/lib/telegram-login';
import { prisma } from '@/lib/prisma';
import { tiersForTelegram } from '@/lib/kb/tier';
import { catalog, openFor, search, type Material, type Snip } from '@/lib/materialy/catalog';
import { NEED_INCLUDE, needOf, queryHash, type Pick } from '@/lib/materialy/need';
import { type PartKey } from '@/content/materialy/parts';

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
  /** материал → кусок записи про шаг и почему он тебе (только открытые, до 3) */
  pieces: Record<string, Snip & { why: string }>;
}

/** Подбор нейронки на сегодняшний шаг, если он свежий (scripts/materialy-picks.mts). */
interface NeedRaw extends Omit<Need, 'pieces'> { picks: Pick[] }

const NO_NEED: Need = { hasRoadmap: false, step: '', parts: [], ids: [], query: '', pieces: {} };

/** Демо: 3 куска, выбранные руками из настоящих кандидатов под демо-шаг. */
const DEMO_PICKS: Pick[] = [
  {
    id: 'sozvony:2026-08-03', t: '18:07', s: 1087,
    text: '…Ясно видишь, что мешает; понимаешь, куда направить фокус Снятие страха «Это не продающая сессия, а отдельный продукт. Если увижу, что вам не нужно, даже не предложу» Доказательства Кто его клиенты, как проходит, стоимость, форма…',
    why: 'Саша по пунктам собирает оффер на консультацию: результат, снятие страха, цена',
  },
  {
    id: 'workshops:vashi-10-pokupateley',
    text: 'Думаем о лидах К продукту Думаем о клиентах От продукта Посмотрите на два разных оффера: К продукту Этот шаблон оффера позволит вам продать 100 людям за $2000 / месяц не проводя созвоны. От продукта Этот шаблон оффера принёс мне 40+…',
    why: 'Два шаблона оффера рядом: возьми один и подставь свой продукт',
  },
  {
    id: 'workshops:zayavki',
    text: 'Лучший кастдев — выставленный счёт. Прежде чем снимать рилсы и сторис про продукт публично — тестируем приватно. Альтернатива — вытащить человека на созвон / стратегическую сессию. Мало трафика — желательно звать на созвоны. Есть трафик и…',
    why: 'Как проверить цену до запуска: позвать на созвон и выставить счёт трём людям',
  },
];

const DEMO_NEED: NeedRaw = {
  hasRoadmap: true,
  step: 'Собрать оффер на свой продукт',
  parts: ['produkt', 'prodazhi', 'kontent'],
  ids: ['workshops:soldout', 'kurs:07-obshaya-formula'],
  query: 'Собрать оффер на свой продукт. Посчитать цену продукта. Провести продающий созвон с клиентом',
  picks: DEMO_PICKS,
};

/**
 * «Про твой шаг»: до 3 кусков, которые нейронка выбрала под шаг человека.
 * Закрытые смотрящему выкидываем. Часть материала с куском добавляем во
 * вкладку, если её там нет: иначе карточку с куском не видно.
 */
function withPieces(need: NeedRaw, tiers: Record<string, number>): Need {
  const { picks, ...rest } = need;
  const out: Need = { ...rest, parts: [...rest.parts], pieces: {} };
  const byId = new Map(catalog().map((m) => [m.id, m]));
  for (const p of picks) {
    const m = byId.get(p.id);
    if (!m || !openFor(m, tiers) || out.pieces[p.id] || Object.keys(out.pieces).length >= 3) continue;
    out.pieces[p.id] = { ...(p.t !== undefined ? { t: p.t, s: p.s } : {}), text: p.text, why: p.why };
    if (!m.parts.some((x) => out.parts.includes(x))) out.parts.push(m.parts[0]);
  }
  return out;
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
async function needFor(telegramId: number, tiers: Record<string, number>): Promise<NeedRaw> {
  const roadmap = await prisma.roadmap.findFirst({
    where: { telegramId: BigInt(telegramId), clientVisible: true, archived: false },
    include: NEED_INCLUDE,
  });
  if (!roadmap || (roadmap.steps.length === 0 && roadmap.tasks.length === 0)) return { ...NO_NEED, picks: [] };

  const { step, now, parts, query } = needOf(roadmap);
  // Куски подбирает нейронка раз на смену шага (scripts/materialy-picks.mts).
  // Подбор под старый шаг не показываем, и по словам не добираем: шум хуже,
  // чем ничего.
  const row = query
    ? await prisma.materialyPick.findUnique({ where: { telegramId: BigInt(telegramId) } })
    : null;
  const picks = row && row.queryHash === queryHash(query, tiers) && Array.isArray(row.picks) ? row.picks as unknown as Pick[] : [];
  return { hasRoadmap: true, step: step?.title ?? '', parts, ids: linkedIds(now), query, picks };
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

    const raw = demo ? DEMO_NEED : await needFor(telegramId!, tiers);
    const need = raw.hasRoadmap ? withPieces(raw, tiers) : NO_NEED;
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
