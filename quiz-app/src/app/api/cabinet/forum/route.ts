import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import {
  CATEGORIES, FORUM_ADMINS, LEVELS, LIMITS, addComment, cleanText, ensureMember, isCategory, levelOf,
  loadAuthors, loadLikes, loadNotifications, loadPoints, markRead, nextLevelAt, notifyNewPost, ownImages,
  postTitle, resolveViewer, toggleLike, unreadCount,
} from '@/lib/forum';

export const runtime = 'nodejs';

// Сообщество (форум кабинета).
//
//   GET  /api/cabinet/forum                → лента веток
//   GET  /api/cabinet/forum?post=<id>      → ветка целиком с комментариями
//   GET  /api/cabinet/forum?view=leaders   → рейтинг: 30 дней и всё время
//   GET  /api/cabinet/forum?view=notif     → уведомления (и отметка «прочитано»)
//   GET  /api/cabinet/forum?q=<текст>      → поиск по веткам и ответам
//   POST /api/cabinet/forum { action, ... } → post | comment | delete | pin | solve
//
// Опознание и доступ — в resolveViewer (src/lib/forum.ts).

const FEED_LIMIT = 200;

function deny(identified: boolean, tier = 0, soon = false) {
  return NextResponse.json({ success: true, identified, allowed: false, tier, soon });
}

/** «Ждёт ответа»: последнее слово не за Сашей и ветка не закрыта. */
function waiting(p: { lastAuthorTg: bigint; solved: boolean; category: string }, admins: Set<string>) {
  return !p.solved && p.category !== 'announce' && !admins.has(String(p.lastAuthorTg));
}

