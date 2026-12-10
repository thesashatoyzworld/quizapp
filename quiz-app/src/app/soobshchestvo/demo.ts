// Демо онбординга сообщества: /soobshchestvo?demo=1
//
// Подменяет сервер в браузере: человек проходит путь новенького целиком, а в
// базу ничего не пишется. Перезагрузка страницы = начать заново.
// Тексты здесь те же, что поедут в настоящий онбординг, утверждаем на демо.

export const DEMO = typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('demo') === '1';

export const INTRO_TITLE = 'Кто ты, воин? 👋';
export const INTRO_BODY = 'С этой ветки начинает каждый. Напиши о себе в трёх строках:\n\n'
  + '1. Кто ты и чем занимаешься\n2. Где ты сейчас: подписчики, деньги, что уже пробовал\n3. Чего хочешь за 12 недель\n\n'
  + 'Я отвечу каждому.';
export const INTRO_TEMPLATE = '1. Кто я: \n2. Где сейчас: \n3. Чего хочу за 12 недель: ';
export const AUTO_REPLY = (name: string) => `Привет${name ? `, ${name}` : ''}! Рад, что ты с нами 🤝\n\n`
  + 'Так выглядят ответы: когда тебе пишут, загорается 🔔 наверху раздела. Если ты не в кабинете, придёт одно сообщение в бот.\n\n'
  + 'Следующий шаг: задай свой первый вопрос по контенту отдельной веткой. Кнопка «Создать ветку» в начале ленты.';

type Author = { id: string; name: string; username: null; isAdmin: boolean; level: number };
type P = { id: string; category: string; title: string; body: string; author: Author; pinned: boolean; createdAt: number };
type C = { id: string; postId: string; parentId: string | null; author: Author; body: string; createdAt: number };
type N = { id: string; kind: 'comment' | 'reply'; postId: string; commentId: string; excerpt: string; read: boolean; createdAt: number; actor: Author };

const SASHA: Author = { id: '788334680', name: 'SASHA TOYZ', username: null, isAdmin: true, level: 0 };
const OLGA: Author = { id: 'd-olga', name: 'Ольга', username: null, isAdmin: false, level: 1 };
const IGOR: Author = { id: 'd-igor', name: 'Игорь', username: null, isAdmin: false, level: 1 };
const ME: Author = { id: 'demo', name: 'Ты', username: null, isAdmin: false, level: 1 };

const min = 60_000;
const t0 = Date.now();
let seq = 0;
const uid = () => `00000000-0000-4000-8000-${String(++seq).padStart(12, '0')}`;

const INTRO_ID = uid();
const state = {
  posts: [
    { id: INTRO_ID, category: 'announce', title: INTRO_TITLE, body: INTRO_BODY, author: SASHA, pinned: true, createdAt: t0 - 9 * 1440 * min },
    { id: uid(), category: 'question', title: 'Как выбрать заход, если снял три дубля?', body: 'Снял рилс в трёх вариантах начала, все кажутся норм. По какому признаку выбирать, какой выкладывать?', author: OLGA, pinned: false, createdAt: t0 - 5 * 60 * min },
    { id: uid(), category: 'question', title: 'Сколько рилсов в неделю тянуть одному?', body: 'Работаю и снимаю сам. Сейчас выходит 2 в неделю, этого хватит или надо 5?', author: IGOR, pinned: false, createdAt: t0 - 26 * 60 * min },
  ] as P[],
  comments: [] as C[],
  notifs: [] as N[],
  steps: { intro: false, notifSeen: false, ownPost: false, openedOther: false, answeredOther: false },
};
state.comments.push(
  { id: uid(), postId: INTRO_ID, parentId: null, author: OLGA, body: '1. Кто я: психолог, работаю с тревогой\n2. Где сейчас: 1 200 подписчиков, клиенты по сарафану\n3. Чего хочу за 12 недель: 5 клиентов из инсты в месяц', createdAt: t0 - 2 * 1440 * min },
  { id: uid(), postId: INTRO_ID, parentId: null, author: IGOR, body: '1. Кто я: фитнес-тренер\n2. Где сейчас: 400 подписчиков, веду 6 человек офлайн\n3. Чего хочу за 12 недель: запустить онлайн-ведение', createdAt: t0 - 1440 * min },
);

function step(): number {
  const s = state.steps;
  if (!s.intro) return 2;
  if (!s.notifSeen) return 3;
  if (!s.ownPost) return 4;
  if (!s.openedOther) return 5;
  if (!s.answeredOther) return 6;
  return 7;
}

const iso = (t: number) => new Date(t).toISOString();
const unread = () => state.notifs.filter((n) => !n.read).length;
const isOther = (p: P) => p.id !== INTRO_ID && p.author.id !== ME.id;

function json(data: unknown) { return Promise.resolve(data); }

