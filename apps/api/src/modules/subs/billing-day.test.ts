import { afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import type { ProductDetail } from '@colegas/shared/subs';
import { startTestApp, type Client, type TestEnv } from '../../test-helpers.ts';

let env: TestEnv;
let xaime: Client, andrea: Client;
let andreaId: number;

beforeEach(async () => {
  env = startTestApp('2026-12-10T12:00:00Z');
  [xaime, andrea] = [env.client(), env.client()];
  await xaime.register('xaime');
  andreaId = (await andrea.register('andrea')).id;
});
afterEach(() => env.close());

const at = (iso: string) => (env.clock.now = new Date(iso));

async function create(billingDay: number): Promise<ProductDetail> {
  const r = await xaime.saveProduct('POST', '/api/products', {
    name: 'Netflix', monthlyCostCents: 1200, billingDay,
    shares: [{ userId: andreaId, kind: 'fixed', value: 400 }],
  });
  assert.equal(r.status, 201, JSON.stringify(r.json));
  return r.json;
}

const periods = async (id: number) => ((await andrea.get(`/api/products/${id}`)).json as ProductDetail).shares[0]!.unpaid.map((c) => c.period);

test('billingDay 15 creado el día 10: el cargo llega el 15, no antes', async () => {
  const p = await create(15);
  assert.equal(p.billingDay, 15);
  assert.deepEqual(p.shares[0]!.unpaid, []);
  at('2026-12-14T22:30:00Z'); // 23:30 del 14 en Madrid
  assert.deepEqual(await periods(p.id), []);
  at('2026-12-14T23:30:00Z'); // 00:30 del 15 en Madrid
  assert.deepEqual(await periods(p.id), ['2026-12']);
  at('2027-01-14T12:00:00Z');
  assert.deepEqual(await periods(p.id), ['2026-12']);
  at('2027-01-15T12:00:00Z');
  assert.deepEqual(await periods(p.id), ['2026-12', '2027-01']);
  assert.equal((await andrea.get('/api/me')).json.totals.owesCents, 800);
});

test('billingDay 15 creado el día 20: primer cargo el mes siguiente', async () => {
  at('2026-12-20T12:00:00Z');
  const p = await create(15);
  at('2026-12-31T12:00:00Z');
  assert.deepEqual(await periods(p.id), []);
  at('2027-01-15T12:00:00Z');
  assert.deepEqual(await periods(p.id), ['2027-01']);
});

test('creado justo el día de pago: cargo inmediato', async () => {
  at('2026-12-15T12:00:00Z');
  const p = await create(15);
  assert.deepEqual(p.shares[0]!.unpaid.map((c) => c.period), ['2026-12']);
});

test('billingDay 31: en febrero se paga el día 28', async () => {
  at('2027-01-31T12:00:00Z');
  const p = await create(31);
  assert.deepEqual(p.shares[0]!.unpaid.map((c) => c.period), ['2027-01']);
  at('2027-02-27T12:00:00Z');
  assert.deepEqual(await periods(p.id), ['2027-01']);
  at('2027-02-28T12:00:00Z');
  assert.deepEqual(await periods(p.id), ['2027-01', '2027-02']);
  at('2027-03-30T12:00:00Z');
  assert.deepEqual(await periods(p.id), ['2027-01', '2027-02']);
  at('2027-03-31T12:00:00Z');
  assert.deepEqual(await periods(p.id), ['2027-01', '2027-02', '2027-03']);

  // Creado el 28 de febrero con día 31: ese mismo día es su día de pago.
  at('2027-02-28T12:00:00Z');
  const q = await create(31);
  assert.deepEqual(q.shares[0]!.unpaid.map((c) => c.period), ['2027-02']);
});

test('cambiar billingDay no toca cargos existentes', async () => {
  at('2026-12-15T12:00:00Z');
  const p = await create(15);
  at('2026-12-20T12:00:00Z');
  const body = (billingDay: number) => ({
    name: 'Netflix', monthlyCostCents: 1200, billingDay, shares: [{ userId: andreaId, kind: 'fixed', value: 400 }],
  });
  const r = await xaime.saveProduct('PATCH', `/api/products/${p.id}`, body(25));
  assert.equal(r.status, 200);
  assert.equal(r.json.billingDay, 25);
  assert.deepEqual(r.json.shares[0].unpaid.map((c: { period: string }) => c.period), ['2026-12']);
  at('2027-01-24T12:00:00Z');
  assert.deepEqual(await periods(p.id), ['2026-12']);
  at('2027-01-25T12:00:00Z');
  assert.deepEqual(await periods(p.id), ['2026-12', '2027-01']);
  const bad = await xaime.saveProduct('PATCH', `/api/products/${p.id}`, body(32));
  assert.equal(bad.status, 400);
  assert.equal(bad.json.error.field, 'billingDay');
});
