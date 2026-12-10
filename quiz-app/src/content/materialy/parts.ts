// «Материалы»: 8 частей метода 360 и к каким частям относится каждый материал.
//
// Части те же, что в интервью и маршрутной карте: ключ part у ступени и задачи
// карты совпадает с ключом здесь, поэтому фильтр «Мне нужно» бьётся с картой.
//
// Файл без приватного содержимого: его можно импортировать и в клиентский код.

export type PartKey =
  | 'golova' | 'pozicionirovanie' | 'produkt' | 'kontent'
  | 'voronka' | 'prodazhi' | 'masshtab' | 'neyronki';

export interface Part {
  key: PartKey;
  label: string;
  /** одна строка: что это за часть */
  meaning: string;
}

export const PARTS: Part[] = [
  { key: 'golova', label: 'Голова', meaning: 'Зачем ведёшь блог и против кого' },
  { key: 'pozicionirovanie', label: 'Позиционирование и стиль', meaning: 'Кто ты и чем отличаешься' },
  { key: 'produkt', label: 'Продукт и оффер', meaning: 'Что продаёшь, за сколько и как это взять' },
  { key: 'kontent', label: 'Контент', meaning: 'Как о тебе узнают: рилсы и карусели' },
  { key: 'voronka', label: 'Воронка', meaning: 'Как человек доходит от рилса до заявки' },
  { key: 'prodazhi', label: 'Продажи', meaning: 'Заявка превращается в оплату' },
  { key: 'masshtab', label: 'Масштаб', meaning: 'Больше контента, чаще, новые площадки' },
  { key: 'neyronki', label: 'Нейронки', meaning: 'Роботы делают работу за тебя' },
];

export const PART_KEYS = PARTS.map((p) => p.key);

export function isPartKey(v: unknown): v is PartKey {
  return typeof v === 'string' && (PART_KEYS as string[]).includes(v);
}

/**
 * Материал → части, главная первой. Ключ `section:slug` как в карте материалов
 * (lib/kb/map.ts), приложения под ключом `app:<path>`.
 * Новый материал без строки здесь попадает в «Контент» (см. lib/materialy/catalog.ts).
 */
