// MCP endpoint for «Студия» (stateless Streamable HTTP). Danya plugs his own
// AI client in with `Authorization: Bearer <his studio key>` or, for clients
// that only take a URL (claude.ai, ChatGPT), `/api/mcp?key=<his studio key>`.
// The key decides who acts. Only studio data is exposed here. Never log the
// request URL or headers: they carry the key.

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { z } from 'zod';
import { actorForKey, keyFromRequest } from '@/lib/studio/keys';
import {
  StudioError, addComment, attachPost, getItem, getLibraryEntry, getMuzeyPoint, libraryOpenToDanya, listItems, listLibrary, listRules, loadBoard,
  editMuzeyPointTitle, hideMuzeyPoint, listGuide, podborPoints, saveGuideSection, saveLibraryEntry, searchLibrary, useMuzeyPoint, updateItem,
  donorLog, getTema, hideTema, mergeTema, podborTemy, renameTema, takeTema,
} from '@/lib/studio/store';
import { SOURCES, SOURCE_LABEL } from '@/lib/studio/donory';
import { LIB_BASES, type LibBase } from '@/lib/studio/library';
import { guideMarkdown } from '@/lib/studio/guide';
import { SOURCE_KINDS, getSource, nashiKaruseli, searchSources, type SourceKind } from '@/lib/studio/sources';
import { guideToMarkdown } from '@/lib/studio/carousel-guide';
import { uniqFeedback, uniqGetSettings, uniqGrant, uniqPaidList, uniqRefCredit, uniqReferralInfo, uniqReply, uniqRevoke, uniqSetFreePlan, uniqSetPlan, uniqStats, type UniqPlanPatch } from '@/lib/uniq/admin';
import { canUseUniqTools } from '@/lib/uniq/admin-rules';
import { FREE_LIMITS } from '@/lib/uniq/access';
import {
  STAGES, STAGE_LABEL, addDays, aggregateVariants, fmt, localDate, weekStart, type Actor, type Kind, type Stage,
} from '@/lib/studio/view';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'ГГГГ-ММ-ДД');
const kind = z.enum(['reel', 'carousel']);

const json = (data: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(data, null, 2) }] });

/** Tool errors go back to the model as text instead of breaking the call. */
function safe<A>(fn: (args: A) => Promise<unknown>) {
  return async (args: A) => {
    try {
      return json(await fn(args));
    } catch (e) {
      const message = e instanceof StudioError ? e.message : 'внутренняя ошибка';
      if (!(e instanceof StudioError)) console.error('[studio mcp]', e instanceof Error ? e.message : e);
      return { content: [{ type: 'text' as const, text: message }], isError: true };
    }
  };
}

const CAROUSEL_FLOW = [
  'Собери карусель Саши. Начни с get_carousel_guide: прочитай гайд целиком и иди строго по нему, не по памяти.',
  'Порядок (подробно в гайде, «Порядок работы»): мысль Саши, которую он доказывает своим опытом (podbor_points, get_point, первоисточник целиком через get_source) → угол (его история или картинка) → проверка повторов по главной мысли (nashi_karuseli) → гипотеза недели (раздел гайда «Неделя») → тело и слайды → обложка (донор дословно x30+ или своя) → слайд 2 → подсушка → само-чек → готовый текст Саше комментарием через add_comment. Его правки вноси буквально. После публикации attach_post.',
].join('\n');

/** Server-level instructions: clients inject them, so Danya's AI gets the flow without a local skill. */
const INSTRUCTIONS = 'Студия Саши: контент Instagram. Когда просят карусель, поинт или заход: сначала вызови get_carousel_guide целиком и иди строго по нему; поинты бери через podbor_points; связку поинт + заход фиксируй use_point; готовый текст отдай Саше комментарием через add_comment. Что залетает у других авторов (темы с весом по повторяемости на каруселях, рилсах, YouTube и Shorts): podbor_temy, get_tema; тему, взятую в карусель, фиксируй use_tema. Код самого банка доноров живёт в GitHub thesashatoyzworld/bank-donorov (инструкция CLAUDE.md там). Первоисточники целиком (воркшопы, уроки, посты канала): search_sources, get_source; наши карусели для проверки повторов: nashi_karuseli. Как пользоваться Студией в целом: get_onboarding.';

/** Screens come back as direct links: the key in the URL lets the client open them without a cookie. */
type ScreenUrl = (id: string, download?: boolean) => string;

function withScreenUrls<E extends { screens?: { id: string; name: string }[] }>(e: E, url: ScreenUrl) {
  if (!e.screens?.length) return e;
  return { ...e, screens: e.screens.map((s) => ({ name: s.name, url: url(s.id), download: url(s.id, true) })) };
}

