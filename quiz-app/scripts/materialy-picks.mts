// «Начни с этого» в /materialy: ключевые слова собирают ~15 основных
// материалов целиком (уроки курса, «Формула», воркшопы, промпты, приложения;
// созвоны и разборы сюда не идут, они вспомогательные), плюс всегда материалы
// из ссылок задач недели. Нейронка выбирает 1-2 под шаг и задачи этой недели
// и пишет к каждому строку «зачем тебе это». Считаем один раз на смену
// шага/задач (отпечаток запроса), не на каждый показ страницы.
//
// Нейронка: локальный claude CLI по подписке. ANTHROPIC_API_KEY из .env.local
// в процесс claude не передаём: с ним CLI списывает платный API.
//
//   node --env-file=.env.local node_modules/.bin/tsx --tsconfig tsconfig.json scripts/materialy-picks.mts [--only <slug|telegramId>] [--force] [--dry] [--eval <file>]
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { prisma } from '@/lib/prisma';
import { tiersForTelegram } from '@/lib/kb/tier';
import { mainCandidates, openFor, type MainCandidate } from '@/lib/materialy/catalog';
import { NEED_INCLUDE, linkedIds, needOf, queryHash, type Pick } from '@/lib/materialy/need';

const MODEL = 'sonnet';
const CONCURRENCY = 2;

const argv = process.argv.slice(2);
const flag = (f: string) => argv.includes(f);
const only = argv.includes('--only') ? argv[argv.indexOf('--only') + 1] : null;
const force = flag('--force');
// --all-open: как будто открыто всё (оценка для тех, у кого доступ кончился); только с --dry.
const allOpen = flag('--all-open');
const dry = flag('--dry') || allOpen;

/** Окружение claude без ключей API: только подписка. */
function cliEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  delete env.ANTHROPIC_API_KEY;
  delete env.ANTHROPIC_AUTH_TOKEN;
  return env;
}

function authMethod(): string {
  const r = spawnSync(process.env.CLAUDE_BIN || 'claude', ['auth', 'status'], { env: cliEnv(), encoding: 'utf8' });
  try { return JSON.parse(r.stdout).authMethod ?? 'unknown'; } catch { return `unknown (${r.stdout.slice(0, 80)})`; }
}

function claude(prompt: string): Promise<{ text: string; ms: number }> {
  const cwd = mkdtempSync(join(tmpdir(), 'mpick-'));
  const t0 = Date.now();
  const args = ['-p', '--model', MODEL, '--output-format', 'json', '--tools', '', '--strict-mcp-config',
    '--setting-sources', '', '--no-session-persistence'];
  return new Promise((ok, bad) => {
    const ch = spawn(process.env.CLAUDE_BIN || 'claude', args, { cwd, env: cliEnv() });
    let out = ''; let err = '';
    ch.stdout.on('data', (d) => { out += d; });
    ch.stderr.on('data', (d) => { err += d; });
    ch.on('error', bad);
    ch.on('close', (code) => {
      if (code !== 0) return bad(new Error(`claude ${code}: ${err.slice(0, 300)}`));
      try {
        const j = JSON.parse(out);
        if (j.is_error) return bad(new Error(`claude error: ${String(j.result).slice(0, 300)}`));
        ok({ text: String(j.result ?? ''), ms: Date.now() - t0 });
      } catch (e) { bad(new Error(`bad json from claude: ${out.slice(0, 200)}`)); }
    });
    ch.stdin.end(prompt);
  });
}

function promptFor(p: {
  name: string; step: string; stepEvidence: string; tasks: { title: string; why: string | null }[]; cands: MainCandidate[];
}): string {
  const tasks = p.tasks.map((t) => `- ${t.title}${t.why ? `\n  зачем: ${t.why}` : ''}`).join('\n') || '- (задач на неделю нет)';
  const list = p.cands.map((c, i) => [
    `[${i + 1}] ${c.kind} «${c.title}»${c.linked ? ' (на него ссылается задача недели)' : ''}`,
    `О чём: ${c.note || '(нет подписи)'}`,
    c.headings ? `Блоки: ${c.headings}` : '',
    c.snippet ? `Кусок по словам задачи: ${c.snippet}` : '',
  ].filter(Boolean).join('\n')).join('\n\n');
  return `Ты помогаешь ученику Саши Тойза (курс про личный бренд и контент «360») выбрать, с чего начать на этой неделе в кабинете материалов.

Ученик: ${p.name}
Текущая ступень карты: ${p.step || '(не указана)'}${p.stepEvidence ? `\nЧем подтверждается ступень: ${p.stepEvidence}` : ''}
Задачи этой недели:
${tasks}

Ниже ${p.cands.length} основных материалов кабинета целиком: уроки курса «Новый уровень контента», «Формула вирусного контента», воркшопы, промпты, приложения. Их нашли по совпадению слов, поэтому часть мимо.

${list}

Выбери 1-2 материала, которые человек откроет первыми, чтобы сделать задачи этой недели и продвинуться по ступени. Правила:
- Материал целиком должен быть про то, что ему сейчас делать (метод, шаги, инструмент), а не упоминать тему мимоходом.
- Материал, на который ссылается задача недели, бери, если он правда про эту задачу.
- Отбрасывай случайные совпадения слов и материалы про другой этап (например, монтаж, когда задача собрать оффер).
- Два материала должны дополнять друг друга, а не повторять. Если хорошо подходит только один, верни один. Если ни один не помогает, верни [].

Для каждого напиши why: одна строка к ученику на «ты», до 90 знаков, по-русски, простыми словами: что он отсюда возьмёт для своей задачи. Без длинного тире, без кавычек-ёлочек вокруг строки, без слов «этот материал», «данный урок». Не пересказывай название.

Ответ: только JSON-массив без пояснений и без markdown, например:
[{"n": 3, "why": "Тут оффер собирается по шагам: обещание, путь, цена. Собери свой так же"}]`;
}

