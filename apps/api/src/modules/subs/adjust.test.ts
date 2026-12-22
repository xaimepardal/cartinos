// Regla 23 (meses anteriores y correcciones) y regla 28 (desde cuándo no paga).
import { afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { formatCents as eur, type AppNotification } from '@colegas/shared';
import { type ProductDetail, type ProductListResponse, type ShareDetail } from '@colegas/shared/subs';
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
    shares: [{ userId: ids.andrea, kind: 'fixed', value: 200 }, { userId: ids.juan, kind: 'fixed', value: 300 }],
  })).json;
});
afterEach(() => env.close());

const shareOf = (d: ProductDetail, userId: number): ShareDetail => d.shares.find((s) => s.user.id === userId)!;
const notices = async (c: Client): Promise<AppNotification[]> => (await c.get('/api/notifications')).json.notifications;
const detail = async (c: Client = xaime): Promise<ProductDetail> => (await c.get(`/api/products/${p.id}`)).json;

test('alta de meses anteriores: omite los existentes, un aviso al deudor y la sincronización no los pisa', async () => {
  const aShare = shareOf(p, ids.andrea).id;
  const r = await xaime.post(`/api/shares/${aShare}/charges`, { from: '2026-09', to: '2026-12', amountCents: 150 });
  assert.equal(r.status, 201, JSON.stringify(r.json));
  assert.deepEqual(r.json.created.map((c: { period: string; amountCents: number }) => [c.period, c.amountCents]),
    [['2026-09', 150], ['2026-10', 150], ['2026-11', 150]]);
  assert.deepEqual(r.json.skipped, ['2026-12']);

  const [n] = await notices(andrea);
  assert.deepEqual([n!.kind, n!.title, n!.body, n!.url], ['charges_added', 'xaime engadiu 3 meses pendentes en Spotify',
    `${eur(150)} ao mes, de setembro de 2026 a novembro de 2026. Total ${eur(450)}.`, `/product?id=${p.id}`]);
  assert.ok(!(await notices(juan)).some((x) => x.kind === 'charges_added'), 'solo al deudor');
  assert.ok(!(await notices(xaime)).some((x) => x.kind === 'charges_added'), 'nunca al actor');

  // Repetir: todo existe → 200 sin aviso nuevo.
  const again = await xaime.post(`/api/shares/${aShare}/charges`, { from: '2026-10', to: '2026-11', amountCents: 999 });
  assert.equal(again.status, 200);
  assert.deepEqual(again.json, { created: [], skipped: ['2026-10', '2026-11'] });
  assert.equal((await notices(andrea)).filter((x) => x.kind === 'charges_added').length, 1);

  // Permisos y validación.
  assert.equal((await andrea.post(`/api/shares/${aShare}/charges`, { from: '2026-09', to: '2026-09', amountCents: 1 })).status, 403);
  assert.equal((await juan.post(`/api/shares/${aShare}/charges`, { from: '2026-09', to: '2026-09', amountCents: 1 })).status, 404);
  for (const body of [
    { from: '2026-12', to: '2027-01', amountCents: 100 }, // futuro
    { from: '2023-12', to: '2026-12', amountCents: 100 }, // 37 meses
    { from: '2016-11', to: '2016-12', amountCents: 100 }, // demasiado antiguo
    { from: '2026-11', to: '2026-10', amountCents: 100 },
    { from: '2026-11', to: '2026-11', amountCents: 0 },
    { from: '2026-13', to: '2026-11', amountCents: 100 },
  ]) {
    const bad = await xaime.post(`/api/shares/${aShare}/charges`, body);
    assert.equal(bad.status, 400, JSON.stringify(body));
  }
  assert.equal((await xaime.post(`/api/shares/${aShare}/charges`, { from: '2024-01', to: '2026-12', amountCents: 1 })).status, 201, '36 meses sí');

  // La sincronización perezosa sigue hacia delante y no toca los atrasados; el cron no manda "hoy se paga" por ellos.
  env.clock.now = new Date('2027-02-01T12:00:00Z');
  await env.cron();
  const a = shareOf(await detail(), ids.andrea);
  assert.deepEqual(a.unpaid.filter((c) => c.period >= '2026-09').map((c) => [c.period, c.amountCents]),
    [['2026-09', 150], ['2026-10', 150], ['2026-11', 150], ['2026-12', 200], ['2027-01', 200], ['2027-02', 200]]);
  assert.deepEqual((await notices(andrea)).filter((x) => x.kind === 'billing_due').map((x) => x.body), [`Envíalle ${eur(200)} a xaime. Ademais debes ${eur(32 + 450 + 400)} de meses anteriores (total ${eur(1082)}).`]);
});

