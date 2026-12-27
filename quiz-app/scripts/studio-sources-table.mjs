// Creates studio_sources (additive only): primary sources for Danya's carousels.
// kind: 'urok' (workshop or course lesson, whole text), 'tg' (Telegram channel post),
// 'karusel' (our published carousel: cover, main idea, numbers; for the repeat check).
//
// ⚠ Never run `prisma db push` on this database (shared between apps).
// Run: node scripts/studio-sources-table.mjs
import { config } from 'dotenv';
config({ path: '.env.local' });
import pg from 'pg';

const SQL = `
CREATE TABLE IF NOT EXISTS studio_sources (
  kind        TEXT NOT NULL,
  code        TEXT NOT NULL,
  title       TEXT NOT NULL,
  date        DATE,
  body        TEXT NOT NULL DEFAULT '',
  meta        JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_at  TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (kind, code)
);
CREATE INDEX IF NOT EXISTS studio_sources_kind_date ON studio_sources (kind, date DESC);
`;

const c = new pg.Client({ connectionString: process.env.DIRECT_URL || process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
await c.connect();
await c.query(SQL);
console.log('studio_sources ok');
await c.end();
