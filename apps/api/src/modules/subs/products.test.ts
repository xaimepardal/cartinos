import { afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import type { ProductDetail, ProductListResponse, ProductSummary, ShareDetail } from '@colegas/shared/subs';
import { fakeWebp, startTestApp, type Client, type TestEnv } from '../../test-helpers.ts';

let env: TestEnv;
let xaime: Client, andrea: Client, juan: Client;
let ids: { xaime: number; andrea: number; juan: number };

// Día 1: con billingDay 1 (por defecto) el primer cargo es inmediato.
beforeEach(async () => {
  env = startTestApp('2026-12-01T12:00:00Z');
  [xaime, andrea, juan] = [env.client(), env.client(), env.client()];
  ids = {
    xaime: (await xaime.register('xaime')).id,
    andrea: (await andrea.register('andrea')).id,
    juan: (await juan.register('juan')).id,
  };
});
afterEach(() => env.close());

const setMonth = (iso: string) => (env.clock.now = new Date(iso));

async function createSpotify(): Promise<ProductDetail> {
  const r = await xaime.saveProduct('POST', '/api/products', {
    name: 'Spotify',
    monthlyCostCents: 1000,
    shares: [
      { userId: ids.andrea, kind: 'fixed', value: 200 },
      { userId: ids.juan, kind: 'fixed', value: 300 },
    ],
  });
  assert.equal(r.status, 201, JSON.stringify(r.json));
  return r.json;
}

const shareOf = (d: ProductDetail, userId: number): ShareDetail => d.shares.find((s) => s.user.id === userId)!;

test('flujo Spotify: 4 meses acumulados, pagar todo, totales', async () => {
  const created = await createSpotify();
  assert.equal(created.ownerPartCents, 500);
  assert.equal(created.isOwner, true);
  assert.equal(created.myDebtCents, null);
  assert.equal(shareOf(created, ids.andrea).unpaidCents, 200);

  setMonth('2027-03-10T12:00:00Z');
  const list: ProductListResponse = (await xaime.get('/api/products')).json;
  assert.equal(list.products.length, 1);
  const s = list.products[0] as ProductSummary;
  assert.equal(s.ownerPartCents, 500);
  assert.deepEqual(s.owedBy.map((o) => [o.user.username, o.cents]), [['andrea', 800], ['juan', 1200]]);
  assert.deepEqual(list.totals, { owesCents: 0, owedCents: 2000 });

  const detail: ProductDetail = (await xaime.get(`/api/products/${created.id}`)).json;
  const a = shareOf(detail, ids.andrea);
  assert.deepEqual(a.unpaid.map((c) => c.period), ['2026-12', '2027-01', '2027-02', '2027-03']);
  assert.equal(a.unpaidCents, 800);
  assert.equal(shareOf(detail, ids.juan).unpaidCents, 1200);

  const al: ProductListResponse = (await andrea.get('/api/products')).json;
  assert.equal(al.products[0]!.myDebtCents, 800);
  assert.equal(al.products[0]!.isOwner, false);
  assert.equal(al.products[0]!.ownerPartCents, null);
  assert.deepEqual(al.products[0]!.owedBy, []);
  assert.deepEqual(al.totals, { owesCents: 800, owedCents: 0 });

  const payAll = await andrea.post(`/api/shares/${a.id}/pay-all`);
  assert.deepEqual(payAll.json, { paid: 4 });
  assert.equal((await andrea.get('/api/me')).json.totals.owesCents, 0);
  assert.deepEqual((await xaime.get('/api/me')).json.totals, { owesCents: 0, owedCents: 1200 });

  // Sincronizar es idempotente.
  await xaime.get('/api/products');
  await xaime.get('/api/products');
  assert.equal((await juan.get('/api/me')).json.totals.owesCents, 1200);
});

test('cambio de coste y de share solo afecta a cargos no pagados del mes en curso', async () => {
  const p = await createSpotify();
  setMonth('2027-01-20T12:00:00Z');
  const before: ProductDetail = (await xaime.get(`/api/products/${p.id}`)).json;
  const dec = shareOf(before, ids.andrea).unpaid[0]!;
  await andrea.post(`/api/charges/${dec.id}/pay`);

  const r = await xaime.saveProduct('PATCH', `/api/products/${p.id}`, {
    name: 'Spotify Familiar',
    monthlyCostCents: 2000,
    priceFrom: '2027-01',
    shares: [
      { userId: ids.andrea, kind: 'percent', value: 2500 },
      { userId: ids.juan, kind: 'fixed', value: 300 },
    ],
  });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  const d: ProductDetail = r.json;
  assert.equal(d.name, 'Spotify Familiar');
  assert.equal(d.ownerPartCents, 2000 - 500 - 300);
  const a = shareOf(d, ids.andrea);
  assert.equal(a.monthlyCents, 500);
  assert.deepEqual(a.unpaid.map((c) => [c.period, c.amountCents]), [['2027-01', 500]]);
  assert.deepEqual(shareOf(d, ids.juan).unpaid.map((c) => [c.period, c.amountCents]), [['2026-12', 300], ['2027-01', 300]]);

  setMonth('2027-02-02T12:00:00Z');
  const feb: ProductDetail = (await andrea.get(`/api/products/${p.id}`)).json;
  assert.deepEqual(feb.shares[0]!.unpaid.map((c) => [c.period, c.amountCents]), [['2027-01', 500], ['2027-02', 500]]);
});

test('quitar y volver a añadir un participante', async () => {
  const p = await createSpotify();
  setMonth('2027-02-15T12:00:00Z');
  const only = (shares: object[]) => xaime.saveProduct('PATCH', `/api/products/${p.id}`, { name: 'Spotify', monthlyCostCents: 1000, shares });
  const r = await only([{ userId: ids.juan, kind: 'fixed', value: 300 }]);
  const d: ProductDetail = r.json;
  // Andrea sigue apareciendo al propietario porque debe dic y ene; el cargo de febrero desaparece.
  assert.deepEqual(shareOf(d, ids.andrea).unpaid.map((c) => c.period), ['2026-12', '2027-01']);
  assert.equal(d.ownerPartCents, 700);

  // Día de pago (1): al reactivarla, el cargo de abril es inmediato.
  setMonth('2027-04-01T12:00:00Z');
  const al: ProductListResponse = (await andrea.get('/api/products')).json;
  assert.equal(al.products[0]!.myDebtCents, 400, 'no se le facturan meses tras salir');

  const re: ProductDetail = (await only([
    { userId: ids.juan, kind: 'fixed', value: 300 },
    { userId: ids.andrea, kind: 'fixed', value: 100 },
  ])).json;
  const a = shareOf(re, ids.andrea);
  assert.equal(a.id, shareOf(d, ids.andrea).id, 'reactiva la misma fila');
  assert.deepEqual(a.unpaid.map((c) => [c.period, c.amountCents]), [['2026-12', 200], ['2027-01', 200], ['2027-04', 100]]);

  // Al pagar lo pendiente tras salir, deja de aparecer en la home.
  await only([{ userId: ids.juan, kind: 'fixed', value: 300 }]);
  await andrea.post(`/api/shares/${a.id}/pay-all`);
  assert.equal((await andrea.get('/api/products')).json.products.length, 0);
  assert.equal((await andrea.get(`/api/products/${p.id}`)).status, 200, 'sigue pudiendo ver su historial');
});

test('permisos: tercero 404, participante no edita ni desmarca, deudor o propietario pagan', async () => {
  const p = await createSpotify();
  const outsider = env.client();
  await outsider.register('tercero');

  assert.equal((await outsider.get(`/api/products/${p.id}`)).status, 404);
  assert.equal((await outsider.saveProduct('PATCH', `/api/products/${p.id}`, { name: 'x', monthlyCostCents: 1, shares: [] })).status, 404);
  assert.equal((await outsider.del(`/api/products/${p.id}`)).status, 404);
  assert.equal((await outsider.get(`/api/products/${p.id}/image`)).status, 404);
  assert.equal((await outsider.get('/api/products')).json.products.length, 0);

  const ad: ProductDetail = (await andrea.get(`/api/products/${p.id}`)).json;
  assert.equal(ad.shares.length, 1, 'el participante solo ve su share');
  assert.equal(ad.shares[0]!.user.id, ids.andrea);
  assert.equal(ad.myDebtCents, 200);
  assert.equal(ad.ownerPartCents, null);
  assert.equal(ad.owner.username, 'xaime');

  assert.equal((await andrea.saveProduct('PATCH', `/api/products/${p.id}`, { name: 'x', monthlyCostCents: 1000, shares: [] })).status, 403);
  assert.equal((await andrea.del(`/api/products/${p.id}`)).status, 403);
  assert.equal((await andrea.put(`/api/products/${p.id}/image`, fakeWebp())).status, 403);

  const chargeId = ad.shares[0]!.unpaid[0]!.id;
  assert.equal((await outsider.post(`/api/charges/${chargeId}/pay`)).status, 404);
  assert.equal((await juan.post(`/api/charges/${chargeId}/pay`)).status, 404, 'otro participante no ve cargos ajenos');
  const userA = { id: ids.andrea, username: 'andrea', avatarVersion: null };
  const userX = { id: ids.xaime, username: 'xaime', avatarVersion: null };
  const paid = await andrea.post(`/api/charges/${chargeId}/pay`);
  assert.equal(paid.status, 200);
  assert.deepEqual(paid.json.charge,
    { id: chargeId, period: '2026-12', amountCents: 200, paidCents: 200, fromCreditCents: 0, paidAt: '2026-12-01T12:00:00.000Z', paidBy: userA, canUnpay: true });

  // Regla 8: el deudor desmarca lo que marcó él; un tercero ni lo ve.
  assert.equal((await outsider.post(`/api/charges/${chargeId}/unpay`)).status, 404);
  assert.equal((await juan.post(`/api/charges/${chargeId}/unpay`)).status, 404);
  const own = await andrea.post(`/api/charges/${chargeId}/unpay`);
  assert.equal(own.status, 200);
  assert.deepEqual(own.json.charge, { id: chargeId, period: '2026-12', amountCents: 200, paidCents: 0, fromCreditCents: 0, paidAt: null, paidBy: null, canUnpay: false });
  assert.equal((await andrea.post(`/api/charges/${chargeId}/unpay`)).status, 200, 'desmarcar algo pendiente no cambia nada');

  // Marcado por el propietario: el deudor no lo desmarca (403); el propietario sí.
  const byOwner = await xaime.post(`/api/charges/${chargeId}/pay`);
  assert.equal(byOwner.status, 200, 'el propietario también puede marcar');
  assert.deepEqual([byOwner.json.charge.paidBy, byOwner.json.charge.canUnpay], [userX, true]);
  assert.equal((await andrea.post(`/api/charges/${chargeId}/pay`)).json.charge.canUnpay, false, 'ya pagado: lo marcó xaime');
  const forbidden = await andrea.post(`/api/charges/${chargeId}/unpay`);
  assert.deepEqual([forbidden.status, forbidden.json.error.code], [403, 'forbidden']);
  const seen: ProductDetail = (await andrea.get(`/api/products/${p.id}`)).json;
  assert.deepEqual(seen.shares[0]!.paid.map((c) => [c.id, c.paidBy?.username, c.canUnpay]), [[chargeId, 'xaime', false]]);
  assert.deepEqual(seen.shares[0]!.unpaid, []);
  const unpaid = await xaime.post(`/api/charges/${chargeId}/unpay`);
  assert.deepEqual(unpaid.json, { charge: { id: chargeId, period: '2026-12', amountCents: 200, paidCents: 0, fromCreditCents: 0, paidAt: null, paidBy: null, canUnpay: false } });
  assert.equal((await xaime.post(`/api/charges/${chargeId}/pay`)).status, 200);

  const juanShare = shareOf((await xaime.get(`/api/products/${p.id}`)).json, ids.juan);
  assert.equal((await andrea.post(`/api/shares/${juanShare.id}/pay-all`)).status, 404);
  assert.equal((await xaime.post(`/api/shares/${juanShare.id}/pay-all`)).json.paid, 1);
});

test('validación: over_assigned, propietario como participante, usuario inexistente', async () => {
  const post = (body: { shares?: unknown[] } & Record<string, unknown>) => xaime.saveProduct('POST', '/api/products', body);
  const over = await post({ name: 'Netflix', monthlyCostCents: 1000, shares: [
    { userId: ids.andrea, kind: 'percent', value: 6000 },
    { userId: ids.juan, kind: 'fixed', value: 401 },
  ] });
  assert.equal(over.status, 400);
  assert.deepEqual(over.json.error.code, 'over_assigned');
  assert.equal(over.json.error.field, 'shares');

  const own = await post({ name: 'N', monthlyCostCents: 1000, shares: [{ userId: ids.xaime, kind: 'fixed', value: 1 }] });
  assert.equal(own.json.error.code, 'owner_share');
  const ghost = await post({ name: 'N', monthlyCostCents: 1000, shares: [{ userId: 9999, kind: 'fixed', value: 1 }] });
  assert.deepEqual(ghost.json.error, { code: 'unknown_user', message: 'Non hai ninguén con ese nome ou non admite invitacións.', field: 'shares[0]' });
  assert.equal((await post({ name: '', monthlyCostCents: 0 })).status, 400);
  assert.equal((await xaime.req('POST', '/api/products', undefined, { 'content-type': 'application/json' })).status, 400);
  const bigBody = await xaime.saveProduct('POST', '/api/products', { name: 'x'.repeat(70_000), monthlyCostCents: 1, shares: [] });
  assert.equal(bigBody.status, 413);
  assert.equal((await xaime.get('/api/products/abc')).status, 404);
  assert.equal((await env.client().get('/api/products')).status, 401);
});

test('archivar: sin cargos desde ese mes y solo visible mientras haya deuda', async () => {
  const p = await createSpotify();
  setMonth('2027-01-10T12:00:00Z');
  assert.equal((await xaime.del(`/api/products/${p.id}`)).status, 204);
  setMonth('2027-05-10T12:00:00Z');
  const list: ProductListResponse = (await xaime.get('/api/products')).json;
  assert.equal(list.products.length, 1);
  assert.equal(list.products[0]!.archived, true);
  assert.deepEqual(list.totals, { owesCents: 0, owedCents: 500 }, 'solo diciembre');
  assert.equal((await xaime.saveProduct('PATCH', `/api/products/${p.id}`, { name: 'x', monthlyCostCents: 1000, shares: [] })).status, 409);

  const d: ProductDetail = (await xaime.get(`/api/products/${p.id}`)).json;
  for (const s of d.shares) await xaime.post(`/api/shares/${s.id}/pay-all`);
  assert.equal((await xaime.get('/api/products')).json.products.length, 0);
  assert.equal((await andrea.get('/api/products')).json.products.length, 0);
});

test('imagen de producto', async () => {
  const p = await createSpotify();
  const up = await xaime.put(`/api/products/${p.id}/image`, fakeWebp());
  assert.equal(up.status, 200);
  assert.ok(up.json.imageVersion);
  const img = await andrea.get(`/api/products/${p.id}/image`);
  assert.equal(img.status, 200);
  assert.equal(img.res.headers.get('etag'), `"${up.json.imageVersion}"`);
  assert.equal((await xaime.del(`/api/products/${p.id}/image`)).json.imageVersion, null);
  assert.equal((await andrea.get(`/api/products/${p.id}/image`)).status, 404);
});

test('clientes viejos: groupId en ProductInput se ignora sin error; no hay group en las respuestas ni rutas /groups', async () => {
  const r = await xaime.saveProduct('POST', '/api/products', {
    name: 'Netflix', monthlyCostCents: 1200, groupId: 99, shares: [{ userId: ids.andrea, kind: 'fixed', value: 400 }],
  });
  assert.equal(r.status, 201, JSON.stringify(r.json));
  assert.ok(!('group' in r.json) && !('groupId' in r.json));
  const edit = await xaime.saveProduct('PATCH', `/api/products/${r.json.id}`, {
    name: 'Netflix 4K', monthlyCostCents: 1200, groupId: 'x', shares: [{ userId: ids.andrea, kind: 'fixed', value: 400 }],
  });
  assert.equal(edit.status, 200, JSON.stringify(edit.json));
  const list: ProductListResponse = (await andrea.get('/api/products')).json;
  assert.deepEqual(list.products.map((p) => [p.name, 'group' in p]), [['Netflix 4K', false]]);
  for (const path of ['/api/groups', '/api/groups/1']) assert.equal((await xaime.get(path)).status, 404, path);
});
