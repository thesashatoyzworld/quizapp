import { NextRequest, NextResponse } from 'next/server';
import { verifySession, SESSION_COOKIE } from '@/lib/telegram-login';
import { prisma } from '@/lib/prisma';
import { currentStepPosition } from '@/lib/roadmap';
import { tiersForTelegram } from '@/lib/kb/tier';
import { catalog, openFor, search, type Material } from '@/lib/materialy/catalog';
import { classify } from '@/content/materialy/classify';
import { isPartKey, type PartKey } from '@/content/materialy/parts';

export const runtime = 'nodejs';

// «Материалы»: все материалы кабинета по 8 частям метода 360.
//
//   GET /api/cabinet/materialy        → список + что нужно по карте («Мне нужно»)
//   GET /api/cabinet/materialy?q=…    → поиск своими словами
//
// Опознание как в /api/cabinet/razbory: ?telegramId из Mini App initData,
// иначе подписанная сессия-cookie. Закрытый материал отдаём только названием
// и подписью под замком: ни сниппетов, ни текста.
//
// ?demo=1 — показ без входа с выдуманной картой. Вне продакшена открыто всё,
// в продакшене всё под замком, чтобы демо не раздавало платное.

interface Need {
  hasRoadmap: boolean;
  step: string;
  parts: PartKey[];
  ids: string[];
}

const NO_NEED: Need = { hasRoadmap: false, step: '', parts: [], ids: [] };

const DEMO_NEED: Need = {
  hasRoadmap: true,
  step: 'Собрать оффер на свой продукт',
  parts: ['produkt', 'prodazhi', 'kontent'],
  ids: ['workshops:soldout', 'kurs:07-obshaya-formula'],
};

function viewerId(request: NextRequest): number | null {
  const raw = request.nextUrl.searchParams.get('telegramId');
  if (raw && /^\d+$/.test(raw)) return Number(raw);
  const secret = process.env.SESSION_SECRET || process.env.BOT_TOKEN || '';
  return verifySession(request.cookies.get(SESSION_COOKIE)?.value, secret);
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

/** «Мне нужно»: часть текущей ступени + части открытых задач + материалы из их ссылок. */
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
  for (const t of open) add(isPartKey(t.part) ? t.part : classify(`${t.title} ${t.why ?? ''}`)[0]);

  return { hasRoadmap: true, step: step?.title ?? '', parts, ids: linkedIds(open) };
}

function card(m: Material, open: boolean) {
  return {
    id: m.id, kind: m.kind, title: m.title, note: m.note, parts: m.parts,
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
      ? (process.env.VERCEL_ENV === 'production' ? {} : { uroven: 3, opt: 1, sync: 0 })
      : await tiersForTelegram(telegramId!);

    const q = (request.nextUrl.searchParams.get('q') ?? '').trim().slice(0, 120);
    if (q) {
      const results = search(q).map((h) => {
        const open = openFor(h.material, tiers);
        return { ...card(h.material, open), snippets: open ? h.snippets : [] };
      });
      return NextResponse.json({ success: true, identified: true, q, results });
    }

    const need = demo ? DEMO_NEED : await needFor(telegramId!);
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
