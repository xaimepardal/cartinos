import { afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import type { PotDetail } from '@colegas/shared/pots';
import { fakeWebp, startTestApp, type Client, type TestEnv } from '../../test-helpers.ts';

let env: TestEnv;
let root: Client, xaime: Client, andrea: Client, juan: Client;
let ids: { root: number; xaime: number; andrea: number; juan: number };

beforeEach(async () => {
  env = startTestApp('2026-12-15T12:00:00Z');
  [root, xaime, andrea, juan] = [env.client(), env.client(), env.client(), env.client()];
  // O primeiro usuario é o admin da app.
  ids = {
    root: (await root.register('root')).id,
    xaime: (await xaime.register('xaime')).id,
    andrea: (await andrea.register('andrea')).id,
    juan: (await juan.register('juan')).id,
  };
});
afterEach(() => env.close());

async function create(visibility: 'private' | 'public' = 'private'): Promise<number> {
  const r = await xaime.post('/api/pots', { name: 'Viaxe', visibility });
  assert.equal(r.status, 201, JSON.stringify(r.json));
  await xaime.addMembers(`/api/pots/${r.json.id}`, ids.andrea, ids.juan);
  return r.json.id;
}

const expense = (c: Client, pot: number, body: object) => c.post(`/api/pots/${pot}/expenses`, { title: 'Cea', day: '2026-12-14', ...body });
const get = async (c: Client, pot: number): Promise<PotDetail> => (await c.get(`/api/pots/${pot}`)).json;
const notices = async (c: Client) => ((await c.get('/api/notifications')).json.notifications as { kind: string; body: string }[]).filter((n) => n.kind !== 'pot_changed');

/** Pasa a xanela de agrupación e avisa. */
async function digest(): Promise<void> {
  env.clock.now = new Date(env.clock.now.getTime() + 11 * 60_000);
  await env.cron();
}

test('gastos iguais e 1:1, saldos e liquidación mínima (público)', async () => {
  const pot = await create('public');
  // xaime paga 90 entre os tres; andrea paga 30 só para juan.
  assert.equal((await expense(xaime, pot, { amountCents: 9000, paidBy: ids.xaime, split: { mode: 'equal', userIds: [ids.xaime, ids.andrea, ids.juan] } })).status, 201);
  assert.equal((await expense(andrea, pot, { amountCents: 3000, paidBy: ids.andrea, split: { mode: 'amounts', splits: [{ userId: ids.juan, amountCents: 3000 }] } })).status, 201);
  const d = await get(juan, pot);
  const net = Object.fromEntries(d.balances.map((b) => [b.userId, b.netCents]));
  assert.deepEqual(net, { [ids.xaime]: 6000, [ids.andrea]: 0, [ids.juan]: -6000 });
  assert.deepEqual(d.transfers, [{ from: ids.juan, to: ids.xaime, amountCents: 6000 }]);
  await digest();
  assert.deepEqual((await notices(juan)).map((n) => n.kind), ['pot_expense', 'pot_expense', 'invitation']);
  assert.match((await notices(juan))[1]!.body, /A túa parte: 30,00/);

  // Marca o pagamento quen cobra; avisa a quen paga. Queda todo a cero.
  const s = await xaime.post(`/api/pots/${pot}/settle`, { from: ids.juan, to: ids.xaime, amountCents: 6000 });
  assert.equal(s.status, 201);
  assert.equal((await andrea.post(`/api/pots/${pot}/settle`, { from: ids.juan, to: ids.xaime, amountCents: 1 })).status, 403);
  await digest();
  assert.equal((await notices(juan))[0]!.kind, 'pot_settled');
  assert.deepEqual((await get(juan, pot)).transfers, []);
  // Desmarcalo (o que paga tamén pode) avisa ao outro.
  assert.equal((await juan.del(`/api/pots/${pot}/expenses/${s.json.id}`)).status, 204);
  await digest();
  assert.equal((await notices(xaime))[0]!.kind, 'pot_unsettled');
});

test('importes por persoa deben sumar o total; quen paga ten que ser membro', async () => {
  const pot = await create();
  const bad = await expense(xaime, pot, { amountCents: 1000, paidBy: ids.xaime, split: { mode: 'amounts', splits: [{ userId: ids.andrea, amountCents: 600 }] } });
  assert.equal(bad.json.error.code, 'split_mismatch');
  assert.equal((await expense(xaime, pot, { amountCents: 1000, paidBy: ids.root, split: { mode: 'equal', userIds: [ids.xaime] } })).json.error.code, 'invalid_payer');
  assert.equal((await expense(xaime, pot, { amountCents: 1000, paidBy: ids.xaime, split: { mode: 'equal', userIds: [ids.root] } })).json.error.code, 'invalid_split');
});

test('privado: cada un só ve o seu; o admin da app ve e pode todo', async () => {
  const pot = await create('private');
  await expense(xaime, pot, { amountCents: 2000, paidBy: ids.xaime, split: { mode: 'equal', userIds: [ids.xaime, ids.andrea] } });
  await expense(juan, pot, { title: 'Taxi', amountCents: 900, paidBy: ids.juan, split: { mode: 'equal', userIds: [ids.juan, ids.andrea, ids.xaime] } });

  const a = await get(andrea, pot);
  assert.equal(a.seesAll, false);
  assert.deepEqual(a.balances.map((b) => b.userId), [ids.andrea]);
  assert.ok(a.transfers.every((t) => t.from === ids.andrea || t.to === ids.andrea));
  // Andrea participa nos dous, pero só ve a súa parte.
  assert.ok(a.expenses.every((e) => e.splits.length === 1 && e.splits[0]!.userId === ids.andrea));
  // Juan non está no gasto da cea: non o ve.
  assert.deepEqual((await get(juan, pot)).expenses.map((e) => e.title), ['Taxi']);
  const cena = a.expenses.find((e) => e.title === 'Cea')!;
  assert.equal((await juan.del(`/api/pots/${pot}/expenses/${cena.id}`)).status, 404);
  assert.equal((await andrea.del(`/api/pots/${pot}/expenses/${cena.id}`)).status, 403);

  const r = await get(root, pot);
  assert.equal(r.seesAll, true);
  assert.equal(r.isAdmin, true);
  assert.equal(r.expenses.length, 2);
  const people = async (c: Client) => (await c.get('/api/pots')).json.pots.map((p: any) => [p.isMember, p.members, p.people.map((u: any) => u.id)]);
  assert.deepEqual(await people(root), [[false, 3, [ids.xaime, ids.andrea, ids.juan]]]);
  assert.deepEqual(await people(xaime), [[true, 3, [ids.andrea, ids.juan, ids.xaime]]], 'quen consulta, ao final');
  assert.equal((await root.patch(`/api/pots/${pot}/members/${ids.andrea}`, { isAdmin: true })).status, 200);
  assert.equal((await root.del(`/api/pots/${pot}/expenses/${cena.id}`)).status, 204);

  // Cambiar a público avisa a todos.
  assert.equal((await xaime.patch(`/api/pots/${pot}`, { visibility: 'public' })).status, 200);
  assert.equal((await notices(juan))[0]!.kind, 'pot_visibility');
  assert.equal((await get(juan, pot)).seesAll, true);
});

test('non se sae co saldo pendente; o último admin queda', async () => {
  const pot = await create();
  await expense(xaime, pot, { amountCents: 1000, paidBy: ids.xaime, split: { mode: 'equal', userIds: [ids.andrea] } });
  assert.equal((await andrea.del(`/api/pots/${pot}/members/${ids.andrea}`)).json.error.code, 'has_balance');
  assert.equal((await juan.del(`/api/pots/${pot}/members/${ids.juan}`)).status, 204);
  assert.equal((await xaime.del(`/api/pots/${pot}/members/${ids.xaime}`)).json.error.code, 'has_balance');
  assert.equal((await xaime.patch(`/api/pots/${pot}/members/${ids.xaime}`, { isAdmin: false })).json.error.code, 'last_admin');
  assert.equal((await juan.get(`/api/pots/${pot}`)).status, 404);
});

test('tickets: PDF/JPEG/PNG polos bytes, en R2, borrados co gasto', async () => {
  const pot = await create();
  const e = (await expense(xaime, pot, { amountCents: 1000, paidBy: ids.xaime, split: { mode: 'equal', userIds: [ids.xaime, ids.andrea] } })).json;
  const url = `/api/pots/${pot}/expenses/${e.id}/ticket`;
  const pdf = new TextEncoder().encode('%PDF-1.7 ticket');
  assert.equal((await xaime.req('PUT', url, pdf, { 'content-type': 'application/pdf' })).json.ticket, 'application/pdf');
  assert.equal((await xaime.req('PUT', url, fakeWebp(), { 'content-type': 'image/png' })).json.error.code, 'invalid_ticket');
  assert.equal((await xaime.req('PUT', url, pdf, { 'content-type': 'text/plain' })).status, 415);
  assert.equal((await andrea.req('PUT', url, pdf, { 'content-type': 'application/pdf' })).status, 403);
  const res = await andrea.raw('GET', url);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'application/pdf');
  assert.match(res.headers.get('content-disposition')!, /^attachment/);
  assert.equal(await res.text(), '%PDF-1.7 ticket');
  assert.equal((await juan.raw('GET', url)).status, 404);
  assert.ok(env.files.store.has(`tickets/${e.id}`));
  await xaime.del(`/api/pots/${pot}/expenses/${e.id}`);
  assert.equal(env.files.store.size, 0);
});

