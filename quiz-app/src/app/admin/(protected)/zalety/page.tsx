import Link from 'next/link';
import { cohorts, weekStats } from '@/lib/zalety/stats';
import { listJournal, type JournalEntry } from '@/lib/zalety-agent/journal';

export const dynamic = 'force-dynamic';

// «Залёты ниши»: воронка, поведение внутри, рефералка, предложения, ошибки. Данные: src/lib/zalety/stats.ts.
const WINDOWS = [1, 7, 30];

const th: React.CSSProperties = {
  textAlign: 'left', padding: '9px 12px', fontSize: '0.7rem', letterSpacing: '0.06em', textTransform: 'uppercase',
  color: 'var(--text-muted)', borderBottom: '1px solid rgba(0,240,255,0.15)', whiteSpace: 'nowrap',
};
const td: React.CSSProperties = { padding: '8px 12px', fontSize: '0.85rem', borderBottom: '1px solid rgba(255,255,255,0.05)', verticalAlign: 'top' };
const tdNum: React.CSSProperties = { ...td, textAlign: 'right', whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' };
const h2: React.CSSProperties = { fontSize: '1rem', margin: '28px 0 10px' };
const pct = (a: number, b: number) => (b ? `${Math.round((a / b) * 100)}%` : '—');

function Table({ head, rows }: { head: string[]; rows: (string | number)[][] }) {
  return (
    <div style={{ overflowX: 'auto' }}>
      <table style={{ borderCollapse: 'collapse', width: '100%', maxWidth: 820 }}>
        <thead><tr>{head.map((h, i) => <th key={h} style={i ? { ...th, textAlign: 'right' } : th}>{h}</th>)}</tr></thead>
        <tbody>{rows.map((r, i) => <tr key={i}>{r.map((c, j) => <td key={j} style={j ? tdNum : td}>{c}</td>)}</tr>)}</tbody>
      </table>
    </div>
  );
}

export default async function ZaletyAdmin({ searchParams }: { searchParams: Promise<{ d?: string }> }) {
  const { d } = await searchParams;
  const days = WINDOWS.find((x) => String(x) === d) ?? 7;
  const [s, coh, journal] = await Promise.all([weekStats(days), cohorts(), listJournal(20)]);
  const back = (n: number | null, people: number) => (n === null ? 'идёт' : `${n} · ${pct(n, people)}`);
  const funnel: [string, number][] = [
    ['Экран подписки', s.subScreenPeople],
    ['Нажали «Я подписался»', s.subRetryPeople],
    ['Открывали с нишей', s.openPeople],
    ['Видели хоть одну карточку', s.cardPeople],
    ['Открыли рилс', s.reelPeople],
    ['Видели «позови друга»', s.refViewPeople],
    ['Поделились ссылкой', s.refSharePeople],
  ];
  return (
    <div style={{ padding: '24px 20px 60px' }}>
      <h1 style={{ fontSize: '1.4rem', margin: '0 0 6px' }}>Залёты ниши</h1>
      <p style={{ color: 'var(--text-muted)', margin: '0 0 12px', fontSize: '0.85rem' }}>
        Люди считаются уникальными за окно. Страница: <a href="https://world.thesashatoyz.com/zalety" style={{ color: 'inherit' }}>/zalety</a>
      </p>
      <div style={{ display: 'flex', gap: 8 }}>
        {WINDOWS.map((w) => (
          <Link key={w} href={`/admin/zalety?d=${w}`} style={{
            padding: '6px 12px', borderRadius: 8, fontSize: '0.8rem', textDecoration: 'none',
            border: '1px solid rgba(0,240,255,0.25)', color: w === days ? '#000' : 'inherit', background: w === days ? 'rgb(0,240,255)' : 'transparent',
          }}>{w === 1 ? 'сутки' : `${w} дней`}</Link>
        ))}
      </div>

      <h2 style={h2}>Итог</h2>
      <Table head={['', 'людей']} rows={[
        ['Выбрали нишу (всего)', s.withNiche],
        [`Выбрали нишу за ${days} дн.`, s.newNiche],
        ['Открывали 2+ раза (всего)', s.returning],
        ['Пробовали сменить нишу раньше 30 дней', s.blockedPeople],
        ['Время вовлечённости на человека, медиана', `${s.timeMedian} с`],
        ['…у четверти самых вовлечённых больше', `${s.timeP75} с`],
        ['Ошибок за окно', s.errors],
      ]} />

      <h2 style={h2}>Возвращаемость по неделям</h2>
      <p style={{ color: 'var(--text-muted)', margin: '0 0 8px', fontSize: '0.8rem' }}>
        Неделя первого открытия (с понедельника, МСК) и сколько из этих людей открыли снова через 1, 2, 3 недели. Цель: через неделю 30%+.
      </p>
      <Table head={['неделя', 'новых', 'через 1', 'через 2', 'через 3']}
        rows={coh.slice(-10).reverse().map((c: Awaited<ReturnType<typeof cohorts>>[number]) => [c.cohort.slice(8, 10) + '.' + c.cohort.slice(5, 7), c.people, back(c.w1, c.people), back(c.w2, c.people), back(c.w3, c.people)])} />

      <h2 style={h2}>Журнал агента</h2>
      {journal.length ? (
        <div style={{ display: 'grid', gap: 10, maxWidth: 820 }}>
          {journal.map((j: JournalEntry) => (
            <div key={j.id} style={{ border: '1px solid rgba(0,240,255,0.15)', borderRadius: 10, padding: '10px 14px', fontSize: '0.85rem', lineHeight: 1.45 }}>
              <div style={{ color: 'var(--text-muted)', fontSize: '0.75rem', marginBottom: 4 }}>
                {j.at.slice(8, 10)}.{j.at.slice(5, 7)} · {j.verdict ? { kept: 'оставили', reverted: 'откатили', 'no-effect': 'без эффекта' }[j.verdict] ?? j.verdict : `замер ${j.checkAt.slice(8, 10)}.${j.checkAt.slice(5, 7)}`}
                {j.pr ? <> · <a href={j.pr} style={{ color: 'inherit' }}>правка</a></> : null}
              </div>
              <div><b>Заметил:</b> {j.noticed}</div>
              <div><b>Думаю:</b> {j.hypothesis}</div>
              <div><b>Поменял:</b> {j.change}</div>
              <div><b>Смотрю:</b> {j.metric}, было {j.baseline}</div>
              {j.result ? <div><b>Через неделю:</b> {j.result}</div> : null}
            </div>
          ))}
        </div>
      ) : <p style={{ color: 'var(--text-muted)', fontSize: '0.85rem' }}>Записей пока нет.</p>}

      <h2 style={h2}>Поведение внутри</h2>
      <Table head={['шаг', 'людей', 'от открывших']} rows={funnel.map(([k, n]) => [k, n, pct(n, s.openPeople)])} />

      <h2 style={h2}>До какой карточки долистывают</h2>
      <Table head={['карточка', 'людей']} rows={s.depth.map((r) => [`№${r.pos}`, r.n])} />

      <h2 style={h2}>Откуда открывают</h2>
      <Table head={['источник', 'людей']} rows={[
        ...s.opensBySrc.map((r) => [r.src === 'pn' ? 'сообщение в понедельник' : r.src, r.n]),
        ...s.starts.map((r) => [`бот /start zl${r.src === 'ref' ? '_<друг>' : r.src === 'direct' ? '' : '_' + r.src}`, r.n]),
      ]} />

      <h2 style={h2}>Рефералка</h2>
      <Table head={['', 'людей']} rows={[
        ['Поделились ссылкой', s.refSharePeople],
        ['Пришли по ссылке друга', s.refStarts],
        ['Засчитано друзей', s.refCredited],
      ]} />
      {s.topRef.length > 0 && <Table head={['кто позвал (telegram id)', 'пришло', 'засчитано']} rows={s.topRef.map((r) => [r.referrer, r.invited, r.credited])} />}

      <h2 style={h2}>Предложения (A/B)</h2>
      <Table head={['вариант', 'показали', 'нажали', 'CTR']} rows={s.offers.map((o) => [
        o.offer === 'potok' ? '«Поток Спроса» (zalety_a)' : o.offer === '360' ? 'лист 360 (zalety_b)' : o.offer, o.views, o.clicks, pct(o.clicks, o.views),
      ])} />
      <p style={{ color: 'var(--text-muted)', fontSize: '0.8rem' }}>Оплаты по этим ссылкам смотреть в «Посты» и «Выручка» по utm_medium zalety_a / zalety_b.</p>

      <h2 style={h2}>Ниши</h2>
      <Table head={['ниша', 'людей']} rows={s.topNiches.map((r) => [r.title, r.n])} />
      {s.custom.length > 0 && (<>
        <h2 style={h2}>«Моей ниши нет»</h2>
        <ul style={{ margin: 0, paddingLeft: 18, fontSize: '0.85rem' }}>{s.custom.map((c, i) => <li key={i}>{c}</li>)}</ul>
      </>)}

      <h2 style={h2}>Последние ошибки</h2>
      <Table head={['когда', 'что', 'где', 'кто']} rows={s.lastErrors.map((e) => [
        new Date(e.at).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }),
        `${e.ev}: ${(e.msg ?? '').slice(0, 140)}`, e.where ?? '', e.tg ?? '',
      ])} />
    </div>
  );
}
