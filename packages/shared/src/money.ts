export type ShareKind = 'fixed' | 'percent';

/** 100 % expresado en puntos básicos. */
export const PERCENT_SCALE = 10_000;

/** Importe mensual en céntimos. `value` son céntimos (fixed) o puntos básicos (percent). Redondeo half-up. */
export function shareAmountCents(monthlyCostCents: number, kind: ShareKind, value: number): number {
  if (kind === 'fixed') return value;
  return Math.floor((monthlyCostCents * value + PERCENT_SCALE / 2) / PERCENT_SCALE);
}

// Formato gallego (gl-ES) hecho a mano: el ICU de algunos navegadores (p. ej. Chrome en Linux) no trae datos de gl
// y Intl caería a en-US ("€12.50"). Miles con ".", decimales con "," y espacio duro antes de € y %.

/** 1234567 → "1.234.567" */
const groupThousands = (int: string): string => int.replace(/\B(?=(\d{3})+(?!\d))/g, '.');

/** Número en formato gl-ES con hasta `maxFraction` decimales (sin ceros sobrantes). `grouping` añade los miles. */
export function formatDecimal(value: number, maxFraction = 2, grouping = true): string {
  const [int = '0', frac = ''] = Math.abs(value).toFixed(maxFraction).split('.');
  const dec = frac.replace(/0+$/, '');
  const sign = value < 0 && (Number(int) > 0 || dec !== '') ? '-' : '';
  return `${sign}${grouping ? groupThousands(int) : int}${dec ? `,${dec}` : ''}`;
}

/** 1250 → "12,50 €" (siempre con dos decimales). */
export function formatCents(cents: number): string {
  const abs = Math.abs(Math.round(cents));
  const sign = cents < 0 && abs > 0 ? '-' : '';
  return `${sign}${groupThousands(String(Math.floor(abs / 100)))},${String(abs % 100).padStart(2, '0')}\u00a0€`;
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

/** 1250 → "12,5 %" */
export function formatPercent(basisPoints: number): string {
  return `${formatDecimal(basisPoints / 100, 2)}\u00a0%`;
}
