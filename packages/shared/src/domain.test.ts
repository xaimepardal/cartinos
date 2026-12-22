import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  addMonths,
  formatCents,
  formatDecimal,
  formatPercent,
  monthLabel,
  parseEuros,
  periodOf,
  periodRange,
  validateUsername,
  validateEmail,
} from './core/index.ts';
import {
  freeMonths,
  planAdvance,
  validateAdvance,
  billablePeriods,
  shareAmountCents,
  validateProductInput,
  MAX_SHARES,
  MAX_BACKFILL_MONTHS,
  normalizePrices,
  priceAt,
  pricesFrom,
  samePrices,
  scheduledPrices,
  setPriceFrom,
  validateAddCharges,
  validateChargeAmount,
  validateSharesWithinPrices,
} from './subs/index.ts';

test('periodOf usa la zona horaria de Madrid', () => {
  // 31/12/2026 23:30 UTC = 01/01/2027 00:30 en Madrid
  assert.equal(periodOf(new Date('2026-12-31T23:30:00Z')), '2027-01');
  assert.equal(periodOf(new Date('2026-12-15T12:00:00Z')), '2026-12');
});

test('aritmética de periodos', () => {
  assert.equal(addMonths('2026-11', 2), '2027-01');
  assert.equal(addMonths('2026-01', -1), '2025-12');
  assert.deepEqual(periodRange('2026-11', '2027-01'), ['2026-11', '2026-12', '2027-01']);
  assert.deepEqual(periodRange('2027-01', '2026-12'), []);
});

test('billablePeriods respeta fin de share y archivado', () => {
  assert.deepEqual(billablePeriods('2026-10', null, null, '2026-12'), ['2026-10', '2026-11', '2026-12']);
  assert.deepEqual(billablePeriods('2026-10', '2026-11', null, '2026-12'), ['2026-10', '2026-11']);
  assert.deepEqual(billablePeriods('2026-10', null, '2026-12', '2027-03'), ['2026-10', '2026-11']);
  assert.deepEqual(billablePeriods('2026-12', null, '2026-12', '2026-12'), []);
});

test('shareAmountCents redondea half-up', () => {
  assert.equal(shareAmountCents(1000, 'fixed', 200), 200);
  assert.equal(shareAmountCents(1000, 'percent', 2500), 250);
  assert.equal(shareAmountCents(999, 'percent', 3333), 333); // 332.97 → 333
  assert.equal(shareAmountCents(5, 'percent', 5000), 3); // 2.5 → 3
});

test('parseEuros y formatCents', () => {
  assert.equal(parseEuros('12,5'), 1250);
  assert.equal(parseEuros('0.05'), 5);
  assert.equal(parseEuros('10'), 1000);
  assert.equal(parseEuros('1.234'), null);
  assert.equal(parseEuros('-1'), null);
  assert.match(formatCents(1250, 'gl'), /12,50\s€/);
});

test('validateUsername', () => {
  assert.equal(validateUsername('Xaime'), null);
  assert.notEqual(validateUsername('ab'), null);
  assert.notEqual(validateUsername('con espacio'), null);
  assert.notEqual(validateUsername(42), null);
});

test('validateProductInput: ejemplo Spotify', () => {
  const r = validateProductInput(
    { name: ' Spotify ', monthlyCostCents: 1000, shares: [{ userId: 2, kind: 'fixed', value: 200 }, { userId: 3, kind: 'fixed', value: 300 }] },
    1,
  );
  assert.ok(r.ok);
  assert.equal(r.value.name, 'Spotify');
});

test('validateProductInput: reglas', () => {
  const codes = (raw: unknown) => {
    const r = validateProductInput(raw, 1);
    return r.ok ? [] : r.errors.map((e) => e.code);
  };
  assert.deepEqual(codes({ name: 'X', monthlyCostCents: 1000, shares: [] }), []);
  assert.ok(codes({ name: '', monthlyCostCents: 0 }).includes('invalid_name'));
  assert.ok(codes({ name: 'X', monthlyCostCents: 0 }).includes('invalid_cost'));
  assert.ok(codes({ name: 'X', monthlyCostCents: 1000, shares: [{ userId: 1, kind: 'fixed', value: 1 }] }).includes('owner_share'));
  assert.ok(
    codes({ name: 'X', monthlyCostCents: 1000, shares: [{ userId: 2, kind: 'fixed', value: 1 }, { userId: 2, kind: 'fixed', value: 1 }] }).includes(
      'duplicate_user',
    ),
  );
  assert.ok(
    codes({ name: 'X', monthlyCostCents: 1000, shares: [{ userId: 2, kind: 'percent', value: 6000 }, { userId: 3, kind: 'fixed', value: 500 }] }).includes(
      'over_assigned',
    ),
  );
  assert.ok(codes({ name: 'X', monthlyCostCents: 1000, shares: [{ userId: 2, kind: 'percent', value: 10001 }] }).includes('invalid_share'));
});

