// Regla 24 (desarchivar y borrar definitivamente) y regla 26 (resumen personal).
import { afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { formatCents as eur, type AppNotification } from '@colegas/shared';
import { type ProductDetail, type ShareDetail, type SummaryResponse } from '@colegas/shared/subs';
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
    name: 'Spotify', monthlyCostCents: 1000, billingDay: 1,
    shares: [{ userId: ids.andrea, kind: 'fixed', value: 200 }, { userId: ids.juan, kind: 'percent', value: 3000 }],
  })).json;
});
afterEach(() => env.close());

const shareOf = (d: ProductDetail, userId: number): ShareDetail => d.shares.find((s) => s.user.id === userId)!;
const notices = async (c: Client): Promise<AppNotification[]> => (await c.get('/api/notifications')).json.notifications;
const summary = async (c: Client): Promise<SummaryResponse> => (await c.get('/api/me/summary')).json;
const count = async (sql: string, param: unknown = p.id) => (await env.db.prepare(sql).bind(param).first<{ n: number }>())!.n;
const productNotices = () => count('SELECT count(*) AS n FROM notifications WHERE url = ?', `/product?id=${p.id}`);

test('desarchivar: vuelve a cobrar desde firstPeriod(hoy) sin cobrar los meses archivados', async () => {
  assert.equal((await xaime.post(`/api/products/${p.id}/unarchive`)).json.error.code, 'not_archived');
  env.clock.now = new Date('2027-01-15T12:00:00Z');
  await xaime.del(`/api/products/${p.id}`); // borra el cargo pendiente de enero
  assert.equal((await andrea.post(`/api/products/${p.id}/unarchive`)).status, 403);
  assert.equal((await env.client().post(`/api/products/${p.id}/unarchive`)).status, 401);

  env.clock.now = new Date('2027-04-10T12:00:00Z');
  const r = await xaime.post(`/api/products/${p.id}/unarchive`);
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.equal(r.json.archived, false);
  assert.deepEqual(shareOf(r.json, ids.andrea).unpaid.map((c: { period: string }) => c.period), ['2026-12']);
  const [n] = await notices(andrea);
  assert.deepEqual([n!.kind, n!.title, n!.body],
    ['product_unarchived', 'xaime reactivou Spotify', `Vólvese cobrar dende maio de 2027. A túa parte: ${eur(200)} ao mes.`]);
  assert.equal((await notices(juan))[0]!.body, `Vólvese cobrar dende maio de 2027. A túa parte: ${eur(300)} ao mes.`);
  assert.ok(!(await notices(xaime)).some((x) => x.kind === 'product_unarchived'));
  assert.equal((await xaime.post(`/api/products/${p.id}/unarchive`)).status, 409);

  env.clock.now = new Date('2027-05-01T12:00:00Z');
  await env.cron();
  const d: ProductDetail = (await xaime.get(`/api/products/${p.id}`)).json;
  assert.deepEqual(shareOf(d, ids.andrea).unpaid.map((c) => c.period), ['2026-12', '2027-05']);

  // Resumen del propietario: diciembre y mayo (las pausas no cuentan).
  const s = await summary(xaime);
  assert.deepEqual(s.items.map((i) => [i.role, i.months, i.since, i.paidCents, i.receivableCents]), [['owner', 2, '2026-12', 2 * (1000 - 500), 1000]]);
});