function feed(q = '') {
  const needle = q.trim().toLowerCase();
  const hit = (p: P) => !needle || p.title.toLowerCase().includes(needle) || p.body.toLowerCase().includes(needle)
    || state.comments.some((c) => c.postId === p.id && c.body.toLowerCase().includes(needle));
  const posts = [...state.posts].filter(hit).sort((a, b) => (Number(b.pinned) - Number(a.pinned)) || last(b) - last(a));
  return {
    success: true, identified: true, allowed: true, me: { id: ME.id, isAdmin: false }, unread: unread(),
    onboarding: { step: step(), introId: INTRO_ID },
    posts: posts.map((p) => {
      const cs = state.comments.filter((c) => c.postId === p.id);
      const repliers: Author[] = [];
      for (const c of [...cs].reverse()) if (repliers.length < 4 && !repliers.some((r) => r.id === c.author.id)) repliers.push(c.author);
      return {
        id: p.id, category: p.category, title: p.title, excerpt: p.body.replace(/\s+/g, ' ').slice(0, 220),
        images: [], imageCount: 0, pinned: p.pinned, solved: false, commentCount: cs.length,
        createdAt: iso(p.createdAt), lastActivityAt: iso(last(p)), waiting: false, author: p.author, repliers,
        likeCount: 0, liked: false,
      };
    }),
  };
}

function last(p: P) {
  return Math.max(p.createdAt, ...state.comments.filter((c) => c.postId === p.id).map((c) => c.createdAt));
}

function thread(id: string) {
  const p = state.posts.find((x) => x.id === id);
  if (!p) return { success: false };
  if (isOther(p) && state.steps.ownPost) state.steps.openedOther = true;
  // Открыл ветку с ответом — уведомления по ней прочитаны. Увидел ответ на
  // знакомство прямо в ветке — шаг «получить ответ» пройден, гонять через 🔔 не надо.
  const mine = state.notifs.filter((n) => n.postId === id);
  if (mine.length) {
    mine.forEach((n) => { n.read = true; });
    if (id === INTRO_ID && state.steps.intro) state.steps.notifSeen = true;
  }
  const cs = state.comments.filter((c) => c.postId === id);
  return {
    success: true, identified: true, allowed: true, me: { id: ME.id, isAdmin: false },
    post: {
      id: p.id, category: p.category, title: p.title, body: p.body, images: [], pinned: p.pinned, solved: false,
      createdAt: iso(p.createdAt), commentCount: cs.length, waiting: false, author: p.author, likeCount: 0, liked: false,
    },
    comments: cs.map((c) => ({
      id: c.id, parentId: c.parentId, createdAt: iso(c.createdAt), deleted: false, body: c.body, images: [],
      author: c.author, likeCount: 0, liked: false,
    })),
  };
}

function notifs() {
  const items = [...state.notifs].sort((a, b) => b.createdAt - a.createdAt).map((n) => ({
    ...n, createdAt: iso(n.createdAt), commentId: n.commentId,
    postTitle: state.posts.find((p) => p.id === n.postId)?.title ?? '',
  }));
  state.notifs.forEach((n) => { n.read = true; });
  return { success: true, identified: true, allowed: true, me: { id: ME.id, isAdmin: false }, items };
}

function comment(b: Record<string, unknown>) {
  const postId = String(b.postId || '');
  const p = state.posts.find((x) => x.id === postId);
  const text = String(b.body || '').trim();
  if (!p || !text) return { success: false, error: 'Пустой комментарий' };
  const parent = b.parentId ? state.comments.find((c) => c.id === b.parentId) : null;
  const c: C = { id: uid(), postId, parentId: parent ? (parent.parentId ?? parent.id) : null, author: ME, body: text, createdAt: Date.now() };
  state.comments.push(c);

  // Первое сообщение человека в «Кто ты, воин?» — автоответ от Саши через пару секунд.
  if (postId === INTRO_ID && !state.steps.intro) {
    state.steps.intro = true;
    setTimeout(() => {
      const r: C = { id: uid(), postId, parentId: c.id, author: SASHA, body: AUTO_REPLY(''), createdAt: Date.now() };
      state.comments.push(r);
      state.notifs.push({ id: uid(), kind: 'reply', postId, commentId: r.id, excerpt: r.body.slice(0, 160), read: false, createdAt: Date.now(), actor: SASHA });
    }, 3500);
  }
  if (isOther(p) && state.steps.openedOther) state.steps.answeredOther = true;
  return { success: true, id: c.id };
}

function post(b: Record<string, unknown>) {
  const text = String(b.body || '').trim();
  if (!text) return { success: false, error: 'Напиши, что нужно' };
  const first = text.split('\n').find((l) => l.trim()) ?? '';
  const title = String(b.title || '').trim() || (first.length > 80 ? `${first.slice(0, 79)}…` : first);
  const p: P = { id: uid(), category: String(b.category || 'question'), title, body: text, author: ME, pinned: false, createdAt: Date.now() };
  state.posts.push(p);
  if (state.steps.notifSeen) state.steps.ownPost = true;
  return { success: true, id: p.id };
}

/** Подмена fetch для /api/cabinet/forum в демо. */
export function demoApi(path: string, init?: RequestInit): Promise<unknown> {
  const u = new URL(path, 'https://x');
  if (u.pathname !== '/api/cabinet/forum') return json({ success: false });
  if (!init || !init.method || init.method === 'GET') {
    if (u.searchParams.get('view') === 'notif') return json(notifs());
    const id = u.searchParams.get('post');
    if (id) return json(thread(id));
    return json(feed(u.searchParams.get('q') || ''));
  }
  const b = JSON.parse(String(init.body || '{}')) as Record<string, unknown>;
  if (b.action === 'comment') return json(comment(b));
  if (b.action === 'post') return json(post(b));
  return json({ success: false, error: 'В демо это не работает' });
}
