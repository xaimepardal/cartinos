// Regla 25: historial de precios por tramos.
import { afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { formatCents as eur, type AppNotification } from '@colegas/shared';
import { type ProductDetail, type ShareDetail } from '@colegas/shared/subs';
import { startTestApp, type Client, type TestEnv } from '../../test-helpers.ts';

let env: TestEnv;
let xaime: Client, andrea: Client, juan: Client;
let ids: { xaime: number; andrea: number; juan: number };
let p: ProductDetail;

beforeEach(async () => {
  env = startTestApp('2026-12-01T12:00:00Z');
  [xaime, andrea, juan] = [env.client(), env.client(), env.client()];
  ids = { xaime: (await xaime.register('xaime')).id, andrea: (await andrea.register('andrea')).id, juan: (await juan.register('juan')).id };
  p = (await xaime.saveProduct('POST', '/api/products', {
    name: 'Spotify', monthlyCostCents: 1000, billingDay: 1, priceFrom: '2030-01', // en POST se ignora
    shares: [{ userId: ids.andrea, kind: 'percent', value: 2000 }, { userId: ids.juan, kind: 'fixed', value: 300 }],
  })).json;
});
afterEach(() => env.close());

const shareOf = (d: ProductDetail, userId: number): ShareDetail => d.shares.find((s) => s.user.id === userId)!;
const notices = async (c: Client): Promise<AppNotification[]> => (await c.get('/api/notifications')).json.notifications;
const edit = (body: Record<string, unknown>, juanValue = 300) => xaime.saveProduct('PATCH', `/api/products/${p.id}`, {
  name: 'Spotify', billingDay: 1,
  shares: [{ userId: ids.andrea, kind: 'percent', value: 2000 }, { userId: ids.juan, kind: 'fixed', value: juanValue }], ...body,
});
const prices = (d: ProductDetail) => d.prices.map((x) => [x.from, x.monthlyCostCents]);

test('cambio por defecto desde el próximo día de pago; cada cargo usa el precio de su mes; aviso solo si cambia la parte', async () => {
  assert.deepEqual(prices(p), [['2026-12', 1000]]);
  env.clock.now = new Date('2026-12-10T12:00:00Z');
  const r = await edit({ monthlyCostCents: 1500 });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  const d: ProductDetail = r.json;
  assert.deepEqual(prices(d), [['2026-12', 1000], ['2027-01', 1500]]);
  assert.equal(d.monthlyCostCents, 1000, 'el vigente hoy');
  assert.equal(d.ownerPartCents, 1000 - 200 - 300);
  assert.deepEqual(shareOf(d, ids.andrea).unpaid.map((c) => c.amountCents), [200], 'diciembre no cambia');

  const [n] = await notices(andrea);
  assert.deepEqual([n!.kind, n!.title, n!.body],
    ['price_changed', 'Spotify cambia de prezo', `Dende xaneiro de 2027 custa ${eur(1500)} ao mes. A túa parte: ${eur(300)} (antes ${eur(200)}).`]);
  assert.ok(!(await notices(juan)).some((x) => x.kind === 'price_changed'), 'la parte fija de juan no cambia');
  // El participante ve el historial, pero solo su share (regla 9).
  const view: ProductDetail = (await andrea.get(`/api/products/${p.id}`)).json;
  assert.deepEqual([prices(view), view.shares.length], [[['2026-12', 1000], ['2027-01', 1500]], 1]);

  // Guardar el precio vigente sin priceFrom no toca el cambio programado.
  assert.deepEqual(prices((await edit({ monthlyCostCents: 1000, name: 'Spotify Premium' })).json), [['2026-12', 1000], ['2027-01', 1500]]);

  env.clock.now = new Date('2027-02-01T12:00:00Z');
  const feb: ProductDetail = (await xaime.get(`/api/products/${p.id}`)).json;
  assert.equal(feb.monthlyCostCents, 1500);
  assert.deepEqual(shareOf(feb, ids.andrea).unpaid.map((c) => [c.period, c.amountCents]), [['2026-12', 200], ['2027-01', 300], ['2027-02', 300]]);
});

test('mes en curso recalcula el cargo no pagado; pasado 400; programar y cancelar un cambio futuro', async () => {
  env.clock.now = new Date('2027-01-05T12:00:00Z');
  const past = await edit({ monthlyCostCents: 1200, priceFrom: '2026-12' });
  assert.deepEqual([past.status, past.json.error.code, past.json.error.field], [400, 'invalid_period', 'priceFrom']);
  assert.equal((await edit({ monthlyCostCents: 1200, priceFrom: '2027-1' })).status, 400);

  const now = (await edit({ monthlyCostCents: 1200, priceFrom: '2027-01' })).json as ProductDetail;
  assert.deepEqual(prices(now), [['2026-12', 1000], ['2027-01', 1200]]);
  assert.deepEqual(shareOf(now, ids.andrea).unpaid.map((c) => [c.period, c.amountCents]), [['2026-12', 200], ['2027-01', 240]]);

  const scheduled = (await edit({ monthlyCostCents: 2000, priceFrom: '2027-03' })).json as ProductDetail;
  assert.deepEqual(prices(scheduled), [['2026-12', 1000], ['2027-01', 1200], ['2027-03', 2000]]);
  assert.equal(scheduled.monthlyCostCents, 1200);
  // Otro cambio desde antes sustituye a los programados posteriores.
  const replaced = (await edit({ monthlyCostCents: 1300, priceFrom: '2027-02' })).json as ProductDetail;
  assert.deepEqual(prices(replaced), [['2026-12', 1000], ['2027-01', 1200], ['2027-02', 1300]]);
  // Cancelar: el precio anterior desde el mes del cambio programado (se fusionan los tramos).
  const before = (await notices(andrea)).length;
  const cancelled = (await edit({ monthlyCostCents: 1200, priceFrom: '2027-02' })).json as ProductDetail;
  assert.deepEqual(prices(cancelled), [['2026-12', 1000], ['2027-01', 1200]]);
  const [n] = await notices(andrea);
  assert.equal((await notices(andrea)).length, before + 1);
  assert.equal(n!.body, `Dende febreiro de 2027 custa ${eur(1200)} ao mes. A túa parte: ${eur(240)} (antes ${eur(260)}).`);
  // Repetirlo es un no-op sin aviso.
  await edit({ monthlyCostCents: 1200, priceFrom: '2027-02' });
  assert.equal((await notices(andrea)).length, before + 1);
});

test('Σ partes ≤ precio en el tramo vigente y en todos los futuros', async () => {
  env.clock.now = new Date('2026-12-10T12:00:00Z');
  // Futuro más caro, pero la parte fija nueva no cabe en el precio vigente.
  const r = await edit({ monthlyCostCents: 3000, priceFrom: '2027-03' }, 900);
  assert.deepEqual([r.status, r.json.error.code], [400, 'over_assigned']);
  // Un tramo futuro programado más barato también cuenta, aunque la petición no cambie el precio.
  assert.equal((await edit({ monthlyCostCents: 400, priceFrom: '2027-03' })).status, 200);
  const r2 = await edit({ monthlyCostCents: 1000 }, 350);
  assert.deepEqual([r2.status, r2.json.error.code], [400, 'over_assigned'], '80 + 350 > 400 en marzo');
  assert.equal((await edit({ monthlyCostCents: 1000 }, 320)).status, 200, '80 + 320 = 400');
});
