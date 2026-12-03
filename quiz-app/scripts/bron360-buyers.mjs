// Бронь 360 для тех, кто уже платил: «Поток Спроса», «Новый уровень» т1 и т2 (03.12.2026).
// Саша: в счёт первого месяца засчитываем всё, что человек уже платил, но не больше 5 000 ₽.
//
// Аудитория: доступ potok-sprosa / uroven-t1 (активный) / uroven-t2 (любой статус), кроме:
// т3 (им Саша пишет лично), служебных доступов, уже забронировавших, листа ожидания 360
// (у них своя цепочка; сверка по telegram_id и по нику, у 5 записей листа id нет), тех, кому уже
// ушло письмо цепочки брони, админов и тех, кому это письмо уже ушло.
// Зачёт хранится событием bron360_credit {credit, paid, variant}: по нему считается доплата в январе.
//
// Запуск из quiz-app (нужен .env.local с DATABASE_URL и BOT_TOKEN):
//   node scripts/bron360-buyers.mjs            # пробный: аудитория, зачёты, CSV
//   node scripts/bron360-buyers.mjs --test     # оба варианта Саше (ссылка оплаты на 10 ₽)
//   node scripts/bron360-buyers.mjs --send     # всем, только 10:00-21:00 Алматы
//
// ⚠️ --send только после «шли» Саши.

import fs from 'node:fs';
import { config } from 'dotenv';
import pg from 'pg';

config({ path: '.env.local' });

const SASHA = 788334680;
const ADMINS = new Set([788334680, 6013902004]);
const CAP = 5000;
const MONTH = 10000;
const BRON = 2000;
const CABINET = 'https://world.thesashatoyz.com';
const OFFER_URL = 'https://thesashatoyz.com/360/bron'; // копия /360, где все кнопки ведут в оплату брони
const DEFAULT_PAID = { 'potok-sprosa': 1490, 'uroven-t1': 3450, 'uroven-t2': 7500 };

