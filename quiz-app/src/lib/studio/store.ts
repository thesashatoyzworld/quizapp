// «Студия»: database reads and writes shared by the admin page, /studio, the
// API route and the MCP endpoint. Server only: Prisma lives here.

import { prisma } from '@/lib/prisma';
import type { Prisma } from '@/generated/prisma/client';
import { getAdminSession } from '@/lib/admin-auth';
import { cookies } from 'next/headers';
import { STUDIO_COOKIE, verifyStudioSession } from './keys';
import { LIB_BASES, danyaContext, filterLibrary, forDanya, type LibBase, type LibFilter, type LibraryEntry, type LibScreen } from './library';
import {
  KINDS, STAGES, localDate, pickSnapshot, shortcodeOf,
  type Actor, type Board, type CommentView, type ItemView, type Kind, type RuleView, type Snapshot, type Stage,
} from './view';
import {
  applyOverrides, exhibitForDanya, hideNotice, titleForDanya, mapMuzey, parsePokazano, pickPoints, quotesFor, takeNotice, takenKey, titleNotice, usesOf,
  type MuzeyExhibit, type MuzeyPoint, type MuzeyTaken, type UseStats,
} from './muzey';
import { GUIDE_AUTHOR, checkGuideEdit, guideEditNotice, type GuideSectionView, type GuideVersionView } from './carousel-guide';
import { notifyAdmin } from '@/lib/telegram';
import {
  applyDonorOverrides, donorNotice, mapDonory, overridesForBank, pickThemes, themeView,
  type DonorExhibit, type DonorOverride, type DonorTaken, type DonorTheme, type PickOpts,
} from './donory';
import { checkDraft, type OurText } from './karusel-check';

/** Admin session acts as Sasha; otherwise the studio_session cookie. */
export async function currentActor(): Promise<Actor | null> {
  if (await getAdminSession()) return 'sasha';
  return verifyStudioSession((await cookies()).get(STUDIO_COOKIE)?.value);
}

const iso = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : null);

type ItemRow = Awaited<ReturnType<typeof prisma.studioItem.findMany>>[number];
const ITEM_SELECT = {
  id: true, kind: true, title: true, variant: true, copyNo: true, stage: true, planDate: true, briefUrl: true,
  briefText: true, shortcode: true, mediaId: true, permalink: true, publishedAt: true, author: true, briefId: true,
} as const;

function itemView(r: Omit<ItemRow, 'briefHtml' | 'createdAt' | 'updatedAt'>, hasHtml: boolean): ItemView {
  return {
    id: r.id,
    kind: r.kind as Kind,
    title: r.title,
    variant: r.variant,
    copyNo: r.copyNo,
    stage: r.stage as Stage,
    planDate: iso(r.planDate),
    briefUrl: r.briefUrl,
    briefText: r.briefText,
    hasBriefHtml: hasHtml,
    shortcode: r.shortcode,
    mediaId: r.mediaId,
    briefId: r.briefId,
    permalink: r.permalink,
    publishedAt: r.publishedAt ? r.publishedAt.toISOString() : null,
    author: r.author,
  };
}

type StatRow = Awaited<ReturnType<typeof prisma.studioStat.findMany>>[number];
function snapView(s: StatRow): Snapshot {
  return {
    takenAt: s.takenAt.toISOString(), ageHours: s.ageHours, views: s.views, reach: s.reach, likes: s.likes,
    comments: s.comments, shares: s.shares, saved: s.saved, skipRate: s.skipRate, avgWatchMs: s.avgWatchMs,
    follows: s.follows, profileVisits: s.profileVisits,
  };
}

function commentView(c: { id: string; itemId: string; author: string; text: string; createdAt: Date }): CommentView {
  return { id: c.id, itemId: c.itemId, author: c.author, text: c.text, createdAt: c.createdAt.toISOString() };
}

export async function listRules(kind?: Kind): Promise<RuleView[]> {
  const rows = await prisma.studioRule.findMany({
    where: kind ? { kind: { in: [kind, 'all'] } } : undefined,
    orderBy: [{ order: 'asc' }, { createdAt: 'asc' }],
  });
  return rows.map((r) => ({ id: r.id, kind: r.kind as RuleView['kind'], text: r.text, evidence: r.evidence, order: r.order }));
}

async function statsFor(shortcodes: string[]): Promise<Board['stats']> {
  const rows = shortcodes.length
    ? await prisma.studioStat.findMany({ where: { shortcode: { in: shortcodes } }, orderBy: { takenAt: 'asc' } })
    : [];
  const out: Board['stats'] = {};
  for (const r of rows) (out[r.shortcode] ??= []).push(snapView(r));
  return out;
}

export async function listItems(where: Prisma.StudioItemWhereInput = {}): Promise<ItemView[]> {
  const [rows, withHtml] = await Promise.all([
    prisma.studioItem.findMany({ where, select: ITEM_SELECT, orderBy: [{ planDate: 'asc' }, { variant: 'asc' }, { copyNo: 'asc' }, { createdAt: 'asc' }] }),
    prisma.studioItem.findMany({ where: { ...where, briefHtml: { not: null } }, select: { id: true } }),
  ]);
  const html = new Set(withHtml.map((r) => r.id));
  return rows.map((r) => itemView(r, html.has(r.id) || !!r.briefId));
}

