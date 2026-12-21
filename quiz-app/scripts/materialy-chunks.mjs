// Builds the search index of «Материалы» from lesson transcripts.
//
// Reads gsd-muzey/clients/sasha/muzey/obuchenie/<folder>/transcript.txt and
// writes src/content/materialy/chunks.json: [{ id: 'section:slug', t?: 'mm:ss', tl?: number[], text }].
// tl = line times inside the chunk, flat [charOffset, seconds, ...]: search
// jumps to the line where the query word is, not to the start of the chunk.
// One chunk ≈ one minute of speech or one paragraph (400-700 chars).
// The JSON is imported only by the server route /api/cabinet/materialy.
//
// Run: node scripts/materialy-chunks.mjs [path-to-obuchenie]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const SRC = process.argv[2]
  || path.resolve(here, '../../../gsd-muzey/clients/sasha/muzey/obuchenie');
const OUT = path.resolve(here, '../src/content/materialy/chunks.json');

const MIN = 400;
const MAX = 700;

/** transcript folder → material id (section:slug as in lib/kb/map.ts) */
function folderId(folder) {
  let m;
  if ((m = /^kurs-(.+)$/.exec(folder))) return `kurs:${m[1]}`;
  if ((m = /^vorkshop-(.+)$/.exec(folder))) return `workshops:${m[1]}`;
  if ((m = /^razbor-(\d{4}-\d{2}-\d{2})-(.+)$/.exec(folder))) return `razbory:${m[2]}-${m[1]}`;
  if (folder === 'urok-sait-cherez-claude') return 'neyronki:sait-cherez-claude-2026-09-16';
  return null; // formula-* is split by headings below
}

/** «Формула»: заголовок ## в расшифровке → страница. */
function formulaSlug(heading) {
  const h = heading.toLowerCase();
  const kb = /^3\.(\d+)/.exec(h);
  if (kb) {
    return {
      1: 'kb-3-1-tipy-kontenta', 2: 'kb-3-2-formaty-kontenta', 3: 'kb-3-3-elementy-fishki',
      4: 'kb-3-4-processy-etapy', 5: 'kb-3-5-virusnye-yadra', 6: 'kb-3-6-algoritm',
      7: 'kb-3-7-kontent-plan', 8: 'kb-3-8-optimizaciya', 9: 'kb-3-9-bibliya-kontenta', 10: 'kb-3-10-cheklist',
    }[Number(kb[1])] ?? null;
  }
  if (h.includes('введение')) return 'vvedenie';
  if (h.includes('правила')) return 'pravila';
  if (h.includes('траблшутинг')) return 'troubleshooting';
  if (h.includes('изи')) return 'plan-izi';
  if (h.includes('мид')) return 'plan-mid';
  if (h.includes('хард')) return 'plan-hard';
  if (h.includes('органич')) return 'plan-organic-vibe';
  if (h.includes('пошаговый план')) return 'plan';
  return null; // «Мой пример» пока пустой
}

const clean = (s) => s.replace(/\s+/g, ' ').trim();

function fmt(sec) {
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  const pad = (n) => String(n).padStart(2, '0');
  return h ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

/** Text with [mm:ss] / [hh:mm:ss] marks → chunks that start at a timecode. */
function timedChunks(id, raw) {
  const re = /\[(\d{1,2}):(\d{2})(?::(\d{2}))?\]/g;
  const segs = [];
  let last = null;
  let m;
  while ((m = re.exec(raw)) !== null) {
    if (last) segs.push({ sec: last.sec, text: raw.slice(last.end, m.index) });
    const sec = m[3] !== undefined ? (+m[1]) * 3600 + (+m[2]) * 60 + (+m[3]) : (+m[1]) * 60 + (+m[2]);
    last = { sec, end: re.lastIndex };
  }
  if (last) segs.push({ sec: last.sec, text: raw.slice(last.end) });

  const out = [];
  let cur = null;
  for (const s of segs) {
    const text = clean(s.text);
    if (!text) continue;
    if (!cur) cur = { id, t: fmt(s.sec), start: s.sec, text: '', tl: [] };
    if (cur.text) cur.text += ' ';
    const prev = cur.tl.length ? cur.tl[cur.tl.length - 1] : -1;
    if (s.sec !== prev) cur.tl.push(cur.text.length, s.sec);
    cur.text += text;
    if (cur.text.length >= MAX || (cur.text.length >= MIN && s.sec - cur.start >= 45)) {
      out.push({ id: cur.id, t: cur.t, tl: cur.tl, text: cur.text });
      cur = null;
    }
  }
  if (cur) out.push({ id: cur.id, t: cur.t, tl: cur.tl, text: cur.text });
  return out;
}

/** Plain text → paragraph chunks; long paragraphs are cut at sentence ends. */
function plainChunks(id, raw) {
  const out = [];
  let buf = '';
  const flush = () => { if (clean(buf)) out.push({ id, text: clean(buf) }); buf = ''; };
  for (const para of raw.split(/\n+/)) {
    const p = clean(para);
    if (!p) continue;
    const sentences = p.length > MAX ? p.match(/[^.!?…]+[.!?…]*\s*/g) ?? [p] : [p];
    for (const s of sentences) {
      if (buf && buf.length + s.length > MAX) flush();
      buf = buf ? `${buf} ${s}` : s;
    }
    if (buf.length >= MIN) flush();
  }
  flush();
  return out;
}

const chunks = [];
for (const folder of fs.readdirSync(SRC).sort()) {
  const file = path.join(SRC, folder, 'transcript.txt');
  if (!fs.existsSync(file)) continue;
  const raw = fs.readFileSync(file, 'utf8');

  if (folder.startsWith('formula-')) {
    for (const part of raw.split(/^## /m).slice(1)) {
      const nl = part.indexOf('\n');
      const slug = formulaSlug(part.slice(0, nl));
      if (slug) chunks.push(...plainChunks(`formula:${slug}`, part.slice(nl + 1)));
    }
    continue;
  }

  const id = folderId(folder);
  if (!id) { console.warn('skip', folder); continue; }
  const timed = /^\s*\[\d{1,2}:\d{2}/.test(raw);
  chunks.push(...(timed ? timedChunks(id, raw) : plainChunks(id, raw)));
}

fs.writeFileSync(OUT, JSON.stringify(chunks));
const ids = new Set(chunks.map((c) => c.id));
console.log(`ok: ${chunks.length} chunks, ${ids.size} materials, ${(fs.statSync(OUT).size / 1024).toFixed(0)} KB`);