function buildServer(actor: Actor, screenUrl: ScreenUrl) {
  const server = new McpServer({ name: 'studio', version: '1.0.0' }, { instructions: INSTRUCTIONS });

  server.registerPrompt('karusel', {
    title: 'Карусель Саши',
    description: 'Собрать карусель Саши по гайду: гайд → поинт из музея → карточка → use_point → слайды → подсушка → текст Саше.',
    argsSchema: { tema: z.string().optional() },
  }, ({ tema }: { tema?: string }) => ({
    messages: [{
      role: 'user' as const,
      content: { type: 'text' as const, text: `${CAROUSEL_FLOW}${tema?.trim() ? `\n\nТема или заход: ${tema.trim()}` : ''}` },
    }],
  }));

  server.registerTool('get_onboarding', {
    description: 'Как работать в Студии Саши: цикл карточки, копии, как судим статистику, правила, библиотека, как собирать карусели из музея идей, какой инструмент для чего. Прочитай один раз в начале работы.',
    inputSchema: {},
  }, safe(async () => ({ markdown: guideMarkdown({ libraryOpen: actor === 'sasha' || (await libraryOpenToDanya()) }) })));

  server.registerTool('list_schedule', {
    description: 'Карточки контента Саши (рилсы и карусели): расписание по дням и карточки «Без даты». Для «что у меня на неделе» вызывай без параметров (текущая и следующая неделя, даты UTC+5). Чтобы найти карточку по словам («бабушка», «мама», «дед, копия 1»), передай query: поиск по названию и variant за все даты. У копий одной правки общий variant и свой copyNo. id карточки нужен для get_item, set_stage, attach_post, add_comment.',
    inputSchema: { from: date.optional(), to: date.optional(), kind: kind.optional(), query: z.string().optional() },
  }, safe(async ({ from, to, kind: k, query }: { from?: string; to?: string; kind?: Kind; query?: string }) => {
    const base = k ? { kind: k } : {};
    if (query?.trim()) {
      const q = query.trim();
      const items = await listItems({ ...base, OR: [{ title: { contains: q, mode: 'insensitive' } }, { variant: { contains: q, mode: 'insensitive' } }] });
      return { query: q, stages: STAGE_LABEL, items: items.slice(0, 60) };
    }
    const start = from ?? weekStart(localDate());
    const end = to ?? addDays(start, 13);
    const [scheduled, unscheduled] = await Promise.all([
      listItems({ ...base, planDate: { gte: new Date(`${start}T00:00:00Z`), lte: new Date(`${end}T00:00:00Z`) } }),
      listItems({ ...base, planDate: null, stage: { notIn: ['skip', 'published'] } }),
    ]);
    return { from: start, to: end, stages: STAGE_LABEL, scheduled, unscheduled };
  }));

  server.registerTool('get_item', {
    description: 'Карточка целиком по id из list_schedule: ТЗ (кратко, ссылка, полный HTML брифа), комментарии, снимки статистики. Для «покажи ТЗ на …».',
    inputSchema: { id: z.string() },
  }, safe(async ({ id }: { id: string }) => {
    const item = await getItem(id);
    if (!item) throw new StudioError('не найдено');
    return item;
  }));

  server.registerTool('list_rules', {
    description: '«Что работает»: правила Саши для рилсов и каруселей (для перезаливов обязательны) и на каких цифрах они стоят. Для «какие правила для перезалива».',
    inputSchema: { kind: kind.optional() },
  }, safe(async ({ kind: k }: { kind?: Kind }) => listRules(k)));

  server.registerTool('get_variant_stats', {
    description: 'Какие правки сработали: статистика по группам копий одной правки (variant), сколько копий вышло, лучшая копия и среднее по снимку не раньше 48 часов после выхода. Правку судим по группе, не по одной заливке. Без variant вернёт все группы.',
    inputSchema: { variant: z.string().optional() },
  }, safe(async ({ variant }: { variant?: string }) => {
    const board = await loadBoard();
    return aggregateVariants(board.items, board.stats)
      .filter((g) => (variant ? g.key === variant : true))
      .map((g) => ({
        variant: g.key, label: g.label, kind: g.kind, copies: g.copies.length, published: g.published, measured: g.measured,
        status: g.measured ? 'ok' : g.published ? 'ещё рано' : 'ещё не вышло',
        best: g.best && { id: g.best.item.id, copyNo: g.best.item.copyNo, shortcode: g.best.item.shortcode, views: g.best.snap?.views },
        avg: Object.fromEntries(Object.entries(g.avg).map(([m, v]) => [m, fmt(m as never, v, g.kind)])),
        copiesDetail: g.copies.map((c) => ({ id: c.item.id, copyNo: c.item.copyNo, shortcode: c.item.shortcode, snapshot: c.snap })),
      }));
  }));

  server.registerTool('set_stage', {
    description: `Сменить этап карточки (id из list_schedule): ${STAGES.filter((s) => s !== 'published').map((s) => `${s} (${STAGE_LABEL[s]})`).join(', ')}. «Переведи в Готово» = ready. «Вышло» ставится только через attach_post.`,
    inputSchema: { id: z.string(), stage: z.enum(['text', 'edit', 'ready', 'skip']) },
  }, safe(async ({ id, stage }: { id: string; stage: Stage }) => {
    await updateItem(actor, id, { stage });
    return { ok: true, id, stage };
  }));

  server.registerTool('attach_post', {
    description: 'Прикрепить ссылку на вышедший пост к карточке (id из list_schedule, у каждой копии своя карточка): instagram.com/reel/<code> или instagram.com/p/<code>. Этап станет «Вышло», цифры подтянутся при ежедневном обновлении.',
    inputSchema: { id: z.string(), url: z.string() },
  }, safe(async ({ id, url }: { id: string; url: string }) => ({ ok: true, id, shortcode: await attachPost(id, url) })));

  server.registerTool('add_comment', {
    description: 'Оставить комментарий к карточке от своего имени, например вопрос Саше по ТЗ.',
    inputSchema: { id: z.string(), text: z.string().min(1).max(4000) },
  }, safe(async ({ id, text }: { id: string; text: string }) => ({ ok: true, commentId: await addComment(actor, id, text) })));

  const base = z.enum(LIB_BASES as [LibBase, ...LibBase[]]);

  server.registerTool('search_library', {
    description: 'Поиск по библиотеке Саши: position (позиции с оценкой A/B/C), story (истории и пруфы: «найди пруфы про …»), problem (проблемы аудитории по портретам: «какие проблемы у тех, кто боится выложить», group = портрет). Возвращает коротко: id, код, название, оценка, группа, цитата. Полностью: get_library_entry.',
    inputSchema: {
      base: base.optional(), query: z.string().optional(), grade: z.enum(['A', 'B', 'C']).optional(),
      group: z.string().optional(), limit: z.number().int().min(1).max(100).optional(),
    },
  }, safe(async ({ base: b, query, grade, group, limit }: { base?: LibBase; query?: string; grade?: string; group?: string; limit?: number }) => {
    const { open, entries } = await listLibrary(actor);
    if (actor !== 'sasha' && !open) throw new StudioError('библиотека пока закрыта: Саша её проверяет');
    const hits = searchLibrary(entries, { base: b, q: query, grade, group }, limit ?? 20);
    return {
      total: hits.length,
      entries: hits.map((e) => ({ id: e.id, base: e.base, code: e.code, title: e.title, grade: e.grade, group: e.group, quote: e.quote, flags: e.flags, warnings: e.warnings, screens: e.screens?.length ?? 0 })),
    };
  }));

  server.registerTool('get_library_entry', {
    description: 'Запись библиотеки целиком: текст, цитаты, источник, предупреждения (их соблюдать: «не использовать как пруф», «нужно согласие», расхождения в цифрах), скрины (screens: url открыть, download скачать). id вида position:Z4 или код (Z4, 1а, BV.0).',
    inputSchema: { id: z.string(), base: base.optional() },
  }, safe(async ({ id, base: b }: { id: string; base?: LibBase }) => withScreenUrls(await getLibraryEntry(actor, id, b), screenUrl)));

  server.registerTool('upsert_library_entry', {
    description: 'Только для ключа Саши: создать или поправить запись библиотеки. Поиск записи по id или по base+code; без них создаётся новая. Поправленная запись не перезаписывается импортом.',
    inputSchema: {
      id: z.string().optional(), base: base.optional(), code: z.string().optional(), title: z.string().optional(),
      grade: z.enum(['A', 'B', 'C']).nullable().optional(), group: z.string().optional(), body: z.string().optional(),
      quote: z.string().nullable().optional(), source: z.string().nullable().optional(), warnings: z.string().nullable().optional(),
      usedIn: z.string().nullable().optional(), visibility: z.enum(['all', 'sasha']).optional(), flags: z.array(z.string()).optional(),
    },
  }, safe(async (args: Record<string, unknown>) => {
    if (actor !== 'sasha') throw new StudioError('править библиотеку может только Саша');
    return { ok: true, id: await saveLibraryEntry(actor, args, 'sasha-mcp') };
  }));

  const sourceKind = z.enum(SOURCE_KINDS as [SourceKind, ...SourceKind[]]);

  server.registerTool('search_sources', {
    description: 'Первоисточники Саши целиком: urok (воркшопы и уроки курса, весь текст), tg (посты его Telegram-канала), karusel (наши вышедшие карусели). У цитаты из музея (get_point) поле «источник» вида «Урок: vorkshop-vashi-10-pokupateley»: это code, открой get_source. Поиск: все слова query должны встретиться. Возвращает code, название, дату, кусок текста вокруг совпадения.',
    inputSchema: { query: z.string().optional(), kind: sourceKind.optional(), limit: z.number().int().min(1).max(50).optional() },
  }, safe(async ({ query, kind: k, limit }: { query?: string; kind?: SourceKind; limit?: number }) => searchSources({ query, kind: k, limit })));

  server.registerTool('get_source', {
    description: 'Первоисточник целиком по code (из search_sources или из поля «источник» цитаты музея). Прочитай ЦЕЛИКОМ, прежде чем предлагать угол или спрашивать Сашу: механика, метод и пруф обычно лежат рядом с цитатой. Длинный текст приходит частями: вызови снова с offset = next_offset, пока next_offset не станет null.',
    inputSchema: { code: z.string(), offset: z.number().int().min(0).optional() },
  }, safe(async ({ code, offset }: { code: string; offset?: number }) => getSource(code.trim(), offset ?? 0)));

  server.registerTool('nashi_karuseli', {
    description: 'Все наши вышедшие карусели, каждая одной строкой «дата | обложка | мысль | x | своим» (без query вернутся все, около 200 строк). У каруселей после 15.12 мысли пока нет (—), смотри обложку. Поля: дата, обложка, главная мысль (mysl), залёт (zalet: просмотров вдвое больше обычного), x (просмотры к медиане 15 прошлых), svoim (реакция своих к соседним, 1 = обычно, от 1,4 = понравилась). Для проверки повторов: сравнивай ГЛАВНУЮ МЫСЛЬ новой карусели со всеми, а не обложки последних недель. query = слова в обложке или мысли.',
    inputSchema: { query: z.string().optional(), limit: z.number().int().min(1).max(400).optional() },
  }, safe(async ({ query, limit }: { query?: string; limit?: number }) => nashiKaruseli({ query, limit })));

  server.registerTool('get_carousel_guide', {
    description: '«Как пишем карусели»: порядок работы, карточка, железные правила, скелет, голос Саши, подсушка, само-чек, пруфы и образцы (залетевшие карусели Саши, эталон голоса и ритма, строки не копировать). ОБЯЗАТЕЛЬНО вызвать и прочитать ЦЕЛИКОМ до того, как писать любую карточку или любой слайд, и идти строго по нему, а не по памяти. Без slug вернёт все разделы; со slug один раздел.',
    inputSchema: { slug: z.string().optional() },
  }, safe(async ({ slug }: { slug?: string }) => {
    const one = slug?.trim();
    const sections = await listGuide(one || undefined);
    if (one) return { markdown: guideToMarkdown(sections) };
    // Whole guide without the sample carousels: they are long (~45k) and only a reference; listed at the end.
    const samples = sections.filter((x) => x.slug.startsWith('obrazec'));
    const md = guideToMarkdown(sections.filter((x) => !x.slug.startsWith('obrazec')));
    return { markdown: md + (samples.length ? `\n## Образцы (залетевшие карусели Саши, эталон голоса и ритма)\nОткрыть: get_carousel_guide со slug.\n${samples.map((x) => `- ${x.slug}: ${x.title}`).join('\n')}\n` : '') };
  }));

  server.registerTool('update_guide', {
    description: 'Поправить раздел «Как пишем карусели» (slug из get_carousel_guide). body = весь новый текст раздела в markdown, не кусок: он заменит старый. note = коротко, что и почему поменял. Старая версия сохраняется в истории, Саша может вернуть. Править только когда человек прямо попросил.',
    inputSchema: { slug: z.string(), body: z.string().min(1).max(50000), note: z.string().max(500).optional(), title: z.string().max(200).optional() },
  }, safe(async ({ slug, body, note, title }: { slug: string; body: string; note?: string; title?: string }) => saveGuideSection(actor, slug, { body, note, title })));

  server.registerTool('podbor_points', {
    description: 'Музей идей Саши: поинты для карточек каруселей из его созвонов. Сначала «горячее» (hot: мысль, к которой Саша возвращался на разных созвонах за 2 недели), потом мысли, которые он повторяет чаще всего. У каждого id, мысль, почему он сейчас, 2-3 дословные цитаты Саши (созвон, дата, таймкод) и used: сколько раз уже использован, uses: пары «заход → карусель» с цифрами, если карусель вышла. Работает пара поинт + заход: брать уже использованный поинт с новым или проверенным заходом нормально, смотри по цифрам, какие пары сработали. tolko_novye: true = только ещё не использованные. Поинт для карточки бери отсюда, а не из головы. Источник в карточке пиши как [созвон дата таймкод].',
    inputSchema: { limit: z.number().int().min(1).max(50).optional(), tolko_novye: z.boolean().optional() },
  }, safe(async ({ limit, tolko_novye }: { limit?: number; tolko_novye?: boolean }) => ({ points: await podborPoints(actor, limit ?? 10, !!tolko_novye) })));

  server.registerTool('get_point', {
    description: 'Поинт из музея целиком по id из podbor_points: все цитаты Саши, которые можно использовать, суть каждой и все прошлые использования (заход → карусель, цифры).',
    inputSchema: { id: z.string() },
  }, safe(async ({ id }: { id: string }) => getMuzeyPoint(actor, id)));

  server.registerTool('use_point', {
    description: 'Записать использование поинта: поинт + заход в карусели. Вызывать после того, как Саша сказал «да» на карточку. zahod = текст захода (заголовка), karusel = короткое название карусели латиницей через дефис (например nedelya-2026-11-29-huk), item_id = id карточки карусели из list_schedule, если она есть (по ней подтянутся цифры). Поинт из подбора не пропадает, у него растёт счётчик использований.',
    inputSchema: { id: z.string(), zahod: z.string().min(1).max(500), karusel: z.string().min(1).max(120), item_id: z.string().optional() },
  }, safe(async ({ id, zahod, karusel, item_id }: { id: string; zahod: string; karusel: string; item_id?: string }) => useMuzeyPoint(actor, id, zahod, karusel, item_id)));

  server.registerTool('hide_point', {
    description: 'Пометить поинт из музея как «мимо» (не про нас, банально, не подходит для каруселей): он пропадёт из podbor_points у всех. Это единственный способ убрать поинт: использованные поинты остаются. reason обязательно: коротко, почему мимо. Вернуть: unhide_point. Делать только когда человек прямо попросил.',
    inputSchema: { id: z.string(), reason: z.string().min(1).max(500) },
  }, safe(async ({ id, reason }: { id: string; reason: string }) => hideMuzeyPoint(actor, id, true, reason)));

  server.registerTool('unhide_point', {
    description: 'Вернуть в podbor_points поинт, который раньше пометили «мимо» через hide_point.',
    inputSchema: { id: z.string() },
  }, safe(async ({ id }: { id: string }) => hideMuzeyPoint(actor, id, false)));

  server.registerTool('edit_point_title', {
    description: 'Переписать формулировку поинта из музея (как он показывается в podbor_points и get_point). Исходная формулировка музея сохраняется (originalTitle). Пустой title = вернуть исходную. note = зачем поменял. Делать только когда человек прямо попросил.',
    inputSchema: { id: z.string(), title: z.string().max(1000), note: z.string().max(500).optional() },
  }, safe(async ({ id, title, note }: { id: string; title: string; note?: string }) => editMuzeyPointTitle(actor, id, title, note)));

  const platform = z.enum(SOURCES as [string, ...string[]]);

  server.registerTool('podbor_temy', {
    description: 'Банк доноров: темы, которые залетели у РАЗНЫХ авторов (чужие карусели, рилсы, YouTube, Shorts), по весу. Вес = разных авторов + 2 за каждую площадку сверх первой + 3 за наш залёт на этой теме − 1 за наш провал. У темы: id, название, вес, авторов, platforms (сколько залётов на площадке: '
      + SOURCES.map((x) => `${x} = ${SOURCE_LABEL[x]}`).join(', ')
      + '), ours («1 из 2» = брали 2 раза, залетело 1; «не брали»), max_x (во сколько раз лучший пример обогнал медиану своего автора), 3 лучших примера (hook = обложка или заголовок, his = как это звучит у Саши, url), taken = кто и в какую карусель уже брал. platform = только темы, залетевшие на этой площадке. query = слова в названии или заходах. Заход для карусели бери отсюда, а не из головы.',
    inputSchema: { limit: z.number().int().min(1).max(100).optional(), platform: platform.optional(), query: z.string().optional() },
  }, safe(async ({ limit, platform: p, query }: { limit?: number; platform?: string; query?: string }) => podborTemy({ limit: limit ?? 15, platform: p, query })));

  server.registerTool('get_tema', {
    description: 'Тема банка доноров целиком по id из podbor_temy: все примеры (автор, площадка, обложка или заголовок, во сколько раз обогнал медиану автора, ссылка), наш результат, кто брал.',
    inputSchema: { id: z.string() },
  }, safe(async ({ id }: { id: string }) => getTema(id)));

  server.registerTool('use_tema', {
    description: 'Записать, что тема из банка доноров взята в карусель: zahod = заход (заголовок обложки), karusel = короткое название латиницей через дефис, exhibit_id = id примера, от которого отталкивались, item_id = id карточки из list_schedule, если есть. Тема из подбора не пропадает: работающую тему берут снова.',
    inputSchema: { id: z.string(), zahod: z.string().min(1).max(500), karusel: z.string().min(1).max(120), exhibit_id: z.string().optional(), item_id: z.string().optional() },
  }, safe(async ({ id, zahod, karusel, exhibit_id, item_id }: { id: string; zahod: string; karusel: string; exhibit_id?: string; item_id?: string }) =>
    takeTema(actor, id, zahod, karusel, { exhibitId: exhibit_id, itemId: item_id })));

  server.registerTool('hide_tema', {
    description: 'Пометить тему банка доноров «мимо» (не про аудиторию Саши, мусор судьи): пропадёт из podbor_temy у всех, банк тоже перестанет её показывать. reason обязательно. hidden=false вернёт. Делать только когда человек прямо попросил.',
    inputSchema: { id: z.string(), reason: z.string().max(500).optional(), hidden: z.boolean().optional() },
  }, safe(async ({ id, reason, hidden }: { id: string; reason?: string; hidden?: boolean }) => hideTema(actor, id, hidden ?? true, reason)));

  server.registerTool('rename_tema', {
    description: 'Переименовать тему банка доноров (название уходит и в банк). Пустое name = вернуть исходное. note = зачем. Только когда человек прямо попросил.',
    inputSchema: { id: z.string(), name: z.string().max(300), note: z.string().max(500).optional() },
  }, safe(async ({ id, name, note }: { id: string; name: string; note?: string }) => renameTema(actor, id, name, note)));

  server.registerTool('merge_tema', {
    description: 'Склеить тему банка доноров с другой (это одна мысль, названная по-разному): примеры id переходят в into, вес складывается, банк тоже склеит. into = "" расклеить. note = почему одна тема. Только когда человек прямо попросил.',
    inputSchema: { id: z.string(), into: z.string(), note: z.string().max(500).optional() },
  }, safe(async ({ id, into, note }: { id: string; into: string; note?: string }) => mergeTema(actor, id, into, note)));

  server.registerTool('donor_log', {
    description: 'Журнал правок банка доноров в Студии: кто (Саша/Даня) что сделал с темами (взял, мимо, переименовал, склеил) и когда. Правки кода банка смотри в GitHub thesashatoyzworld/bank-donorov/commits.',
    inputSchema: { limit: z.number().int().min(1).max(200).optional() },
  }, safe(async ({ limit }: { limit?: number }) => ({ log: await donorLog(limit ?? 30) })));

  registerUniqTools(server, actor);
  return server;
}

