// Уточняющие вопросы после интервью брони 360 (решение Саши 15.12.2026).
// Люди отвечают по минуте на вопрос, текстом ещё короче. Карте нужны факты,
// поэтому после восьмого ответа нейронка смотрит, где ответ тонкий, и задаёт
// до трёх вопросов. Храним под шагом -1 (как добивающие вопросы Саши),
// с пометкой rawText = AUTO_MARK, чтобы бот не принял их за вопрос Саши в чате.
import Anthropic from '@anthropic-ai/sdk';
import { prisma } from '@/lib/prisma';
import { notifyAdmin } from '@/lib/telegram';
import { B360_QUESTIONS } from '@/content/intake-360';

export const AUTO_MARK = 'auto360';
const MODEL = process.env.INTAKE_FOLLOWUP_MODEL || 'claude-sonnet-5-5';
const MAX_FOLLOWUPS = 3;

let client: Anthropic | null = null;
function anthropic(): Anthropic {
  if (!client) {
    const apiKey = (process.env.ANTHROPIC_API_KEY || '').trim();
    if (!apiKey) throw new Error('ANTHROPIC_API_KEY is not set');
    client = new Anthropic({ apiKey, timeout: 45_000, maxRetries: 1 });
  }
  return client;
}

const SYSTEM = `Ты помогаешь Саше Тойзу (личный бренд, контент в Instagram) собрать маршрутную карту ученика на 3 месяца. Человек забронировал место в программе «Личный бренд на 360» и ответил на 8 вопросов интервью. По ответам собирается карта: цель на 3 месяца цифрой, что продаёт и кому, где ломается путь от просмотра до денег, сколько времени реально вложит.

Твоя задача: найти, где ответ слишком тонкий, чтобы собрать карту, и задать до ${MAX_FOLLOWUPS} уточняющих вопросов. Если всё рассказано подробно, верни пустой список: лишние вопросы раздражают.

Что считается дырой:
- нет цифр там, где без них карта не собирается: цена продукта, сделок в месяц, цель через 3 месяца;
- ответ одной общей фразой («разобраться, как вести блог правильно», «хочу больше клиентов»);
- противоречие между ответами;
- не сказано, где теряются люди между просмотром и оплатой.

Как писать вопрос:
- один вопрос про одну вещь, опирается на то, что человек сказал («ты написала, что заявок из инсты ноль. а откуда пришла последняя покупка и за сколько?»);
- на «ты», простыми словами, как Саша пишет в телеграме: строчными буквами, без канцелярита;
- до 220 символов, без длинного тире;
- не спрашивай то, на что человек уже ответил, и то, что видно из его ника или ссылок;
- не советуй и не оценивай, только спрашивай.`;

const SCHEMA = {
  type: 'object',
  properties: { questions: { type: 'array', items: { type: 'string' } } },
  required: ['questions'],
  additionalProperties: false,
} as const;

type Row = { step: number; kind: string; rawText: string | null; transcript: string | null; extraQuestion: string | null };

function answersText(rows: Row[]): string {
  return B360_QUESTIONS.map((q, i) => {
    const own = rows.filter((r) => r.step === i && r.kind !== 'question');
    const txt = own.map((r) => (r.kind === 'voice' ? 'голосом: ' : '') + (r.transcript || r.rawText || '').trim()).filter(Boolean).join('\n');
    return `## ${i + 1}. ${q.title}\nвопрос: ${q.body}\nответ:\n${txt || '(нет ответа)'}`;
  }).join('\n\n');
}

/** Просит у модели уточнения. Пустой список = ответы подробные. */
export async function draftFollowups(intakeId: string): Promise<string[]> {
  const rows = await prisma.intakeAnswer.findMany({
    where: { intakeId, step: { gte: 0 } },
    orderBy: { createdAt: 'asc' },
    select: { step: true, kind: true, rawText: true, transcript: true, extraQuestion: true },
  });
  const res = await anthropic().messages.create({
    model: MODEL,
    max_tokens: 2000,
    output_config: { effort: 'low', format: { type: 'json_schema', schema: SCHEMA } },
    system: SYSTEM,
    messages: [{ role: 'user', content: `Ответы человека на интервью:\n\n${answersText(rows)}` }],
  });
  if (res.stop_reason === 'refusal') return [];
  const text = res.content
    .filter((b): b is Anthropic.TextBlock => b.type === 'text')
    .map((b) => b.text)
    .join('');
  const parsed = JSON.parse(text) as { questions?: unknown };
  const qs = Array.isArray(parsed.questions) ? parsed.questions : [];
  return qs
    .map((q) => String(q).replace(/\s*\u2014\s*/g, ', ').trim())
    .filter((q) => q.length > 5)
    .map((q) => q.slice(0, 400))
    .slice(0, MAX_FOLLOWUPS);
}

/** Создаёт уточнения в базе. Возвращает их тексты. Уже созданные не дублирует. */
export async function createFollowups(intakeId: string): Promise<string[]> {
  const existing = await autoQuestions(intakeId);
  if (existing.length) return existing;
  const qs = await draftFollowups(intakeId);
  if (!qs.length) return [];
  const base = Date.now();
  await prisma.intakeAnswer.createMany({
    data: qs.map((q, i) => ({
      intakeId, step: -1, kind: 'question', extraQuestion: q, rawText: AUTO_MARK,
      createdAt: new Date(base + i),
    })),
  });
  return qs;
}

/** Все авто-уточнения по порядку. */
export async function autoQuestions(intakeId: string): Promise<string[]> {
  const rows = await prisma.intakeAnswer.findMany({
    where: { intakeId, step: -1, kind: 'question', rawText: AUTO_MARK },
    orderBy: { createdAt: 'asc' },
    select: { extraQuestion: true },
  });
  return rows.map((r) => r.extraQuestion || '').filter(Boolean);
}

/** Уточнения и какие из них уже отвечены (по индексу). */
export async function followupState(intakeId: string): Promise<{ questions: string[]; answered: number[] }> {
  const questions = await autoQuestions(intakeId);
  if (!questions.length) return { questions, answered: [] };
  const ans = await prisma.intakeAnswer.findMany({
    where: { intakeId, step: -1, kind: { not: 'question' }, extraQuestion: { in: questions } },
    select: { extraQuestion: true },
  });
  const got = new Set(ans.map((a) => a.extraQuestion));
  return { questions, answered: questions.map((q, i) => (got.has(q) ? i : -1)).filter((i) => i >= 0) };
}


/** Уточнения отвечены человеком, у которого интервью было закрыто раньше: сказать Саше. */
export async function notifyFollowupsDone(intake: { id: string; username: string | null; firstName: string | null }): Promise<void> {
  const who = intake.username ? '@' + intake.username : intake.firstName || 'без имени';
  await notifyAdmin(`📋 <b>Уточнения к интервью 360</b>\n\n${who} ответил на уточняющие вопросы, они уже в досье.`)
    .catch((e) => console.error('[intake360] notify followups failed', e));
}
