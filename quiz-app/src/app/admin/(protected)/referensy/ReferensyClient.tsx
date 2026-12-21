'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import type { RefItem, RefSetView } from '@/lib/referensy/data';
import styles from './referensy.module.css';

type Filter = 'all' | 'todo' | 'up' | 'down';

const FILTERS: { key: Filter; label: string }[] = [
  { key: 'all', label: 'все' },
  { key: 'todo', label: 'не отмечены' },
  { key: 'up', label: 'нравится' },
  { key: 'down', label: 'не нравится' },
];

const imgUrl = (id: string) => `/api/admin/referensy/img?id=${encodeURIComponent(id)}`;

function passes(item: RefItem, f: Filter) {
  if (f === 'todo') return item.vote === null;
  if (f === 'up') return item.vote === 1;
  if (f === 'down') return item.vote === -1;
  return true;
}

export default function ReferensyClient({ sets, initial }: { sets: { slug: string; title: string }[]; initial: RefSetView }) {
  const router = useRouter();
  const [items, setItems] = useState<RefItem[]>(initial.items);
  const [filter, setFilter] = useState<Filter>('all');
  const [open, setOpen] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => setItems(initial.items), [initial]);

  const vote = useCallback(async (id: string, v: 1 | -1) => {
    let next: number | null = v;
    setItems((prev) =>
      prev.map((it) => {
        if (it.id !== id) return it;
        next = it.vote === v ? null : v;
        return { ...it, vote: next };
      }),
    );
    try {
      const res = await fetch('/api/admin/referensy', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id, vote: next }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      setError(null);
    } catch (e) {
      setError(`Не сохранилось: ${String(e)}. Обнови страницу.`);
    }
  }, []);

  const byGroup = useMemo(() => {
    const m = new Map<string, RefItem[]>();
    for (const it of items) m.set(it.grp, [...(m.get(it.grp) ?? []), it]);
    return m;
  }, [items]);

  const visible = useMemo(() => items.filter((it) => passes(it, filter)), [items, filter]);
  const openIdx = open ? visible.findIndex((it) => it.id === open) : -1;
  const openItem = openIdx >= 0 ? visible[openIdx] : null;

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(null);
      if (e.key === 'ArrowRight' && openIdx < visible.length - 1) setOpen(visible[openIdx + 1].id);
      if (e.key === 'ArrowLeft' && openIdx > 0) setOpen(visible[openIdx - 1].id);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, openIdx, visible]);

  const up = items.filter((i) => i.vote === 1).length;
  const down = items.filter((i) => i.vote === -1).length;

  return (
    <div className={styles.wrap}>
      <header className={styles.head}>
        {sets.length > 1 && (
          <select className={styles.select} value={initial.slug} onChange={(e) => router.push(`/admin/referensy?s=${e.target.value}`)}>
            {sets.map((s) => (
              <option key={s.slug} value={s.slug}>
                {s.title}
              </option>
            ))}
          </select>
        )}
        <h1 className={styles.title}>{initial.title}</h1>
        {initial.intro && <p className={styles.intro}>{initial.intro}</p>}
        <p className={styles.counter}>
          отмечено {up + down} из {items.length} · <span className={styles.upTxt}>нравится {up}</span> ·{' '}
          <span className={styles.downTxt}>нет {down}</span>
        </p>
        <div className={styles.filters}>
          {FILTERS.map((f) => (
            <button key={f.key} className={filter === f.key ? styles.chipOn : styles.chip} onClick={() => setFilter(f.key)}>
              {f.label}
            </button>
          ))}
        </div>
        <nav className={styles.nav}>
          {initial.groups.map((g) => {
            const list = byGroup.get(g.code) ?? [];
            const done = list.filter((i) => i.vote !== null).length;
            return (
              <a key={g.code} href={`#g-${g.code}`} className={done === list.length && list.length ? styles.navDone : styles.navLink}>
                {g.title} <small>{done}/{list.length}</small>
              </a>
            );
          })}
        </nav>
        {error && <p className={styles.error}>{error}</p>}
      </header>

      {initial.groups.map((g) => {
        const list = (byGroup.get(g.code) ?? []).filter((it) => passes(it, filter));
        if (!list.length) return null;
        return (
          <section key={g.code} id={`g-${g.code}`} className={styles.group}>
            <h2 className={styles.gTitle}>{g.title}</h2>
            {g.descr && <p className={styles.gDescr}>{g.descr}</p>}
            {g.example && <p className={styles.gEx}>У нас: {g.example}</p>}
            <div className={styles.grid}>
              {list.map((it) => (
                <figure key={it.id} className={it.vote === 1 ? styles.cardUp : it.vote === -1 ? styles.cardDown : styles.card}>
                  <button className={styles.imgBtn} onClick={() => setOpen(it.id)} aria-label="открыть крупно">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={imgUrl(it.id)} alt="" loading="lazy" />
                  </button>
                  <div className={styles.votes}>
                    <button className={it.vote === 1 ? styles.upOn : styles.up} onClick={() => vote(it.id, 1)}>
                      ✓ да
                    </button>
                    <button className={it.vote === -1 ? styles.downOn : styles.down} onClick={() => vote(it.id, -1)}>
                      ✕ нет
                    </button>
                  </div>
                </figure>
              ))}
            </div>
          </section>
        );
      })}

      {openItem && (
        <div className={styles.lightbox} onClick={() => setOpen(null)}>
          <div className={styles.lbInner} onClick={(e) => e.stopPropagation()}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={imgUrl(openItem.id)} alt="" />
            <div className={styles.lbBar}>
              <button className={styles.lbNav} disabled={openIdx <= 0} onClick={() => setOpen(visible[openIdx - 1].id)}>
                ←
              </button>
              <button className={openItem.vote === 1 ? styles.upOn : styles.up} onClick={() => vote(openItem.id, 1)}>
                ✓ да
              </button>
              <button className={openItem.vote === -1 ? styles.downOn : styles.down} onClick={() => vote(openItem.id, -1)}>
                ✕ нет
              </button>
              <button
                className={styles.lbNav}
                disabled={openIdx >= visible.length - 1}
                onClick={() => setOpen(visible[openIdx + 1].id)}
              >
                →
              </button>
            </div>
            <div className={styles.lbMeta}>
              {initial.groups.find((g) => g.code === openItem.grp)?.title}
              {openItem.link && (
                <>
                  {' · '}
                  <a href={openItem.link} target="_blank" rel="noreferrer">
                    источник
                  </a>
                </>
              )}
              {!openItem.link && openItem.source && ` · ${openItem.source}`}
              <button className={styles.lbClose} onClick={() => setOpen(null)}>
                закрыть
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
