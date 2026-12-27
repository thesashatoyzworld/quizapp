// Ветка «человек написал боту вопрос»: приём, лимиты, ответ, логи.
//
// Вызывается из telegram-webhook после анкеты тарифа 3 — если анкета
// сообщение не забрала, оно попадает сюда.

import { prisma } from '@/lib/prisma';
import { sendBotMessage, notifyAdmin } from '@/lib/telegram';
import { visibleTo } from './map';
import { tiersForTelegram } from './tier';
import { UNIQ_OWNER_TG, UNIQ_PERSON_EVENTS } from '@/lib/uniq/owner';
import { answerQuestion, usdOf, ZERO_USAGE, type KbUsage } from './answer';

const WEBAPP = (process.env.NEXT_PUBLIC_WEBAPP_URL || 'https://world.thesashatoyz.com').replace(/\/$/, '');
/** Библиотека воркшопов — отдельный проект на своём домене. */
const WORKSHOPS_HOST = 'https://kabinet.thesashatoyz.com';

/** Длиннее — просим сформулировать короче: это уже не вопрос, а история. */
const MAX_QUESTION = 500;
/** Больше двадцати вопросов в сутки — не человек учится, а кто-то жжёт токены. */
const MAX_PER_DAY = 20;

/** Похоже ли это на вопрос, а не на «спасибо» или пересланный файл. */
function looksLikeQuestion(text: string): boolean {
  const t = text.trim();
  if (t.length < 8) return false;
  if (/^(спасибо|спс|ок|окей|ага|да|нет|привет|здравствуйте|хорошо|понял|поняла)[!.…\s]*$/i.test(t)) return false;
  return true;
}

async function askedToday(telegramId: number): Promise<number> {
  const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
  return prisma.event.count({
    where: { type: 'kb_question', telegramId: BigInt(telegramId), createdAt: { gt: since } },
  });
}

// Индексная сигнатура нужна Prisma: колонка metadata это Json.
interface KbLog {
  [k: string]: string | number | boolean | undefined;
  question: string;
  tier: number;
  section?: string;
  slug?: string;
  answered?: boolean;
  /** токены вопроса и его цена в центах — иначе про расходы можно только гадать */
  tokIn?: number;
  tokCacheRead?: number;
  tokCacheWrite?: number;
  tokOut?: number;
  cents?: number;
}

/** Токены в поля лога: одной строкой, чтобы не размазывать по двум местам. */
function usageFields(u: KbUsage): Partial<KbLog> {
  return {
    tokIn: u.input,
    tokCacheRead: u.cacheRead,
    tokCacheWrite: u.cacheWrite,
    tokOut: u.output,
    cents: Math.round(usdOf(u) * 10_000) / 100,
  };
}

async function log(type: 'kb_question' | 'kb_gap', telegramId: number, metadata: KbLog) {
  try {
    await prisma.event.create({
      data: { type, telegramId: BigInt(telegramId), utmSource: 'kb', metadata },
    });
  } catch (e) {
    // Логи не должны ронять ответ человеку.
    console.error('[kb] log failed', e);
  }
}

export interface KbResult {
  handled: boolean;
}