test('día de pago', async () => {
  const { lastDuePeriod, firstPeriod, isDueToday, dueDay } = await import('./subs/index.ts');
  const d = (iso: string) => new Date(iso);
  assert.equal(dueDay('2027-02', 31), 28);
  assert.equal(dueDay('2028-02', 31), 29);
  assert.equal(lastDuePeriod(d('2026-12-14T12:00:00Z'), 15), '2026-11');
  assert.equal(lastDuePeriod(d('2026-12-15T12:00:00Z'), 15), '2026-12');
  assert.equal(lastDuePeriod(d('2027-02-28T12:00:00Z'), 31), '2027-02');
  assert.equal(firstPeriod(d('2026-12-15T12:00:00Z'), 15), '2026-12');
  assert.equal(firstPeriod(d('2026-12-16T12:00:00Z'), 15), '2027-01');
  assert.ok(isDueToday(d('2026-12-15T07:00:00Z'), 15));
  assert.ok(!isDueToday(d('2026-12-16T07:00:00Z'), 15));
});

test('validateProductInput: billingDay; campos desconocidos de clientes viejos se ignoran', () => {
  const ok = validateProductInput({ name: 'X', monthlyCostCents: 100, billingDay: 15, groupId: 3, shares: [] }, 1);
  assert.ok(ok.ok && ok.value.billingDay === 15 && !('groupId' in ok.value));
  const def = validateProductInput({ name: 'X', monthlyCostCents: 100, shares: [] }, 1);
  assert.ok(def.ok && def.value.billingDay === 1);
  assert.ok(!validateProductInput({ name: 'X', monthlyCostCents: 100, billingDay: 32 }, 1).ok);
});

test('límites: como mucho MAX_SHARES participantes', () => {
  const shares = (n: number) => Array.from({ length: n }, (_, i) => ({ userId: i + 2, kind: 'fixed' as const, value: 1 }));
  assert.equal(validateProductInput({ name: 'x', monthlyCostCents: 1000, shares: shares(MAX_SHARES) }, 1).ok, true);
  const tooMany = validateProductInput({ name: 'x', monthlyCostCents: 1000, shares: shares(MAX_SHARES + 1) }, 1);
  assert.equal(tooMany.ok, false);
  assert.equal(!tooMany.ok && tooMany.errors[0]!.code, 'too_many_shares');
});

test('historial de precios: priceAt, setPriceFrom (sustituye posteriores y fusiona) y pricesFrom', () => {
  const base = [{ from: '2026-12', monthlyCostCents: 1000 }];
  assert.equal(priceAt(base, '2026-01'), 1000, 'antes del primer tramo, el primero');
  const up = setPriceFrom(base, '2027-03', 1500);
  assert.deepEqual(up, [{ from: '2026-12', monthlyCostCents: 1000 }, { from: '2027-03', monthlyCostCents: 1500 }]);
  assert.deepEqual([priceAt(up, '2027-02'), priceAt(up, '2027-03'), priceAt(up, '2030-01')], [1000, 1500, 1500]);
  assert.deepEqual(setPriceFrom(up, '2027-03', 1000), base, 'cancelar un cambio programado');
  assert.deepEqual(setPriceFrom(up, '2027-01', 1200), [{ from: '2026-12', monthlyCostCents: 1000 }, { from: '2027-01', monthlyCostCents: 1200 }]);
  assert.deepEqual(setPriceFrom(up, '2026-12', 900), [{ from: '2026-12', monthlyCostCents: 900 }]);
  assert.deepEqual(pricesFrom(up, '2027-01'), [1000, 1500]);
  assert.deepEqual(normalizePrices([{ from: '2027-01', monthlyCostCents: 5 }, { from: '2026-01', monthlyCostCents: 5 }]), [{ from: '2026-01', monthlyCostCents: 5 }]);
  assert.ok(samePrices(base, [{ from: '2026-12', monthlyCostCents: 1000 }]));
});

test('scheduledPrices: el precio inicial de un producto que aún no empezó no es un cambio programado', () => {
  const initial = [{ from: '2027-01', monthlyCostCents: 1000 }];
  assert.deepEqual(scheduledPrices(initial, '2026-12'), []);
  const change = { from: '2027-03', monthlyCostCents: 1500 };
  assert.deepEqual(scheduledPrices([...initial, change], '2026-12'), [change]);
  assert.deepEqual(scheduledPrices([...initial, change], '2027-03'), []);
});

