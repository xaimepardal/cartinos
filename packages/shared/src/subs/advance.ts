// Regla 31: pagos por adelantado. Cálculo puro compartido por la API (autoritativo) y la vista previa de la web.
import type { AdvanceRequest } from './api.ts';
import { addMonths, comparePeriods, isPeriod, periodRange, type Period } from '../core/period.ts';
import type { ValidationError } from '../core/validate.ts';
import { msg } from './i18n.ts';
import { MAX_COST_CENTS } from './validate.ts';

/** Meses futuros que se pueden pagar, contados desde el mes en curso (el del último día de pago llegado). */
export const MAX_ADVANCE_MONTHS = 24;

export type AdvanceState = {
  /** Mes en curso de la share: lastDuePeriod(hoy, día de pago). */
  current: Period;
  /** start_period de la share: no se adelanta antes de que empiece a cobrarse. */
  start: Period;
  /** Deuda pendiente, del cargo más antiguo al más reciente; `cents` = lo que falta (importe − pagado). */
  debts: { id: number; period: Period; cents: number }[];
  /** Meses futuros que ya tienen cargo (pagados). */
  taken: readonly Period[];
  /** Importe de la share en un mes futuro (precio de su tramo, regla 25). */
  monthly: (p: Period) => number;
};

export type AdvancePlan = {
  debtIds: number[];
  debtPeriods: Period[];
  debtCents: number;
  months: { period: Period; cents: number }[];
  monthsCents: number;
  /** Resto que queda como saldo a favor (solo por importe). */
  creditCents: number;
};

/** Último mes que se puede adelantar. */
export const advanceLimit = (current: Period): Period => addMonths(current, MAX_ADVANCE_MONTHS);

/** Meses futuros sin cargo, en orden, desde el primero que se puede pagar hasta el límite. */
export function freeMonths(s: Pick<AdvanceState, 'current' | 'start' | 'taken'>): Period[] {
  const next = addMonths(s.current, 1);
  const from = comparePeriods(s.start, next) > 0 ? s.start : next;
  const taken = new Set(s.taken);
  return periodRange(from, advanceLimit(s.current)).filter((p) => !taken.has(p));
}

/**
 * Meses: los N primeros meses futuros sin pagar (o todos hasta `to`); no toca la deuda.
 * Importe: primero la deuda más antigua (cargos completos, en orden), después meses futuros completos en orden; el resto
 * queda a favor (y la sincronización lo aplica a lo pendiente más antiguo). null si la petición no paga nada.
 */
export function planAdvance(s: AdvanceState, req: AdvanceRequest): AdvancePlan | null {
  const free = freeMonths(s);
  const plan: AdvancePlan = { debtIds: [], debtPeriods: [], debtCents: 0, months: [], monthsCents: 0, creditCents: 0 };
  const take = (p: Period) => {
    const cents = s.monthly(p);
    plan.months.push({ period: p, cents });
    plan.monthsCents += cents;
  };
  if ('months' in req) free.slice(0, req.months).forEach(take);
  else if ('to' in req) free.filter((p) => comparePeriods(p, req.to) <= 0).forEach(take);
  else {
    let left = req.amountCents;
    let debtDone = true;
    for (const d of s.debts) {
      if (d.cents > left) {
        debtDone = false;
        break;
      }
      plan.debtIds.push(d.id);
      plan.debtPeriods.push(d.period);
      plan.debtCents += d.cents;
      left -= d.cents;
    }
    if (debtDone) {
      for (const p of free) {
        if (s.monthly(p) > left) break;
        take(p);
        left -= s.monthly(p);
      }
    }
    plan.creditCents = left;
  }
  return plan.debtIds.length + plan.months.length === 0 && plan.creditCents === 0 ? null : plan;
}

export function validateAdvance(raw: unknown, current: Period): { ok: true; value: AdvanceRequest } | { ok: false; error: ValidationError } {
  const r = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>;
  const keys = ['months', 'to', 'amountCents'].filter((k) => r[k] !== undefined);
  if (keys.length !== 1) return { ok: false, error: { field: 'months', code: 'invalid_advance', message: msg('Indica meses, ata que mes ou un importe.') } };
  if (keys[0] === 'months') {
    const n = r.months;
    if (!Number.isSafeInteger(n) || (n as number) < 1 || (n as number) > MAX_ADVANCE_MONTHS) {
      return { ok: false, error: { field: 'months', code: 'invalid_advance', message: msg('Entre 1 e {n} meses.', { n: MAX_ADVANCE_MONTHS }) } };
    }
    return { ok: true, value: { months: n as number } };
  }
  if (keys[0] === 'to') {
    const to = r.to;
    if (!isPeriod(to) || comparePeriods(to, current) <= 0 || comparePeriods(to, advanceLimit(current)) > 0) {
      return { ok: false, error: { field: 'to', code: 'invalid_period', message: msg('Só meses futuros, como moito {n} despois do mes en curso.', { n: MAX_ADVANCE_MONTHS }) } };
    }
    return { ok: true, value: { to } };
  }
  const a = r.amountCents;
  if (!Number.isSafeInteger(a) || (a as number) <= 0 || (a as number) > MAX_COST_CENTS) {
    return { ok: false, error: { field: 'amountCents', code: 'invalid_amount', message: msg('Importe non válido.') } };
  }
  return { ok: true, value: { amountCents: a as number } };
}