test('borrar definitivamente: solo archivado, sin deuda y con el nombre exacto; borra todo lo del producto', async () => {
  const purge = (c: Client, name: string) => c.post(`/api/products/${p.id}/purge`, { name });
  assert.equal((await purge(xaime, 'Spotify')).json.error.code, 'not_archived');
  env.clock.now = new Date('2027-01-15T12:00:00Z');
  await xaime.del(`/api/products/${p.id}`);
  assert.equal((await purge(andrea, 'Spotify')).status, 403);
  assert.equal((await purge(juan, 'spotify')).status, 403);
  assert.deepEqual([(await purge(xaime, 'spotify')).json.error.code, (await purge(xaime, ' Spotify')).json.error.code], ['name_mismatch', 'name_mismatch']);
  assert.equal((await purge(xaime, 'Spotify')).json.error.code, 'has_debt');

  const a = shareOf((await xaime.get(`/api/products/${p.id}`)).json, ids.andrea);
  const j = shareOf((await xaime.get(`/api/products/${p.id}`)).json, ids.juan);
  await andrea.post(`/api/shares/${a.id}/pay-all`);
  assert.equal((await purge(xaime, 'Spotify')).json.error.code, 'has_debt', 'juan aún debe');
  // El propietario marca el de juan: ya no queda deuda.
  await xaime.post(`/api/charges/${j.unpaid[0]!.id}/pay`);
  assert.ok(await productNotices() > 0);
  assert.equal((await purge(xaime, 'Spotify')).status, 204);
  assert.equal((await xaime.get(`/api/products/${p.id}`)).status, 404);
  for (const t of ['products WHERE id = ?', 'shares WHERE product_id = ?', 'product_prices WHERE product_id = ?', 'payment_events WHERE product_id = ?']) {
    assert.equal(await count(`SELECT count(*) AS n FROM ${t}`), 0, t);
  }
  assert.equal(await productNotices(), 0, 'avisos huérfanos');
  assert.equal((await env.db.prepare('SELECT count(*) AS n FROM charges').first<{ n: number }>())!.n, 0);
  assert.equal((await purge(xaime, 'Spotify')).status, 404);
});

test('resumen personal: pagado, debido, coste del propietario con historial de precios, pesos y privacidad', async () => {
  const netflix: ProductDetail = (await andrea.saveProduct('POST', '/api/products', {
    name: 'Netflix', monthlyCostCents: 1200, billingDay: 1, shares: [{ userId: ids.xaime, kind: 'fixed', value: 400 }],
  })).json;
  // Spotify sube a 20 € desde febrero.
  env.clock.now = new Date('2027-01-10T12:00:00Z');
  assert.equal((await xaime.saveProduct('PATCH', `/api/products/${p.id}`, {
    name: 'Spotify', monthlyCostCents: 2000, billingDay: 1,
    shares: [{ userId: ids.andrea, kind: 'fixed', value: 200 }, { userId: ids.juan, kind: 'percent', value: 3000 }],
  })).status, 200);
  env.clock.now = new Date('2027-02-01T12:00:00Z');
  await xaime.post(`/api/charges/${shareOf(netflix, ids.xaime).unpaid[0]!.id}/pay`);
  const aDec = shareOf((await andrea.get(`/api/products/${p.id}`)).json, ids.andrea).unpaid[0]!;
  await andrea.post(`/api/charges/${aDec.id}/pay`);

  const x = await summary(xaime);
  assert.deepEqual(x.items.map((i) => ({ ...i })), [
    {
      product: { id: p.id, name: 'Spotify', imageVersion: null, archived: false }, role: 'owner',
      // 1000 + 1000 + 2000 − (200+300 + 200+300 + 200+600)
      paidCents: 2200, owedCents: 0, receivableCents: 400 + 1200, shareBasisPoints: 6000, spendBasisPoints: 8462, months: 3, since: '2026-12', creditCents: 0,
    },
    {
      product: { id: netflix.id, name: 'Netflix', imageVersion: null, archived: false }, role: 'participant',
      paidCents: 400, owedCents: 800, receivableCents: 0, shareBasisPoints: 3333, spendBasisPoints: 1538, months: 3, since: '2026-12', creditCents: 0,
    },
  ]);
  assert.deepEqual(x.totals, { paidCents: 2600, owedCents: 800, receivableCents: 1600, creditCents: 0 });

  const a = await summary(andrea);
  assert.deepEqual(a.items.map((i) => [i.product.name, i.role, i.paidCents, i.owedCents, i.receivableCents, i.shareBasisPoints]),
    [['Netflix', 'owner', 3 * 1200 - 1200, 0, 800, 6667], ['Spotify', 'participant', 200, 400, 0, 1000]]);
  // Juan solo ve lo suyo.
  const j = await summary(juan);
  assert.deepEqual(j.items.map((i) => [i.product.name, i.role, i.paidCents, i.owedCents, i.receivableCents, i.shareBasisPoints]),
    [['Spotify', 'participant', 0, 300 + 300 + 600, 0, 3000]]);
  assert.ok(!JSON.stringify(j).includes('andrea'));

  const nobody = env.client();
  await nobody.register('nadie');
  assert.deepEqual(await summary(nobody), { items: [], totals: { paidCents: 0, owedCents: 0, receivableCents: 0, creditCents: 0 } });
  assert.equal((await env.client().get('/api/me/summary')).status, 401);
});