export async function GET(request: NextRequest) {
  try {
    const viewer = await resolveViewer(request);
    if (!viewer) return deny(false);
    if (!viewer.allowed) return deny(true, viewer.tier, viewer.soon);

    const me = { id: String(viewer.telegramId), isAdmin: viewer.isAdmin };
    const admins = new Set([...FORUM_ADMINS].map(String));

    if (request.nextUrl.searchParams.get('view') === 'notif') {
      const items = await loadNotifications(viewer.telegramId);
      await markRead(viewer.telegramId);
      return NextResponse.json({ success: true, identified: true, allowed: true, me, items });
    }

    if (request.nextUrl.searchParams.get('view') === 'leaders') {
      return NextResponse.json({ success: true, identified: true, allowed: true, me, ...(await leaders(viewer.telegramId, admins)) });
    }

    const postId = request.nextUrl.searchParams.get('post');
    if (postId) {
      const post = await prisma.forumPost.findFirst({ where: { id: postId, deleted: false } });
      if (!post) return NextResponse.json({ success: false, error: 'not found' }, { status: 404 });
      const comments = await prisma.forumComment.findMany({
        where: { postId },
        orderBy: { createdAt: 'asc' },
      });
      const [authors, likes] = await Promise.all([
        loadAuthors([post.authorTg, ...comments.map((c) => c.authorTg)]),
        loadLikes([post.id, ...comments.map((c) => c.id)], viewer.telegramId),
        markRead(viewer.telegramId, post.id),
      ]);
      return NextResponse.json({
        success: true, identified: true, allowed: true, me,
        post: {
          id: post.id, category: post.category, title: post.title, body: post.body,
          images: post.images, pinned: post.pinned, solved: post.solved,
          createdAt: post.createdAt, commentCount: post.commentCount,
          likeCount: likes.count.get(post.id) ?? 0, liked: likes.mine.has(post.id),
          waiting: waiting(post, admins),
          author: authors.get(String(post.authorTg)),
        },
        // Удалённый комментарий с ответами оставляем заглушкой, чтобы ответы
        // не повисли без контекста; без ответов — убираем совсем.
        comments: comments
          .filter((c) => !c.deleted || comments.some((r) => r.parentId === c.id && !r.deleted))
          .map((c) => ({
            id: c.id, parentId: c.parentId, createdAt: c.createdAt, deleted: c.deleted,
            body: c.deleted ? '' : c.body, images: c.deleted ? [] : c.images,
            author: authors.get(String(c.authorTg)),
            likeCount: likes.count.get(c.id) ?? 0, liked: likes.mine.has(c.id),
          })),
      });
    }

    // Поиск: по заголовку, тексту ветки и ответам в ней (без регистра).
    const q = (request.nextUrl.searchParams.get('q') || '').trim().slice(0, 100);
    let where: Record<string, unknown> = { deleted: false };
    if (q) {
      const inComments = await prisma.forumComment.findMany({
        where: { deleted: false, body: { contains: q, mode: 'insensitive' } },
        select: { postId: true }, take: 300,
      });
      where = {
        deleted: false,
        OR: [
          { title: { contains: q, mode: 'insensitive' } },
          { body: { contains: q, mode: 'insensitive' } },
          { id: { in: [...new Set(inComments.map((c) => c.postId))] } },
        ],
      };
    }
    const posts = await prisma.forumPost.findMany({
      where,
      orderBy: q ? [{ lastActivityAt: 'desc' }] : [{ pinned: 'desc' }, { lastActivityAt: 'desc' }],
      take: q ? 50 : FEED_LIMIT,
    });

    // Кто отвечал: до четырёх последних комментаторов на карточку.
    const recent = posts.length
      ? await prisma.forumComment.findMany({
          where: { postId: { in: posts.map((p) => p.id) }, deleted: false },
          orderBy: { createdAt: 'desc' },
          select: { postId: true, authorTg: true },
        })
      : [];
    const repliers = new Map<string, bigint[]>();
    for (const c of recent) {
      const list = repliers.get(c.postId) ?? [];
      if (list.length < 4 && !list.some((x) => x === c.authorTg)) list.push(c.authorTg);
      repliers.set(c.postId, list);
    }

    const [authors, likes, unread] = await Promise.all([
      loadAuthors([...posts.map((p) => p.authorTg), ...[...repliers.values()].flat()]),
      loadLikes(posts.map((p) => p.id), viewer.telegramId),
      unreadCount(viewer.telegramId),
    ]);

    return NextResponse.json({
      success: true, identified: true, allowed: true, me, unread,
      categories: CATEGORIES,
      posts: posts.map((p) => ({
        id: p.id, category: p.category, title: p.title,
        excerpt: p.body.replace(/\s+/g, ' ').trim().slice(0, 220),
        images: p.images.slice(0, 4), imageCount: p.images.length,
        pinned: p.pinned, solved: p.solved, commentCount: p.commentCount,
        createdAt: p.createdAt, lastActivityAt: p.lastActivityAt,
        waiting: waiting(p, admins),
        author: authors.get(String(p.authorTg)),
        likeCount: likes.count.get(p.id) ?? 0, liked: likes.mine.has(p.id),
        repliers: (repliers.get(p.id) ?? []).map((id) => authors.get(String(id))),
      })),
    });
  } catch (error) {
    console.error('[forum] GET error:', error);
    return NextResponse.json({ success: false, error: 'Internal server error' }, { status: 500 });
  }
}

type Body = Record<string, unknown>;

