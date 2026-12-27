// Uploads the screenshots that «Истории и пруфы» point to (extra.screen: paths
// on Sasha's disk like [V]\`Катя.jpg\` or [Д]Кейсы\Маша\) into studio_screens,
// so Danya can see and download them in «Студия» and through MCP.
//
// Local only: the files live in Vault / Дизайн / the site repo on this machine.
// Re-running is safe: an entry's screens are replaced as a set, unchanged files
// keep their id. Images are shrunk to 2000px on the long side (macOS sips).
//
// Run: node scripts/studio-upload-screens.mjs [--dry]
import { config } from 'dotenv';
config({ path: '.env.local' });
import pg from 'pg';
import { createHash } from 'crypto';
import { execFileSync } from 'child_process';
import { readdirSync, readFileSync, statSync, mkdtempSync, existsSync } from 'fs';
import { join, basename, extname } from 'path';
import { homedir, tmpdir } from 'os';

const DRY = process.argv.includes('--dry');
const DOCS = process.env.SCREENS_DOCS ?? join(homedir(), 'Documents');
const ROOTS = {
  V: join(DOCS, 'Vault'),
  K: join(DOCS, 'Vault/Работа/Карусели/Карусели'),
  'Д': join(DOCS, 'Дизайн'),
  'Б': join(DOCS, 'Дизайн/IG/Carousels/_Библиотека артефактов'),
  SITE: join(DOCS, 'ClaudeCode/Projects/TheSashaToyz'),
};
const SEARCH = [ROOTS.V, ROOTS['Д'], join(ROOTS.SITE, 'public')];
const IMG = /\.(jpe?g|png|webp)$/i;
const nfc = (s) => s.normalize('NFC');

function walk(dir, out = []) {
  let list;
  try { list = readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const d of list) {
    if (d.name.startsWith('.') || d.name === 'node_modules') continue;
    const p = join(dir, d.name);
    if (d.isDirectory()) walk(p, out);
    else if (IMG.test(d.name)) out.push(p);
  }
  return out;
}

const all = SEARCH.flatMap((d) => walk(d));
const byName = new Map();
for (const p of all) {
  const n = nfc(basename(p));
  if (!byName.has(n)) byName.set(n, p);
}

