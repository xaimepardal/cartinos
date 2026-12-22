// Día de pago y meses que se cobran (regla 5).
import { addMonths, comparePeriods, daysInMonth, localDate, periodRange, type Period } from '../core/period.ts';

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