export async function loadBoard(): Promise<Board> {
  const [items, comments, rules] = await Promise.all([
    listItems(),
    prisma.studioComment.findMany({ orderBy: { createdAt: 'asc' } }),
    listRules(),
  ]);
  const stats = await statsFor(items.map((i) => i.shortcode).filter((c): c is string => !!c));
  return { items, comments: comments.map(commentView), rules, stats };
}

export async function getItem(id: string) {
  const row = await prisma.studioItem.findUnique({
    where: { id },
    include: { comments: { orderBy: { createdAt: 'asc' } }, brief: { select: { title: true, html: true } } },
  });
  if (!row) return null;
  const item = itemView(row, !!row.briefHtml || !!row.brief);
  const stats = row.shortcode ? (await statsFor([row.shortcode]))[row.shortcode] ?? [] : [];
  return { item, briefTitle: row.brief?.title ?? null, briefHtml: row.brief?.html ?? row.briefHtml, comments: row.comments.map(commentView), stats };
}

/** Brief HTML for an item: the shared brief row, else the legacy per-item copy. */
export async function getBriefHtml(id: string): Promise<string | null> {
  const row = await prisma.studioItem.findUnique({ where: { id }, select: { briefHtml: true, brief: { select: { html: true } } } });
  return row?.brief?.html ?? row?.briefHtml ?? null;
}

/** Cached fresh thumbnail URL for a media id, or null. */
export async function cachedThumb(mediaId: string) {
  return prisma.studioThumb.findUnique({ where: { mediaId } });
}

export async function saveThumb(mediaId: string, url: string) {
  const fetchedAt = new Date();
  await prisma.studioThumb.upsert({ where: { mediaId }, create: { mediaId, url, fetchedAt }, update: { url, fetchedAt } });
}

/** Only media we know about get a thumbnail route (keeps the route from proxying arbitrary ids). */
export async function isKnownMedia(mediaId: string): Promise<boolean> {
  return !!(await prisma.studioItem.findFirst({ where: { mediaId }, select: { id: true } }));
}

// ─── writes ───

/** Fields each person may change. Danya moves work along; Sasha edits everything. */
const FIELDS: Record<Actor, string[]> = {
  sasha: ['kind', 'title', 'variant', 'copyNo', 'stage', 'planDate', 'briefUrl', 'briefText'],
  danya: ['stage', 'planDate'],
};

export class StudioError extends Error {}

function pick(actor: Actor, data: Record<string, unknown>): Record<string, unknown> {
  const extra = Object.keys(data).find((k) => !FIELDS[actor].includes(k));
  if (extra) throw new StudioError(actor === 'danya' ? 'Даня меняет этап и дату, остальное Саша' : `нельзя менять ${extra}`);
  const out: Record<string, unknown> = {};
  for (const key of FIELDS[actor]) {
    if (!(key in data)) continue;
    const raw = data[key];
    if (raw === '' || raw === null || raw === undefined) {
      if (key === 'title' || key === 'kind' || key === 'stage') throw new StudioError(`пустое поле ${key}`);
      out[key] = null;
    } else if (key === 'copyNo') {
      const n = Number(raw);
      if (!Number.isInteger(n)) throw new StudioError('номер копии: целое число');
      out[key] = n;
    } else if (key === 'planDate') {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(String(raw))) throw new StudioError('дата: ГГГГ-ММ-ДД');
      out[key] = new Date(`${raw}T00:00:00Z`);
    } else {
      out[key] = String(raw).trim();
    }
  }
  if ('stage' in out && !STAGES.includes(out.stage as Stage)) throw new StudioError('неизвестный этап');
  if ('kind' in out && !KINDS.includes(out.kind as Kind)) throw new StudioError('неизвестный тип');
  if (out.stage === 'published') throw new StudioError('«Вышло» ставится ссылкой на пост');
  return out;
}

export async function createItem(actor: Actor, data: Record<string, unknown>): Promise<string> {
  if (actor !== 'sasha') throw new StudioError('создавать может только Саша');
  const fields = pick(actor, { kind: 'reel', stage: 'text', ...data });
  if (!fields.title) throw new StudioError('пустое поле title');
  const row = await prisma.studioItem.create({ data: { ...(fields as { title: string }), author: actor } });
  return row.id;
}

export async function updateItem(actor: Actor, id: string, data: Record<string, unknown>): Promise<void> {
  const fields = pick(actor, data);
  const row = await prisma.studioItem.findUnique({ where: { id }, select: { stage: true } });
  if (!row) throw new StudioError('не найдено');
  // Moving a published item back: the post link belongs to a post we no longer count.
  if ('stage' in fields && row.stage === 'published') {
    Object.assign(fields, { shortcode: null, mediaId: null, permalink: null, publishedAt: null });
  }
  await prisma.studioItem.update({ where: { id }, data: fields });
}

/** Link the Instagram post: stage → published; the daily sync fills in the numbers. */
export async function attachPost(id: string, url: string): Promise<string> {
  const code = shortcodeOf(url);
  if (!code || !/instagram\.com\/(?:[A-Za-z0-9_.]+\/)?(?:reels?|p)\//.test(url)) {
    throw new StudioError('нужна ссылка вида instagram.com/reel/… или /p/…');
  }
  const row = await prisma.studioItem.findUnique({ where: { id }, select: { planDate: true } });
  if (!row) throw new StudioError('не найдено');
  const other = await prisma.studioItem.findUnique({ where: { shortcode: code }, select: { id: true, author: true, stage: true } });
  if (other && other.id !== id) {
    // The sync may have auto-created this post already: fold it into the planned item.
    if (other.author !== 'api') throw new StudioError('этот пост уже привязан к другой карточке');
    await prisma.studioComment.updateMany({ where: { itemId: other.id }, data: { itemId: id } });
    await prisma.studioItem.delete({ where: { id: other.id } });
  }
  await prisma.studioItem.update({
    where: { id },
    data: {
      stage: 'published', shortcode: code, permalink: `https://www.instagram.com/${url.includes('/p/') ? 'p' : 'reel'}/${code}/`,
      planDate: row.planDate ?? new Date(`${localDate()}T00:00:00Z`),
    },
  });
  return code;
}

