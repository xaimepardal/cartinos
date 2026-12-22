import { weekdayIndex, withYear, type Day } from '@colegas/shared';
import { WEEKDAYS } from '@colegas/shared/meetups';
import { dayMonth } from '../../core/lib/format.ts';
import { lang } from '../../core/lib/lang.ts';

export const weekdays = WEEKDAYS[lang];

/** "luns, 21 de decembro" (con ano se non é o actual). */
export function dayLabel(d: Day, year = d.slice(0, 4) !== String(new Date().getFullYear())): string {
  const [y, m, day] = d.split('-').map(Number) as [number, number, number];
  const weekday = weekdays[weekdayIndex(d)]!;
  const date = dayMonth(day, m);
  return `${lang === 'en' ? weekday : weekday.toLowerCase()}, ${year ? withYear(date, y, lang) : date}`;
}
