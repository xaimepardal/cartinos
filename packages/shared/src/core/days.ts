// Días 'YYYY-MM-DD', en hora de Madrid; semana de lunes a domingo.
import type { Text } from './i18n.ts';
import { localDate, monthLabel } from './period.ts';

export type Day = string;

const DAY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

export function isDay(v: unknown): v is Day {
  const m = typeof v === 'string' ? DAY_RE.exec(v) : null;
  if (!m) return false;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return d.toISOString().slice(0, 10) === v;
}

const toUtc = (d: Day) => Date.parse(`${d}T00:00:00Z`);
export const fromUtc = (ms: number): Day => new Date(ms).toISOString().slice(0, 10);

export const addDays = (d: Day, n: number): Day => fromUtc(toUtc(d) + n * 86_400_000);
export const daysBetween = (a: Day, b: Day): number => Math.round((toUtc(b) - toUtc(a)) / 86_400_000);
/** 0 = luns … 6 = domingo. */
export const weekdayIndex = (d: Day): number => (new Date(toUtc(d)).getUTCDay() + 6) % 7;

/** Hoxe en Madrid. */
export function todayOf(now: Date): Day {
  const { period, day } = localDate(now);
  return `${period}-${String(day).padStart(2, '0')}`;
}

/** '2027-01-05' → "05/01/2027" (en inglés, "5 January 2027": el orden de día y mes depende del país) */
export const dayText = (d: Day): Text => (lang) =>
  (lang === 'en' ? `${Number(d.slice(8))} ${monthLabel(d.slice(0, 7), lang)}` : d.split('-').reverse().join('/'));
