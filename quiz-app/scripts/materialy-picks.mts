// «Про твой шаг» в /materialy: ключевые слова собирают ~25 кандидатов из всех
// записей, нейронка выбирает 3 куска, которые помогут сделать задачи этой
// недели, и пишет к каждому строку «почему это тебе». Считаем один раз на
// смену шага/задач (отпечаток запроса), не на каждый показ страницы.
//
// Нейронка: локальный claude CLI по подписке. ANTHROPIC_API_KEY из .env.local
// в процесс claude не передаём: с ним CLI списывает платный API.
//
//   node --env-file=.env.local node_modules/.bin/tsx --tsconfig tsconfig.json scripts/materialy-picks.mts [--only <slug|telegramId>] [--force] [--dry]
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { prisma } from '@/lib/prisma';
import { tiersForTelegram } from '@/lib/kb/tier';
import { candidates, openFor, pieceAt, type Candidate } from '@/lib/materialy/catalog';
import { NEED_INCLUDE, needOf, queryHash, type Pick } from '@/lib/materialy/need';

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
  name: string; step: string; stepEvidence: string; tasks: { title: string; why: string | null }[]; cands: Candidate[];
}): string {
  const tasks = p.tasks.map((t) => `- ${t.title}${t.why ? `\n  зачем: ${t.why}` : ''}`).join('\n') || '- (задач на неделю нет)';
  const list = p.cands.map((c, i) => `[${i + 1}] ${c.kind} «${c.materialTitle}»${c.t ? ` · ${c.t}` : ''}\n${c.text}`).join('\n\n');
  return `Ты помогаешь ученику Саши Тойза (курс про личный бренд и контент «360») найти в записях кабинета куски, которые помогут сделать задачи ЭТОЙ недели.

Ученик: ${p.name}
Текущая ступень карты: ${p.step || '(не указана)'}${p.stepEvidence ? `\nЧем подтверждается ступень: ${p.stepEvidence}` : ''}
Задачи этой недели:
${tasks}

Ниже ${p.cands.length} кусков из записей (уроки, разборы, групповые созвоны, воркшопы). Их нашли по совпадению слов, поэтому большинство мимо.

${list}

Выбери до 3 кусков, которые реально помогут сделать задачи этой недели. Правила:
- Лучше всего: кусок созвона, где разбирали самого ученика (${p.name}) именно по этой теме.
- Дальше: объяснение Саши, как делать то, что стоит в задаче (метод, шаги, пример текста).
- Чужая личная история подходит, только если это та же ситуация и из неё понятно, что делать.
- Отбрасывай случайные совпадения слов («облако» в смысле хостинга при задаче про облако смыслов, «папка» на компьютере и т.п.), общие слова о мотивации и куски, где тема упомянута мимоходом.
- Куски из разных материалов. Если подходят меньше трёх, верни меньше. Если ни один не помогает, верни [].

Для каждого выбранного напиши why: одна строка, обращаясь к ученику на «ты», до 90 знаков, по-русски, простыми словами, что именно он отсюда возьмёт для своей задачи. Без длинного тире, без кавычек-ёлочек вокруг всей строки, без слов «этот фрагмент». «Твой» пиши, только если кусок правда про самого ученика (его созвон, его оффер), чужой пример так не называй.

quote: первые 6-10 слов самого полезного места в этом куске, дословно, как в тексте (с него начнём показ и запись).

Ответ: только JSON-массив без пояснений и без markdown, например:
[{"n": 4, "why": "Тут Саша по шагам собирает оффер на консультацию, сделай так же", "quote": "Каждый этап формулируется через желание, а закрывается"}]`;
}

function parsePicks(text: string, n: number): { n: number; why: string; quote: string }[] {
  const m = text.match(/\[[\s\S]*\]/);
  if (!m) throw new Error(`no JSON array: ${text.slice(0, 200)}`);
  const arr = JSON.parse(m[0]) as { n: unknown; why: unknown; quote: unknown }[];
  if (!Array.isArray(arr)) throw new Error('not an array');
  const out: { n: number; why: string; quote: string }[] = [];
  for (const x of arr) {
    const k = Number(x?.n);
    if (!Number.isInteger(k) || k < 1 || k > n || out.some((o) => o.n === k)) continue;
    let why = String(x?.why ?? '').replace(/[—–]/g, ',').replace(/\s+/g, ' ').trim();
    if (why.length > 110) why = `${why.slice(0, 107).replace(/\s\S*$/, '')}…`;
    out.push({ n: k, why, quote: String(x?.quote ?? '') });
  }
  return out;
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
let done = 0; let skipped = 0; let failed = 0; let quoteMiss = 0;

async function one(r: (typeof list)[number]): Promise<void> {
  const tid = r.telegramId!;
  const base = needOf(r);
  if (!base.query) { console.log(`- ${r.slug}: нет шага и задач`); skipped++; return; }
  const tiers = await tiersForTelegram(Number(tid));
  const hash = queryHash(base.query, tiers);
  const row = await prisma.materialyPick.findUnique({ where: { telegramId: tid } });
  if (row && row.queryHash === hash && !force) { console.log(`= ${r.slug}: без изменений`); skipped++; return; }

  const name = r.clientName;
  const boost = [name.split(/\s+/)[0], r.username ?? ''].filter(Boolean);
  const cands = candidates(base.query, (m) => allOpen || openFor(m, tiers), 25, 3, boost);
  let picks: Pick[] = [];
  let ms = 0;
  if (cands.length) {
    const prompt = promptFor({
      name, step: base.step?.title ?? '', stepEvidence: base.step?.evidence ?? '',
      tasks: base.now.map((t) => ({ title: t.title, why: t.why })), cands,
    });
    let chosen: { n: number; why: string; quote: string }[] | null = null;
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
    const seen = new Set<string>();
    for (const c of chosen) {
      const cand = cands[c.n - 1];
      if (seen.has(cand.id) || picks.length >= 3) continue; // один кусок на материал: карточка показывает один
      seen.add(cand.id);
      const at = pieceAt(cand.chunk, c.quote);
      if (!at) quoteMiss++;
      const snip = at ?? { ...(cand.t !== undefined ? { t: cand.t, s: cand.s } : {}), text: cand.snip };
      picks.push({ id: cand.id, ...snip, why: c.why });
    }
  }

  console.log(`\n+ ${r.slug} (${tid}) · доступ ${JSON.stringify(tiers)} · ${cands.length} кандидатов · ${(ms / 1000).toFixed(1)}s\n  шаг: ${base.step?.title ?? ''}\n  неделя: ${base.now.map((t) => t.title).join(' | ')}`);
  for (const p of picks) console.log(`  → ${p.id} [${p.t ?? ''}] ${p.why}\n      ${p.text.slice(0, 150)}`);
  if (!picks.length) console.log('  (ничего не подошло)');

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

console.log(`\ndone ${done} · skipped ${skipped} · failed ${failed} · quote not found ${quoteMiss} · ${((Date.now() - started) / 1000).toFixed(0)}s`);
await prisma.$disconnect();
