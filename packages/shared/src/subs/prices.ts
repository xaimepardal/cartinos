// Historial de precios de un producto (regla 25): tramos { from, monthlyCostCents } ordenados por `from`.
import type { PricePoint } from './api.ts';
import { comparePeriods, type Period } from '../core/period.ts';

/** Ordena por `from` y quita los tramos que repiten el precio del anterior. */
export function normalizePrices(prices: readonly PricePoint[]): PricePoint[] {
  const sorted = [...prices].sort((a, b) => comparePeriods(a.from, b.from));
  const out: PricePoint[] = [];
  for (const p of sorted) {
    const last = out.at(-1);
    if (last && last.from === p.from) last.monthlyCostCents = p.monthlyCostCents;
    else if (!last || last.monthlyCostCents !== p.monthlyCostCents) out.push({ from: p.from, monthlyCostCents: p.monthlyCostCents });
  }
  return out;
}

/** Precio que rige en `period`: el del último tramo con from ≤ period (o el primero, si el mes es anterior a todos). */
export function priceAt(prices: readonly PricePoint[], period: Period): number {
  let found: PricePoint | undefined = prices[0];
  for (const p of prices) {
    if (comparePeriods(p.from, period) <= 0) found = p;
    else break;
  }
  if (!found) throw new Error('producto sin precios');
  return found.monthlyCostCents;
}

/**
 * Fija `monthlyCostCents` desde `from` en adelante: los tramos desde ese mes se sustituyen por uno nuevo y se fusionan
 * los iguales consecutivos. Volver a guardar el precio anterior desde el mes de un cambio programado lo cancela.
 */
export function setPriceFrom(prices: readonly PricePoint[], from: Period, monthlyCostCents: number): PricePoint[] {
  return normalizePrices([...prices.filter((p) => comparePeriods(p.from, from) < 0), { from, monthlyCostCents }]);
}

/** Precios distintos que rigen desde `period` (incluido) en adelante: el vigente en ese mes y los posteriores. */
export function pricesFrom(prices: readonly PricePoint[], period: Period): number[] {
  return [priceAt(prices, period), ...prices.filter((p) => comparePeriods(p.from, period) > 0).map((p) => p.monthlyCostCents)];
}

/** Cambios de precio posteriores a `now`. El primer tramo no cuenta: es el precio inicial, aunque el producto aún no haya empezado. */
export const scheduledPrices = (prices: readonly PricePoint[], now: Period): PricePoint[] =>
  prices.slice(1).filter((p) => comparePeriods(p.from, now) > 0);

export const samePrices = (a: readonly PricePoint[], b: readonly PricePoint[]): boolean =>
  a.length === b.length && a.every((p, i) => p.from === b[i]!.from && p.monthlyCostCents === b[i]!.monthlyCostCents);
