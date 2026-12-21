// Время работы Саши с Claude по дням для утренней сводки (src/lib/svodka.ts).
// Пишет только shtab/limit/time_day.py с Мака. Создаём руками, не db push:
// база общая, push сносит таблицы, которых нет в схеме.
//
//   node scripts/shtab-time-create-table.mjs
import { config } from 'dotenv';
config({ path: '.env.local' });
import pg from 'pg';

const url = process.env.DIRECT_URL || process.env.DATABASE_URL;
if (!url) { console.error('No DIRECT_URL/DATABASE_URL'); process.exit(1); }

const client = new pg.Client({ connectionString: url, ssl: { rejectUnauthorized: false } });
await client.connect();
await client.query(`CREATE TABLE IF NOT EXISTS "shtab_time_day" (
  "day" DATE NOT NULL,
  "minutes" INTEGER NOT NULL,
  "quest_minutes" INTEGER NOT NULL,
  "limit_pct" REAL,
  "sessions" JSONB NOT NULL DEFAULT '[]',
  "synced_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "shtab_time_day_pkey" PRIMARY KEY ("day")
)`);
const r = await client.query(`SELECT count(*) FROM shtab_time_day`);
console.log('shtab_time_day ok, rows:', r.rows[0].count);
await client.end();