/** Paths mentioned in one «скрин:» field → local files, plus what was not found. */
export function resolveScreens(screen) {
  const out = new Set();
  const miss = [];
  // folders: [Д]Кейсы\Влас\ , [SITE]public/cases/masha/
  for (const m of screen.matchAll(/\[(Д|SITE|V|Б|K)\]((?:[^\x60;,\\/]+[\\/])+)(?=\s\(|\s*$|;|,|\s*\()/g)) {
    const dir = nfc(join(ROOTS[m[1]], m[2].replace(/\\/g, '/')));
    const inDir = all.filter((p) => { const q = nfc(p); return q.startsWith(dir) && !q.slice(dir.length).includes('/'); }).sort();
    if (inDir.length) inDir.forEach((p) => out.add(p));
    else miss.push(dir);
  }
  // file names in backticks; «x 1/2/3.jpg», «-406k» (sibling of the previous name), «a-1.jpg … a-4.jpg»
  let prev = null;
  for (const m of screen.matchAll(/\x60([^\x60]+)\x60/g)) {
    let n = nfc(m[1]);
    if (n.startsWith('-') && prev) n = prev.replace(/-\d+k(?=\.\w+$)/, n.replace(/\.\w+$/, ''));
    let hits = byName.has(n) ? [byName.get(n)] : null;
    if (!hits) {
      const stem = n.replace(/ ?\d(\/\d)+(?=\.\w+$)/, '').replace(/\.\w+$/, '').replace(/-1$/, '-');
      if (stem.length > 4) hits = [...byName.entries()].filter(([k]) => k.startsWith(stem)).sort().map(([, v]) => v);
    }
    if (hits?.length) hits.forEach((h) => out.add(h));
    else miss.push(n);
    if (!m[1].startsWith('-')) prev = n;
  }
  return { files: [...out], miss };
}

const tmp = mkdtempSync(join(tmpdir(), 'screens-'));
const hasSips = existsSync('/usr/bin/sips');

function prepare(path, i) {
  const ext = extname(path).toLowerCase();
  let file = path;
  let mime = ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : 'image/jpeg';
  if (hasSips && statSync(path).size > 400_000) {
    file = join(tmp, i + '.jpg');
    execFileSync('/usr/bin/sips', ['-Z', '2000', '-s', 'format', 'jpeg', '-s', 'formatOptions', '82', path, '--out', file], { stdio: 'ignore' });
    mime = 'image/jpeg';
  }
  let width = null, height = null;
  if (hasSips) {
    const info = execFileSync('/usr/bin/sips', ['-g', 'pixelWidth', '-g', 'pixelHeight', file]).toString();
    width = Number(info.match(/pixelWidth: (\d+)/)?.[1]) || null;
    height = Number(info.match(/pixelHeight: (\d+)/)?.[1]) || null;
  }
  return { data: readFileSync(file), mime, width, height };
}

/** Shrunk PNGs become JPEGs: the download name follows the real format. */
const fileName = (p, mime) => {
  const n = nfc(basename(p));
  return mime === 'image/jpeg' && !/\.jpe?g$/i.test(n) ? n.replace(/\.\w+$/, '') + '.jpg' : n;
};

const SQL = `
CREATE TABLE IF NOT EXISTS studio_screens (
  id          TEXT PRIMARY KEY,
  entry_id    TEXT NOT NULL REFERENCES studio_library(id) ON DELETE CASCADE ON UPDATE CASCADE,
  sort        INTEGER NOT NULL DEFAULT 0,
  name        TEXT NOT NULL,
  mime        TEXT NOT NULL,
  width       INTEGER,
  height      INTEGER,
  bytes       INTEGER NOT NULL,
  src_hash    TEXT NOT NULL,
  data        BYTEA NOT NULL,
  created_at  TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS studio_screens_entry_id_idx ON studio_screens(entry_id);
`;

const client = new pg.Client({ connectionString: process.env.DIRECT_URL || process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
await client.connect();
if (!DRY) await client.query(SQL);

const { rows } = await client.query(
  "SELECT id, code, extra->>'screen' AS screen FROM studio_library WHERE base = 'story' AND extra->>'screen' IS NOT NULL ORDER BY sort",
);
let files = 0, bytes = 0, entries = 0;
for (const r of rows) {
  const { files: paths, miss } = resolveScreens(r.screen);
  if (miss.length) console.log('  ' + r.code + ': не найдено ' + miss.join(' | '));
  if (!paths.length) continue;
  entries++;
  const keep = [];
  for (const [i, p] of paths.entries()) {
    const srcHash = createHash('sha1').update(readFileSync(p)).digest('hex');
    const id = createHash('sha1').update(r.id + '\n' + nfc(basename(p)) + '\n' + srcHash).digest('hex').slice(0, 20);
    keep.push(id);
    files++;
    if (DRY) { console.log('  ' + r.code + ' ← ' + p); continue; }
    const have = await client.query('SELECT 1 FROM studio_screens WHERE id = $1', [id]);
    if (have.rowCount) { await client.query('UPDATE studio_screens SET sort = $2 WHERE id = $1', [id, i]); continue; }
    const img = prepare(p, files);
    bytes += img.data.length;
    await client.query(
      'INSERT INTO studio_screens (id, entry_id, sort, name, mime, width, height, bytes, src_hash, data) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)',
      [id, r.id, i, fileName(p, img.mime), img.mime, img.width, img.height, img.data.length, srcHash, img.data],
    );
  }
  if (!DRY) await client.query('DELETE FROM studio_screens WHERE entry_id = $1 AND NOT (id = ANY($2))', [r.id, keep]);
}
console.log((DRY ? '[dry] ' : '') + 'записей со скринами: ' + entries + ', файлов: ' + files + ', загружено новых: ' + (bytes / 1e6).toFixed(1) + ' МБ');
await client.end();
