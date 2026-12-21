import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { checkSvodkaToken, getSvodka, markOpened } from '@/lib/svodka';
import s from './svodka.module.css';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'Сводка',
  robots: { index: false, follow: false },
};

const MONTHS = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'];

function dayLabel(day: string): string {
  const [, m, d] = day.split('-').map(Number);
  return `${d} ${MONTHS[m - 1]}`;
}

function rub(n: number): string {
  return `${Math.round(n).toLocaleString('ru-RU')} ₽`;
}

function plural(n: number, one: string, few: string, many: string): string {
  const a = Math.abs(n) % 100;
  const b = a % 10;
  if (a > 10 && a < 20) return many;
  if (b === 1) return one;
  if (b >= 2 && b <= 4) return few;
  return many;
}

function hm(min: number): string {
  const h = Math.floor(min / 60);
  const m = min % 60;
  if (!h) return `${m} мин`;
  return m ? `${h} ч ${m} мин` : `${h} ч`;
}

export default async function SvodkaPage({
  params,
  searchParams,
}: {
  params: Promise<{ day: string }>;
  searchParams: Promise<{ k?: string }>;
}) {
  const { day } = await params;
  const { k } = await searchParams;
  if (!checkSvodkaToken(day, k)) notFound();

  const [v] = await Promise.all([getSvodka(day), markOpened(day)]);
  const { money, waiting, time } = v;

  const diff = money.amount - money.prevAmount;
  const moneyLine = money.amount === 0 && money.prevAmount === 0
    ? 'Оплат не было ни вчера, ни позавчера'
    : diff === 0
      ? 'Столько же, сколько позавчера'
      : `${diff > 0 ? '↑' : '↓'} ${rub(Math.abs(diff))} к позавчера`;

  return (
    <main className={s.deck}>
      <section className={s.screen}>
        <div className={s.kicker}>Сводка за {dayLabel(day)} · 1 из 3</div>
        <div className={s.label}>Деньги</div>
        <div className={s.big}>{rub(money.amount)}</div>
        <p className={s.line}>{moneyLine}</p>
        <p className={s.sub}>
          Броней 360: {money.bron}
          {money.payments ? ` · ${money.payments} ${plural(money.payments, 'оплата', 'оплаты', 'оплат')} всего` : ''}
        </p>
        <div className={s.next}>листай ↓</div>
      </section>

      <section className={s.screen}>
        <div className={s.kicker}>2 из 3</div>
        <div className={s.label}>Дольше всех ждёт ответа</div>
        {waiting.who ? (
          <>
            <div className={s.big}>{waiting.who}</div>
            <p className={s.line}>
              {waiting.days === 0 ? 'с сегодняшнего дня' : `${waiting.days} ${plural(waiting.days, 'день', 'дня', 'дней')}`} · {waiting.where}
            </p>
            <blockquote className={s.quote}>{waiting.text}</blockquote>
            {waiting.more > 0 && (
              <p className={s.sub}>
                ещё {waiting.more} {plural(waiting.more, 'человек', 'человека', 'человек')} {waiting.more === 1 ? 'ждёт' : 'ждут'} за неделю
              </p>
            )}
          </>
        ) : (
          <>
            <div className={s.big}>Никто</div>
            <p className={s.line}>Все клиенты получили ответ</p>
          </>
        )}
        <div className={s.next}>листай ↓</div>
      </section>

      <section className={s.screen}>
        <div className={s.kicker}>3 из 3</div>
        <div className={s.label}>Время в работе с Claude</div>
        {time.minutes == null ? (
          <>
            <div className={s.big}>—</div>
            <p className={s.line}>Мак не прислал день: был выключен в 23:55</p>
          </>
        ) : (
          <>
            <div className={s.big}>{hm(time.minutes)}</div>
            <p className={s.line}>
              из них на квест 360: <b>{hm(time.questMinutes)}</b>
            </p>
            {time.topOther && (
              <p className={s.sub}>
                больше всего вне 360: «{time.topOther.title}», {hm(time.topOther.minutes)}
              </p>
            )}
          </>
        )}
        <div className={s.end}>Всё на сегодня</div>
      </section>
    </main>
  );
}
