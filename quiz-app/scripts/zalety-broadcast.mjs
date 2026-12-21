// Launch broadcast for «Залёты ниши» (02.12.2026, Sasha: «рассылку сегодня», audience «всем в боте»).
//
// Audience: every bot user from `users` except admins; already-sent ids are kept in the log file and
// in events (zalety_bc_sent), so a stopped run resumes and never sends twice.
//
// Usage (from quiz-app, needs .env.local with DATABASE_URL and BOT_TOKEN):
//   node scripts/zalety-broadcast.mjs                       # dry run: audience size and waves
//   node scripts/zalety-broadcast.mjs --test                # send only to Sasha (788334680)
//   node scripts/zalety-broadcast.mjs --send [--batch=500] [--gap=10] [--limit=N]
//   Waves go out only 10:00-21:00 Almaty (UTC+5); outside that the script waits.
//
// ⚠️ Only after «Залёты» are live in production and Sasha approved TEXT.

import fs from 'node:fs';
import { config } from 'dotenv';
import pg from 'pg';

config({ path: '.env.local' });

// Sasha's text 02.12 (typos fixed: «в твоей нише»). Sending waits for his «шли».
const TEXT = `наконец-то твой рилс залетит

мы сделали бесплатный инструмент

выбираешь нишу - тебе показываются залёты из неё

берешь их и делаешь по своему, получаешь ролик у которого сильно больше шансов на попадание в рекомендации

каждую неделю тебе будет приходить по 3 таких рилса

скоро мы добавим:

- подключение своей инсты и анализ профиля
- сбор ПРОДАЮЩЕГО контента в твоей нише
- сбор каруселей в твоей нише`;

const BUTTON = { inline_keyboard: [[{ text: 'Открыть залёты', web_app: { url: 'https://world.thesashatoyz.com/zalety?src=bc' } }]] };
const SASHA = 788334680;
const ADMINS = new Set([788334680, 6013902004]);
const LOG = '.zalety-broadcast-sent.txt'; // not committed: one id per line

const arg = (name, def) => {
  const a = process.argv.find((x) => x.startsWith(`--${name}=`));
  return a ? Number(a.split('=')[1]) : def;
};
const has = (name) => process.argv.includes(`--${name}`);
// 10:00-21:00 in Almaty (UTC+5), when people read messages.
const daytime = () => { const h = (new Date().getUTCHours() + 5) % 24; return h >= 10 && h < 21; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function audience() {
  const db = new pg.Client({ connectionString: process.env.DIRECT_URL || process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
  await db.connect();
  try {
    const { rows } = await db.query(`
      SELECT DISTINCT u.telegram_id::text AS id
      FROM users u
      WHERE u.telegram_id > 0
        AND NOT EXISTS (SELECT 1 FROM events e WHERE e.telegram_id = u.telegram_id AND e.type = 'zalety_bc_sent')
      ORDER BY 1`);
    return rows.map((r) => Number(r.id)).filter((id) => !ADMINS.has(id));
  } finally {
    await db.end();
  }
}

// Durable record in the DB (the local log file is only a fast resume list).
async function markSent(id) {
  const db = new pg.Client({ connectionString: process.env.DIRECT_URL || process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
  try {
    await db.connect();
    await db.query(`INSERT INTO events (id, telegram_id, type, source, metadata, created_at) VALUES (gen_random_uuid(), $1, 'zalety_bc_sent', 'zalety', '{"src":"bc"}', now())`, [id]);
  } catch (e) { console.error('markSent', id, e.message); } finally { await db.end().catch(() => {}); }
}

async function send(chatId) {
  const r = await fetch(`https://api.telegram.org/bot${process.env.BOT_TOKEN}/sendMessage`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ chat_id: chatId, text: TEXT, reply_markup: BUTTON, disable_web_page_preview: true }),
  });
  return r.json();
}

async function main() {
  if (!process.env.BOT_TOKEN) throw new Error('BOT_TOKEN missing in .env.local');
  const batch = arg('batch', 500);
  const gapMin = arg('gap', 10);
  const limit = arg('limit', Infinity);

  if (has('test')) {
    const r = await send(SASHA);
    console.log(r.ok ? 'test sent to Sasha' : `test failed: ${r.description}`);
    return;
  }

  const done = new Set(fs.existsSync(LOG) ? fs.readFileSync(LOG, 'utf8').split('\n').filter(Boolean).map(Number) : []);
  const todo = (await audience()).filter((id) => !done.has(id));
  const waves = Math.ceil(Math.min(todo.length, limit) / batch);
  console.log(`audience left: ${todo.length} (already sent: ${done.size}), waves: ${waves} × ${batch}, gap ${gapMin} min, ~${Math.round(((waves - 1) * gapMin) / 60 * 10) / 10} h of daytime`);
  if (!has('send')) { console.log('dry run, nothing sent. Add --test or --send.'); return; }

  let sent = 0, blocked = 0, failed = 0;
  for (let w = 0; w < waves; w++) {
    while (!daytime()) await sleep(10 * 60 * 1000);
    const wave = todo.slice(w * batch, (w + 1) * batch).slice(0, Math.max(0, limit - sent - blocked - failed));
    for (const id of wave) {
      try {
        const r = await send(id);
        if (r.ok) { sent++; await markSent(id); }
        else if (r.error_code === 403 || r.error_code === 400) blocked++;
        else if (r.error_code === 429) { await sleep(((r.parameters?.retry_after ?? 5) + 1) * 1000); failed++; continue; }
        else failed++;
        fs.appendFileSync(LOG, `${id}\n`);
      } catch {
        failed++;
      }
      await sleep(1100);
    }
    console.log(`[wave ${w + 1}/${waves}] sent=${sent} blocked=${blocked} failed=${failed} ${new Date().toISOString()}`);
    if (w < waves - 1) await sleep(gapMin * 60 * 1000);
  }
  console.log(`DONE sent=${sent} blocked=${blocked} failed=${failed}`);
}

main().catch((e) => { console.error(e.message); process.exit(1); });
