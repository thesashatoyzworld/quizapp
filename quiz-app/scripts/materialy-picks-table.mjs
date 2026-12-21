// Table for «Про твой шаг» picks in /materialy (filled by scripts/materialy-picks.mts).
// Created by hand, NOT via prisma db push: the database is shared and push drops unknown tables.
//
//   node scripts/materialy-picks-table.mjs
import { config } from 'dotenv';
config({ path: '.env.local' });
import pg from 'pg';

const url = process.env.DIRECT_URL || process.env.DATABASE_URL;
if (!url) { console.error('No DIRECT_URL/DATABASE_URL'); process.exit(1); }

const client = new pg.Client({ connectionString: url, ssl: { rejectUnauthorized: false } });
await client.connect();
await client.query(`CREATE TABLE IF NOT EXISTS materialy_pick (
  telegram_id BIGINT PRIMARY KEY,
  query_hash TEXT NOT NULL,
  query TEXT,
  picks JSONB NOT NULL,
  model TEXT,
  updated_at TIMESTAMPTZ DEFAULT now()
)`);
const r = await client.query(`SELECT count(*)::int AS n FROM materialy_pick`);
console.log('materialy_pick ok, rows:', r.rows[0].n);
await client.end();
