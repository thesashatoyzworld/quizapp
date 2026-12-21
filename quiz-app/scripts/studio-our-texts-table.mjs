// Creates studio_our_texts (texts of our published carousels for the repeat check, check_karusel)
// directly in Postgres (additive only, safe to re-run).
//
// ⚠ Never run `prisma db push` on this database: it is shared between apps
// and push drops tables that are missing from schema.prisma.
//
// Run: node scripts/studio-our-texts-table.mjs
import { config } from 'dotenv';
config({ path: '.env.local' });
import pg from 'pg';

const SQL = `
-- One row per published carousel: cover (slide 1) and body (slides 2..N without the last two CTA slides).
CREATE TABLE IF NOT EXISTS studio_our_texts (
  code        TEXT PRIMARY KEY,
  ts          TIMESTAMPTZ,
  cover       TEXT NOT NULL DEFAULT '',
  body        TEXT NOT NULL DEFAULT '',
  source      TEXT,
  actor       TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
`;

const client = new pg.Client({ connectionString: process.env.DIRECT_URL || process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
await client.connect();
await client.query(SQL);
const r = await client.query(`SELECT count(*)::int AS n FROM studio_our_texts`);
console.log('studio_our_texts rows:', r.rows[0].n);
await client.end();
