import { getAdminChatId } from '@/lib/notion';
import { logBotSent } from '@/lib/bot-sent-log';

// Re-export client-safe functions for backward compatibility
export { buildPaymentUrl, buildConnectorsPaymentUrl } from '@/lib/payment';
export type { ConnectorsTier } from '@/lib/payment';

const BOT_TOKEN = process.env.BOT_TOKEN;
const VIDEO_FILE_ID = process.env.FOLLOWUP_VIDEO_FILE_ID || '';

export { VIDEO_FILE_ID };

export async function sendTelegramMessage(
  chatId: number,
  text: string,
  paymentUrl: string,
): Promise<{ ok: boolean; blocked?: boolean }> {
  if (!BOT_TOKEN) return { ok: false };

  const url = `https://api.telegram.org/bot${BOT_TOKEN}/sendMessage`;
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: chatId,
        text,
        parse_mode: 'HTML',
        reply_markup: {
          inline_keyboard: [[
            { text: '\uD83D\uDCB3 Оплатить мастер-класс — 3 450₽', url: paymentUrl },
          ]],
        },
      }),
    });
    const data = await response.json();

    if (data.ok === false && data.error_code === 403) {
      return { ok: false, blocked: true };
    }

    return { ok: data.ok === true };
  } catch (error) {
    console.error(`Failed to send message to ${chatId}:`, error);
    return { ok: false };
  }
}

export async function sendTelegramVideo(
  chatId: number,
  videoFileId: string,
  caption: string,
  paymentUrl: string,
): Promise<{ ok: boolean; blocked?: boolean }> {
  if (!BOT_TOKEN || !videoFileId) {
    return sendTelegramMessage(chatId, caption, paymentUrl);
  }

  const videoUrl = `https://api.telegram.org/bot${BOT_TOKEN}/sendVideo`;
  try {
    const videoResponse = await fetch(videoUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: chatId,
        video: videoFileId,
      }),
    });
    const videoData = await videoResponse.json();

    if (videoData.ok === false && videoData.error_code === 403) {
      return { ok: false, blocked: true };
    }

    if (!videoData.ok) {
      return sendTelegramMessage(chatId, caption, paymentUrl);
    }
  } catch (error) {
    console.error(`Failed to send video to ${chatId}:`, error);
    return sendTelegramMessage(chatId, caption, paymentUrl);
  }

  return sendTelegramMessage(chatId, caption, paymentUrl);
}

/**
 * Обычное сообщение боту без кнопки оплаты.
 * sendTelegramMessage выше всегда лепит кнопку мастер-класса, для анкеты не годится.
 */
export async function sendBotMessage(
  chatId: number,
  text: string,
  replyMarkup?: object,
  // null = слать как есть. Нужно для сообщений с юзернеймами: подчёркивание
  // в «dariya_basinaa» Markdown понимает как курсив и роняет разметку.
  parseMode: 'Markdown' | 'HTML' | null = 'Markdown',
  // Клиенту от имени Саши: после отправки кладём в переписку (bot-sent-log),
  // иначе статус клиента считает, что мяч у Саши. Значение = кто отправил.
  logAs?: string,
): Promise<{ ok: boolean; blocked?: boolean; messageId?: number }> {
  if (!BOT_TOKEN) return { ok: false };

  try {
    const res = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: chatId,
        text,
        ...(parseMode ? { parse_mode: parseMode } : {}),
        ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
      }),
    });
    const data = await res.json();

    // 403 = человек не начинал диалог с ботом или заблокировал его.
    // Телеграм не даёт написать первым, это не наша ошибка.
    if (data.ok === false && data.error_code === 403) return { ok: false, blocked: true };

    const messageId: number | undefined = data.result?.message_id;
    if (data.ok === true && logAs) {
      await logBotSent({ chatId, messageId, text, by: logAs, parseMode });
    }

    return { ok: data.ok === true, messageId };
  } catch (error) {
    console.error(`sendBotMessage failed for ${chatId}:`, error);
    return { ok: false };
  }
}

