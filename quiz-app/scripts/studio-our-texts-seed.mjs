// Seeds studio_our_texts from a JSON list [{ code, ts, cover, body }] (OCR of our carousels).
// Upserts by code, source = 'seed'. Safe to re-run.
//
// Run: node scripts/studio-our-texts-seed.mjs <path/to/our-texts-seed.json>
import { readFileSync } from 'node:fs';
import { config } from 'dotenv';
config({ path: '.env.local' });
import pg from 'pg';

const path = process.argv[2];
if (!path) {
  console.error('usage: node scripts/studio-our-texts-seed.mjs <path/to/our-texts-seed.json>');
  process.exit(1);
}
const rows = JSON.parse(readFileSync(path, 'utf8')).filter((r) => r && r.code);

const client = new pg.Client({ connectionString: process.env.DIRECT_URL || process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
await client.connect();
for (const r of rows) {
  await client.query(
    `INSERT INTO studio_our_texts (code, ts, cover, body, source)
     VALUES ($1, $2, $3, $4, 'seed')
     ON CONFLICT (code) DO UPDATE SET ts = EXCLUDED.ts, cover = EXCLUDED.cover, body = EXCLUDED.body, source = EXCLUDED.source`,
    [r.code, r.ts ?? null, r.cover ?? '', r.body ?? ''],
  );
}
const n = await client.query(`SELECT count(*)::int AS n FROM studio_our_texts`);
console.log(`seeded ${rows.length}, table has ${n.rows[0].n}`);
await client.end();