test('validación de reglas 23, 25 y 27', () => {
  assert.equal(validateSharesWithinPrices([{ kind: 'fixed', value: 300 }, { kind: 'percent', value: 5000 }], [1000, 600]), null);
  assert.equal(validateSharesWithinPrices([{ kind: 'fixed', value: 300 }, { kind: 'percent', value: 5000 }], [1000, 500])?.code, 'over_assigned');

  const ok = validateAddCharges({ from: '2026-01', to: '2026-12', amountCents: 100 }, '2026-12');
  assert.deepEqual(ok, { ok: true, value: { from: '2026-01', to: '2026-12', amountCents: 100 } });
  const codes = (raw: unknown) => { const r = validateAddCharges(raw, '2026-12'); return r.ok ? [] : r.errors.map((e) => `${e.field}:${e.code}`); };
  assert.deepEqual(codes({ from: '2027-01', to: '2027-01', amountCents: 1 }), ['to:invalid_period']);
  assert.deepEqual(codes({ from: '2023-12', to: '2026-12', amountCents: 1 }), ['from:invalid_period']);
  assert.deepEqual(codes({ from: '2024-01', to: '2026-12', amountCents: 1 }), [], `${MAX_BACKFILL_MONTHS} meses`);
  assert.deepEqual(codes({ from: '2016-11', to: '2016-11', amountCents: 1 }), ['from:invalid_period']);
  assert.deepEqual(codes({ from: '2026-11', to: '2026-10', amountCents: 1 }), ['from:invalid_period']);
  assert.deepEqual(codes({ from: '2026-11', to: '2026-11', amountCents: 0 }), ['amountCents:invalid_amount']);
  assert.deepEqual(codes({ from: 'x', to: '2026-11', amountCents: 1.5 }), ['from:invalid_period', 'amountCents:invalid_amount']);

  assert.equal(validateChargeAmount({ amountCents: 0 }), null, '0 = condonado');
  assert.equal(validateChargeAmount({ amountCents: -1 })?.code, 'invalid_amount');
  assert.equal(validateChargeAmount({ amountCents: '5' })?.code, 'invalid_amount');

  for (const ok of ['a@b.gal', ' Ana.B+x@sub.example.com ']) assert.equal(validateEmail(ok), null, ok);
  for (const bad of ['', 'a', 'a@b', 'a@b.', '@b.gal', 'a b@c.gal', 'a@b.gal\nBcc: c@d.gal', 'a@b.gal,c@d.gal', '<a@b.gal>', 5, `${'a'.repeat(250)}@b.gal`]) {
    assert.equal(validateEmail(bad)?.code, 'invalid_email', String(bad));
  }

  const withFrom = validateProductInput({ name: 'X', monthlyCostCents: 100, shares: [], priceFrom: '2027-01' }, 1);
  assert.ok(withFrom.ok && withFrom.value.priceFrom === '2027-01');
  const badFrom = validateProductInput({ name: 'X', monthlyCostCents: 100, shares: [], priceFrom: '2027-1' }, 1);
  assert.ok(!badFrom.ok && badFrom.errors[0]!.field === 'priceFrom');
});

test('formato gl-ES propio (sin depender del ICU)', () => {
  assert.equal(formatCents(1250, 'gl'), '12,50 €');
  assert.equal(formatCents(123456789, 'gl'), '1.234.567,89 €');
  assert.equal(formatCents(-5, 'gl'), '-0,05 €');
  assert.equal(formatPercent(1250, 'gl'), '12,5 %');
  assert.equal(formatPercent(10000, 'gl'), '100 %');
  assert.equal(formatDecimal(1234.5, 'gl', 1), '1.234,5');
  assert.equal(formatDecimal(1234.5, 'gl', 2, false), '1234,5');
  assert.equal(monthLabel('2026-12', 'gl'), 'decembro de 2026');
  assert.equal(monthLabel('2027-06', 'gl'), 'xuño de 2027');
});

test('regla 31: planAdvance por meses, ata un mes e por importe (débeda, meses enteiros e resto a favor)', () => {
  const state = {
    current: '2026-12', start: '2026-03', taken: ['2027-02'],
    debts: [{ id: 1, period: '2026-11', cents: 400 }, { id: 2, period: '2026-12', cents: 200 }],
    monthly: (p: string) => (p >= '2027-03' ? 500 : 400),
  };
  assert.deepEqual(freeMonths(state).slice(0, 3), ['2027-01', '2027-03', '2027-04'], 'sáltase o xa pagado');
  assert.equal(freeMonths(state).at(-1), '2028-12', 'ata 24 meses despois do mes en curso');
  assert.deepEqual(planAdvance(state, { months: 2 })!.months, [{ period: '2027-01', cents: 400 }, { period: '2027-03', cents: 500 }]);
  assert.equal(planAdvance(state, { to: '2027-04' })!.monthsCents, 400 + 500 + 500);
  const p = planAdvance(state, { amountCents: 1600 })!;
  assert.deepEqual([p.debtIds, p.debtCents, p.months.map((m) => m.period), p.creditCents], [[1, 2], 600, ['2027-01', '2027-03'], 100]);
  const short = planAdvance(state, { amountCents: 300 })!;
  assert.deepEqual([short.debtIds, short.months, short.creditCents], [[], [], 300], 'non chega para a débeda máis antiga: todo a favor');
  assert.equal(planAdvance({ ...state, taken: periodRange('2027-01', '2028-12') }, { months: 1 }), null);
  assert.equal(validateAdvance({ months: 24 }, '2026-12').ok, true);
  for (const bad of [{ months: 25 }, { to: '2029-01' }, { to: '2026-12' }, { amountCents: -1 }, { months: 1, amountCents: 1 }, null]) {
    assert.equal(validateAdvance(bad, '2026-12').ok, false, JSON.stringify(bad));
  }
});