export async function addComment(actor: Actor, itemId: string, text: string): Promise<string> {
  const body = String(text ?? '').trim();
  if (!body) throw new StudioError('пустой комментарий');
  if (body.length > 4000) throw new StudioError('слишком длинный комментарий');
  if (!(await prisma.studioItem.findUnique({ where: { id: itemId }, select: { id: true } }))) throw new StudioError('не найдено');
  const row = await prisma.studioComment.create({ data: { itemId, author: actor, text: body } });
  return row.id;
}

export async function saveRule(actor: Actor, data: { id?: string; kind?: string; text?: string; evidence?: string; order?: number }) {
  if (actor !== 'sasha') throw new StudioError('правила правит только Саша');
  const kind = data.kind ?? 'all';
  if (!['reel', 'carousel', 'all'].includes(kind)) throw new StudioError('неизвестный тип');
  const text = String(data.text ?? '').trim();
  if (!text) throw new StudioError('пустое правило');
  const fields = { kind, text, evidence: String(data.evidence ?? '').trim() || null, order: Number(data.order) || 0 };
  if (data.id) await prisma.studioRule.update({ where: { id: data.id }, data: fields });
  else await prisma.studioRule.create({ data: fields });
}

export async function deleteRule(actor: Actor, id: string) {
  if (actor !== 'sasha') throw new StudioError('правила правит только Саша');
  await prisma.studioRule.delete({ where: { id } });
}

// ─── «Библиотека» ───

const LIBRARY_DANYA = 'library_danya';

/** Sasha checks the library first: Danya (studio and MCP) sees nothing until it is opened. */
export async function libraryOpenToDanya(): Promise<boolean> {
  return (await prisma.studioSetting.findUnique({ where: { key: LIBRARY_DANYA } }))?.value === 'open';
}

export async function setLibraryOpen(actor: Actor, open: boolean) {
  if (actor !== 'sasha') throw new StudioError('открывает библиотеку только Саша');
  const value = open ? 'open' : 'closed';
  await prisma.studioSetting.upsert({ where: { key: LIBRARY_DANYA }, create: { key: LIBRARY_DANYA, value }, update: { value } });
}

type LibRow = Awaited<ReturnType<typeof prisma.studioLibrary.findMany>>[number];
function libView(r: LibRow): LibraryEntry {
  return {
    id: r.id, base: r.base as LibBase, code: r.code, title: r.title, grade: r.grade as LibraryEntry['grade'], group: r.group,
    body: r.body, quote: r.quote, source: r.source, warnings: r.warnings, flags: r.flags, usedIn: r.usedIn,
    visibility: r.visibility as LibraryEntry['visibility'], extra: (r.extra ?? {}) as Record<string, unknown>, sort: r.sort,
    updatedBy: r.updatedBy, updatedAt: r.updatedAt.toISOString(),
  };
}

// Screenshots of «Истории и пруфы» (studio_screens, uploaded by scripts/studio-upload-screens.mjs).
type ScreenMeta = { id: string; entryId: string; name: string; width: number | null; height: number | null };

async function screensByEntry(): Promise<Map<string, LibScreen[]>> {
  const rows = await prisma.$queryRaw<ScreenMeta[]>`
    SELECT id, entry_id AS "entryId", name, width, height FROM studio_screens ORDER BY entry_id, sort`
    .catch(() => [] as ScreenMeta[]); // table not created yet
  const out = new Map<string, LibScreen[]>();
  for (const r of rows) {
    if (!out.has(r.entryId)) out.set(r.entryId, []);
    out.get(r.entryId)!.push({ id: r.id, name: r.name, width: r.width, height: r.height });
  }
  return out;
}

/** One screenshot, if this person may see its entry (Danya: library open, entry not «только Саше»). */
export async function getScreen(actor: Actor, id: string): Promise<{ name: string; mime: string; data: Uint8Array } | null> {
  if (!/^[0-9a-f]{20}$/.test(id)) return null;
  const [row] = await prisma.$queryRaw<{ name: string; mime: string; data: Uint8Array; visibility: string }[]>`
    SELECT s.name, s.mime, s.data, l.visibility FROM studio_screens s JOIN studio_library l ON l.id = s.entry_id WHERE s.id = ${id}`;
  if (!row) return null;
  if (actor !== 'sasha' && (row.visibility !== 'all' || !(await libraryOpenToDanya()))) return null;
  return { name: row.name, mime: row.mime, data: row.data };
}

