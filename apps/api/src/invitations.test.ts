// Regla 35: ninguén entra en nada sen aceptar; busca por nome exacto e usuarios que non queren invitacións.
import { afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import type { AppNotification } from '@colegas/shared';
import type { PotDetail } from '@colegas/shared/pots';
import type { ProductDetail, ProductInvitation } from '@colegas/shared/subs';
import { startTestApp, type Client, type TestEnv } from './test-helpers.ts';

let env: TestEnv;
let root: Client, xaime: Client, andrea: Client, juan: Client;
let ids: { andrea: number; juan: number };

beforeEach(async () => {
  env = startTestApp('2026-12-15T12:00:00Z');
  [root, xaime, andrea, juan] = [env.client(), env.client(), env.client(), env.client()];
  await root.register('root');
  await xaime.register('xaime');
  ids = { andrea: (await andrea.register('andrea')).id, juan: (await juan.register('juan')).id };
});
afterEach(() => env.close());

const invitations = async (c: Client): Promise<ProductInvitation[]> => (await c.get('/api/invitations')).json.invitations;
const kinds = async (c: Client) => ((await c.get('/api/notifications')).json.notifications as AppNotification[]).map((n) => n.kind);
const accept = (c: Client, id: number) => c.post(`/api/invitations/${id}/accept`);
const share = (value: number, kind = 'fixed') => ({ userId: ids.andrea, username: 'andrea', kind, value });
const body = (shares: object[], extra: object = {}) => ({ name: 'Netflix', monthlyCostCents: 1200, billingDay: 15, shares, ...extra });
async function create(shares: object[]): Promise<ProductDetail> {
  const r = await xaime.post('/api/products', body(shares));
  assert.equal(r.status, 201, JSON.stringify(r.json));
  return r.json;
}

test('produto: sen aceptar non se ve nin se debe nada; ao aceptar empeza a pagar', async () => {
  const p = await create([share(400)]);
  assert.deepEqual([p.shares, p.ownerPartCents], [[], 1200]);
  assert.deepEqual(p.invited.map((i) => [i.user.username, i.monthlyCents]), [['andrea', 400]]);
  assert.equal((await andrea.get(`/api/products/${p.id}`)).status, 404);
  assert.equal((await andrea.get('/api/me')).json.totals.owesCents, 0);
  assert.deepEqual(await kinds(andrea), ['invitation']);

  // Acepta en xaneiro: decembro non se lle cobra.
  env.clock.now = new Date('2027-01-15T12:00:00Z');
  const [inv] = await invitations(andrea);
  assert.deepEqual([inv!.type, inv!.targetId, inv!.name, inv!.from.username, inv!.share], ['product', 1, 'Netflix', 'xaime', { monthlyCents: 400, billingDay: 15 }]);
  assert.equal((await accept(juan, inv!.id)).status, 404, 'só o invitado');
  assert.equal((await accept(xaime, inv!.id)).status, 404);
  assert.deepEqual((await accept(andrea, inv!.id)).json, { url: `/product?id=${p.id}` });
  assert.equal((await accept(andrea, inv!.id)).status, 404, 'xa aceptada');
  assert.equal((await andrea.get('/api/me')).json.totals.owesCents, 400);
  const d: ProductDetail = (await xaime.get(`/api/products/${p.id}`)).json;
  assert.deepEqual([d.shares[0]!.unpaid.map((c) => c.period), d.invited, d.ownerPartCents], [['2027-01'], [], 800]);
  assert.deepEqual(await kinds(xaime), ['invitation_accepted']);
});

test('produto: rexeitar, cancelar, cambiar a parte e arquivar', async () => {
  const p = await create([share(400)]);
  const url = `/api/products/${p.id}`;
  const [first] = await invitations(andrea);
  // Gardar sen cambios conserva a invitación (e non pide o nome); outro importe é unha invitación nova.
  await xaime.patch(url, body([{ userId: ids.andrea, kind: 'fixed', value: 400 }]));
  assert.equal((await invitations(andrea))[0]!.id, first!.id);
  await xaime.patch(url, body([share(600)]));
  const [second] = await invitations(andrea);
  assert.equal(second!.share!.monthlyCents, 600);
  assert.equal((await andrea.get('/api/notifications')).json.notifications.length, 2);
  // Unha porcentaxe cambia de importe co prezo.
  await xaime.patch(url, body([share(5000, 'percent')]));
  await xaime.patch(url, body([share(5000, 'percent')], { monthlyCostCents: 2000, priceFrom: '2026-12' }));
  const [third] = await invitations(andrea);
  assert.equal(third!.share!.monthlyCents, 1000);

  assert.equal((await juan.del(`/api/invitations/${third!.id}`)).status, 404);
  assert.equal((await andrea.del(`/api/invitations/${third!.id}`)).status, 204);
  assert.deepEqual(await kinds(xaime), ['invitation_rejected']);
  assert.deepEqual((await xaime.get(url)).json.invited, []);

  // As invitacións pendentes contan para non pasar do prezo.
  assert.equal((await xaime.patch(url, body([share(1500), { userId: ids.juan, username: 'juan', kind: 'fixed', value: 600 }]))).json.error.code, 'over_assigned');
  await xaime.patch(url, body([share(500)]));
  await xaime.patch(url, body([]));
  assert.deepEqual(await invitations(andrea), [], 'quitala do formulario cancélaa');
  await xaime.patch(url, body([share(500)]));
  await xaime.del(url);
  assert.deepEqual(await invitations(andrea), [], 'arquivar cancélaa');
});

test('produto: volver entrar non cobra os meses de fóra', async () => {
  const p = await create([share(400)]);
  await accept(andrea, (await invitations(andrea))[0]!.id);
  await andrea.get('/api/me'); // xera decembro
  await xaime.patch(`/api/products/${p.id}`, body([]));
  env.clock.now = new Date('2027-03-01T12:00:00Z');
  await xaime.patch(`/api/products/${p.id}`, body([share(400)]));
  assert.equal((await andrea.get('/api/me')).json.totals.owesCents, 0);
  await accept(andrea, (await invitations(andrea))[0]!.id);
  env.clock.now = new Date('2027-03-15T12:00:00Z');
  assert.equal((await andrea.get('/api/me')).json.totals.owesCents, 400);
});

test('calendario e bote: só se entra ao aceptar; o admin ve e cancela as pendentes', async () => {
  for (const [path, extra] of [['calendars', {}], ['pots', { visibility: 'public' }]] as const) {
    const g = (await xaime.post(`/api/${path}`, { name: 'Viaxe', ...extra })).json as PotDetail;
    const url = `/api/${path}/${g.id}`;
    const r = await xaime.post(`${url}/members`, { username: 'Andrea' });
    assert.equal(r.status, 201, JSON.stringify(r.json));
    assert.deepEqual([r.json.members.length, r.json.invited.length], [1, 1]);
    assert.equal((await andrea.get(url)).status, 404);
    assert.equal((await xaime.post(`${url}/members`, { username: 'andrea' })).json.error.code, 'already_invited');
    assert.equal((await juan.del(`/api/invitations/${r.json.invited[0].id}`)).status, 404);
    assert.equal((await xaime.del(`/api/invitations/${r.json.invited[0].id}`)).status, 204);
    assert.deepEqual(await invitations(andrea), []);

    await xaime.post(`${url}/members`, { username: 'andrea' });
    assert.equal((await accept(andrea, (await invitations(andrea))[0]!.id)).status, 200);
    const mine = (await andrea.get(url)).json as PotDetail;
    assert.deepEqual([mine.members.length, mine.isAdmin, mine.invited], [2, false, []]);
    assert.equal((await andrea.post(`${url}/members`, { username: 'juan' })).status, 403);
    // Quen non administra non ve a quen se invitou.
    await xaime.post(`${url}/members`, { username: 'juan' });
    assert.deepEqual((await andrea.get(url)).json.invited, []);
    await juan.del(`/api/invitations/${(await invitations(juan))[0]!.id}`);
  }
  // Nas quedadas só se avisa ao propoñer: as respostas só avisan no bote.
  assert.deepEqual(await kinds(xaime), ['invitation_rejected', 'invitation_accepted']);
});

test('invitar pide o nome exacto: co id só non se pode percorrer a lista de usuarios', async () => {
  const noName = await xaime.post('/api/products', body([{ userId: ids.andrea, kind: 'fixed', value: 1 }]));
  const wrong = await xaime.post('/api/products', body([{ userId: ids.andrea, username: 'juan', kind: 'fixed', value: 1 }]));
  assert.deepEqual([noName.json.error.code, wrong.json.error.code], ['unknown_user', 'unknown_user']);
  assert.deepEqual((await xaime.get('/api/users?q=andre')).json.users, []);
  assert.equal((await xaime.get('/api/users?q=andrea')).json.users.length, 1);
});

test('hidden: non sae na busca nin se lle pode invitar, tampouco o admin; o que xa ten segue igual', async () => {
  const p = await create([share(400)]);
  await accept(andrea, (await invitations(andrea))[0]!.id);
  assert.equal((await andrea.patch('/api/me', { hidden: 'si' })).status, 400);
  assert.equal((await andrea.patch('/api/me', { hidden: true })).json.user.username, 'andrea');
  assert.equal((await andrea.get('/api/me')).json.hidden, true);

  assert.deepEqual((await root.get('/api/users?q=andrea')).json.users, []);
  const pot = (await root.post('/api/pots', { name: 'B', visibility: 'public' })).json;
  const hidden = await root.post(`/api/pots/${pot.id}/members`, { username: 'andrea' });
  const ghost = await root.post(`/api/pots/${pot.id}/members`, { username: 'ninguen' });
  assert.equal(hidden.status, 400);
  assert.deepEqual(hidden.json, ghost.json, 'non se distingue de quen non existe');
  assert.equal((await xaime.post('/api/products', body([share(1)]))).json.error.code, 'unknown_user');
  assert.equal((await xaime.patch(`/api/products/${p.id}`, body([share(500)]))).status, 200);

  await andrea.patch('/api/me', { hidden: false });
  assert.equal((await xaime.get('/api/users?q=andrea')).json.users.length, 1);
});

test('copia de seguridade: van as invitacións e hidden; as anteriores a 0014 quedan sen elas', async () => {
  await create([share(400)]);
  await juan.patch('/api/me', { hidden: true });
  const backup = (await root.post('/api/admin/backups')).json;
  await env.db.prepare('DELETE FROM invitations').run();
  await env.db.prepare('UPDATE users SET hidden = 0').run();
  assert.equal((await root.post(`/api/admin/backups/${backup.id}/restore`)).status, 204);
  assert.equal((await env.db.prepare('SELECT count(*) AS n FROM invitations').first<{ n: number }>())!.n, 1);
  assert.equal((await env.db.prepare('SELECT hidden FROM users WHERE id = ?').bind(ids.juan).first<{ hidden: number }>())!.hidden, 1);
});
