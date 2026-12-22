// Regla 39: almacenamiento por usuario y total.
import { afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_LIMITS } from '@colegas/shared';
import { MAX_TICKET_BYTES } from '@colegas/shared/pots';
import { fakeWebp, startTestApp, type Client, type TestEnv } from './test-helpers.ts';

const LIMIT = DEFAULT_LIMITS.userStorageBytes;
let env: TestEnv;
let admin: Client, ana: Client, bruno: Client;
let ids: { admin: number; ana: number; bruno: number };
let pot: number;

beforeEach(async () => {
  env = startTestApp();
  [admin, ana, bruno] = [env.client(), env.client(), env.client()];
  ids = { admin: (await admin.register('root')).id, ana: (await ana.register('ana')).id, bruno: (await bruno.register('bruno')).id };
  pot = (await ana.post('/api/pots', { name: 'Piso', visibility: 'public' })).json.id;
  await ana.addMembers(`/api/pots/${pot}`, ids.bruno);
});
afterEach(() => env.close());

const used = async (c: Client): Promise<number> => (await c.get('/api/me/account')).json.storage.usedBytes;
const pdf = (size: number) => {
  const b = new Uint8Array(size);
  b.set(new TextEncoder().encode('%PDF-'));
  return b;
};
/** Gasto nuevo pagado por bruno, para que puedan cambiar el ticket ana (lo crea) y bruno (lo paga). */
const expense = async (): Promise<string> => {
  const r = await ana.post(`/api/pots/${pot}/expenses`, {
    title: 'Cea', day: '2026-12-14', amountCents: 100, paidBy: ids.bruno, split: { mode: 'equal', userIds: [ids.bruno] },
  });
  assert.equal(r.status, 201, JSON.stringify(r.json));
  return `/api/pots/${pot}/expenses/${r.json.id}`;
};
const upload = (c: Client, path: string, size: number) => c.req('PUT', `${path}/ticket`, pdf(size), { 'content-type': 'application/pdf' });
/** Deja a ana con `free` bytes libres sin subir 128 MB. */
const fill = async (free: number) =>
  void await env.db.prepare('UPDATE users SET avatar_bytes = avatar_bytes + ? WHERE id = ?').bind(LIMIT - await used(ana) - free, ids.ana).run();

test('suma foto, imágenes de sus productos y tickets que subió; al borrarlos se libera', async () => {
  assert.equal(await used(ana), 0);
  await ana.put('/api/me/avatar', fakeWebp(300));
  await ana.put('/api/me/avatar', fakeWebp(200));
  const p = (await ana.post('/api/products', { name: 'Netflix', monthlyCostCents: 1200, billingDay: 15, shares: [] })).json;
  assert.equal((await ana.put(`/api/products/${p.id}/image`, fakeWebp(1000))).status, 200);
  const e = await expense();
  assert.equal((await upload(ana, e, 5000)).status, 200);
  assert.equal(await used(ana), 6200);
  assert.deepEqual((await admin.get(`/api/admin/users/${ids.ana}`)).json.storage, { usedBytes: 6200, limitBytes: LIMIT });

  // Quien sustituye el ticket pasa a ocuparlo.
  assert.equal((await upload(bruno, e, 7000)).status, 200);
  assert.deepEqual([await used(ana), await used(bruno)], [1200, 7000]);
  await bruno.del(`${e}/ticket`);
  assert.equal(await used(bruno), 0);
  await upload(ana, e, 5000);
  await ana.del(e);
  await ana.del(`/api/products/${p.id}/image`);
  await ana.del('/api/me/avatar');
  assert.equal(await used(ana), 0);
});

