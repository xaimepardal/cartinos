import { addMonths, comparePeriods, isPeriod, type Period } from '../core/period.ts';
import { isPositiveInt, MAX_NAME_LENGTH, type ValidationError } from '../core/validate.ts';
import type { AddChargesRequest, ProductInput, ShareInput } from './api.ts';
import { msg } from './i18n.ts';
import { PERCENT_SCALE, shareAmountCents } from './shares.ts';

export const MAX_COST_CENTS = 10_000_000;

/** Participantes por producto. Acotan avisos y cuerpos (auditoría H3). */
export const MAX_SHARES = 50;
/** Regla 23: meses por petición de cargos atrasados y antigüedad máxima del primero (respecto al mes en curso). */
export const MAX_BACKFILL_MONTHS = 36;
export const MAX_BACKFILL_AGE_MONTHS = 120;

/** Parte de un participante: importe fijo en céntimos o porcentaje en centésimas. */
export const isShare = (kind: unknown, value: unknown): boolean =>
  isPositiveInt(value) && (kind === 'fixed' ? value <= MAX_COST_CENTS : kind === 'percent' && value <= PERCENT_SCALE);

function validateShare(s: unknown, i: number, ownerId: number): ValidationError | null {
  const field = `shares[${i}]`;
  if (typeof s !== 'object' || s === null) return { field, code: 'invalid_share', message: msg('Participante non válido.') };
  const { userId, kind, value } = s as Partial<ShareInput>;
  if (!isPositiveInt(userId)) return { field, code: 'invalid_share', message: msg('Usuario non válido.') };
  if (userId === ownerId) return { field, code: 'owner_share', message: msg('O propietario non pode ser participante.') };
  if (kind !== 'fixed' && kind !== 'percent') return { field, code: 'invalid_share', message: msg('Tipo de reparto non válido.') };
  if (!isPositiveInt(value)) return { field, code: 'invalid_share', message: msg('A parte debe ser maior que 0.') };
  if (kind === 'percent' && value > PERCENT_SCALE) return { field, code: 'invalid_share', message: msg('Máximo 100 %.') };
  return null;
}

/** Valida un producto completo. Devuelve el input normalizado o la lista de errores. */
export function validateProductInput(
  raw: unknown,
  ownerId: number,
): { ok: true; value: ProductInput } | { ok: false; errors: ValidationError[] } {
  const errors: ValidationError[] = [];
  const r = (typeof raw === 'object' && raw !== null ? raw : {}) as Partial<ProductInput>;

  const name = typeof r.name === 'string' ? r.name.trim() : '';
  if (name.length < 1 || name.length > MAX_NAME_LENGTH) {
    errors.push({ field: 'name', code: 'invalid_name', message: msg('Nome de 1 a {n} caracteres.', { n: MAX_NAME_LENGTH }) });
  }

  const cost = r.monthlyCostCents;
  if (!isPositiveInt(cost) || cost > MAX_COST_CENTS) {
    errors.push({ field: 'monthlyCostCents', code: 'invalid_cost', message: msg('Prezo mensual non válido.') });
  }

  const billingDay = r.billingDay ?? 1;
  if (!isPositiveInt(billingDay) || billingDay > 31) {
    errors.push({ field: 'billingDay', code: 'invalid_billing_day', message: msg('Día de pagamento entre 1 e 31.') });
  }

  const priceFrom = r.priceFrom;
  if (priceFrom !== undefined && !isPeriod(priceFrom)) {
    errors.push({ field: 'priceFrom', code: 'invalid_period', message: msg('Mes non válido (AAAA-MM).') });
  }

  const shares = Array.isArray(r.shares) ? r.shares : [];
  if (r.shares !== undefined && !Array.isArray(r.shares)) {
    errors.push({ field: 'shares', code: 'invalid_shares', message: msg('Participantes non válidos.') });
  }
  if (shares.length > MAX_SHARES) {
    errors.push({ field: 'shares', code: 'too_many_shares', message: msg('Máximo {n} participantes.', { n: MAX_SHARES }) });
  }
  shares.forEach((s, i) => {
    const e = validateShare(s, i, ownerId);
    if (e) errors.push(e);
  });
  const ids = shares.map((s) => s.userId);
  if (new Set(ids).size !== ids.length) {
    errors.push({ field: 'shares', code: 'duplicate_user', message: msg('Un usuario aparece dúas veces.') });
  }

  if (errors.length === 0 && isPositiveInt(cost)) {
    const assigned = shares.reduce((sum, s) => sum + shareAmountCents(cost, s.kind, s.value), 0);
    if (assigned > cost) {
      errors.push({ field: 'shares', code: 'over_assigned', message: msg('As partes superan o prezo mensual.') });
    }
  }

  if (errors.length > 0) return { ok: false, errors };
  return {
    ok: true,
    value: {
      name,
      monthlyCostCents: cost as number,
      billingDay: billingDay as number,
      shares: shares.map(({ userId, username, kind, value }) => ({ userId, kind, value, ...(typeof username === 'string' ? { username } : {}) })),
      ...(priceFrom !== undefined ? { priceFrom } : {}),
    },
  };
}