/** Everything for Sasha; Danya gets the redacted view, or nothing while the library is closed. */
export async function listLibrary(actor: Actor): Promise<{ open: boolean; entries: LibraryEntry[] }> {
  const open = await libraryOpenToDanya();
  if (actor !== 'sasha' && !open) return { open, entries: [] };
  const [libRows, screens] = await Promise.all([
    prisma.studioLibrary.findMany({ orderBy: [{ base: 'asc' }, { sort: 'asc' }] }),
    screensByEntry(),
  ]);
  const rows = libRows.map(libView).map((e) => (screens.has(e.id) ? { ...e, screens: screens.get(e.id) } : e));
  if (actor === 'sasha') return { open, entries: rows };
  const ctx = danyaContext(rows);
  return { open, entries: rows.map((e) => forDanya(e, ctx)).filter((e): e is LibraryEntry => !!e) };
}

export function searchLibrary(entries: LibraryEntry[], f: LibFilter, limit = 20) {
  return filterLibrary(entries, f).slice(0, Math.max(1, Math.min(limit, 100)));
}

/** By id («position:Z4») or by code («Z4», «1а», «BV.0»), optionally within a base. */
export async function getLibraryEntry(actor: Actor, idOrCode: string, base?: LibBase): Promise<LibraryEntry> {
  const { entries } = await listLibrary(actor);
  const hit = entries.find((e) => e.id === idOrCode) ?? entries.find((e) => e.code === idOrCode && (!base || e.base === base));
  if (!hit) throw new StudioError(actor === 'sasha' || (await libraryOpenToDanya()) ? 'не найдено' : 'библиотека пока закрыта: Саша её проверяет');
  return hit;
}

const LIB_TEXT = ['title', 'group', 'body', 'quote', 'source', 'warnings', 'usedIn'] as const;

/** Create or edit an entry (Sasha only). Edited entries are never overwritten by a re-import. */
export async function saveLibraryEntry(actor: Actor, data: Record<string, unknown>, by: string = actor): Promise<string> {
  if (actor !== 'sasha') throw new StudioError('библиотеку правит только Саша');
  const fields: Record<string, unknown> = {};
  for (const k of LIB_TEXT) if (k in data) fields[k] = data[k] == null || data[k] === '' ? (k === 'group' || k === 'body' ? '' : null) : String(data[k]);
  if ('title' in fields && !fields.title) throw new StudioError('пустое название');
  if ('grade' in data) {
    const g = data.grade ? String(data.grade).toUpperCase() : null;
    if (g && !['A', 'B', 'C'].includes(g)) throw new StudioError('оценка: A, B или C');
    fields.grade = g;
  }
  if ('visibility' in data) {
    if (!['all', 'sasha'].includes(String(data.visibility))) throw new StudioError('видимость: all или sasha');
    fields.visibility = data.visibility;
  }
  if ('flags' in data) {
    if (!Array.isArray(data.flags)) throw new StudioError('flags: список');
    fields.flags = (data.flags as unknown[]).map(String);
  }
  fields.updatedBy = by;

  const id = typeof data.id === 'string' && data.id ? data.id : null;
  const existing = id
    ? await prisma.studioLibrary.findUnique({ where: { id } })
    : data.base && data.code ? await prisma.studioLibrary.findUnique({ where: { base_code: { base: String(data.base), code: String(data.code) } } }) : null;
  if (existing) {
    await prisma.studioLibrary.update({ where: { id: existing.id }, data: fields });
    return existing.id;
  }
  if (id) throw new StudioError('не найдено');
  const base = String(data.base ?? '');
  if (!(LIB_BASES as string[]).includes(base)) throw new StudioError('база: position, story или problem');
  if (!fields.title) throw new StudioError('пустое название');
  const code = String(data.code ?? '').trim() || `N${Date.now().toString(36).toUpperCase()}`;
  const newId = `${base}:${code}`;
  await prisma.studioLibrary.create({
    data: { ...(fields as { title: string }), id: newId, base, code, sort: 5_000, flags: (fields.flags as string[]) ?? [] },
  });
  return newId;
}

// ─── «Музей идей» ───

/** Replace points and exhibits with the repo's files; import pokazano.json; return takes the repo lacks. */
export async function syncMuzey(input: { goryachee?: unknown; smysly?: unknown; eksponaty?: unknown; pokazano?: unknown }) {
  const { points, exhibits } = mapMuzey(input);
  if (!points.length || !exhibits.length) throw new StudioError('пустой музей: нет поинтов или экспонатов');
  const syncedAt = new Date();
  await prisma.$transaction([
    prisma.studioMuzeyPoint.deleteMany({}),
    prisma.studioMuzeyPoint.createMany({ data: points.map((p) => ({ ...p, syncedAt })) }),
    prisma.studioMuzeyExhibit.deleteMany({}),
    prisma.studioMuzeyExhibit.createMany({ data: exhibits }),
  ]);

  const repo = parsePokazano(input.pokazano);
  const taken = await prisma.studioMuzeyTaken.findMany();
  const known = new Map(taken.map((t) => [takenKey(t), t]));
  const confirmed: number[] = [];
  const imported: { title: string; exhibitIds: string[]; karusel: string; zahod: string | null; actor: string; syncedToRepo: boolean }[] = [];
  const seen = new Set<string>();
  for (const p of repo) {
    const key = takenKey({ karusel: p.karusel, title: p.mysl });
    if (seen.has(key)) continue;
    seen.add(key);
    const row = known.get(key);
    if (row && !row.syncedToRepo) confirmed.push(row.id);
    if (!row) imported.push({ title: p.mysl, exhibitIds: p.eksponaty, karusel: p.karusel, zahod: p.zahod ?? null, actor: 'repo', syncedToRepo: true });
  }
  if (confirmed.length) await prisma.studioMuzeyTaken.updateMany({ where: { id: { in: confirmed } }, data: { syncedToRepo: true } });
  if (imported.length) await prisma.studioMuzeyTaken.createMany({ data: imported });

  const pending = await prisma.studioMuzeyTaken.findMany({ where: { syncedToRepo: false }, orderBy: { id: 'asc' } });
  const byId = new Map(points.map((p) => [p.id, p]));
  const hidden = (await prisma.studioMuzeyOverride.findMany({ where: { hidden: true }, orderBy: { updatedAt: 'asc' } }))
    .filter((o) => byId.has(o.pointId));
  return {
    points: points.length, exhibits: exhibits.length, imported: imported.length, confirmed: confirmed.length,
    taken: pending.map((t) => ({
      mysl: t.title, eksponaty: t.exhibitIds, karusel: t.karusel, zahod: t.zahod, data: localDate(t.createdAt), actor: t.actor,
    })),
    // The full current list: sync-studio.py rewrites skryto.json with it, so «unhide» reaches the repo too.
    hidden: hidden.map((o) => ({
      id: o.pointId, mysl: byId.get(o.pointId)!.title, eksponaty: byId.get(o.pointId)!.exhibitIds, prichina: o.reason,
      kto: o.updatedBy, data: localDate(o.updatedAt),
    })),
  };
}