export async function POST(request: NextRequest) {
  try {
    const viewer = await resolveViewer(request);
    if (!viewer) return deny(false);
    if (!viewer.allowed) return deny(true, viewer.tier, viewer.soon);
    const me = viewer.telegramId;
    const meTg = BigInt(me);

    const body = (await request.json().catch(() => ({}))) as Body;
    const action = body.action;

    if (action === 'post') {
      const text = cleanText(body.body, LIMITS.body);
      const title = postTitle(body.title, text);
      const category = body.category;
      if (!title) return bad('Напиши, что нужно');
      if (!isCategory(category)) return bad('Выбери категорию');
      if (category === 'announce' && !viewer.isAdmin) return bad('Анонсы пишет только Саша');
      const images = await ownImages(body.images, me);
      if (!text && !images.length) return bad('Напиши, что нужно, или приложи картинки');

      const member = await ensureMember(me);
      const post = await prisma.forumPost.create({
        data: { authorTg: meTg, category, title, body: text, images, lastAuthorTg: meTg },
      });
      if (!viewer.isAdmin) await notifyNewPost(post, member.name);
      return NextResponse.json({ success: true, id: post.id });
    }

    if (action === 'comment') {
      const postId = String(body.postId || '');
      const text = cleanText(body.body, LIMITS.comment);
      const images = await ownImages(body.images, me);
      if (!text && !images.length) return bad('Пустой комментарий');
      const id = await addComment({ postId, parentId: body.parentId ? String(body.parentId) : null, me, text, images });
      if (!id) return bad('Ветка не найдена', 404);
      return NextResponse.json({ success: true, id });
    }

    if (action === 'delete') {
      const id = String(body.id || '');
      if (body.kind === 'post') {
        const post = await prisma.forumPost.findUnique({ where: { id } });
        if (!post || (post.authorTg !== meTg && !viewer.isAdmin)) return bad('Нельзя', 403);
        await prisma.forumPost.update({ where: { id }, data: { deleted: true } });
        return NextResponse.json({ success: true });
      }
      const comment = await prisma.forumComment.findUnique({ where: { id } });
      if (!comment || (comment.authorTg !== meTg && !viewer.isAdmin)) return bad('Нельзя', 403);
      await prisma.forumComment.update({ where: { id }, data: { deleted: true } });
      await recountPost(comment.postId);
      return NextResponse.json({ success: true });
    }

    if (action === 'like') {
      const res = await toggleLike({ kind: body.kind, id: String(body.id || ''), me, value: !!body.value });
      if (!res.ok) return bad(res.error);
      return NextResponse.json({ success: true, count: res.count, liked: res.liked });
    }

    if (action === 'pin') {
      if (!viewer.isAdmin) return bad('Нельзя', 403);
      await prisma.forumPost.update({ where: { id: String(body.id) }, data: { pinned: !!body.value } });
      return NextResponse.json({ success: true });
    }

    if (action === 'solve') {
      const post = await prisma.forumPost.findUnique({ where: { id: String(body.id) } });
      if (!post || (post.authorTg !== meTg && !viewer.isAdmin)) return bad('Нельзя', 403);
      await prisma.forumPost.update({ where: { id: post.id }, data: { solved: !!body.value } });
      return NextResponse.json({ success: true });
    }

    return bad('Неизвестное действие');
  } catch (error) {
    console.error('[forum] POST error:', error);
    return NextResponse.json({ success: false, error: 'Internal server error' }, { status: 500 });
  }
}

const LEADERS_TOP = 30;

/** Рейтинг: кто сколько написал за 30 дней и за всё время, без Саши. */
async function leaders(meTg: number, admins: Set<string>) {
  const since = new Date(Date.now() - 30 * 86400_000);
  const [all, month] = await Promise.all([loadPoints(), loadPoints({ since })]);
  const rank = (m: Map<string, number>) => [...m.entries()]
    .filter(([id, n]) => !admins.has(id) && n > 0)
    .sort((a, b) => b[1] - a[1]);
  const allRanked = rank(all);
  const monthRanked = rank(month);
  const top = (list: [string, number][]) => list.slice(0, LEADERS_TOP);
  const authors = await loadAuthors([...top(allRanked), ...top(monthRanked)].map(([id]) => BigInt(id)));
  const rows = (list: [string, number][]) => top(list).map(([id, points], i) => ({
    rank: i + 1, points, author: authors.get(id),
  }));

  const myId = String(meTg);
  const myPoints = all.get(myId) ?? 0;
  const idx = (list: [string, number][]) => {
    const i = list.findIndex(([id]) => id === myId);
    return i >= 0 ? i + 1 : null;
  };
  return {
    levels: LEVELS,
    all: rows(allRanked),
    month: rows(monthRanked),
    mine: admins.has(myId) ? null : {
      points: myPoints,
      monthPoints: month.get(myId) ?? 0,
      level: levelOf(myPoints),
      next: nextLevelAt(myPoints),
      rankAll: idx(allRanked),
      rankMonth: idx(monthRanked),
    },
  };
}

function bad(error: string, status = 400) {
  return NextResponse.json({ success: false, error }, { status });
}

/** После удаления комментария пересчитываем счётчик и «последнее слово». */
async function recountPost(postId: string) {
  const post = await prisma.forumPost.findUnique({ where: { id: postId } });
  if (!post) return;
  const alive = await prisma.forumComment.findMany({
    where: { postId, deleted: false },
    orderBy: { createdAt: 'desc' },
    select: { authorTg: true, createdAt: true },
  });
  await prisma.forumPost.update({
    where: { id: postId },
    data: {
      commentCount: alive.length,
      lastAuthorTg: alive[0]?.authorTg ?? post.authorTg,
      lastActivityAt: alive[0]?.createdAt ?? post.createdAt,
    },
  });
}
