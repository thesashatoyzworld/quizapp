import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { verifiedViewer } from '@/lib/reels/store';
import { finishIntake } from '@/lib/intake';
import { transcribeAudio } from '@/lib/transcribe';
import {
  B360_QUESTIONS, B360_TOTAL, B360_EXTRAS, B360_EXTRA_PREFIX, B360_PREAMBLE, B360_TEXTS,
} from '@/content/intake-360';

// Интервью брони 360 в кабинете (страница /intervyu). Пишет в те же intakes / intake_answers,
// что и бот, поэтому досье в админке и сборка карты не меняются.
// Статус анкеты остаётся 'invited', пока человек не дошёл до конца: со статусом 'in_progress'
// бот начал бы складывать в анкету всё, что человек пишет в чат.

export const runtime = 'nodejs';
export const maxDuration = 120;

const MAX_AUDIO_BYTES = 4 * 1024 * 1024; // предел тела запроса на Vercel 4.5 МБ
const MAX_TEXT = 6000;

const fail = (status: number, error: string) => NextResponse.json({ ok: false, error }, { status });

async function load(tg: number) {
  const intake = await prisma.intake.findUnique({ where: { telegramId: BigInt(tg) } });
  if (!intake || intake.track !== '360') return null;
  return intake;
}

function questions() {
  return B360_QUESTIONS.map((q, i) => ({ title: q.title, body: q.body, extra: B360_EXTRAS[i] ?? null }));
}

export async function GET(request: NextRequest) {
  const tg = verifiedViewer(request);
  if (!tg) return fail(401, 'Открой интервью из бота, чтобы я понял, кто ты.');
  const intake = await load(tg);
  if (!intake) return NextResponse.json({ ok: true, state: 'noaccess', text: B360_TEXTS.noAccess });

  const preamble = B360_PREAMBLE.replace('{n}', String(B360_TOTAL));
  if (intake.status === 'done') return NextResponse.json({ ok: true, state: 'done', preamble });

  const answers = await prisma.intakeAnswer.findMany({
    where: { intakeId: intake.id, step: { gte: 0 } },
    select: { step: true },
  });
  const answered = Array.from(new Set<number>(answers.map((a: { step: number }) => a.step))).sort((a, b) => a - b);
  return NextResponse.json({
    ok: true,
    state: 'open',
    preamble,
    questions: questions(),
    step: Math.min(intake.currentStep, B360_TOTAL - 1),
    answered,
    name: intake.firstName,
  });
}

/**
 * Ответ на один вопрос: голос (audio), текст и/или короткий ответ (extra).
 * Голос расшифровываем сразу: не вышло, человеку ошибка и можно ответить текстом,
 * потому что сам файл мы не храним (у бота это telegram file_id, здесь его нет).
 */
export async function POST(request: NextRequest) {
  const tg = verifiedViewer(request);
  if (!tg) return fail(401, 'Открой интервью из бота, чтобы я понял, кто ты.');
  const intake = await load(tg);
  if (!intake) return fail(403, B360_TEXTS.noAccess);
  if (intake.status === 'done') return NextResponse.json({ ok: true, done: true });

  let form: FormData;
  try { form = await request.formData(); } catch { return fail(400, 'Не получилось отправить, попробуй ещё раз.'); }

  const step = Number(form.get('step'));
  if (!Number.isInteger(step) || step < 0 || step >= B360_TOTAL) return fail(400, 'Не тот вопрос, обнови страницу.');
  if (step > intake.currentStep) return fail(409, 'Сначала ответь на предыдущий вопрос.');

  const text = String(form.get('text') || '').trim().slice(0, MAX_TEXT);
  const extraRaw = String(form.get('extra') || '').trim().slice(0, 200);
  const durationSec = Math.round(Number(form.get('duration')) || 0) || null;
  const audio = form.get('audio');

  const extra = B360_EXTRAS[step];
  if (extra && !extraRaw) return fail(400, extra.kind === 'nick' ? 'Напиши ник в инстаграме.' : 'Выбери вариант кнопкой.');
  if (extra?.kind === 'choice' && !extra.options.includes(extraRaw)) return fail(400, 'Выбери вариант кнопкой.');

  let transcript: string | null = null;
  if (audio && typeof audio !== 'string') {
    if (audio.size > MAX_AUDIO_BYTES) return fail(413, 'Голосовое слишком длинное. Запиши короче или раздели на два.');
    if (audio.size > 0) {
      const name = audio.type.includes('mp4') ? 'answer.m4a' : audio.type.includes('ogg') ? 'answer.ogg' : 'answer.webm';
      try {
        transcript = (await transcribeAudio(new Uint8Array(await audio.arrayBuffer()), name)).trim();
      } catch (e) {
        console.error('[intake360] transcribe failed', tg, step, e);
        return fail(502, 'Не получилось расшифровать голосовое. Запиши ещё раз или ответь текстом.');
      }
      if (!transcript) return fail(422, 'В записи не слышно слов. Проверь микрофон и запиши ещё раз.');
    }
  }

  if (!transcript && !text) return fail(400, 'Ответь голосом или текстом. «Не знаю» тоже ответ.');

  const rows: { kind: string; rawText?: string | null; transcript?: string | null; transcriptStatus?: string | null; durationSec?: number | null }[] = [];
  if (transcript) rows.push({ kind: 'voice', transcript, transcriptStatus: 'ok', durationSec });
  if (text) rows.push({ kind: 'text', rawText: text });
  if (extra) {
    const value = extra.kind === 'nick' ? (extraRaw.startsWith('@') ? extraRaw : '@' + extraRaw) : extraRaw;
    rows.push({ kind: 'text', rawText: `${B360_EXTRA_PREFIX[extra.key]}: ${value}` });
  }

  // Повторный ответ на тот же вопрос (вернулся назад) заменяет прежний.
  await prisma.$transaction([
    prisma.intakeAnswer.deleteMany({ where: { intakeId: intake.id, step } }),
    prisma.intakeAnswer.createMany({ data: rows.map((r) => ({ intakeId: intake.id, step, ...r })) }),
  ]);

  const next = step + 1;
  if (next >= B360_TOTAL) {
    const done = await prisma.intake.update({
      where: { id: intake.id },
      data: { currentStep: next, startedAt: intake.startedAt ?? new Date() },
    });
    await finishIntake(done, tg);
    return NextResponse.json({ ok: true, done: true });
  }

  if (next > intake.currentStep || !intake.startedAt) {
    await prisma.intake.update({
      where: { id: intake.id },
      data: { currentStep: Math.max(next, intake.currentStep), startedAt: intake.startedAt ?? new Date() },
    });
  }
  return NextResponse.json({ ok: true, step: Math.max(next, intake.currentStep) });
}
