// Regla 45: enlaces para invitar.
import { afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { startTestApp, type Client, type TestEnv } from './test-helpers.ts';

let env: TestEnv;
let root: Client, xaime: Client, andrea: Client, anon: Client;

beforeEach(async () => {
  env = startTestApp('2026-12-15T12:00:00Z');
  [root, xaime, andrea, anon] = [env.client(), env.client(), env.client(), env.client()];
  await root.register('root');
  await xaime.register('xaime');
  await andrea.register('andrea');
});
afterEach(() => env.close());

const LINKS = '/api/invite-links';
const open = (c: Client, token: string) => c.post(`${LINKS}/open`, { token });
const accept = (c: Client, id: number) => c.post(`/api/invitations/${id}/accept`);
async function link(c: Client, type: string, id: number, extra: object = {}): Promise<string> {
  const r = await c.post(LINKS, { type, id, ...extra });
  assert.equal(r.status, 201, JSON.stringify(r.json));
  return r.json.link.token;
}
const newPot = async (c = xaime): Promise<number> => (await c.post('/api/pots', { name: 'Cea', visibility: 'public' })).json.id;
const newProduct = async (): Promise<number> => (await xaime.post('/api/products', { name: 'Netflix', monthlyCostCents: 1200, billingDay: 15, shares: [] })).json.id;

test('bote e calendario: sen sesión vese quen invita; ao entrar créase a invitación e só entra quen acepta', async () => {
  const calendar = (await xaime.post('/api/calendars', { name: 'Cea' })).json.id as number;
  for (const [type, id, path] of [['pot', await newPot(), 'pots'], ['calendar', calendar, 'calendars']] as const) {
    const token = await link(xaime, type, id);
    const seen = (await open(anon, token)).json.invitation;
    assert.deepEqual([seen.id, seen.type, seen.name, seen.from.username], [null, type, 'Cea', 'xaime']);

    const inv = (await open(andrea, token)).json.invitation;
    assert.equal((await andrea.get(`/api/${path}/${id}`)).status, 404, 'abrir non mete a ninguén');
    assert.equal((await xaime.get(`/api/${path}/${id}`)).json.invited.length, 1);
    assert.equal((await open(andrea, token)).json.invitation.id, inv.id, 'abrila outra vez non a duplica');
    assert.equal((await accept(andrea, inv.id)).status, 200);
    assert.equal((await andrea.get(`/api/${path}/${id}`)).json.members.length, 2);
    assert.deepEqual(Object.keys((await open(andrea, token)).json), ['url'], 'xa está dentro');
    assert.deepEqual(Object.keys((await open(xaime, token)).json), ['url']);
  }
});

test('serve para quen se rexistra despois, tamén se non admite invitacións', async () => {
  const token = await link(xaime, 'pot', await newPot());
  await anon.register('nova');
  await anon.patch('/api/me', { hidden: true });
  assert.equal((await accept(anon, (await open(anon, token)).json.invitation.id)).status, 200);
});

test('só quen xestiona a crea, a ve e a desactiva; crear outra anula a anterior', async () => {
  const id = await newPot();
  const url = `${LINKS}?type=pot&id=${id}`;
  assert.equal((await andrea.post(LINKS, { type: 'pot', id })).status, 404);
  assert.equal((await anon.post(LINKS, { type: 'pot', id })).status, 401);
  for (const body of [{ type: 'nada', id }, { type: '__proto__', id }, { type: 'pot', id: 99 }, { type: 'pot' }]) assert.equal((await xaime.post(LINKS, body)).status, 404);
  const old = await link(xaime, 'pot', id);
  const token = await link(xaime, 'pot', id);
  assert.equal((await xaime.get(url)).json.link.token, token);
  assert.equal((await andrea.get(url)).status, 404);
  assert.equal((await andrea.del(url)).status, 404);
  assert.equal((await open(andrea, old)).json.error.code, 'link_invalid');
  assert.equal((await xaime.del(url)).status, 204);
  assert.equal((await xaime.get(url)).json.link, null);
  assert.equal((await open(andrea, token)).status, 404);
  for (const bad of [undefined, 1, 'x', 'a'.repeat(32)]) assert.equal((await andrea.post(`${LINKS}/open`, { token: bad })).status, 404);
});

test('caduca aos 7 días', async () => {
  const token = await link(xaime, 'pot', await newPot());
  env.clock.now = new Date('2026-12-22T11:59:00Z');
  assert.equal((await open(anon, token)).status, 200);
  env.clock.now = new Date('2026-12-22T12:00:00Z');
  assert.equal((await open(anon, token)).status, 404);
});

test('deixa de valer se quen a creou xa non administra, elimina a conta ou hai un bloqueo', async () => {
  const id = await newPot();
  const ids = { xaime: (await xaime.get('/api/me')).json.user.id, andrea: (await andrea.get('/api/me')).json.user.id };
  await xaime.addMembers(`/api/pots/${id}`, ids.andrea);
  await xaime.patch(`/api/pots/${id}/members/${ids.andrea}`, { isAdmin: true });
  const token = await link(xaime, 'pot', id);
  await anon.register('nova');
  await anon.post('/api/blocks', { username: 'xaime' });
  assert.equal((await open(anon, token)).status, 404, 'bloqueo');
  await anon.del(`/api/blocks/${ids.xaime}`);
  assert.equal((await open(anon, token)).status, 200);
  await andrea.patch(`/api/pots/${id}/members/${ids.xaime}`, { isAdmin: false });
  assert.equal((await open(env.client(), token)).status, 404, 'xa non administra');

  const other = await newPot(andrea);
  const theirs = await link(andrea, 'pot', other);
  assert.equal((await andrea.post('/api/me/delete', { username: 'andrea' })).status, 204);
  assert.equal((await open(env.client(), theirs)).status, 404);
  assert.equal(await newPot(), other, 'o id reutilízase');
  assert.equal((await xaime.get(`${LINKS}?type=pot&id=${other}`)).json.link, null);
});

test('subscrición: leva a parte, vale para varios e só mentres caiban', async () => {
  const id = await newProduct();
  for (const share of [undefined, { kind: 'fixed', value: 0 }, { kind: 'percent', value: 10001 }, { kind: 'x', value: 1 }]) {
    assert.equal((await xaime.post(LINKS, { type: 'product', id, share })).json.error.code, 'invalid_share');
  }
  assert.equal((await xaime.post(LINKS, { type: 'product', id, share: { kind: 'fixed', value: 1201 } })).json.error.code, 'link_full');
  const token = await link(xaime, 'product', id, { share: { kind: 'percent', value: 5000 } });
  assert.deepEqual((await xaime.get(`${LINKS}?type=product&id=${id}`)).json.link.share, { monthlyCents: 600, billingDay: 15 });
  assert.deepEqual((await open(anon, token)).json.invitation.share, { monthlyCents: 600, billingDay: 15 });

  const inv = (await open(andrea, token)).json.invitation;
  await accept(andrea, inv.id);
  assert.equal((await andrea.get('/api/me')).json.totals.owesCents, 600);
  // As invitacións sen responder tamén ocupan.
  await anon.register('nova');
  assert.equal((await open(anon, token)).status, 200);
  assert.equal((await open(root, token)).json.error.code, 'link_full');
  await xaime.del(`/api/products/${id}`);
  assert.equal((await open(env.client(), token)).status, 404, 'arquivada');
  assert.equal((await xaime.post(LINKS, { type: 'product', id, share: { kind: 'fixed', value: 1 } })).status, 404);
});