/** Фото по ссылке с подписью (до 1024 символов) и кнопками. Ответ как у sendBotMessage. */
export async function sendBotPhoto(
  chatId: number,
  photoUrl: string,
  caption: string,
  replyMarkup?: object,
): Promise<{ ok: boolean; blocked?: boolean; messageId?: number }> {
  if (!BOT_TOKEN) return { ok: false };
  try {
    const res = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/sendPhoto`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: chatId, photo: photoUrl, caption, ...(replyMarkup ? { reply_markup: replyMarkup } : {}) }),
    });
    const data = await res.json();
    if (data.ok === false && data.error_code === 403) return { ok: false, blocked: true };
    // Телеграм не смог скачать картинку: шлём текстом, чтобы шаг не потерялся.
    if (data.ok !== true) return sendBotMessage(chatId, caption, replyMarkup, null);
    return { ok: true, messageId: data.result?.message_id };
  } catch (error) {
    console.error(`sendBotPhoto failed for ${chatId}:`, error);
    return { ok: false };
  }
}

/** Кружок или голосовое по file_id (записи Саши перед шагами цепочки). */
export async function sendBotMedia(
  chatId: number,
  kind: 'video_note' | 'voice',
  fileId: string,
): Promise<{ ok: boolean; blocked?: boolean; messageId?: number }> {
  if (!BOT_TOKEN || !fileId) return { ok: false };
  const method = kind === 'video_note' ? 'sendVideoNote' : 'sendVoice';
  try {
    const res = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/${method}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: chatId, [kind]: fileId }),
    });
    const data = await res.json();
    if (data.ok === false && data.error_code === 403) return { ok: false, blocked: true };
    if (data.ok !== true) console.error(`sendBotMedia ${method} failed for ${chatId}:`, data.description);
    return { ok: data.ok === true, messageId: data.result?.message_id };
  } catch (error) {
    console.error(`sendBotMedia failed for ${chatId}:`, error);
    return { ok: false };
  }
}

/** Путь к файлу в Telegram. Лимит Bot API на скачивание — 20 МБ. */
export async function getTelegramFilePath(fileId: string): Promise<string> {
  if (!BOT_TOKEN) throw new Error('BOT_TOKEN is not set');

  const res = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/getFile`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ file_id: fileId }),
  });
  const data = await res.json();
  const path: string | undefined = data?.result?.file_path;
  if (!path) throw new Error(`getFile returned no path: ${JSON.stringify(data)}`);
  return path;
}

export async function downloadTelegramFile(filePath: string): Promise<ArrayBuffer> {
  if (!BOT_TOKEN) throw new Error('BOT_TOKEN is not set');

  const res = await fetch(`https://api.telegram.org/file/bot${BOT_TOKEN}/${filePath}`);
  if (!res.ok) throw new Error(`download failed: ${res.status}`);
  return res.arrayBuffer();
}

/**
 * Кому дублируем важное. Рабочий аккаунт @sashatoyzwork Саша читает отдельно
 * от личного, поэтому туда уходят только заявки и деньги: анкеты, DWY-лиды,
 * оплаты, выдача доступа. Технический шум (ошибки рассылок, лид-магниты,
 * waitlist) остаётся на личном аккаунте.
 */
const WORK_CHAT_ID = (process.env.ADMIN_CHAT_ID_WORK || '').trim();

export type NotifyAdminOptions = {
  /** Продублировать на рабочий аккаунт. Ставим только на заявки и оплаты. */
  alsoWork?: boolean;
  /** Убрать превью ссылок: в анкетах и лидах ссылка на досье раздувает сообщение. */
  disableLinkPreview?: boolean;
  /**
   * null = слать текст как есть. Нужно там, где в сообщение попадает название
   * товара из Продамуса: амперсанд или угловая скобка в нём роняют HTML-разбор,
   * и Телеграм отвечает 400 вместо доставки.
   */
  parseMode?: 'HTML' | null;
  /** Кнопки под сообщением. Нажатия ловит telegram-webhook по префиксу в callback_data. */
  replyMarkup?: object;
};

/** Куда ушло уведомление: по этой паре потом правим кнопки в уже отправленном сообщении. */
export type NotifyRef = { chatId: string; messageId: number };

/**
 * Одна отправка с повторами.
 *
 * Раньше ответ Телеграма не читался вовсе, а `fetch` не бросает на 400 и 429:
 * любая ошибка исчезала бесследно. В логах пусто, у Саши пусто, а человеку бот
 * бодро писал «анкета собрана» — так однажды потерялось уведомление о Косте.
 * Теперь разбираем ответ и повторяем: на 429 Телеграм сам говорит, сколько ждать.
 */
async function sendToAdmin(
  chatId: string,
  text: string,
  options: NotifyAdminOptions,
): Promise<number | null> {
  const url = `https://api.telegram.org/bot${BOT_TOKEN}/sendMessage`;

  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      // Телеграм иногда просто не отвечает — без таймаута вызов висит до конца
      // лимита функции и уведомление не уходит вовсе.
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 10000);
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chat_id: chatId,
          text,
          ...(options.parseMode === null ? {} : { parse_mode: options.parseMode || 'HTML' }),
          ...(options.disableLinkPreview ? { link_preview_options: { is_disabled: true } } : {}),
          ...(options.replyMarkup ? { reply_markup: options.replyMarkup } : {}),
        }),
        signal: ctrl.signal,
      });
      clearTimeout(timer);
      const data = await res.json();
      if (data.ok === true) return data.result?.message_id ?? 0;

      const retryAfter: number | undefined = data?.parameters?.retry_after;
      console.error(
        `[notifyAdmin] ${chatId} попытка ${attempt}: telegram отказал ${data.error_code} ${data.description}`,
      );

      // 429 — ждём столько, сколько просят. Остальные ошибки повтор не лечит.
      if (data.error_code !== 429) return null;
      if (attempt < 3) await new Promise((r) => setTimeout(r, (retryAfter || 1) * 1000));
    } catch (error) {
      console.error(`[notifyAdmin] ${chatId} попытка ${attempt} упала:`, error);
      if (attempt < 3) await new Promise((r) => setTimeout(r, 1000));
    }
  }

  return null;
}