/** Client names Danya never sees (same list the library redacts). */
async function danyaNames(): Promise<string[]> {
  return danyaContext((await prisma.studioLibrary.findMany()).map(libView)).names;
}

async function loadMuzey(actor: Actor) {
  const [points, exhibits, rows, overrides, names] = await Promise.all([
    prisma.studioMuzeyPoint.findMany(),
    prisma.studioMuzeyExhibit.findMany(),
    prisma.studioMuzeyTaken.findMany({ orderBy: { id: 'asc' } }),
    prisma.studioMuzeyOverride.findMany(),
    actor === 'danya' ? danyaNames() : Promise.resolve([] as string[]),
  ]);
  const taken: MuzeyTaken[] = rows.map((t) => ({
    pointId: t.pointId, title: t.title, exhibitIds: t.exhibitIds, karusel: t.karusel, zahod: t.zahod, itemId: t.itemId,
    createdAt: localDate(t.createdAt),
  }));
  const shown = applyOverrides(points as MuzeyPoint[], overrides);
  if (actor !== 'danya') return { points: shown, exhibits: exhibits as MuzeyExhibit[], taken };
  return {
    points: shown.map((p) => ({
      ...p, title: titleForDanya(p.title, names), ...(p.originalTitle ? { originalTitle: titleForDanya(p.originalTitle, names) } : {}),
    })),
    exhibits: (exhibits as MuzeyExhibit[]).map((e) => exhibitForDanya(e, names)),
    taken,
  };
}

/** Numbers per linked Studio card: the snapshot we judge by (>= 48h after publishing). */
async function statsOfUses(taken: MuzeyTaken[]): Promise<Record<string, UseStats>> {
  const ids = [...new Set(taken.map((t) => t.itemId).filter((x): x is string => !!x))];
  if (!ids.length) return {};
  const items = await prisma.studioItem.findMany({ where: { id: { in: ids } }, select: { id: true, shortcode: true } });
  const stats = await statsFor(items.map((i) => i.shortcode).filter((c): c is string => !!c));
  const out: Record<string, UseStats> = {};
  for (const i of items) {
    const snap = i.shortcode ? pickSnapshot(stats[i.shortcode]) : null;
    if (snap) out[i.id] = { views: snap.views, saved: snap.saved, shares: snap.shares, follows: snap.follows, comments: snap.comments };
  }
  return out;
}

export async function podborPoints(actor: Actor, limit = 10, onlyNew = false) {
  const { points, exhibits, taken } = await loadMuzey(actor);
  return pickPoints(points, exhibits, taken, actor, Math.max(1, Math.min(limit, 50)), { onlyNew, stats: await statsOfUses(taken) });
}

/** A point with every quote the actor may see and its past uses (заход → карусель, numbers when linked). */
export async function getMuzeyPoint(actor: Actor, id: string) {
  const { points, exhibits, taken } = await loadMuzey(actor);
  const p = points.find((x) => x.id === id);
  const byId = new Map(exhibits.map((e) => [e.id, e]));
  const quotes = p ? quotesFor(p, byId, actor) : [];
  if (!p || !quotes.length) throw new StudioError('поинт не найден');
  const sut = quotes.map((q) => ({ exhibit: q.exhibit, sut: byId.get(q.exhibit)?.sut ?? '' }));
  const uses = usesOf(p, taken, await statsOfUses(taken));
  return {
    id: p.id, hot: p.kind === 'hot', title: p.title, ...(p.originalTitle ? { originalTitle: p.originalTitle } : {}),
    why: p.why, hidden: !!p.hidden, hideReason: p.hideReason ?? null, used: uses.length, uses, quotes, sut,
  };
}

/**
 * Record a use: point + заход in a carousel. The point stays in podbor (a working
 * point or hook is reused on purpose). Danya's uses reach Sasha in Telegram.
 */
