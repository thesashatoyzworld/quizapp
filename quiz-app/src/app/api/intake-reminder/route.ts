import { NextRequest, NextResponse } from 'next/server';
import { Receiver } from '@upstash/qstash';
import { prisma } from '@/lib/prisma';
import { sendBotMessage } from '@/lib/telegram';
import { intakeTotal } from '@/lib/intake';

const receiver = new Receiver({
  currentSigningKey: process.env.QSTASH_CURRENT_SIGNING_KEY || '',
  nextSigningKey: process.env.QSTASH_NEXT_SIGNING_KEY || '',
});

// Одно напоминание по недособранной анкете. Второго нет.
export async function POST(request: NextRequest) {
  const signature = request.headers.get('upstash-signature');
  if (!signature) return NextResponse.json({ error: 'Missing signature' }, { status: 401 });

  const body = await request.text();
  const valid = await receiver
    .verify({ signature, body, url: `${process.env.NEXT_PUBLIC_WEBAPP_URL}/api/intake-reminder` })
    .catch(() => false);
  if (!valid) return NextResponse.json({ error: 'Invalid signature' }, { status: 401 });

  const { intakeId } = JSON.parse(body) as { intakeId: string };
  const intake = await prisma.intake.findUnique({ where: { id: intakeId } });

  if (!intake) return NextResponse.json({ ok: true, skipped: 'not found' });
  if (intake.status === 'done') return NextResponse.json({ ok: true, skipped: 'done' });
  if (intake.remindedAt) return NextResponse.json({ ok: true, skipped: 'already reminded' });
  // Бронь 360: приглашение (через 2 дня) и напоминание шлёт цепочка брони (lib/bron360), интервью в кабинете.
  // Это общее напоминание пришло бы через сутки после оплаты, раньше самого приглашения.
  if (intake.track === '360') return NextResponse.json({ ok: true, skipped: 'bron360 chain reminds itself' });
  // Ссылка выдана вслепую и по ней ещё не переходили: писать некому.
  if (intake.telegramId === null) return NextResponse.json({ ok: true, skipped: 'not claimed yet' });

  // Сколько вопросов осталось, считаем по анкете этого человека: у трека t2
  // их шесть, у t3 одиннадцать, а у личной анкеты своё число. Общая константа
  // тарифа 3 обещала бы «осталось 10» тому, кому осталось 5.
  const left = Math.max(intakeTotal(intake) - intake.currentStep, 0);
  const text =
    intake.status === 'in_progress'
      ? `мы остановились на вопросе ${intake.currentStep + 1}, осталось ${left}. продолжим? /anketa`
      : intake.track === '360'
        ? 'напоминаю про вопросы для твоей карты к 19 января. начать: /anketa'
        : 'напоминаю про анкету до нашего созвона. начать: /anketa';

  await sendBotMessage(Number(intake.telegramId), text, undefined, 'Markdown', 'intake-reminder');
  await prisma.intake.update({ where: { id: intakeId }, data: { remindedAt: new Date() } });

  return NextResponse.json({ ok: true, reminded: intakeId });
}