test('al llegar al límite: 413 storage_full y se conserva lo que había', async () => {
  const [a, b] = [await expense(), await expense()];
  await upload(ana, a, 1000);
  await fill(500);
  const r = await upload(ana, b, 501);
  assert.equal(r.status, 413);
  assert.equal(r.json.error.code, 'storage_full');
  assert.match(r.json.error.message, /128 MB/);
  assert.equal(env.files.store.size, 1);
  assert.equal((await ana.raw('GET', `${b}/ticket`)).status, 404);
  // Al sustituir, lo anterior no cuenta.
  assert.equal((await upload(ana, a, 1501)).status, 413);
  assert.equal(env.files.store.get(`tickets/${a.split('/').at(-1)}`)!.value.length, 1000);
  assert.equal((await upload(ana, a, 1500)).status, 200);
  assert.equal(await used(ana), LIMIT);

  const p = (await ana.post('/api/products', { name: 'Netflix', monthlyCostCents: 1200, billingDay: 15, shares: [] })).json;
  assert.equal((await ana.put(`/api/products/${p.id}/image`, fakeWebp())).json.error.code, 'storage_full');
  await env.db.prepare('UPDATE users SET avatar_bytes = 10 WHERE id = ?').bind(ids.ana).run();
  await env.db.prepare('UPDATE pot_expenses SET ticket_bytes = ? WHERE ticket_by = ?').bind(LIMIT - 10, ids.ana).run();
  assert.equal((await ana.put('/api/me/avatar', fakeWebp(64))).json.error.code, 'storage_full');
  // El límite de ana no afecta a bruno.
  assert.equal((await upload(bruno, b, 501)).status, 200);
});

test('subidas simultáneas no pasan del límite', async () => {
  const paths = [await expense(), await expense(), await expense()];
  await fill(MAX_TICKET_BYTES * 2);
  const codes = (await Promise.all(paths.map((p) => upload(ana, p, MAX_TICKET_BYTES)))).map((r) => r.status);
  assert.deepEqual(codes.sort(), [200, 200, 413]);
  assert.equal(await used(ana), LIMIT);
  assert.equal(env.files.store.size, 2);
});

test('si R2 falla no queda espacio ocupado', async () => {
  const e = await expense();
  await upload(ana, e, 1000);
  const put = env.files.put;
  env.files.put = async () => { throw new Error('R2'); };
  assert.equal((await upload(bruno, e, 2000)).status, 500);
  env.files.put = put;
  assert.deepEqual([await used(ana), await used(bruno)], [1000, 0]);
});

test('el admin cambia el límite por usuario', async () => {
  const [a, b] = [await expense(), await expense()];
  await upload(ana, a, 1000);
  await admin.patch('/api/admin/settings', { userStorageBytes: 1024 ** 2 });
  assert.equal((await ana.get('/api/me/account')).json.storage.limitBytes, 1024 ** 2);
  const r = await upload(ana, b, 1024 ** 2);
  assert.equal(r.json.error.code, 'storage_full');
  assert.match(r.json.error.message, /\b1 MB/);
});

test('tope total: 413 app_storage_full a todos, sin contar lo que se sustituye', async () => {
  const [a, b] = [await expense(), await expense()];
  await upload(ana, a, 1000);
  await bruno.put('/api/me/avatar', fakeWebp(200));
  const settings = await admin.patch('/api/admin/settings', { totalStorageBytes: 1500 });
  assert.equal(settings.json.usage.storageBytes, 1200);
  const r = await upload(bruno, b, 301);
  assert.equal(r.status, 413);
  assert.equal(r.json.error.code, 'app_storage_full');
  assert.equal((await admin.put('/api/me/avatar', fakeWebp(301))).json.error.code, 'app_storage_full');
  // bruno sustituye el ticket de ana: lo de ella deja de contar.
  assert.equal((await upload(bruno, a, 1301)).json.error.code, 'app_storage_full');
  assert.equal((await upload(bruno, a, 1300)).status, 200);
  assert.equal((await admin.get('/api/admin/settings')).json.usage.storageBytes, 1500);
});

test('subidas simultáneas de varias personas no pasan del tope total', async () => {
  const [a, b] = [await expense(), await expense()];
  await admin.patch('/api/admin/settings', { totalStorageBytes: 1500 });
  const codes = (await Promise.all([upload(ana, a, 1000), upload(bruno, b, 1000)])).map((r) => r.status);
  assert.deepEqual(codes.sort(), [200, 413]);
  assert.equal(env.files.store.size, 1);
});