export async function useMuzeyPoint(actor: Actor, id: string, zahod: string, karusel: string, itemId?: string) {
  const slug = String(karusel ?? '').trim();
  const hook = String(zahod ?? '').trim();
  if (!slug) throw new StudioError('нужно название карусели');
  if (!hook) throw new StudioError('нужен заход');
  if (itemId && !(await prisma.studioItem.findUnique({ where: { id: itemId }, select: { id: true } }))) {
    throw new StudioError('карточка не найдена: id из list_schedule');
  }
  const point = await getMuzeyPoint(actor, id);
  // Store the real formula (Danya's view of it is redacted); it goes to pokazano.json.
  const [row, override] = await Promise.all([
    prisma.studioMuzeyPoint.findUnique({ where: { id }, select: { exhibitIds: true, title: true } }),
    prisma.studioMuzeyOverride.findUnique({ where: { pointId: id }, select: { title: true } }),
  ]);
  const created = await prisma.studioMuzeyTaken.create({
    data: { pointId: id, title: override?.title ?? row?.title ?? point.title, exhibitIds: row?.exhibitIds ?? [], karusel: slug, zahod: hook, itemId: itemId || null, actor },
  });
  if (actor === 'danya') await notifyAdmin(takeNotice(point.title, slug, hook), { disableLinkPreview: true });
  return { ok: true, useId: created.id, id, title: point.title, zahod: hook, karusel: slug, usedBefore: point.used };
}

// ─── «Как пишем карусели» ───

type GuideRow = Awaited<ReturnType<typeof prisma.studioGuideSection.findMany>>[number];
const guideView = (r: GuideRow): GuideSectionView => ({
  slug: r.slug, title: r.title, body: r.body, sort: r.sort, updatedBy: r.updatedBy, updatedAt: r.updatedAt.toISOString(),
});

export async function listGuide(slug?: string): Promise<GuideSectionView[]> {
  const rows = await prisma.studioGuideSection.findMany({ where: slug ? { slug } : undefined, orderBy: [{ sort: 'asc' }, { slug: 'asc' }] });
  if (slug && !rows.length) {
    const all = await prisma.studioGuideSection.findMany({ select: { slug: true }, orderBy: { sort: 'asc' } });
    throw new StudioError(`нет раздела ${slug}; есть: ${all.map((r) => r.slug).join(', ')}`);
  }
  return rows.map(guideView);
}

export async function guideHistory(slug: string): Promise<GuideVersionView[]> {
  const rows = await prisma.studioGuideVersion.findMany({ where: { slug }, orderBy: { id: 'desc' }, take: 100 });
  return rows.map((r) => ({ ...r, createdAt: r.createdAt.toISOString() }));
}

/** Save a section as a new version. Danya's edits reach Sasha in Telegram. */
export async function saveGuideSection(
  actor: Actor, slug: string, input: { title?: unknown; body?: unknown; note?: unknown }, restored = false,
): Promise<{ ok: true; changed: boolean; versionId?: number }> {
  const edit = checkGuideEdit(input);
  if (typeof edit === 'string') throw new StudioError(edit);
  const row = await prisma.studioGuideSection.findUnique({ where: { slug } });
  if (!row) await listGuide(slug); // throws with the list of sections
  const title = edit.title ?? row!.title;
  if (title === row!.title && edit.body === row!.body) return { ok: true, changed: false };
  const [, version] = await prisma.$transaction([
    prisma.studioGuideSection.update({ where: { slug }, data: { title, body: edit.body, updatedBy: actor, updatedAt: new Date() } }),
    prisma.studioGuideVersion.create({ data: { slug, title, body: edit.body, actor, note: edit.note } }),
  ]);
  if (actor === 'danya') await notifyAdmin(guideEditNotice(title, edit.note, restored), { disableLinkPreview: true });
  return { ok: true, changed: true, versionId: version.id };
}

/** Rollback = the old version saved again as the newest one; history keeps everything. */
export async function restoreGuideVersion(actor: Actor, versionId: number) {
  const v = await prisma.studioGuideVersion.findUnique({ where: { id: versionId } });
  if (!v) throw new StudioError('версия не найдена');
  const when = localDate(v.createdAt).split('-').reverse().join('.');
  return saveGuideSection(actor, v.slug, { title: v.title, body: v.body, note: `вернул версию от ${when} (${GUIDE_AUTHOR[v.actor] ?? v.actor})` }, true);
}

/** «Мимо»: the point leaves podbor_points for everyone; hidden = false brings it back. Logged; Danya's reach Sasha. */
export async function hideMuzeyPoint(actor: Actor, id: string, hidden: boolean, reason?: string) {
  const point = await getMuzeyPoint(actor, id);
  const why = String(reason ?? '').trim().slice(0, 500) || null;
  if (hidden && !why) throw new StudioError('напиши причину, почему мимо');
  await prisma.$transaction([
    prisma.studioMuzeyOverride.upsert({
      where: { pointId: id },
      create: { pointId: id, hidden, reason: hidden ? why : null, updatedBy: actor },
      update: { hidden, reason: hidden ? why : null, updatedBy: actor, updatedAt: new Date() },
    }),
    prisma.studioMuzeyLog.create({ data: { pointId: id, action: hidden ? 'hide' : 'unhide', note: why, actor } }),
  ]);
  if (actor === 'danya') await notifyAdmin(hideNotice(point.title, hidden, why), { disableLinkPreview: true });
  return { ok: true, id, hidden };
}