/** Regla 25: Σ partes ≤ precio en cada uno de los tramos indicados (el vigente y los futuros). */
export function validateSharesWithinPrices(shares: readonly Pick<ShareInput, 'kind' | 'value'>[], prices: readonly number[]): ValidationError | null {
  for (const cost of prices) {
    const assigned = shares.reduce((sum, s) => sum + shareAmountCents(cost, s.kind, s.value), 0);
    if (assigned > cost) {
      return { field: 'shares', code: 'over_assigned', message: msg('As partes superan o prezo mensual nalgún mes vixente ou programado.') };
    }
  }
  return null;
}

/**
 * Regla 23: alta de meses anteriores. `current` es el mes en curso (calendario de Madrid): `to` no puede pasarlo,
 * el rango tiene como mucho MAX_BACKFILL_MONTHS meses y `from` no puede ser anterior a MAX_BACKFILL_AGE_MONTHS meses atrás.
 */
export function validateAddCharges(raw: unknown, current: Period): { ok: true; value: AddChargesRequest } | { ok: false; errors: ValidationError[] } {
  const r = (typeof raw === 'object' && raw !== null ? raw : {}) as Partial<AddChargesRequest>;
  const errors: ValidationError[] = [];
  const { from, to, amountCents } = r;
  if (!isPeriod(from)) errors.push({ field: 'from', code: 'invalid_period', message: msg('Mes inicial non válido (AAAA-MM).') });
  if (!isPeriod(to)) errors.push({ field: 'to', code: 'invalid_period', message: msg('Mes final non válido (AAAA-MM).') });
  if (isPeriod(from) && isPeriod(to)) {
    if (comparePeriods(from, to) > 0) errors.push({ field: 'from', code: 'invalid_period', message: msg('O mes inicial é posterior ao final.') });
    else if (comparePeriods(to, from) >= MAX_BACKFILL_MONTHS) {
      errors.push({ field: 'from', code: 'invalid_period', message: msg('Como moito {n} meses dunha vez.', { n: MAX_BACKFILL_MONTHS }) });
    }
    if (comparePeriods(to, current) > 0) errors.push({ field: 'to', code: 'invalid_period', message: msg('Non se poden dar de alta meses futuros.') });
    if (comparePeriods(from, addMonths(current, -MAX_BACKFILL_AGE_MONTHS)) < 0) {
      errors.push({ field: 'from', code: 'invalid_period', message: msg('Como moito {n} anos atrás.', { n: MAX_BACKFILL_AGE_MONTHS / 12 }) });
    }
  }
  if (!isPositiveInt(amountCents) || amountCents > MAX_COST_CENTS) {
    errors.push({ field: 'amountCents', code: 'invalid_amount', message: msg('Importe non válido.') });
  }
  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, value: { from: from as Period, to: to as Period, amountCents: amountCents as number } };
}

/** Regla 23: importe corregido de un cargo no pagado (0 = condonado). */
export function validateChargeAmount(raw: unknown): ValidationError | null {
  const v = (typeof raw === 'object' && raw !== null ? raw : {}) as { amountCents?: unknown };
  const a = v.amountCents;
  if (typeof a !== 'number' || !Number.isSafeInteger(a) || a < 0 || a > MAX_COST_CENTS) {
    return { field: 'amountCents', code: 'invalid_amount', message: msg('Importe non válido (0 = condonado).') };
  }
  return null;
}
