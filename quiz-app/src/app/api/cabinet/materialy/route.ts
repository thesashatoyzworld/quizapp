import { NextRequest, NextResponse } from 'next/server';
import { demoKeyOk } from '@/lib/demo-key';
import { verifyInitData, verifySession, SESSION_COOKIE } from '@/lib/telegram-login';
import { prisma } from '@/lib/prisma';
import { tiersForTelegram } from '@/lib/kb/tier';
import { catalog, openFor, search, type Material } from '@/lib/materialy/catalog';
import { NEED_INCLUDE, linkedIds, needOf, queryHash, type Pick } from '@/lib/materialy/need';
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
  /** шаг и задачи недели одной строкой */
  query: string;
  /** «Начни с этого»: 1-2 основных материала под шаг и зачем они тебе (только открытые) */
  picks: Pick[];
}

/** Owner's Telegram id, used only by the key-unlocked demo. */
const DEMO_OWNER_TG = 788334680;

const NO_NEED: Need = { hasRoadmap: false, step: '', parts: [], ids: [], query: '', picks: [] };

/** Демо: 2 основных материала, выбранные руками под демо-шаг. */
const DEMO_PICKS: Pick[] = [
  {
    id: 'workshops:soldout',
    why: 'Оффер по шагам: обещание, путь, цена, гарантия. Собери свой по этой схеме',
  },
  {
    id: 'workshops:vashi-10-pokupateley',
    why: 'Два шаблона оффера и как продать первым покупателям без большого блога',
  },
];

const DEMO_NEED: Need = {
  hasRoadmap: true,
  step: 'Собрать оффер на свой продукт',
  parts: ['produkt', 'prodazhi', 'kontent'],
  ids: ['workshops:soldout', 'kurs:07-obshaya-formula'],
  query: 'Собрать оффер на свой продукт. Посчитать цену продукта. Провести продающий созвон с клиентом',
  picks: DEMO_PICKS,
};

/** Подбор: только открытые смотрящему, не больше 2, без повторов. */
function openPicks(need: Need, tiers: Record<string, number>): Need {
  const byId = new Map(catalog().map((m) => [m.id, m]));
  const picks: Pick[] = [];
  for (const p of need.picks) {
    const m = byId.get(p?.id);
    if (!m || !openFor(m, tiers) || picks.some((x) => x.id === p.id) || picks.length >= 2) continue;
    picks.push({ id: p.id, why: String(p.why ?? ''), ...(p.t !== undefined ? { t: p.t, s: p.s } : {}) });
  }
  return { ...need, picks };
}

function viewerId(request: NextRequest): number | null {
  const botToken = process.env.BOT_TOKEN || '';
  const initData = request.headers.get('x-tg-init-data');
  const fromInit = initData ? verifyInitData(initData, botToken) : null;
  if (fromInit) return fromInit;
  return verifySession(request.cookies.get(SESSION_COOKIE)?.value, process.env.SESSION_SECRET || botToken);
}

/**
 * «Мне нужно»: часть текущей ступени + части задач ближайшей открытой недели +
 * материалы из их ссылок. Все открытые задачи месяца брать нельзя: они
 * покрывают 5-6 частей из 8, и вкладка превращается во «Все».
 */
async function needFor(telegramId: number, tiers: Record<string, number>): Promise<Need> {
  const roadmap = await prisma.roadmap.findFirst({
    where: { telegramId: BigInt(telegramId), clientVisible: true, archived: false },
    include: NEED_INCLUDE,
  });
  if (!roadmap || (roadmap.steps.length === 0 && roadmap.tasks.length === 0)) return NO_NEED;

  const { step, now, parts, query } = needOf(roadmap);
  // Материалы подбирает нейронка раз на смену шага (scripts/materialy-picks.mts).
  // Подбор под старый шаг (и старые строки с кусками созвонов) не показываем,
  // и по словам не добираем: шум хуже, чем ничего.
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

    const demoOpen = demo && (process.env.NODE_ENV !== 'production' || demoKeyOk(request.nextUrl.searchParams.get('key')));
    const tiers: Record<string, number> = demo
      ? (demoOpen ? { uroven: 3, opt: 1, sync: 0 } : {})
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
    const need = raw.hasRoadmap ? openPicks(raw, tiers) : NO_NEED;
    return NextResponse.json({
      success: true,
      identified: true,
      demo,
      // The workshop library (kabinet.) identifies by ?tg=. The unlocked demo
      // opens it as the owner, so the owner can check workshops from the preview.
      demoTg: demoOpen ? DEMO_OWNER_TG : null,
      items: catalog().map((m) => card(m, openFor(m, tiers))),
      need,
    });
  } catch (error) {
    console.error('[Cabinet] materialy error:', error);
    return NextResponse.json({ success: false, error: 'Internal server error' }, { status: 500 });
  }
}