/** Show another formula for a point; the museum's own stays in originalTitle. Empty title = back to the original. */
export async function editMuzeyPointTitle(actor: Actor, id: string, title: string | null | undefined, note?: string) {
  const point = await getMuzeyPoint(actor, id);
  const next = String(title ?? '').trim().slice(0, 1000) || null;
  const why = String(note ?? '').trim().slice(0, 500) || null;
  const before = point.title;
  await prisma.$transaction([
    prisma.studioMuzeyOverride.upsert({
      where: { pointId: id },
      create: { pointId: id, title: next, updatedBy: actor },
      update: { title: next, updatedBy: actor, updatedAt: new Date() },
    }),
    prisma.studioMuzeyLog.create({ data: { pointId: id, action: next ? 'title' : 'title-revert', value: next, note: why, actor } }),
  ]);
  const after = next ?? point.originalTitle ?? before;
  if (actor === 'danya') await notifyAdmin(titleNotice(before, after, why), { disableLinkPreview: true });
  return { ok: true, id, title: after, original: point.originalTitle ?? before };
}

// ─── «Доноры» (банк доноров) ───

/** Replace themes and exhibits with the bank's run; answer with people's edits for the bank's temy.json. */
export async function syncDonory(input: { temy?: unknown; eksponaty?: unknown }) {
  const { themes, exhibits } = mapDonory(input);
  if (!themes.length || !exhibits.length) throw new StudioError('пустой банк: нет тем или экспонатов');
  const syncedAt = new Date();
  await prisma.$transaction([
    prisma.studioDonorTheme.deleteMany({}),
    prisma.studioDonorTheme.createMany({ data: themes.map((t) => ({ ...t, syncedAt })) }),
    prisma.studioDonorExhibit.deleteMany({}),
    prisma.studioDonorExhibit.createMany({ data: exhibits.map((e) => ({ ...e, likes: e.likes === null ? null : Math.round(e.likes) })) }),
  ]);
  const [overrides, taken] = await Promise.all([
    prisma.studioDonorOverride.findMany({ orderBy: { updatedAt: 'asc' } }),
    prisma.studioDonorTaken.findMany({ orderBy: { id: 'asc' } }),
  ]);
  return {
    themes: themes.length, exhibits: exhibits.length,
    overrides: overridesForBank(overrides),
    taken: taken.map((t) => ({ theme: t.themeId, exhibit: t.exhibitId, zahod: t.zahod, karusel: t.karusel, actor: t.actor, data: localDate(t.createdAt) })),
  };
}

async function loadDonory() {
  const [themes, exhibits, overrides, rows] = await Promise.all([
    prisma.studioDonorTheme.findMany({ orderBy: { rank: 'asc' } }),
    prisma.studioDonorExhibit.findMany(),
    prisma.studioDonorOverride.findMany(),
    prisma.studioDonorTaken.findMany({ orderBy: { id: 'asc' } }),
  ]);
  const taken: DonorTaken[] = rows.map((t) => ({
    themeId: t.themeId, exhibitId: t.exhibitId, zahod: t.zahod, karusel: t.karusel, actor: t.actor, itemId: t.itemId,
    createdAt: localDate(t.createdAt),
  }));
  return {
    raw: themes as DonorTheme[],
    themes: applyDonorOverrides(themes as DonorTheme[], overrides as DonorOverride[]),
    exhibits: exhibits as DonorExhibit[], taken, syncedAt: themes[0]?.syncedAt ?? null,
  };
}

export async function podborTemy(opts: PickOpts = {}) {
  const { themes, exhibits, taken, syncedAt } = await loadDonory();
  const limit = Math.max(1, Math.min(opts.limit ?? 15, 200));
  return { syncedAt, themes: pickThemes(themes, exhibits, taken, { ...opts, limit }) };
}

/** A theme with every exhibit (merged themes included). */
export async function getTema(id: string) {
  const { themes, exhibits, taken } = await loadDonory();
  const t = themes.find((x) => x.id === id || x.mergedFrom?.includes(id));
  if (!t) throw new StudioError('тема не найдена: id из podbor_temy');
  return themeView(t, new Map(exhibits.map((e) => [e.id, e])), taken, 0);
}

export async function donorLog(limit = 50) {
  const rows = await prisma.studioDonorLog.findMany({ orderBy: { id: 'desc' }, take: limit });
  const names = new Map((await prisma.studioDonorTheme.findMany({ select: { id: true, name: true } })).map((t) => [t.id, t.name]));
  return rows.map((r) => ({
    themeId: r.themeId, theme: names.get(r.themeId) ?? r.themeId, action: r.action, value: r.value, note: r.note,
    actor: r.actor, at: r.createdAt.toISOString(),
  }));
}

async function donorEdit(actor: Actor, themeId: string, action: string, value: string | null, note: string | null, notice: string, data: Partial<DonorOverride>) {
  await prisma.$transaction([
    prisma.studioDonorOverride.upsert({
      where: { themeId },
      create: { themeId, hidden: false, ...data, updatedBy: actor },
      update: { ...data, updatedBy: actor, updatedAt: new Date() },
    }),
    prisma.studioDonorLog.create({ data: { themeId, action, value, note, actor } }),
  ]);
  if (actor === 'danya') await notifyAdmin(notice, { disableLinkPreview: true });
}

const clip = (v: unknown, n: number) => String(v ?? '').trim().slice(0, n) || null;

