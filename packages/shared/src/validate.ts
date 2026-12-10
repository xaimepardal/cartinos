import { PERCENT_SCALE, shareAmountCents } from './money.ts';
import { addMonths, comparePeriods, isPeriod, type Period } from './period.ts';
import type { AddChargesRequest, GroupInput, ProductInput, ShareInput } from './api.ts';

export const USERNAME_RE = /^[a-z0-9_.-]{3,24}$/;
export const MAX_COST_CENTS = 10_000_000;
export const MAX_NAME_LENGTH = 60;
export const MAX_GROUP_NAME_LENGTH = 40;
export const MAX_IMAGE_BYTES = 100 * 1024;
/** Participantes por producto y miembros por grupo (además del creador). Acotan avisos y cuerpos (auditoría H3). */
export const MAX_SHARES = 50;
export const MAX_GROUP_MEMBERS = 50;
/** Regla 23: meses por petición de cargos atrasados y antigüedad máxima del primero (respecto al mes en curso). */
export const MAX_BACKFILL_MONTHS = 36;
export const MAX_BACKFILL_AGE_MONTHS = 120;
/** Regla 27: PIN de registro. */
export const PIN_RE = /^\d{4}$/;

export type ValidationError = { field: string; code: string; message: string };

export function normalizeUsername(raw: string): string {
  return raw.trim().toLowerCase();
}

export function validateUsername(raw: unknown): ValidationError | null {
  if (typeof raw !== 'string' || !USERNAME_RE.test(normalizeUsername(raw))) {
    return { field: 'username', code: 'invalid_username', message: '3–24 caracteres: letras minúsculas, números, "_", "." o "-".' };
  }
  return null;
}

function isPositiveInt(v: unknown): v is number {
  return typeof v === 'number' && Number.isSafeInteger(v) && v > 0;
}

function validateShare(s: unknown, i: number, ownerId: number): ValidationError | null {
  const field = `shares[${i}]`;
  if (typeof s !== 'object' || s === null) return { field, code: 'invalid_share', message: 'Participante no válido.' };
  const { userId, kind, value } = s as Partial<ShareInput>;
  if (!isPositiveInt(userId)) return { field, code: 'invalid_share', message: 'Usuario no válido.' };
  if (userId === ownerId) return { field, code: 'owner_share', message: 'El propietario no puede ser participante.' };
  if (kind !== 'fixed' && kind !== 'percent') return { field, code: 'invalid_share', message: 'Tipo de reparto no válido.' };
  if (!isPositiveInt(value)) return { field, code: 'invalid_share', message: 'La parte debe ser mayor que 0.' };
  if (kind === 'percent' && value > PERCENT_SCALE) return { field, code: 'invalid_share', message: 'Máximo 100 %.' };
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
    errors.push({ field: 'name', code: 'invalid_name', message: `Nombre de 1 a ${MAX_NAME_LENGTH} caracteres.` });
  }

  const cost = r.monthlyCostCents;
  if (!isPositiveInt(cost) || cost > MAX_COST_CENTS) {
    errors.push({ field: 'monthlyCostCents', code: 'invalid_cost', message: 'Precio mensual no válido.' });
  }

  const billingDay = r.billingDay ?? 1;
  if (!isPositiveInt(billingDay) || billingDay > 31) {
    errors.push({ field: 'billingDay', code: 'invalid_billing_day', message: 'Día de pago entre 1 y 31.' });
  }

  const priceFrom = r.priceFrom;
  if (priceFrom !== undefined && !isPeriod(priceFrom)) {
    errors.push({ field: 'priceFrom', code: 'invalid_period', message: 'Mes no válido (AAAA-MM).' });
  }

  const groupId = r.groupId ?? null;
  if (groupId !== null && !isPositiveInt(groupId)) {
    errors.push({ field: 'groupId', code: 'invalid_group', message: 'Grupo no válido.' });
  }

  const shares = Array.isArray(r.shares) ? r.shares : [];
  if (r.shares !== undefined && !Array.isArray(r.shares)) {
    errors.push({ field: 'shares', code: 'invalid_shares', message: 'Participantes no válidos.' });
  }
  if (shares.length > MAX_SHARES) {
    errors.push({ field: 'shares', code: 'too_many_shares', message: `Máximo ${MAX_SHARES} participantes.` });
  }
  shares.forEach((s, i) => {
    const e = validateShare(s, i, ownerId);
    if (e) errors.push(e);
  });
  const ids = shares.map((s) => s.userId);
  if (new Set(ids).size !== ids.length) {
    errors.push({ field: 'shares', code: 'duplicate_user', message: 'Un usuario aparece dos veces.' });
  }

  if (errors.length === 0 && isPositiveInt(cost)) {
    const assigned = shares.reduce((sum, s) => sum + shareAmountCents(cost, s.kind, s.value), 0);
    if (assigned > cost) {
      errors.push({ field: 'shares', code: 'over_assigned', message: 'Las partes superan el precio mensual.' });
    }
  }

  if (errors.length > 0) return { ok: false, errors };
  return {
    ok: true,
    value: {
      name,
      monthlyCostCents: cost as number,
      billingDay: billingDay as number,
      groupId,
      shares: shares.map(({ userId, kind, value }) => ({ userId, kind, value })),
      ...(priceFrom !== undefined ? { priceFrom } : {}),
    },
  };
}