/**
 * Уведомление Саше. С `alsoWork` уходит ещё и на рабочий аккаунт.
 *
 * Возвращает, куда именно легло сообщение. Это нужно кнопкам под заявкой:
 * нажали на личном аккаунте — перерисовать надо и на рабочем, а для этого
 * нужны оба message_id.
 *
 * Получатели независимы: молчание рабочего аккаунта не должно скрывать то,
 * что личный своё сообщение получил, поэтому по каждому отказу пишем в лог,
 * а результат отдаём по тем, кому дошло.
 */
export async function notifyAdminDetailed(
  text: string,
  options: NotifyAdminOptions = {},
): Promise<NotifyRef[]> {
  if (!BOT_TOKEN) return [];

  const adminChatId = await getAdminChatId();
  if (!adminChatId) {
    console.error('[notifyAdmin] некому писать: ADMIN_CHAT_ID не задан');
    return [];
  }

  const recipients = [adminChatId];
  if (options.alsoWork && WORK_CHAT_ID && WORK_CHAT_ID !== adminChatId) {
    recipients.push(WORK_CHAT_ID);
  }

  const results = await Promise.all(
    recipients.map(async (chatId) => {
      const messageId = await sendToAdmin(chatId, text, options);
      return messageId === null ? null : { chatId, messageId };
    }),
  );

  return results.filter((r): r is NotifyRef => r !== null);
}

/** То же самое, когда важен только факт доставки. */
export async function notifyAdmin(
  text: string,
  options: NotifyAdminOptions = {},
): Promise<boolean> {
  const refs = await notifyAdminDetailed(text, options);
  return refs.length > 0;
}

/**
 * Переписать текст уже отправленного сообщения.
 *
 * Нужно очереди личек: она живёт одним сообщением, которое меняется, вместо
 * ленты из подсказок. false — сообщение недоступно (удалили, слишком старое),
 * значит вызывающему стоит отправить новое.
 */
export async function editBotMessageText(
  chatId: number | string,
  messageId: number,
  text: string,
  replyMarkup?: object,
): Promise<boolean> {
  if (!BOT_TOKEN) return false;
  try {
    const res = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/editMessageText`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: chatId,
        message_id: messageId,
        text,
        parse_mode: 'HTML',
        link_preview_options: { is_disabled: true },
        ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
      }),
    });
    const data = await res.json();
    // «not modified» — очередь не изменилась с прошлого раза, это не ошибка.
    if (data.ok === true || String(data.description || '').includes('not modified')) return true;
    console.error('[editBotMessageText] telegram отказал', data.error_code, data.description);
    return false;
  } catch (error) {
    console.error('[editBotMessageText] упало:', error);
    return false;
  }
}

/** Перерисовать кнопки в уже отправленном уведомлении. */
export async function editAdminMarkup(ref: NotifyRef, replyMarkup: object): Promise<void> {
  if (!BOT_TOKEN) return;
  try {
    const res = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/editMessageReplyMarkup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: ref.chatId,
        message_id: ref.messageId,
        reply_markup: replyMarkup,
      }),
    });
    const data = await res.json();
    // «message is not modified» — обычное дело: тот же статус нажали дважды.
    if (data.ok !== true && !String(data.description || '').includes('not modified')) {
      console.error('[editAdminMarkup] telegram отказал', data.error_code, data.description);
    }
  } catch (error) {
    console.error('[editAdminMarkup] упало:', error);
  }
}

/**
 * Персональная ссылка-приглашение в группу «Коннекторы».
 *
 * Одна ссылка на человека и ровно на одно вступление: общая расходится по
 * перепискам, а эту после использования уже не переиспользовать. Бот в группе
 * администратор с правом приглашать, chat id живёт в env, чтобы группу можно
 * было сменить без выката.
 *
 * Возвращает null, если ссылку выдать не удалось: приветствие тогда просто
 * уходит без пункта про группу, а не падает целиком.
 */
export async function createGroupInvite(
  telegramId: number,
  label = 'uroven t2',
): Promise<string | null> {
  const chatId = (process.env.UROVEN_GROUP_CHAT_ID || '-1002115856669').trim();
  if (!BOT_TOKEN || !chatId) return null;

  try {
    const res = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/createChatInviteLink`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: chatId,
        name: `${label} ${telegramId}`.slice(0, 32),
        member_limit: 1,
      }),
    });
    const data = await res.json();
    if (data.ok !== true) {
      console.error('[createGroupInvite] telegram отказал', data.error_code, data.description);
      return null;
    }
    return data.result?.invite_link || null;
  } catch (error) {
    console.error('[createGroupInvite] упало:', error);
    return null;
  }
}