const rub = (n) => n.toLocaleString('ru-RU').replace(/ /g, ' ');
const has = (name) => process.argv.includes(`--${name}`);
const daytime = () => { const h = (new Date().getUTCHours() + 5) % 24; return h >= 10 && h < 21; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function text(p) {
  // Тексты v2 (03.12, Саша: «упростить математику», по строке, «поток у т1 и т2 был, можно не писать»).
  const month = rub(MONTH - p.credit);
  const head = p.variant === 'potok'
    ? 'ты брал «поток спроса», поэтому пишу тебе отдельно.'
    : 'ты был со мной в «новом уровне», поэтому пишу тебе отдельно.';
  const why = p.variant === 'potok' ? 'засчитываю то, что ты платил за поток.' : 'засчитываю то, что ты уже платил за «новый уровень».';
  const lines = [
    'привет, это Саша',
    head,
    `для тебя первый месяц «личного бренда на 360» стоит ${month} ₽ вместо 10 000.`,
    why,
    'старт 19 января.',
    'сейчас бронь 2 000 ₽, остальное в январе.',
    'дальше 10 000 в месяц, и эта цена остаётся за тобой, пока ты внутри.',
    'мест по такой цене 30.',
    'сразу после брони открываются все залёты твоей ниши, а не 3 в неделю, и уникализатор без лимитов.',
    'оптимизатор откроется до старта.',
  ];
  if (p.variant === 'potok') lines.push('поток у тебя уже есть, так что к 19 января можно прийти с первыми просмотрами, а не с нуля.');
  return lines.join('\n\n');
}

function keyboard(tg, test = false) {
  const pay = `${CABINET}/pay/bron360?u=${tg}&src=buyers${test ? '&k=test' : ''}`;
  return {
    inline_keyboard: [
      [{ text: 'забронировать за 2 000 ₽', web_app: { url: pay } }],
      [{ text: 'что будет внутри', web_app: { url: `${OFFER_URL}?u=${tg}&from=buyers` } }],
      [{ text: 'не актуально, не присылай', callback_data: 'bron360_off' }],
    ],
  };
}

async function db() {
  const c = new pg.Client({ connectionString: process.env.DIRECT_URL || process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
  await c.connect();
  return c;
}

async function audience() {
  const c = await db();
  try {
    const { rows } = await c.query(`
      WITH acc AS (
        SELECT telegram_id, product_slug, status FROM product_access
        WHERE telegram_id IS NOT NULL AND COALESCE(track, '') <> 'service'
      ),
      people AS (
        SELECT DISTINCT telegram_id FROM acc
        WHERE (product_slug IN ('potok-sprosa', 'uroven-t1') AND status = 'active') OR product_slug = 'uroven-t2'
      )
      SELECT p.telegram_id::text AS id,
        bool_or(a.product_slug = 'potok-sprosa') AS potok,
        bool_or(a.product_slug = 'uroven-t1' AND a.status = 'active') AS t1,
        bool_or(a.product_slug = 'uroven-t2') AS t2,
        (SELECT COALESCE(SUM(pu.amount), 0) FROM purchases pu JOIN users u ON u.id = pu.user_id JOIN products pr ON pr.id = pu.product_id
          WHERE u.telegram_id = p.telegram_id AND pr.slug IN ('potok-sprosa', 'uroven-t1', 'uroven-t2'))::int AS paid,
        (SELECT username FROM users u WHERE u.telegram_id = p.telegram_id AND u.username IS NOT NULL LIMIT 1) AS username
      FROM people p JOIN acc a ON a.telegram_id = p.telegram_id
      WHERE NOT EXISTS (SELECT 1 FROM acc x WHERE x.telegram_id = p.telegram_id AND x.product_slug = 'uroven-t3')
        AND NOT EXISTS (SELECT 1 FROM product_access b WHERE b.telegram_id = p.telegram_id AND b.product_slug = 'bron-360' AND b.status = 'active')
        AND NOT EXISTS (SELECT 1 FROM dwy_leads d WHERE d.kind = '360' AND (d.telegram_id::text = p.telegram_id::text
          OR EXISTS (SELECT 1 FROM users u WHERE u.telegram_id = p.telegram_id AND u.username IS NOT NULL
            AND lower(u.username) IN (lower(regexp_replace(COALESCE(d.username, ''), '^@', '')), lower(regexp_replace(COALESCE(d.contact, ''), '^.*@', ''))))))
        AND NOT EXISTS (SELECT 1 FROM events e WHERE e.telegram_id = p.telegram_id AND e.type = 'bron360_chain')
        AND NOT EXISTS (SELECT 1 FROM events e WHERE e.telegram_id = p.telegram_id AND e.type IN ('bron360_credit', 'bron360_optout'))
      GROUP BY p.telegram_id
      ORDER BY 1`);
    return rows
      .map((r) => {
        const id = Number(r.id);
        const fallback = Math.max(r.potok ? DEFAULT_PAID['potok-sprosa'] : 0, r.t1 ? DEFAULT_PAID['uroven-t1'] : 0, r.t2 ? DEFAULT_PAID['uroven-t2'] : 0);
        const paid = r.paid > 0 ? r.paid : fallback;
        const variant = r.t1 || r.t2 ? 'uroven' : 'potok';
        return { id, username: r.username, potok: r.potok, t1: r.t1, t2: r.t2, hasPotok: r.potok, paid, guessed: !(r.paid > 0), credit: Math.min(CAP, paid), variant };
      })
      .filter((p) => !ADMINS.has(p.id));
  } finally {
    await c.end();
  }
}

async function send(chatId, body, kb) {
  const r = await fetch(`https://api.telegram.org/bot${process.env.BOT_TOKEN}/sendMessage`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ chat_id: chatId, text: body, reply_markup: kb, disable_web_page_preview: true }),
  });
  return r.json();
}

async function markSent(p, messageId) {
  const c = await db();
  try {
    await c.query(
      `INSERT INTO events (id, telegram_id, type, source, metadata, created_at) VALUES (gen_random_uuid(), $1, 'bron360_credit', 'bron360', $2, now())`,
      [p.id, JSON.stringify({ credit: p.credit, paid: p.paid, guessed: p.guessed, variant: p.variant, src: 'buyers', messageId })],
    );
  } finally {
    await c.end().catch(() => {});
  }
}