function parsePicks(text: string, n: number): { n: number; why: string }[] {
  const m = text.match(/\[[\s\S]*\]/);
  if (!m) throw new Error(`no JSON array: ${text.slice(0, 200)}`);
  const arr = JSON.parse(m[0]) as { n: unknown; why: unknown }[];
  if (!Array.isArray(arr)) throw new Error('not an array');
  const out: { n: number; why: string }[] = [];
  for (const x of arr) {
    const k = Number(x?.n);
    if (!Number.isInteger(k) || k < 1 || k > n || out.some((o) => o.n === k)) continue;
    let why = String(x?.why ?? '').replace(/[—–]/g, ',').replace(/[«»]/g, '').replace(/\s+/g, ' ').trim();
    if (!why) continue;
    if (why.length > 100) why = `${why.slice(0, 97).replace(/\s\S*$/, '')}…`;
    out.push({ n: k, why });
  }
  return out.slice(0, 2);
}

const roadmaps = await prisma.roadmap.findMany({
  where: { clientVisible: true, archived: false, telegramId: { not: null } },
  include: NEED_INCLUDE,
  orderBy: { slug: 'asc' },
});
const list = roadmaps.filter((r) => !only || r.slug === only || String(r.telegramId) === only);
const auth = authMethod();
console.log(`maps: ${list.length} · model: ${MODEL} · claude auth: ${auth} · ANTHROPIC_API_KEY passed to claude: no${dry ? ' · DRY' : ''}`);
if (!dry && auth !== 'claude.ai') {
  console.error('claude CLI is not on the subscription (claude.ai); stopping so the API is not billed.');
  process.exit(1);
}

const started = Date.now();
let done = 0; let skipped = 0; let failed = 0;
// --eval <файл>: записать шаг, задачи и подбор по каждому человеку для проверки глазами.
const evalPath = argv.includes('--eval') ? argv[argv.indexOf('--eval') + 1] : null;
const evalOut: string[] | null = evalPath ? [] : null;

async function one(r: (typeof list)[number]): Promise<void> {
  const tid = r.telegramId!;
  const base = needOf(r);
  if (!base.query) { console.log(`- ${r.slug}: нет шага и задач`); skipped++; return; }
  const tiers = await tiersForTelegram(Number(tid));
  const hash = queryHash(base.query, tiers);
  const row = await prisma.materialyPick.findUnique({ where: { telegramId: tid } });
  if (row && row.queryHash === hash && !force) { console.log(`= ${r.slug}: без изменений`); skipped++; return; }

  const name = r.clientName;
  const linked = linkedIds(base.now);
  const cands = mainCandidates(base.query, (m) => allOpen || openFor(m, tiers), 15, linked);
  const picks: Pick[] = [];
  let ms = 0;
  if (cands.length) {
    const prompt = promptFor({
      name, step: base.step?.title ?? '', stepEvidence: base.step?.evidence ?? '',
      tasks: base.now.map((t) => ({ title: t.title, why: t.why })), cands,
    });
    let chosen: { n: number; why: string }[] | null = null;
    for (let attempt = 1; attempt <= 2 && !chosen; attempt++) {
      try {
        const res = await claude(prompt);
        ms += res.ms;
        chosen = parsePicks(res.text, cands.length);
      } catch (e) {
        console.error(`! ${r.slug} attempt ${attempt}: ${(e as Error).message}`);
      }
    }
    if (!chosen) { failed++; return; }
    for (const c of chosen) picks.push({ id: cands[c.n - 1].id, why: c.why });
  }

  console.log(`\n+ ${r.slug} (${tid}) · доступ ${JSON.stringify(tiers)} · ${cands.length} кандидатов (${linked.length} из ссылок) · ${(ms / 1000).toFixed(1)}s\n  шаг: ${base.step?.title ?? ''}\n  неделя: ${base.now.map((t) => t.title).join(' | ')}`);
  for (const p of picks) console.log(`  → ${p.id} · ${p.why}`);
  if (!picks.length) console.log('  (ничего не подошло)');
  if (evalOut) {
    evalOut.push([
      `## ${r.slug} (${name})`,
      `шаг: ${base.step?.title ?? '(нет)'}`,
      `неделя: ${base.now.map((t) => t.title).join(' | ') || '(нет задач)'}`,
      `кандидаты: ${cands.map((c) => `${c.id}${c.linked ? '*' : ''}`).join(', ')}`,
      ...(picks.length ? picks.map((p) => `→ ${p.id} · ${p.why}`) : ['→ (ничего)']),
    ].join('\n'));
  }

  if (!dry) {
    await prisma.materialyPick.upsert({
      where: { telegramId: tid },
      create: { telegramId: tid, queryHash: hash, query: base.query, picks: picks as object[], model: MODEL },
      update: { queryHash: hash, query: base.query, picks: picks as object[], model: MODEL, updatedAt: new Date() },
    });
  }
  done++;
}

const queue = [...list];
await Promise.all(Array.from({ length: CONCURRENCY }, async () => {
  while (queue.length) await one(queue.shift()!);
}));

console.log(`\ndone ${done} · skipped ${skipped} · failed ${failed} · ${((Date.now() - started) / 1000).toFixed(0)}s`);
if (evalPath && evalOut) writeFileSync(evalPath, `${evalOut.join('\n\n')}\n`);
await prisma.$disconnect();
