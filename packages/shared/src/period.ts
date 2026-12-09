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
 * Periodos que deben tener cargo para una share, hasta `current` incluido.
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