// Добавка тем, кто в листе ожидания и покупал (они получают цепочку, это письмо только про зачёт).
const ADDON = [315152719, 682562772, 826748516]; // @dn_kuz, @smexvdvoichnom (т1 6 550), @glaza_zakroi (т2 7 500)
const ADDON_TEXT = 'и ещё: ты уже платил за «новый уровень», поэтому для тебя первый месяц 5 000 ₽ вместо 10 000.\n\nбронь та же, 2 000 ₽, остальное в январе.';

async function sendAddon() {
  const c = await db();
  let todo;
  try {
    const { rows } = await c.query(
      `SELECT t FROM unnest($1::bigint[]) t WHERE NOT EXISTS (SELECT 1 FROM events e WHERE e.telegram_id = t AND e.type IN ('bron360_credit', 'bron360_optout'))
        AND NOT EXISTS (SELECT 1 FROM product_access b WHERE b.telegram_id = t AND b.product_slug = 'bron-360' AND b.status = 'active')`, [ADDON]);
    todo = rows.map((r) => Number(r.t));
  } finally { await c.end(); }
  for (const id of todo) {
    const kb = { inline_keyboard: [[{ text: 'забронировать за 2 000 ₽', web_app: { url: `${CABINET}/pay/bron360?u=${id}&src=waitlist-credit` } }]] };
    const r = await send(id, ADDON_TEXT, kb);
    console.log(id, r.ok ? 'sent' : r.description);
    if (r.ok) await markSent({ id, credit: CAP, paid: null, guessed: false, variant: 'waitlist' }, r.result?.message_id ?? null);
    await sleep(1100);
  }
}

async function main() {
  if (!process.env.BOT_TOKEN) throw new Error('BOT_TOKEN missing in .env.local');
  if (has('addon')) { await sendAddon(); return; }

  if (has('test')) {
    const samples = [
      { variant: 'potok', paid: 1490, credit: 1490, hasPotok: true },
      { variant: 'uroven', paid: 3450, credit: 3450, hasPotok: false },
      { variant: 'uroven', paid: 6550, credit: 5000, hasPotok: false },
    ];
    for (const s of samples) {
      const r = await send(SASHA, text(s), keyboard(SASHA, true));
      console.log(r.ok ? `test ${s.variant} ${s.paid} sent` : `test failed: ${r.description}`);
    }
    return;
  }

  const list = await audience();
  const csv = ['telegram_id,username,variant,potok,t1,t2,paid,guessed,credit,month,january']
    .concat(list.map((p) => [p.id, p.username || '', p.variant, p.potok, p.t1, p.t2, p.paid, p.guessed, p.credit, MONTH - p.credit, MONTH - BRON - p.credit].join(',')));
  fs.writeFileSync('.bron360-buyers.csv', csv.join('\n') + '\n');
  const by = {};
  for (const p of list) { const k = `${p.variant} credit ${p.credit}${p.guessed ? ' (без оплаты в базе)' : ''}`; by[k] = (by[k] || 0) + 1; }
  console.log(`audience: ${list.length}`);
  console.table(by);
  if (!has('send')) { console.log('dry run, nothing sent (.bron360-buyers.csv written). Add --test or --send.'); return; }

  let sent = 0, blocked = 0, failed = 0;
  for (const p of list) {
    while (!daytime()) await sleep(10 * 60 * 1000);
    try {
      const r = await send(p.id, text(p), keyboard(p.id));
      if (r.ok) { sent++; await markSent(p, r.result?.message_id ?? null); }
      else if (r.error_code === 403 || r.error_code === 400) blocked++;
      else if (r.error_code === 429) { await sleep(((r.parameters?.retry_after ?? 5) + 1) * 1000); failed++; }
      else failed++;
    } catch {
      failed++;
    }
    await sleep(1100);
  }
  console.log(`DONE sent=${sent} blocked=${blocked} failed=${failed}`);
}

main().catch((e) => { console.error(e.message); process.exit(1); });