/** Уникализатор (Danya runs it and its paid «Безлимит»): stats, feedback, replies; paid tools call the uniq server admin API. */
function registerUniqTools(server: McpServer, actor: Actor) {
  if (!canUseUniqTools(actor)) return;
  const userRef = z.string().min(1).max(64);

  server.registerTool('uniq_stats', {
    description: 'Уникализатор: статистика по дням с сервера (ролики, люди, версии, время обработки, ожидание в очереди, отказы, воронка бесплатных, кнопки) и очередь сейчас. days 1-60, по умолчанию 7.',
    inputSchema: { days: z.number().int().min(1).max(60).optional() },
  }, safe(async ({ days }: { days?: number }) => (await uniqStats(days ?? 7)).text));

  server.registerTool('uniq_feedback', {
    description: 'Уникализатор: обратная связь со страницы и сообщения боту со словом «уник», новые сверху: дата, от кого, uid, текст. uid нужен для uniq_reply. days 1-90 (14), limit 1-200 (30).',
    inputSchema: { days: z.number().int().min(1).max(90).optional(), limit: z.number().int().min(1).max(200).optional() },
  }, safe(async ({ days, limit }: { days?: number; limit?: number }) => ({ items: await uniqFeedback(days ?? 14, limit ?? 30) })));

  server.registerTool('uniq_reply', {
    description: 'Уникализатор: ответить человеку в бот Саши. Можно только тем, кто за 30 дней писал обратную связь или писал боту про уникализатор, или покупал безлимит; до 5 ответов человеку в сутки. Сообщение придёт с пометкой, что это ответ на обратную связь. uid из uniq_feedback.',
    inputSchema: { uid: z.string().regex(/^\d{3,15}$/, 'Telegram id цифрами'), text: z.string().min(1).max(3000) },
  }, safe(async ({ uid, text }: { uid: string; text: string }) => uniqReply(actor, uid, text)));

  server.registerTool('uniq_grant', {
    description: 'Уникализатор: включить платный «Безлимит» вручную (оплата мимо вебхука, подарок, компенсация, оплата, которую сервер придержал: недоплата или удалённый тариф). user = Telegram id или @username (username находится, только если человек писал боту), plan = id тарифа (срок и лимиты тарифа; без plan лимиты из uniq_set_plan d/v/p), days 1-366 (по умолчанию из тарифа или days из uniq_set_plan), rub = сколько заплатил (для выручки 50/50, по умолчанию 0), note = комментарий. Если безлимит уже идёт, дни добавляются к его концу. Человеку придёт сообщение в бот с кнопкой. Хранится на сервере уникализатора (paid.json).',
    inputSchema: { user: userRef, plan: z.string().regex(/^[a-z0-9]{1,20}$/).optional(), days: z.number().int().min(1).max(366).optional(), rub: z.number().int().min(0).max(100000).optional(), note: z.string().max(500).optional() },
  }, safe(async ({ user, plan, days, rub, note }: { user: string; plan?: string; days?: number; rub?: number; note?: string }) => uniqGrant(actor, user, days, rub, note, plan)));

  server.registerTool('uniq_revoke', {
    description: 'Уникализатор: выключить «Безлимит» человеку (возврат, ошибка). user = Telegram id или @username. Человеку ничего не пишется.',
    inputSchema: { user: userRef, note: z.string().max(500).optional() },
  }, safe(async ({ user, note }: { user: string; note?: string }) => uniqRevoke(actor, user, note)));

  server.registerTool('uniq_referral', {
    description: 'Уникализатор, рефералка «Приведи друга»: по человеку (Telegram id или @username) показывает, как он пришёл (события входа с src: ref = по ссылке друга, tg_ДДММ = пост в канале, bc = рассылка, karusel = слово под каруселью), кто его привёл и засчитан ли он, кого привёл он сам (привязан когда, засчитан ли, почему нет), подписан ли на канал и чем кончился первый ролик. Используй, когда пишут «позвала друга, а мне ничего не открылось». Друг засчитывается сам после своего первого ролика; привязка есть, только если друг нажал ссылку пригласившего.',
    inputSchema: { user: userRef },
  }, safe(async ({ user }: { user: string }) => uniqReferralInfo(user)));

  server.registerTool('uniq_ref_credit', {
    description: 'Уникализатор: засчитать друга вручную, не дожидаясь его первого ролика (компенсация, друг пришёл не по той ссылке, сбой). friend и referrer = Telegram id или @username. Если у друга нет пригласившего, привязка ставится к referrer. Откажет, если друг уже привязан к другому, ученик курса, это тот же человек или у пригласившего максимум друзей (тогда компенсируй через uniq_grant). Пригласившему придёт обычное сообщение «друг засчитан». Сначала проверь через uniq_referral.',
    inputSchema: { friend: userRef, referrer: userRef, note: z.string().max(500).optional() },
  }, safe(async ({ friend, referrer, note }: { friend: string; referrer: string; note?: string }) => uniqRefCredit(actor, friend, referrer, note)));

  server.registerTool('uniq_paid_list', {
    description: 'Уникализатор: кто на «Безлимите» (активные и истёкшие за 60 дней; оплаты через вебхук и выданные вручную) и выручка: всего, за этот месяц по Москве, деление 50/50 Даня/Саша.',
    inputSchema: {},
  }, safe(async () => uniqPaidList()));

  const uniqPlan = z.object({
    id: z.string().regex(/^[a-z0-9]{1,20}$/, 'латиница в нижнем регистре и цифры, без _'),
    name: z.string().min(3).max(120).optional(),
    priceRub: z.number().int().min(99).max(20000).optional(),
    days: z.number().int().min(1).max(366).optional(),
    d: z.number().int().min(0).max(100).optional(),
    v: z.number().int().min(1).max(5).optional(),
    p: z.union([z.literal(0), z.literal(1)]).optional(),
    paidText: z.string().max(500).optional(),
  });
  server.registerTool('uniq_set_plan', {
    description: 'Уникализатор: платный «Безлимит», настройки на сервере уникализатора, действуют сразу, кабинет не трогается. Без параметров покажет текущие настройки и тарифы. ТАРИФЫ (что люди покупают через Продамус Саши): plan = {id, name, priceRub, days, d, v, p, paidText}, добавить новый или поправить существующий по id (передай id и только то, что меняешь; у нового обязательны name, priceRub, days). id = латиница и цифры без _, name = название товара в форме Продамуса и в чеке, priceRub 99-20000 = цена в ссылке Продамуса (ссылку собирает сервер уникализатора, новая цена действует со следующего нажатия кнопки), days = дней за оплату, d = роликов в сутки (0 = без лимита), v = версий 1-5, p = 1 без очереди, paidText = текст после оплаты. removePlan = id тарифа убрать (последний убрать нельзя). Деньги приходят на Продамус Саши, делятся 50/50 (uniq_paid_list); если оплачено меньше цены тарифа, безлимит не включается и тебе приходит алерт. payUrl = ссылка кнопки (по умолчанию https://uniq.thesashatoyz.com/pay?plan={plan}&u={uid}; пустая строка = оплата закрыта, кнопка ведёт в чат продавца). paySecret = секрет вебхука своего платёжного сервиса (необязательно, от 16 символов; пустая строка выключает; Продамус от него не зависит). d, v, p, priceRub, days без plan = лимиты ручной выдачи uniq_grant без тарифа. Курс и бесплатный тариф не меняются.',
    inputSchema: {
      plan: uniqPlan.optional(),
      removePlan: z.string().regex(/^[a-z0-9]{1,20}$/).optional(),
      d: z.number().int().min(0).max(100).optional(),
      v: z.number().int().min(1).max(5).optional(),
      p: z.union([z.literal(0), z.literal(1)]).optional(),
      priceRub: z.number().int().min(0).max(100000).optional(),
      days: z.number().int().min(1).max(366).optional(),
      payUrl: z.union([z.literal(''), z.string().url().startsWith('https://').max(500)]).optional(),
      paySecret: z.union([z.literal(''), z.string().regex(/^\S{16,200}$/, 'от 16 символов без пробелов')]).optional(),
    },
  }, safe(async (p: UniqPlanPatch) => uniqSetPlan(actor, p)));

  const L = FREE_LIMITS;
  server.registerTool('uniq_set_free_plan', {
    description: `Уникализатор: настройки бесплатного тарифа. perWeek = роликов в неделю без друзей (${L.perWeek[0]}-${L.perWeek[1]}), versions = версий на ролик (${L.versions[0]}-${L.versions[1]}), friendBonus = +роликов в неделю за каждого засчитанного друга (${L.friendBonus[0]}-${L.friendBonus[1]}, 0 = друзья ничего не дают), friendCap = сколько друзей засчитывается максимум (${L.friendCap[0]}-${L.friendCap[1]}), requireChannel = нужна ли подписка на канал. Передавай только то, что меняешь; без параметров покажет текущие. Сейчас по умолчанию 1 в неделю, 2 версии, +1 за друга, до 4 друзей, подписка нужна.`,
    inputSchema: {
      perWeek: z.number().int().min(L.perWeek[0]).max(L.perWeek[1]).optional(),
      versions: z.number().int().min(L.versions[0]).max(L.versions[1]).optional(),
      friendBonus: z.number().int().min(L.friendBonus[0]).max(L.friendBonus[1]).optional(),
      friendCap: z.number().int().min(L.friendCap[0]).max(L.friendCap[1]).optional(),
      requireChannel: z.boolean().optional(),
    },
  }, safe(async (p: { perWeek?: number; versions?: number; friendBonus?: number; friendCap?: number; requireChannel?: boolean }) => uniqSetFreePlan(actor, p)));

  server.registerTool('uniq_get_settings', {
    description: 'Уникализатор: текущие настройки: «Безлимит» (лимиты, цена, ссылка оплаты, вебхук), бесплатный тариф, куда идут отзывы и алерты, где на странице выбираются офферы.',
    inputSchema: {},
  }, safe(async () => uniqGetSettings()));
}

async function handle(request: Request): Promise<Response> {
  const key = keyFromRequest(request.url, request.headers.get('authorization'));
  const actor = actorForKey(key);
  if (!actor || !key) {
    return Response.json({ error: 'Unauthorized' }, { status: 401, headers: { 'www-authenticate': 'Bearer' } });
  }
  const origin = new URL(request.url).origin;
  const screenUrl: ScreenUrl = (id, download) =>
    `${origin}/api/studio/screen/${id}?key=${encodeURIComponent(key)}${download ? '&dl=1' : ''}`;
  const server = buildServer(actor, screenUrl);
  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  await server.connect(transport);
  return transport.handleRequest(request);
}

// Stateless server: no standalone SSE stream and no sessions. A GET used to open
// an SSE stream that never closed, so every connected client held a function
// until the 60 s timeout and reconnected: ~2500 timeouts a day, which used up
// the Vercel CPU limit on 21.11.2026. The MCP spec lets a server answer 405 here;
// clients then talk over POST only.
function methodNotAllowed(): Response {
  return new Response(null, { status: 405, headers: { allow: 'POST' } });
}

export { handle as POST, methodNotAllowed as GET, methodNotAllowed as DELETE };