/** «Беру»: theme + заход into a carousel. The theme stays in the bank (a working theme is reused). */
export async function takeTema(actor: Actor, id: string, zahod: string, karusel: string, opts: { exhibitId?: string; itemId?: string } = {}) {
  const t = await getTema(id);
  const hook = clip(zahod, 500);
  const slug = clip(karusel, 120);
  if (!hook) throw new StudioError('нужен заход');
  if (!slug) throw new StudioError('нужно название карусели');
  if (opts.itemId && !(await prisma.studioItem.findUnique({ where: { id: opts.itemId }, select: { id: true } }))) {
    throw new StudioError('карточка не найдена: id из list_schedule');
  }
  const row = await prisma.studioDonorTaken.create({
    data: { themeId: t.id, exhibitId: opts.exhibitId || null, zahod: hook, karusel: slug, itemId: opts.itemId || null, actor },
  });
  await prisma.studioDonorLog.create({ data: { themeId: t.id, action: 'take', value: hook, note: slug, actor } });
  if (actor === 'danya') await notifyAdmin(donorNotice(actor, 'взял тему', t.name, `Заход: ${hook}\nКарусель: ${slug}`), { disableLinkPreview: true });
  return { ok: true, useId: row.id, id: t.id, name: t.name, zahod: hook, karusel: slug, takenBefore: t.taken.length };
}

export async function hideTema(actor: Actor, id: string, hidden: boolean, reason?: string) {
  const t = await getTema(id);
  const why = clip(reason, 500);
  if (hidden && !why) throw new StudioError('напиши причину, почему мимо');
  await donorEdit(actor, t.id, hidden ? 'hide' : 'unhide', null, why,
    donorNotice(actor, hidden ? 'убрал как «мимо» тему' : 'вернул тему', t.name, why && `Причина: ${why}`), { hidden, reason: hidden ? why : null });
  return { ok: true, id: t.id, hidden };
}

export async function renameTema(actor: Actor, id: string, name: string, note?: string) {
  const t = await getTema(id);
  const next = clip(name, 300);
  const why = clip(note, 500);
  await donorEdit(actor, t.id, 'rename', next, why,
    donorNotice(actor, 'переименовал тему', t.originalName ?? t.name, `стало: ${next ?? t.originalName ?? t.name}${why ? `\nЗачем: ${why}` : ''}`), { name: next });
  return { ok: true, id: t.id, name: next ?? t.originalName ?? t.name };
}

/** Merge a theme into another (into = '' undoes it). Refuses loops. */
export async function mergeTema(actor: Actor, id: string, into: string, note?: string) {
  const { raw } = await loadDonory();
  const src = raw.find((x) => x.id === id);
  if (!src) throw new StudioError('тема не найдена: id из podbor_temy');
  const why = clip(note, 500);
  const target = clip(into, 40);
  if (target) {
    const dst = raw.find((x) => x.id === target);
    if (!dst) throw new StudioError('тема, в которую склеиваем, не найдена');
    if (target === id) throw new StudioError('тему нельзя склеить саму с собой');
    const overrides = await prisma.studioDonorOverride.findMany();
    const by = new Map(overrides.map((o) => [o.themeId, o.mergedInto]));
    for (let cur: string | null | undefined = target, i = 0; cur && i < 50; cur = by.get(cur), i++) {
      if (cur === id) throw new StudioError('так получится круг: та тема уже склеена в эту');
    }
    await donorEdit(actor, id, 'merge', target, why, donorNotice(actor, 'склеил тему', src.name, `в «${dst.name}»${why ? `\nЗачем: ${why}` : ''}`), { mergedInto: target });
    return { ok: true, id, into: target };
  }
  await donorEdit(actor, id, 'unmerge', null, why, donorNotice(actor, 'расклеил тему', src.name, why), { mergedInto: null });
  return { ok: true, id, into: null };
}

// ─── Проверка карусели (studio_our_texts, scripts/studio-our-texts-table.mjs) ───

/** Our published carousels' texts: the corpus the repeat check compares against. */
export async function listOurTexts(): Promise<OurText[]> {
  return prisma.$queryRaw<OurText[]>`SELECT code, ts, cover, body FROM studio_our_texts WHERE ts IS NOT NULL ORDER BY ts`;
}

/** After publishing: the final text goes into the corpus. ts = given, else the card's publishedAt, else now. */
export async function saveOurText(actor: Actor, data: { post: string; cover: string; body: string; ts?: string }) {
  const code = shortcodeOf(String(data.post ?? '').trim());
  if (!code) throw new StudioError('нужна ссылка на пост или его код');
  const cover = String(data.cover ?? '').trim();
  const body = String(data.body ?? '').trim();
  if (!cover || !body) throw new StudioError('нужны и обложка, и текст слайдов');
  let ts = data.ts ? new Date(data.ts) : null;
  if (ts && Number.isNaN(ts.getTime())) throw new StudioError('дата не читается: нужна ISO, например 2026-12-21T10:00:00Z');
  ts ??= (await prisma.studioItem.findUnique({ where: { shortcode: code }, select: { publishedAt: true } }))?.publishedAt ?? new Date();
  await prisma.$executeRaw`
    INSERT INTO studio_our_texts (code, ts, cover, body, source, actor) VALUES (${code}, ${ts}, ${cover}, ${body}, 'studio', ${actor})
    ON CONFLICT (code) DO UPDATE SET ts = EXCLUDED.ts, cover = EXCLUDED.cover, body = EXCLUDED.body, source = EXCLUDED.source, actor = EXCLUDED.actor`;
  return { ok: true, code, ts: ts.toISOString() };
}

export async function checkKarusel(cover: string, body: string) {
  const corpus = await listOurTexts();
  return { ...checkDraft({ cover, body }, corpus), corpus: corpus.length };
}
