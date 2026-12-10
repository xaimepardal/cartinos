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

/** Día de pago efectivo en un mes: `billingDay` recortado al último día del mes. */
export function dueDay(p: Period, billingDay: number): number {
  return Math.min(billingDay, daysInMonth(p));
}

/** Último periodo cuyo día de pago ya ha llegado (hoy incluido). */
export function lastDuePeriod(now: Date, billingDay: number): Period {
  const { period, day } = localDate(now);
  return day >= dueDay(period, billingDay) ? period : addMonths(period, -1);
}

/** Primer periodo a facturar para algo creado ahora: este mes si su día de pago no ha pasado, si no el siguiente. */
export function firstPeriod(now: Date, billingDay: number): Period {
  const { period, day } = localDate(now);
  return day <= dueDay(period, billingDay) ? period : addMonths(period, 1);
}

/** ¿Hoy es día de pago de este producto? */
export function isDueToday(now: Date, billingDay: number): boolean {
  const { period, day } = localDate(now);
  return day === dueDay(period, billingDay);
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

/**
 * Periodos que deben tener cargo para una share, hasta `current` incluido
 * (`current` = `lastDuePeriod(now, billingDay)` del producto).
 * `endPeriod` es el último mes facturable de la share; `archivedPeriod` el mes en que se archivó
 * el producto (ese mes ya no se factura).
 */
export function billablePeriods(
  startPeriod: Period,
  endPeriod: Period | null,
  archivedPeriod: Period | null,
  current: Period,
): Period[] {
  let last = current;
  if (endPeriod !== null && comparePeriods(endPeriod, last) < 0) last = endPeriod;
  if (archivedPeriod !== null) {
    const beforeArchive = addMonths(archivedPeriod, -1);
    if (comparePeriods(beforeArchive, last) < 0) last = beforeArchive;
  }
  return periodRange(startPeriod, last);
}

// Nombres de mes en gallego (tabla propia: no depende de que el ICU del navegador traiga datos de gl).
const MONTHS = ['xaneiro', 'febreiro', 'marzo', 'abril', 'maio', 'xuño', 'xullo', 'agosto', 'setembro', 'outubro', 'novembro', 'decembro'];

/** Nombre del mes `m` (1–12): 12 → 'decembro'. */
export const monthNameOf = (m: number): string => MONTHS[m - 1] ?? '';

/** '2026-03' → 'marzo' */
export const monthName = (p: Period): string => monthNameOf(Number(p.slice(5, 7)));

/** '2026-12' → 'decembro de 2026' */
export const monthLabel = (p: Period): string => `${monthName(p)} de ${p.slice(0, 4)}`;
