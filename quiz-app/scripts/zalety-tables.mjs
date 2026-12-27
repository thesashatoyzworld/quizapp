// Creates the tables for «Залёты ниши» (/zalety) directly in Postgres (additive only, safe to re-run).
//
// ⚠ Never run `prisma db push` on this database: it is shared between apps
// and push drops tables that are missing from schema.prisma.
//
// Run: node scripts/zalety-tables.mjs
import { config } from 'dotenv';
config({ path: '.env.local' });
import pg from 'pg';

const SQL = `
-- Niches the bank watches, replaced on every sync (order = how the picker shows them).
CREATE TABLE IF NOT EXISTS zalety_niches (
  id     TEXT PRIMARY KEY,
  title  TEXT NOT NULL,
  ord    INTEGER NOT NULL DEFAULT 0
);

-- The weekly top-3 of each niche (bank-donorov niche_judge.py). One row per week, niche and place.
CREATE TABLE IF NOT EXISTS zalety_picks (
  week    TEXT NOT NULL,
  niche   TEXT NOT NULL,
  pos     INTEGER NOT NULL,
  code    TEXT NOT NULL,
  author  TEXT NOT NULL,
  url     TEXT NOT NULL,
  plays   INTEGER NOT NULL DEFAULT 0,
  median  INTEGER NOT NULL DEFAULT 0,
  x       DOUBLE PRECISION NOT NULL DEFAULT 0,
  posted  TEXT,
  why     TEXT NOT NULL DEFAULT '',
  zahod   TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (week, niche, pos)
);

-- Covers are stored here: Instagram CDN links expire within days.
CREATE TABLE IF NOT EXISTS zalety_covers (
  code        TEXT PRIMARY KEY,
  jpeg        BYTEA NOT NULL,
  created_at  TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- Who picked which niche. custom = what they typed under «моей ниши нет» (demand for new niches).
CREATE TABLE IF NOT EXISTS zalety_choice (
  telegram_id    BIGINT PRIMARY KEY,
  niche          TEXT,
  custom         TEXT,
  chosen_at      TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at     TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  notified_week  TEXT,
  opens          INTEGER NOT NULL DEFAULT 0,
  last_open_at   TIMESTAMP(3)
);
CREATE INDEX IF NOT EXISTS zalety_choice_niche ON zalety_choice (niche);
-- When the niche was last set: without a tariff it can change once in NICHE_LOCK_DAYS.
ALTER TABLE zalety_choice ADD COLUMN IF NOT EXISTS niche_at TIMESTAMP(3);

-- Referral: a friend who came by /start zl_<id>, follows the channel and picked a niche is credited;
-- one credited friend opens every on-topic reel of the referrer's niche (not just the top 3).
CREATE TABLE IF NOT EXISTS zalety_referrals (
  friend_id    BIGINT PRIMARY KEY,
  referrer_id  BIGINT NOT NULL,
  created_at   TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  credited_at  TIMESTAMP(3)
);
CREATE INDEX IF NOT EXISTS zalety_referrals_referrer ON zalety_referrals (referrer_id);

-- 01.12 subs: what a person does inside the niche (nails inside beauty). The niche lists its subs,
-- each pick says which sub it is about (null = all of the niche), a person's choice keeps theirs
-- ('all' = «всё подряд», null = not asked yet).
ALTER TABLE zalety_niches ADD COLUMN IF NOT EXISTS subs JSONB NOT NULL DEFAULT '[]';
ALTER TABLE zalety_picks ADD COLUMN IF NOT EXISTS sub TEXT;
ALTER TABLE zalety_choice ADD COLUMN IF NOT EXISTS sub TEXT;
-- 09.12 unsubscribe from the Monday message (button under it or the switch in /zalety); null = subscribed.
ALTER TABLE zalety_choice ADD COLUMN IF NOT EXISTS notify_off_at TIMESTAMP(3);
-- 02.12 the card shows «о чём», the breakdown inside: first seconds, 3 steps, the reel's text.
ALTER TABLE zalety_picks ADD COLUMN IF NOT EXISTS about TEXT;
ALTER TABLE zalety_picks ADD COLUMN IF NOT EXISTS hook TEXT;
ALTER TABLE zalety_picks ADD COLUMN IF NOT EXISTS steps JSONB;
ALTER TABLE zalety_picks ADD COLUMN IF NOT EXISTS speech TEXT;
ALTER TABLE zalety_picks ADD COLUMN IF NOT EXISTS duration INT;
ALTER TABLE zalety_picks ADD COLUMN IF NOT EXISTS structure JSONB;
`;

const client = new pg.Client({ connectionString: process.env.DIRECT_URL || process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
await client.connect();
await client.query(SQL);
const r = await client.query(`SELECT table_name FROM information_schema.tables WHERE table_name LIKE 'zalety_%' ORDER BY 1`);
console.log(r.rows.map((x) => x.table_name).join(', '));
await client.end();
