import { monthNameOf, weekdayIndex, type Day } from '@colegas/shared';
import { WEEKDAYS_GL } from '@colegas/shared/meetups';

/** "luns, 21 de decembro" (con ano se non é o actual). */
export function dayLabel(d: Day, withYear = d.slice(0, 4) !== String(new Date().getFullYear())): string {
  const [y, m, day] = d.split('-').map(Number) as [number, number, number];
  return `${WEEKDAYS_GL[weekdayIndex(d)]!.toLowerCase()}, ${day} de ${monthNameOf(m)}${withYear ? ` de ${y}` : ''}`;
}
