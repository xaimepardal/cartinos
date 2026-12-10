import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  addMonths,
  billablePeriods,
  formatCents,
  parseEuros,
  periodOf,
  periodRange,
  shareAmountCents,
  validateProductInput,
  validateUsername,
  validateGroupInput,
  MAX_SHARES,
  MAX_GROUP_MEMBERS,
} from './index.ts';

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
  assert.match(formatCents(1250), /12,50\s€/);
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
  const { lastDuePeriod, firstPeriod, isDueToday, dueDay } = await import('./index.ts');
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

test('validateProductInput: billingDay y groupId', () => {
  const ok = validateProductInput({ name: 'X', monthlyCostCents: 100, billingDay: 15, groupId: 3, shares: [] }, 1);
  assert.ok(ok.ok && ok.value.billingDay === 15 && ok.value.groupId === 3);
  const def = validateProductInput({ name: 'X', monthlyCostCents: 100, shares: [] }, 1);
  assert.ok(def.ok && def.value.billingDay === 1 && def.value.groupId === null);
  assert.ok(!validateProductInput({ name: 'X', monthlyCostCents: 100, billingDay: 32 }, 1).ok);
});

test('límites: como mucho MAX_SHARES participantes y MAX_GROUP_MEMBERS miembros', () => {
  const shares = (n: number) => Array.from({ length: n }, (_, i) => ({ userId: i + 2, kind: 'fixed' as const, value: 1 }));
  assert.equal(validateProductInput({ name: 'x', monthlyCostCents: 1000, shares: shares(MAX_SHARES) }, 1).ok, true);
  const tooMany = validateProductInput({ name: 'x', monthlyCostCents: 1000, shares: shares(MAX_SHARES + 1) }, 1);
  assert.equal(tooMany.ok, false);
  assert.equal(!tooMany.ok && tooMany.errors[0]!.code, 'too_many_shares');
  const ids = (n: number) => Array.from({ length: n }, (_, i) => i + 1);
  assert.equal(validateGroupInput({ name: 'g', memberIds: ids(MAX_GROUP_MEMBERS) }).ok, true);
  const big = validateGroupInput({ name: 'g', memberIds: ids(MAX_GROUP_MEMBERS + 1) });
  assert.equal(!big.ok && big.errors[0]!.code, 'too_many_members');
});