/** Regla 25: Σ partes ≤ precio en cada uno de los tramos indicados (el vigente y los futuros). */
export function validateSharesWithinPrices(shares: readonly Pick<ShareInput, 'kind' | 'value'>[], prices: readonly number[]): ValidationError | null {
  for (const cost of prices) {
    const assigned = shares.reduce((sum, s) => sum + shareAmountCents(cost, s.kind, s.value), 0);
    if (assigned > cost) {
      return { field: 'shares', code: 'over_assigned', message: 'Las partes superan el precio mensual en algún mes vigente o programado.' };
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
  if (!isPeriod(from)) errors.push({ field: 'from', code: 'invalid_period', message: 'Mes inicial no válido (AAAA-MM).' });
  if (!isPeriod(to)) errors.push({ field: 'to', code: 'invalid_period', message: 'Mes final no válido (AAAA-MM).' });
  if (isPeriod(from) && isPeriod(to)) {
    if (comparePeriods(from, to) > 0) errors.push({ field: 'from', code: 'invalid_period', message: 'El mes inicial es posterior al final.' });
    else if (comparePeriods(to, from) >= MAX_BACKFILL_MONTHS) {
      errors.push({ field: 'from', code: 'invalid_period', message: `Como mucho ${MAX_BACKFILL_MONTHS} meses de una vez.` });
    }
    if (comparePeriods(to, current) > 0) errors.push({ field: 'to', code: 'invalid_period', message: 'No se pueden dar de alta meses futuros.' });
    if (comparePeriods(from, addMonths(current, -MAX_BACKFILL_AGE_MONTHS)) < 0) {
      errors.push({ field: 'from', code: 'invalid_period', message: `Como mucho ${MAX_BACKFILL_AGE_MONTHS / 12} años atrás.` });
    }
  }
  if (!isPositiveInt(amountCents) || amountCents > MAX_COST_CENTS) {
    errors.push({ field: 'amountCents', code: 'invalid_amount', message: 'Importe no válido.' });
  }
  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, value: { from: from as Period, to: to as Period, amountCents: amountCents as number } };
}

/** Regla 23: importe corregido de un cargo no pagado (0 = condonado). */
export function validateChargeAmount(raw: unknown): ValidationError | null {
  const v = (typeof raw === 'object' && raw !== null ? raw : {}) as { amountCents?: unknown };
  const a = v.amountCents;
  if (typeof a !== 'number' || !Number.isSafeInteger(a) || a < 0 || a > MAX_COST_CENTS) {
    return { field: 'amountCents', code: 'invalid_amount', message: 'Importe no válido (0 = condonado).' };
  }
  return null;
}

/** Regla 27: PIN de 4 dígitos (formato; sin PIN lo decide el servidor: 403 pin_required). Ningún error de formato cuenta como fallo. */
export const isPinMissing = (raw: unknown): boolean => raw === undefined || raw === null || raw === '';
export function validatePin(raw: unknown): ValidationError | null {
  if (isPinMissing(raw)) return { field: 'pin', code: 'pin_required', message: 'Hace falta el PIN de registro.' };
  if (typeof raw !== 'string' || !PIN_RE.test(raw)) return { field: 'pin', code: 'invalid_pin_format', message: 'El PIN son 4 dígitos.' };
  return null;
}

export function validateGroupName(raw: unknown): ValidationError | null {
  const name = typeof raw === 'string' ? raw.trim() : '';
  if (name.length < 1 || name.length > MAX_GROUP_NAME_LENGTH) {
    return { field: 'name', code: 'invalid_name', message: `Nombre de 1 a ${MAX_GROUP_NAME_LENGTH} caracteres.` };
  }
  return null;
}

export function validateGroupInput(raw: unknown): { ok: true; value: GroupInput } | { ok: false; errors: ValidationError[] } {
  const r = (typeof raw === 'object' && raw !== null ? raw : {}) as Partial<GroupInput>;
  const errors: ValidationError[] = [];
  const nameError = validateGroupName(r.name);
  if (nameError) errors.push(nameError);
  const ids = r.memberIds ?? [];
  if (!Array.isArray(ids) || !ids.every(isPositiveInt) || new Set(ids).size !== ids.length) {
    errors.push({ field: 'memberIds', code: 'invalid_members', message: 'Miembros no válidos.' });
  } else if (ids.length > MAX_GROUP_MEMBERS) {
    errors.push({ field: 'memberIds', code: 'too_many_members', message: `Máximo ${MAX_GROUP_MEMBERS} miembros.` });
  }
  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, value: { name: (r.name as string).trim(), memberIds: ids } };
}
