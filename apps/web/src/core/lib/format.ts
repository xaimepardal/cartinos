// Formatos en el idioma de la página. En gallego, a mano: el ICU de algunos navegadores (p. ej. Chrome en Linux) no trae
// sus datos e Intl caería a en-US.
import * as shared from '@colegas/shared';
import type { Period } from '@colegas/shared';
import { lang } from './lang.ts';

export const formatCents = (cents: number): string => shared.formatCents(cents, lang);
export const formatPercent = (basisPoints: number): string => shared.formatPercent(basisPoints, lang);
export const formatDecimal = (value: number, maxFraction?: number, grouping?: boolean): string => shared.formatDecimal(value, lang, maxFraction, grouping);
export const monthLabel = (p: Period): string => shared.monthLabel(p, lang);
export const monthName = (p: Period): string => shared.monthName(p, lang);

const UNITS = { gl: ['mes', 'meses'], es: ['mes', 'meses'], en: ['month', 'months'] } as const;
/** "1 mes", "9 meses". */
export const monthsText = (n: number): string => `${n} ${UNITS[lang][n === 1 ? 0 : 1]}`;

/** Fecha del servidor: ISO o 'YYYY-MM-DD HH:MM:SS' de SQLite (UTC sin zona). */
export function parseServerDate(s: string): Date {
  const iso = s.includes('T') ? s : s.replace(' ', 'T');
  return new Date(/(Z|[+-]\d\d:?\d\d)$/.test(iso) ? iso : `${iso}Z`);
}

const pad2 = (n: number) => String(n).padStart(2, '0');

/** Partes numéricas de una fecha en una zona horaria (en-GB solo para leer números: siempre está en el ICU). */
function dateParts(date: Date, timeZone?: string): { y: number; m: number; d: number; hh: number; mm: number } {
  if (!timeZone) return { y: date.getFullYear(), m: date.getMonth() + 1, d: date.getDate(), hh: date.getHours(), mm: date.getMinutes() };
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone, year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', hourCycle: 'h23',
  }).formatToParts(date);
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value);
  return { y: get('year'), m: get('month'), d: get('day'), hh: get('hour') % 24, mm: get('minute') };
}

/** "10 de decembro" (en inglés, "10 December"). */
export const dayMonth = (day: number, month: number): string => `${day}${lang === 'en' ? ' ' : ' de '}${shared.monthNameOf(month, lang)}`;

/** "21/12" (en inglés, "21 Dec") e o ano se non é o actual. */
export function shortDay(d: shared.Day): string {
  const [year, month, day] = d.split('-') as [string, string, string];
  const parts = [day, lang === 'en' ? shared.monthNameOf(Number(month), lang).slice(0, 3) : month, ...(year === shared.todayOf(new Date()).slice(0, 4) ? [] : [year])];
  return parts.join(lang === 'en' ? ' ' : '/');
}

/** "10 de decembro de 2026, 14:05" (hora local o de `timeZone`). */
export function formatDateTime(date: Date, timeZone?: string): string {
  const { y, m, d, hh, mm } = dateParts(date, timeZone);
  return `${shared.withYear(dayMonth(d, m), y, lang)}, ${pad2(hh)}:${pad2(mm)}`;
}

/** Mes en curso (hora de Madrid, como el servidor). */
export const currentPeriod = (): Period => shared.periodOf(new Date());

type RelUnit = { unit: Intl.RelativeTimeFormatUnit; size: number; one: string; many: string; past?: string; next?: string; past2?: string; next2?: string };
const REL_UNITS: RelUnit[] = [
  { unit: 'year', size: 31_536_000, one: 'ano', many: 'anos', past: 'o ano pasado', next: 'o próximo ano' },
  { unit: 'month', size: 2_592_000, one: 'mes', many: 'meses', past: 'o mes pasado', next: 'o próximo mes' },
  { unit: 'week', size: 604_800, one: 'semana', many: 'semanas', past: 'a semana pasada', next: 'a próxima semana' },
  { unit: 'day', size: 86_400, one: 'día', many: 'días', past: 'onte', next: 'mañá', past2: 'antonte', next2: 'pasadomañá' },
  { unit: 'hour', size: 3_600, one: 'hora', many: 'horas' },
  { unit: 'minute', size: 60, one: 'minuto', many: 'minutos' },
];

/** "hai 5 minutos", "onte", "hai 2 semanas"… */
export function relativeTime(date: Date, now = Date.now()): string {
  const secs = Math.round((date.getTime() - now) / 1000);
  const intl = lang === 'gl' ? null : new Intl.RelativeTimeFormat(lang, { numeric: 'auto' });
  for (const u of REL_UNITS) {
    if (Math.abs(secs) < u.size) continue;
    const n = Math.trunc(secs / u.size);
    if (intl) return intl.format(n, u.unit);
    const special = n === -1 ? u.past : n === 1 ? u.next : n === -2 ? u.past2 : n === 2 ? u.next2 : undefined;
    if (special) return special;
    const text = `${Math.abs(n)} ${Math.abs(n) === 1 ? u.one : u.many}`;
    return n < 0 ? `hai ${text}` : `dentro de ${text}`;
  }
  return intl ? intl.format(0, 'second') : 'agora';
}

/** Céntimos o puntos básicos → texto editable ("12,5", "10"). */
export const hundredthsToInput = (n: number): string => formatDecimal(n / 100, 2, false);

/** 12345 → "12,1 KB" */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB'];
  let v = bytes / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${formatDecimal(v, 1)} ${units[i]}`;
}
