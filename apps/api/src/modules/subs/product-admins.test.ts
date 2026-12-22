// Regla 36: administradores de cada suscripción.
import { afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import type { ProductDetail } from '@colegas/shared/subs';
import { startTestApp, type Client, type TestEnv } from '../../test-helpers.ts';

let env: TestEnv;
let root: Client, ana: Client, bob: Client, cris: Client;
let ids: Record<'root' | 'ana' | 'bob' | 'cris', number>;
let P: string;

const input = (users: number[], extra = {}) => ({
  name: 'Casa', monthlyCostCents: 1000, billingDay: 1, shares: users.map((userId) => ({ userId, kind: 'fixed', value: 200 })), ...extra,
});
const setAdmin = (c: Client, userId: number, isAdmin: boolean) => c.patch(`${P}/members/${userId}`, { isAdmin });
const detail = async (c: Client): Promise<ProductDetail> => (await c.get(P)).json;
const CONF = `[Interface]\nPrivateKey = ${btoa('a'.repeat(32))}\nAddress = 10.8.0.2/32\n[Peer]\nPublicKey = ${btoa('b'.repeat(32))}\nEndpoint = vpn.example.com:51820\n`;
const putVpn = (c: Client, userId: number) => c.put(`${P}/members/${userId}/vpn`, { fileName: 'a.conf', config: CONF });

beforeEach(async () => {
  env = startTestApp('2026-12-15T12:00:00Z');
  [root, ana, bob, cris] = [env.client(), env.client(), env.client(), env.client()];
  ids = {
    root: (await root.register('root')).id, ana: (await ana.register('ana')).id,
    bob: (await bob.register('bob')).id, cris: (await cris.register('cris')).id,
  };
  P = `/api/products/${(await ana.saveProduct('POST', '/api/products', input([ids.bob, ids.cris]))).json.id}`;
});
afterEach(() => env.close());

test('quien la crea es el administrador inicial y nombra a otros participantes', async () => {
  assert.equal((await detail(ana)).isAdmin, true);
  assert.equal((await detail(bob)).isAdmin, false);
  assert.equal((await setAdmin(bob, ids.bob, true)).status, 403);
  assert.equal((await setAdmin(ana, ids.root, true)).status, 404, 'no participa');
  assert.equal((await setAdmin(ana, ids.ana, false)).json.error.code, 'owner');
  assert.equal((await ana.patch(`${P}/members/${ids.bob}`, {})).status, 400);

  const r = await setAdmin(ana, ids.bob, true);
  assert.deepEqual(r.json.shares.map((s: ProductDetail['shares'][number]) => [s.user.username, s.isAdmin]), [['bob', true], ['cris', false]]);
  const view = await detail(bob);
  assert.deepEqual([view.isAdmin, view.isOwner, view.shares.length], [true, true, 2]);
  assert.equal((await setAdmin(bob, ids.cris, true)).status, 200);
  assert.equal((await setAdmin(cris, ids.bob, false)).status, 200);
  assert.equal((await detail(bob)).shares.length, 1, 'vuelve a ver solo lo suyo');
});

test('un administrador nombrado gestiona la suscripción; en su lista sigue siendo participante', async () => {
  const share = (await detail(ana)).shares.find((s) => s.user.id === ids.cris)!;
  const body = { from: '2026-10', to: '2026-10', amountCents: 200 };
  assert.equal((await bob.post(`/api/shares/${share.id}/charges`, body)).status, 404);
  await setAdmin(ana, ids.bob, true);
  const charge = (await bob.post(`/api/shares/${share.id}/charges`, body)).json.created[0];
  assert.equal((await bob.patch(`/api/charges/${charge.id}`, { amountCents: 150 })).status, 200);
  assert.equal((await cris.post(`/api/charges/${charge.id}/pay`)).status, 200);
  assert.equal((await bob.post(`/api/charges/${charge.id}/unpay`)).status, 200);
  assert.equal((await bob.saveProduct('PATCH', P, input([ids.bob, ids.cris], { name: 'Piso' }))).status, 200);

  const list = (await bob.get('/api/products')).json;
  assert.deepEqual([list.products[0].isOwner, list.products[0].owedBy, list.totals.owedCents], [false, [], 0]);
  assert.equal((await ana.get('/api/products')).json.totals.owedCents, 150);
});

test('al quitar a alguien pierde el rol y la VPN, y no los recupera al volver', async () => {
  await setAdmin(ana, ids.bob, true);
  assert.equal((await putVpn(bob, ids.bob)).status, 200);
  assert.equal((await putVpn(bob, ids.ana)).status, 200, 'la persona propietaria también puede tener VPN');
  await ana.saveProduct('PATCH', P, input([ids.cris]));
  assert.equal((await bob.get(`${P}/vpn`)).status, 404);
  await ana.saveProduct('PATCH', P, input([ids.bob, ids.cris]));
  assert.equal((await detail(bob)).isAdmin, false);
  assert.equal((await bob.get(`${P}/vpn`)).json.vpn, null);
  assert.equal((await ana.get(`${P}/vpn`)).json.vpn.fileName, 'a.conf');
});

test('la VPN la ponen los administradores de la suscripción, no el admin de la app; es independiente en cada una', async () => {
  assert.equal((await root.get(P)).status, 200, 'regla 19');
  assert.equal((await detail(root)).isAdmin, false);
  assert.equal((await putVpn(root, ids.bob)).status, 403);
  assert.equal((await root.get(`${P}/vpn`)).status, 404);
  assert.equal((await putVpn(bob, ids.bob)).status, 403);
  assert.equal((await putVpn(ana, ids.root)).status, 404);
  await putVpn(ana, ids.bob);
  const other = `/api/products/${(await ana.saveProduct('POST', '/api/products', input([ids.bob]))).json.id}`;
  assert.equal((await bob.get(`${other}/vpn`)).json.vpn, null);
  await ana.del(P);
  assert.equal((await putVpn(ana, ids.bob)).json.error.code, 'archived');
});

test('un administrador nombrado ve y cancela las invitaciones pendientes', async () => {
  const dani = env.client();
  const { id: userId } = await dani.register('dani');
  const body = input([ids.bob, ids.cris]);
  const r = await ana.patch(P, { ...body, shares: [...body.shares, { userId, username: 'dani', kind: 'fixed', value: 100 }] });
  const invitation = r.json.invited[0];
  assert.equal((await bob.del(`/api/invitations/${invitation.id}`)).status, 404);
  assert.deepEqual((await detail(bob)).invited, []);
  await setAdmin(ana, ids.bob, true);
  assert.equal((await detail(bob)).invited.length, 1);
  assert.equal((await bob.del(`/api/invitations/${invitation.id}`)).status, 204);
});

test('eliminar la cuenta borra el rol y la VPN', async () => {
  await setAdmin(ana, ids.bob, true);
  await putVpn(ana, ids.bob);
  assert.equal((await bob.post('/api/me/delete', { username: 'bob' })).status, 204);
  for (const t of ['product_admins', 'product_vpns']) {
    assert.equal((await env.db.prepare(`SELECT count(*) AS n FROM ${t}`).first<{ n: number }>())!.n, 0, t);
  }
});