export async function handleKbQuestion(params: {
  chatId: number;
  telegramId: number;
  text: string;
  /** Name for Sasha when the message is forwarded (people without the course). */
  from?: string;
}): Promise<KbResult> {
  const { chatId, telegramId } = params;
  const question = params.text.trim();

  if (!looksLikeQuestion(question)) return { handled: false };

  if (question.length > MAX_QUESTION) {
    await sendBotMessage(
      chatId,
      'Слишком длинный вопрос — я не пойму, что именно искать. Сформулируй короче, одним предложением.',
      undefined,
      null,
    );
    return { handled: true };
  }

  const tiers = await tiersForTelegram(telegramId);
  const entries = visibleTo(tiers);

  if (!entries.length) {
    // Not a student: most of them came for the free uniqualizer and write about it.
    // «No access to the course» read as a brush-off, so the message goes to Sasha instead.
    const today = await prisma.event.count({
      where: { type: 'bot_inbox', telegramId: BigInt(telegramId), createdAt: { gt: new Date(Date.now() - 24 * 60 * 60 * 1000) } },
    }).catch(() => 0);
    // A Уникализатор user (or a message about it) goes to Danya too: he runs it and answers via MCP uniq_reply.
    const uniq = /уник/i.test(question) || (await prisma.event.count({
      where: { telegramId: BigInt(telegramId), type: { in: UNIQ_PERSON_EVENTS } }, take: 1,
    }).catch(() => 0)) > 0;
    await prisma.event.create({
      data: { type: 'bot_inbox', telegramId: BigInt(telegramId), metadata: { text: question.slice(0, 2000), from: params.from || null, uniq } },
    }).catch((e) => console.error('[kb] inbox log failed', e));
    if (today < 5) {
      const who = `${params.from || 'id ' + telegramId} (id ${telegramId})`;
      await notifyAdmin(`💬 Написал в бота (без курса)\nОт: ${who}\n\n${question}`, { parseMode: null, disableLinkPreview: true });
      if (uniq) {
        await sendBotMessage(UNIQ_OWNER_TG, `💬 Уникализатор: написали в бота\nОт: ${who}\n\n${question}\n\nОтветить: uniq_reply, uid ${telegramId}`, undefined, null)
          .catch((e) => console.error('[kb] uniq owner notify failed', e));
      }
    }
    await sendBotMessage(
      chatId,
      today < 5
        ? 'Передал Саше, он прочитает. Если это про уникализатор, внизу него есть форма «Пожелания и баги», туда тоже можно.'
        : 'Сообщения сегодня уже у Саши, он прочитает.',
      { inline_keyboard: [[{ text: 'Открыть уникализатор', web_app: { url: 'https://world.thesashatoyz.com/uniq' } }]] },
      null,
    );
    return { handled: true };
  }

  if ((await askedToday(telegramId)) >= MAX_PER_DAY) {
    await sendBotMessage(
      chatId,
      'На сегодня хватит вопросов — возвращайся завтра. А пока лучше сделай то, что уже разобрали.',
      undefined,
      null,
    );
    return { handled: true };
  }

  // Два обращения к модели занимают 4-6 секунд: показываем, что ищем.
  await sendBotMessage(chatId, 'Ищу в материалах…', undefined, null);

  let answer;
  let usage: KbUsage = ZERO_USAGE;
  try {
    const res = await answerQuestion(question, entries);
    answer = res.answer;
    usage = res.usage;
  } catch (e) {
    console.error('[kb] answer failed', e);
    await sendBotMessage(chatId, 'Не смог посмотреть материалы, попробуй ещё раз через минуту.', undefined, null);
    return { handled: true };
  }

  if (!answer) {
    await log('kb_gap', telegramId, { question, tier: tiers.uroven ?? 0, ...usageFields(usage) });
    await sendBotMessage(
      chatId,
      'Этого в материалах нет. Спроси иначе или задай вопрос Саше на групповом созвоне.',
      undefined,
      null,
    );
    return { handled: true };
  }

  const where = answer.block ? `${answer.entry.title} → ${answer.block}` : answer.entry.title;
  const text = `${answer.text}\n\nЭто здесь: ${where}`;

  // Библиотека воркшопов живёт на своём домене и опознаёт человека по ?tg=,
  // поэтому туда ведёт обычная ссылка, а не мини-апп.
  // Курс, разборы и созвоны открывают материал сразу по ?open=<slug>.
  // В промптах, «Потоке» и «Формуле» открывать нечего — ведём в раздел.
  const button = answer.entry.external
    ? {
        text: 'Открыть воркшоп',
        url: `${WORKSHOPS_HOST}${answer.entry.path}?tg=${telegramId}`,
      }
    : {
        text: 'Открыть в кабинете',
        web_app: {
          url: ['kurs', 'razbory', 'sozvony', 'neyronki'].includes(answer.entry.section)
            ? `${WEBAPP}${answer.entry.path}?open=${encodeURIComponent(answer.entry.slug)}`
            : `${WEBAPP}${answer.entry.path}`,
        },
      };

  await sendBotMessage(chatId, text, { inline_keyboard: [[button]] }, null);

  await log('kb_question', telegramId, {
    question,
    section: answer.entry.section,
    slug: answer.entry.slug,
    tier: tiers.uroven ?? 0,
    answered: true,
    ...usageFields(usage),
  });

  return { handled: true };
}