test('débedas de subscrición: pásanse ao bote e quedan pagadas; ao borrar volven', async () => {
  const pot = await create();
  env.clock.now = new Date('2026-10-01T12:00:00Z');
  const p = await xaime.saveProduct('POST', '/api/products', { name: 'Netflix', monthlyCostCents: 1200, billingDay: 1, shares: [{ userId: ids.andrea, kind: 'fixed', value: 400 }] });
  assert.equal(p.status, 201, JSON.stringify(p.json));
  env.clock.now = new Date('2026-12-15T12:00:00Z');
  const list = (await xaime.get(`/api/pots/${pot}/importable`)).json.charges as { chargeId: number; period: string; amountCents: number }[];
  assert.deepEqual(list.map((c) => [c.period, c.amountCents]), [['2026-10', 400], ['2026-11', 400], ['2026-12', 400]]);
  assert.deepEqual((await andrea.get(`/api/pots/${pot}/importable`)).json.charges, []);

  const r = await xaime.post(`/api/pots/${pot}/import`, { chargeIds: list.map((c) => c.chargeId) });
  assert.equal(r.status, 201);
  assert.equal((await xaime.post(`/api/pots/${pot}/import`, { chargeIds: [list[0]!.chargeId] })).json.error.code, 'charge_unavailable');
  const d = await get(andrea, pot);
  assert.deepEqual(d.balances, [{ userId: ids.andrea, paidCents: 0, owedCents: 1200, netCents: -1200 }]);
  await digest();
  assert.match((await notices(andrea))[0]!.body, /3 cargos \(12,00/);
  const product = (await andrea.get(`/api/products/${p.json.id}`)).json;
  const unpaid = (await env.db.prepare('SELECT count(*) AS n FROM charges WHERE paid_at IS NULL').first<{ n: number }>())!.n;
  assert.equal(unpaid, 0, JSON.stringify(product).slice(0, 100));
  // Non se desmarca en Subscricións: bórrase do bote.
  assert.equal((await xaime.post(`/api/charges/${list[0]!.chargeId}/unpay`)).json.error.code, 'held');
  assert.equal((await xaime.del(`/api/pots/${pot}/expenses/${d.expenses.at(-1)!.id}`)).status, 204);
  assert.equal((await env.db.prepare('SELECT count(*) AS n FROM charges WHERE paid_at IS NULL').first<{ n: number }>())!.n, 1);
  // Borrar o bote devolve o resto a pendente.
  assert.equal((await xaime.del(`/api/pots/${pot}`)).status, 204);
  assert.equal((await env.db.prepare('SELECT count(*) AS n FROM charges WHERE paid_at IS NULL').first<{ n: number }>())!.n, 3);
});

test('débedas de subscrición: se o debedor paga mentres se traen, non quedan pagadas e ademais no bote', async () => {
  const pot = await create();
  env.clock.now = new Date('2026-11-01T12:00:00Z');
  await xaime.saveProduct('POST', '/api/products', { name: 'Netflix', monthlyCostCents: 1200, billingDay: 1, shares: [{ userId: ids.andrea, kind: 'fixed', value: 400 }] });
  env.clock.now = new Date('2026-12-15T12:00:00Z');
  const chargeIds = (await xaime.get(`/api/pots/${pot}/importable`)).json.charges.map((c: { chargeId: number }) => c.chargeId) as number[];
  assert.equal(chargeIds.length, 2);
  const { db } = env;
  const batch = db.batch.bind(db);
  // Andrea paga un dos cargos xusto antes do batch que os trae.
  let raced = false;
  db.batch = async (stmts) => {
    if (!raced && stmts.length > 4) {
      raced = true;
      await db.prepare("UPDATE charges SET paid_at = 'x', paid_marked_by = ?, paid_cents = amount_cents WHERE id = ?").bind(ids.andrea, chargeIds[1]).run();
    }
    return batch(stmts);
  };
  const r = await xaime.post(`/api/pots/${pot}/import`, { chargeIds });
  db.batch = batch;
  assert.ok(raced);
  assert.deepEqual([r.status, r.json.error.code], [409, 'charge_unavailable']);
  assert.deepEqual((await get(andrea, pot)).expenses, []);
  assert.deepEqual((await xaime.get(`/api/pots/${pot}/importable`)).json.charges.map((c: { chargeId: number }) => c.chargeId), [chargeIds[0]]);
});

test('avatares en R2; os antigos de D1 móveos o cron', async () => {
  const up = await xaime.put('/api/me/avatar', fakeWebp());
  assert.equal(up.status, 200);
  assert.ok(env.files.store.has(`avatars/${ids.xaime}`));
  const img = await andrea.raw('GET', `/api/users/${ids.xaime}/avatar`);
  assert.equal(img.headers.get('content-type'), 'image/webp');
  assert.equal((await img.arrayBuffer()).byteLength, 64);
  // Un avatar antigo en D1 sérvese igual e o cron pásao a R2.
  await env.db.prepare("UPDATE users SET avatar = ?, avatar_mime = 'image/webp', avatar_updated_at = 'v1' WHERE id = ?").bind(fakeWebp(32), ids.juan).run();
  assert.equal((await (await xaime.raw('GET', `/api/users/${ids.juan}/avatar`)).arrayBuffer()).byteLength, 32);
  await env.cron();
  assert.equal(env.files.store.get(`avatars/${ids.juan}`)!.value.length, 32);
  assert.equal((await env.db.prepare('SELECT count(*) AS n FROM users WHERE avatar IS NOT NULL').first<{ n: number }>())!.n, 0);
  assert.equal((await (await xaime.raw('GET', `/api/users/${ids.juan}/avatar`)).arrayBuffer()).byteLength, 32);
  await xaime.del('/api/me/avatar');
  assert.ok(!env.files.store.has(`avatars/${ids.xaime}`));
});
