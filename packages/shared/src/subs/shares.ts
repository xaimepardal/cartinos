export type ShareKind = 'fixed' | 'percent';

/** 100 % expresado en puntos básicos. */
export const PERCENT_SCALE = 10_000;

/** Importe mensual en céntimos. `value` son céntimos (fixed) o puntos básicos (percent). Redondeo half-up. */
export function shareAmountCents(monthlyCostCents: number, kind: ShareKind, value: number): number {
  if (kind === 'fixed') return value;
  return Math.floor((monthlyCostCents * value + PERCENT_SCALE / 2) / PERCENT_SCALE);
}
