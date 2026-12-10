// Adds the nullable `part` column (one of the 8 parts of the 360 method) to
// roadmap steps and tasks. «Материалы» uses it for the «Мне нужно» filter.
//
// ⚠ Do NOT use `prisma db push` on this database: it is shared by several
// apps and push drops tables that are missing from schema.prisma.
//
// Run: node scripts/materialy-roadmap-part.mjs
import { config } from 'dotenv';
config({ path: '.env.local' });
import pg from 'pg';

const SQL = `
ALTER TABLE roadmap_steps ADD COLUMN IF NOT EXISTS part TEXT;
ALTER TABLE roadmap_tasks ADD COLUMN IF NOT EXISTS part TEXT;
`;

const client = new pg.Client({
  connectionString: process.env.DIRECT_URL || process.env.DATABASE_URL,
  ssl: { rejectUnauthorized: false },
});
await client.connect();
await client.query(SQL);
const r = await client.query(
  "select table_name, column_name from information_schema.columns where column_name = 'part' and table_name in ('roadmap_steps', 'roadmap_tasks') order by 1",
);
console.log('ok:', r.rows.map((x) => `${x.table_name}.${x.column_name}`).join(', '));
await client.end();