export const MATERIAL_PARTS: Record<string, PartKey[]> = {
  // ── курс «Новый уровень контента» ──
  'kurs:00-vstuplenie': ['golova', 'kontent'], // диагностика своего уровня
  'kurs:01-cel-i-motivaciya': ['golova'],
  'kurs:02-uroven-1': ['golova', 'kontent'], // страхи, которые не дают снимать
  'kurs:03-uroven-2': ['golova', 'kontent'],
  'kurs:04-uroven-3': ['pozicionirovanie', 'kontent'], // своя форма и своя правда
  'kurs:05-uroven-4': ['kontent', 'masshtab'], // время, расписание, чужие руки
  'kurs:06-uroven-5': ['kontent', 'pozicionirovanie'],
  'kurs:07-obshaya-formula': ['kontent', 'pozicionirovanie'], // карта смыслов + формула единицы
  'kurs:08-uroven-6': ['masshtab'],
  'kurs:09-final': ['golova', 'kontent'],
  'kurs:10-praktikum-upakovka': ['kontent', 'neyronki'],

  // ── промпты ──
  'prompty:karta-zhizni': ['golova'],
  'prompty:antividenie': ['golova'],
  'prompty:pochemu-brosil': ['golova'],
  'prompty:supersila': ['pozicionirovanie'],
  'prompty:vo-chto-veryu': ['pozicionirovanie'],
  'prompty:karta-smyslov': ['pozicionirovanie', 'kontent'],
  'prompty:razobrat-edinicu': ['kontent'],

  // ── «Формула вирусного контента» ──
  'formula:vvedenie': ['kontent'],
  'formula:pravila': ['kontent'],
  'formula:plan': ['kontent'],
  'formula:plan-izi': ['kontent'],
  'formula:plan-mid': ['kontent'],
  'formula:plan-hard': ['kontent'],
  'formula:plan-organic-vibe': ['kontent'],
  'formula:kb-3-1-tipy-kontenta': ['kontent'],
  'formula:kb-3-2-formaty-kontenta': ['kontent'],
  'formula:kb-3-3-elementy-fishki': ['kontent', 'pozicionirovanie'],
  'formula:kb-3-4-processy-etapy': ['kontent', 'masshtab'],
  'formula:generator-idey': ['kontent'],
  'formula:scenarii': ['kontent'],
  'formula:syomki': ['kontent'],
  'formula:montazh': ['kontent'],
  'formula:oblozhki': ['kontent'],
  'formula:kb-3-5-virusnye-yadra': ['kontent'],
  'formula:kb-3-6-algoritm': ['kontent'],
  'formula:kb-3-7-kontent-plan': ['kontent', 'masshtab'],
  'formula:kb-3-8-optimizaciya': ['kontent'],
  'formula:kb-3-9-bibliya-kontenta': ['kontent'],
  'formula:kb-3-10-cheklist': ['kontent'],
  'formula:troubleshooting': ['kontent'], // мало просмотров, подписок, лайков: всё про ролики

  // ── воркшопы ──
  'workshops:soldout': ['produkt', 'prodazhi'],
  'workshops:cash-magnity': ['voronka'],
  'workshops:zayavki': ['voronka', 'prodazhi'],
  'workshops:unikalnyy-format': ['kontent', 'pozicionirovanie'], // формат роликов, чтобы выделиться в ленте
  'workshops:prodayushchiy-kontent': ['kontent', 'voronka'],
  'workshops:prodayushchiy-kontent-2': ['kontent', 'voronka'],
  'workshops:prodayushchiy-kontent-3': ['kontent', 'pozicionirovanie'],
  'workshops:kontent-plan': ['kontent'],
  'workshops:kontent-chuzhimi-rukami': ['masshtab', 'kontent'],
  'workshops:vashi-10-pokupateley': ['prodazhi', 'voronka'],
  'workshops:metod-mani-meykera': ['voronka', 'prodazhi', 'produkt'], // 5 баз: контент → канал → диалоги → услуга
  'workshops:formula-content': ['kontent'],
  'workshops:vot-eto-leto': ['prodazhi', 'voronka'], // тёплая база, диалоги, промо-кампания
  'workshops:ssat-nelzya-prodavat': ['golova', 'prodazhi'], // страх продавать

  // ── разборы ──
  'razbory:razbor-sozvona-dasha-2026-08-17': ['prodazhi'],
  'razbory:prodayushchiy-sozvon-2026-08-02': ['prodazhi'],

  // ── нейронки ──
  'neyronki:sait-cherez-claude-2026-09-16': ['neyronki', 'voronka'], // лендинг с заявками

  // ── групповые созвоны (по тегам и описанию встречи) ──
  'sozvony:2026-12-07-2': ['kontent', 'golova'],
  'sozvony:2026-12-07': ['golova', 'kontent'],
  'sozvony:2026-11-30': ['kontent'],
  'sozvony:2026-11-23': ['voronka', 'kontent'], // вебинар и база, проверка темы
  'sozvony:2026-11-16': ['produkt', 'kontent'], // рекуррент и календарь продуктов
  'sozvony:2026-11-09': ['kontent', 'golova', 'masshtab'], // расписание, долина отчаяния, «дорогой ремесленник»
  'sozvony:2026-11-02-2': ['produkt', 'kontent'],
  'sozvony:2026-11-02': ['golova'],
  'sozvony:2026-10-26-2': ['kontent', 'produkt'],
  'sozvony:2026-10-26': ['produkt', 'kontent'],
  'sozvony:2026-10-19-2': ['kontent', 'pozicionirovanie'],
  'sozvony:2026-10-19': ['golova', 'kontent'],
  'sozvony:2026-10-13-2': ['pozicionirovanie', 'golova'],
  'sozvony:2026-10-13': ['golova', 'kontent', 'prodazhi'], // перфекционизм, выложенный ролик, запуск
  'sozvony:2026-10-05-2': ['prodazhi', 'voronka'],
  'sozvony:2026-10-05': ['produkt'],
  'sozvony:2026-09-28-2': ['golova', 'kontent'],
  'sozvony:2026-09-28': ['produkt', 'kontent'], // оффер в карусели, первый слайд
  'sozvony:2026-09-21': ['pozicionirovanie', 'kontent'],
  'sozvony:2026-09-14-2': ['pozicionirovanie', 'produkt'],
  'sozvony:2026-09-14': ['kontent'],
  'sozvony:2026-09-07': ['pozicionirovanie', 'golova'],
  'sozvony:2026-08-31': ['kontent', 'prodazhi'],
  'sozvony:2026-08-24': ['kontent', 'pozicionirovanie'], // смысл и упаковка, вера, сегмент
  'sozvony:2026-08-17': ['prodazhi', 'produkt'],
  'sozvony:2026-08-10': ['prodazhi'],
  'sozvony:2026-08-03': ['produkt', 'prodazhi'],

  // ── приложения ──
  'app:/optimizator': ['kontent'],
  'app:/zalety': ['kontent'],
  'app:/uniq': ['masshtab', 'kontent'], // много версий одного ролика для пробных
  'app:/potok': ['kontent', 'neyronki'],
};
