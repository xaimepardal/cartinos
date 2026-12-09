export type ShareKind = 'fixed' | 'percent';

/** 100 % expresado en puntos básicos. */
export const PERCENT_SCALE = 10_000;

/** Importe mensual en céntimos. `value` son céntimos (fixed) o puntos básicos (percent). Redondeo half-up. */
export function shareAmountCents(monthlyCostCents: number, kind: ShareKind, value: number): number {
  if (kind === 'fixed') return value;
  return Math.floor((monthlyCostCents * value + PERCENT_SCALE / 2) / PERCENT_SCALE);
}

const eur = new Intl.NumberFormat('es-ES', { style: 'currency', currency: 'EUR' });

export function formatCents(cents: number): string {
  return eur.format(cents / 100);
}

/** "12,5" | "12.50" | "12" → céntimos. null si no es un importe válido. */
export function parseEuros(input: string): number | null {
  const s = input.trim().replace(',', '.');
  if (!/^\d+(\.\d{1,2})?$/.test(s)) return null;
  const [int, dec = ''] = s.split('.') as [string, string?];
  return Number(int) * 100 + Number(dec.padEnd(2, '0'));
}

/** "12,5" → 1250 puntos básicos. Misma escala ×100 que los euros. */
export const parsePercent = parseEuros;

export function formatPercent(basisPoints: number): string {
  return `${(basisPoints / 100).toLocaleString('es-ES', { maximumFractionDigits: 2 })} %`;
}
