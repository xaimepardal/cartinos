import type { Lang, Text } from './i18n.ts';

/** Mes de facturación en formato 'YYYY-MM'. */
export type Period = string;

export const TIME_ZONE = 'Europe/Madrid';
const PERIOD_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

export function isPeriod(value: unknown): value is Period {
  return typeof value === 'string' && PERIOD_RE.test(value);
}

export function periodOf(date: Date, timeZone: string = TIME_ZONE): Period {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric', month: '2-digit' }).formatToParts(date);
  const year = parts.find((p) => p.type === 'year')?.value;
  const month = parts.find((p) => p.type === 'month')?.value;
  return `${year}-${month}`;
}

/** Fecha local (Madrid) de un instante: periodo y día del mes. */
export function localDate(date: Date, timeZone: string = TIME_ZONE): { period: Period; day: number } {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(date);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
  return { period: `${get('year')}-${get('month')}`, day: Number(get('day')) };
}

export function daysInMonth(p: Period): number {
  const [y, m] = p.split('-').map(Number) as [number, number];
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

function toIndex(p: Period): number {
  const [y, m] = p.split('-').map(Number) as [number, number];
  return y * 12 + (m - 1);
}

function fromIndex(i: number): Period {
  const y = Math.floor(i / 12);
  const m = (i % 12) + 1;
  return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}`;
}

export function addMonths(p: Period, n: number): Period {
  return fromIndex(toIndex(p) + n);
}

export function comparePeriods(a: Period, b: Period): number {
  return toIndex(a) - toIndex(b);
}

/** Periodos desde `from` hasta `to`, ambos incluidos. Vacío si from > to. */
export function periodRange(from: Period, to: Period): Period[] {
  const out: Period[] = [];
  for (let i = toIndex(from); i <= toIndex(to); i++) out.push(fromIndex(i));
  return out;
}

// Tabla propia: no depende de que el ICU del navegador traiga datos de gl.
const MONTHS: Record<Lang, readonly string[]> = {
  gl: ['xaneiro', 'febreiro', 'marzo', 'abril', 'maio', 'xuño', 'xullo', 'agosto', 'setembro', 'outubro', 'novembro', 'decembro'],
  es: ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'],
  en: ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'],
};

/** Nombre del mes `m` (1–12): 12 → 'decembro'. */
export const monthNameOf = (m: number, lang: Lang): string => MONTHS[lang][m - 1] ?? '';

/** '2026-03' → 'marzo' */
export const monthName = (p: Period, lang: Lang): string => monthNameOf(Number(p.slice(5, 7)), lang);

/** ('decembro', 2026) → 'decembro de 2026' (en inglés, 'December 2026') */
export const withYear = (month: string, year: string | number, lang: Lang): string => `${month}${lang === 'en' ? ' ' : ' de '}${year}`;

/** '2026-12' → 'decembro de 2026' */
export const monthLabel = (p: Period, lang: Lang): string => withYear(monthName(p, lang), p.slice(0, 4), lang);
export const monthText = (p: Period): Text => (lang) => monthLabel(p, lang);