test('corregir y condonar: no cuenta como deuda ni sale como pendiente; desde cuándo no paga', async () => {
  const aShare = shareOf(p, ids.andrea).id;
  await xaime.post(`/api/shares/${aShare}/charges`, { from: '2026-09', to: '2026-11', amountCents: 150 });
  env.clock.now = new Date('2027-01-10T12:00:00Z');
  let a = shareOf(await detail(), ids.andrea);
  const [sep, oct] = a.unpaid;
  assert.equal(a.unpaidSince, '2026-09');

  // Regla 28: myDebtSince/myDebtMonths y owedBy[].since/months.
  const al: ProductListResponse = (await andrea.get('/api/products')).json;
  assert.deepEqual([al.products[0]!.myDebtCents, al.products[0]!.myDebtSince, al.products[0]!.myDebtMonths], [850, '2026-09', 5]);
  const xl: ProductListResponse = (await xaime.get('/api/products')).json;
  assert.deepEqual(xl.products[0]!.owedBy.map((o) => [o.user.username, o.cents, o.since, o.months]),
    [['andrea', 850, '2026-09', 5], ['juan', 600, '2026-12', 2]]);
  assert.deepEqual([xl.products[0]!.myDebtSince, xl.products[0]!.myDebtMonths], [null, 0]);

  // Corregir.
  assert.equal((await andrea.patch(`/api/charges/${oct!.id}`, { amountCents: 50 })).status, 403, 'el deudor no corrige');
  assert.equal((await juan.patch(`/api/charges/${oct!.id}`, { amountCents: 50 })).status, 404);
  assert.equal((await xaime.patch(`/api/charges/${oct!.id}`, { amountCents: -1 })).status, 400);
  const fixed = await xaime.patch(`/api/charges/${oct!.id}`, { amountCents: 120 });
  assert.equal(fixed.status, 200);
  assert.equal(fixed.json.charge.amountCents, 120);
  let [n] = await notices(andrea);
  assert.deepEqual([n!.kind, n!.title, n!.body], ['charge_changed', 'xaime corrixiu o teu cargo de Spotify', `outubro de 2026: agora ${eur(120)} (antes ${eur(150)}).`]);

  // Condonar (0).
  const forgiven = await xaime.patch(`/api/charges/${sep!.id}`, { amountCents: 0 });
  assert.equal(forgiven.json.charge.amountCents, 0);
  [n] = await notices(andrea);
  assert.deepEqual([n!.kind, n!.title, n!.body], ['charge_changed', 'xaime condonouche Spotify (setembro de 2026)', `Xa non debes os ${eur(150)} de setembro de 2026.`]);
  a = shareOf(await detail(), ids.andrea);
  assert.deepEqual(a.unpaid.map((c) => c.period), ['2026-10', '2026-11', '2026-12', '2027-01'], 'el condonado no sale como pendiente');
  assert.equal(a.unpaidCents, 120 + 150 + 200 + 200);
  assert.equal(a.unpaidSince, '2026-10');
  assert.equal((await andrea.get('/api/me')).json.totals.owesCents, 670);
  const al2: ProductListResponse = (await andrea.get('/api/products')).json;
  assert.deepEqual([al2.products[0]!.myDebtSince, al2.products[0]!.myDebtMonths], ['2026-10', 4]);
  // Sale en `paid` como liquidado (importe 0, sin pagar, no se puede desmarcar), para el participante y el propietario.
  for (const c of [andrea, xaime]) {
    const entry = shareOf(await detail(c), ids.andrea).paid.find((x) => x.period === '2026-09');
    assert.deepEqual(entry, { id: sep!.id, period: '2026-09', amountCents: 0, paidCents: 0, fromCreditCents: 0, paidAt: null, paidBy: null, canUnpay: false });
  }
  // Se puede revertir (sigue sin pagar) y volver a condonar.
  await xaime.patch(`/api/charges/${sep!.id}`, { amountCents: 100 });
  assert.equal(shareOf(await detail(), ids.andrea).unpaidSince, '2026-09');
  await xaime.patch(`/api/charges/${sep!.id}`, { amountCents: 0 });

  // Sin cambio de importe: no hay aviso.
  const count = (await notices(andrea)).length;
  await xaime.patch(`/api/charges/${oct!.id}`, { amountCents: 120 });
  assert.equal((await notices(andrea)).length, count);

  // Un cargo ajustado del mes en curso no lo recalcula editar el producto (regla 6).
  const jan = a.unpaid.at(-1)!;
  await xaime.patch(`/api/charges/${jan.id}`, { amountCents: 50 });
  const edited = await xaime.saveProduct('PATCH', `/api/products/${p.id}`, {
    name: 'Spotify', monthlyCostCents: 1000, priceFrom: '2027-01', billingDay: 1,
    shares: [{ userId: ids.andrea, kind: 'fixed', value: 250 }, { userId: ids.juan, kind: 'fixed', value: 300 }],
  });
  assert.equal(edited.status, 200, JSON.stringify(edited.json));
  assert.equal(shareOf(edited.json, ids.andrea).unpaid.at(-1)!.amountCents, 50);

  // Pagar todo no marca el condonado; después sigue sin pagar, pero no es deuda.
  const all = await andrea.post(`/api/shares/${aShare}/pay-all`);
  assert.deepEqual(all.json, { paid: 4 });
  a = shareOf(await detail(), ids.andrea);
  assert.deepEqual([a.unpaid, a.unpaidCents, a.unpaidSince], [[], 0, null]);
  assert.deepEqual(a.paid.map((c) => [c.period, c.amountCents, c.paidAt === null]).at(-1), ['2026-09', 0, true]);
  assert.equal((await xaime.patch(`/api/charges/${oct!.id}`, { amountCents: 10 })).json.error.code, 'already_paid');
});

test('archivado: no se añaden meses ni se corrigen importes (409 archived); pagar y desmarcar sí', async () => {
  const aShare = shareOf(p, ids.andrea);
  const dec = aShare.unpaid[0]!;
  env.clock.now = new Date('2027-01-15T12:00:00Z');
  assert.equal((await xaime.del(`/api/products/${p.id}`)).status, 204);
  const add = await xaime.post(`/api/shares/${aShare.id}/charges`, { from: '2026-10', to: '2026-11', amountCents: 100 });
  assert.deepEqual([add.status, add.json.error.code], [409, 'archived']);
  const fix = await xaime.patch(`/api/charges/${dec.id}`, { amountCents: 0 });
  assert.deepEqual([fix.status, fix.json.error.code], [409, 'archived']);
  assert.equal((await andrea.post(`/api/charges/${dec.id}/pay`)).json.charge.paidAt !== null, true);
  assert.equal((await xaime.post(`/api/charges/${dec.id}/unpay`)).json.charge.paidAt, null);
});
