// Formato hecho a mano: el ICU de algunos navegadores (p. ej. Chrome en Linux) no trae datos de gl e Intl caería a en-US.
import type { Lang, Text } from './i18n.ts';

/** 1234567 → "1.234.567" (en inglés, "1,234,567") */
const groupThousands = (int: string, lang: Lang): string => int.replace(/\B(?=(\d{3})+(?!\d))/g, lang === 'en' ? ',' : '.');
const point = (lang: Lang) => (lang === 'en' ? '.' : ',');

/** Número con hasta `maxFraction` decimales (sin ceros sobrantes). `grouping` añade los miles. */
export function formatDecimal(value: number, lang: Lang, maxFraction = 2, grouping = true): string {
  const [int = '0', frac = ''] = Math.abs(value).toFixed(maxFraction).split('.');
  const dec = frac.replace(/0+$/, '');
  const sign = value < 0 && (Number(int) > 0 || dec !== '') ? '-' : '';
  return `${sign}${grouping ? groupThousands(int, lang) : int}${dec ? `${point(lang)}${dec}` : ''}`;
}

/** 1250 → "12,50 €" (en inglés, "€12.50"); siempre con dos decimales. */
export function formatCents(cents: number, lang: Lang): string {
  const abs = Math.abs(Math.round(cents));
  const sign = cents < 0 && abs > 0 ? '-' : '';
  const amount = `${groupThousands(String(Math.floor(abs / 100)), lang)}${point(lang)}${String(abs % 100).padStart(2, '0')}`;
  return lang === 'en' ? `${sign}€${amount}` : `${sign}${amount}\u00a0€`;
}
export const moneyText = (cents: number): Text => (lang) => formatCents(cents, lang);

/** "12,5" | "12.50" | "12" → céntimos. null si no es un importe válido. */
export function parseEuros(input: string): number | null {
  const s = input.trim().replace(',', '.');
  if (!/^\d+(\.\d{1,2})?$/.test(s)) return null;
  const [int, dec = ''] = s.split('.') as [string, string?];
  return Number(int) * 100 + Number(dec.padEnd(2, '0'));
}

/** "12,5" → 1250 puntos básicos. Misma escala ×100 que los euros. */
export const parsePercent = parseEuros;

/** 1250 → "12,5 %" (en inglés, "12.5%") */
export function formatPercent(basisPoints: number, lang: Lang): string {
  return `${formatDecimal(basisPoints / 100, lang)}${lang === 'en' ? '' : '\u00a0'}%`;
}
