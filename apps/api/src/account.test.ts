// Regla 34: eliminar la cuenta, y credenciales al restaurar copias.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gzip } from './core/backup.ts';
import { fakeWebp, startTestApp, type Client, type TestEnv } from './test-helpers.ts';

async function setup() {
  const t = startTestApp('2026-12-15T12:00:00Z');
  const [root, ana, bob] = [t.client(), t.client(), t.client()];
  for (const [c, name] of [[root, 'root'], [ana, 'ana'], [bob, 'bob']] as const) await c.register(name);
  return { t, root, ana, bob };
}
const rows = async (t: TestEnv, sql: string) => (await t.db.prepare(sql).all<any>()).results.map((r) => ({ ...r }));
const product = async (c: Client, name: string, userId: number) =>
  (await c.saveProduct('POST', '/api/products', { name, monthlyCostCents: 1000, billingDay: 15, shares: [{ userId, kind: 'fixed', value: 400 }] })).json;

test('eliminar la cuenta: borra lo personal y conserva las cuentas de los demás', async () => {
  const { t, root, ana, bob } = await setup();
  const mine = await product(ana, 'Netflix', 3);
  const theirs = await product(bob, 'Spotify', 2);
  await ana.post(`/api/shares/${theirs.shares[0].id}/charges`, { from: '2026-11', to: '2026-11', amountCents: 400 });
  await ana.post(`/api/shares/${theirs.shares[0].id}/pay-all`);
  await bob.post(`/api/shares/${mine.shares[0].id}/pay-all`);
  await bob.post(`/api/shares/${mine.shares[0].id}/advance`, { months: 2 });
  await ana.put('/api/me/avatar', fakeWebp());
  await ana.post('/api/calendars', { name: 'Solo' });
  const shared = (await ana.post('/api/calendars', { name: 'Peña' })).json;
  await ana.addMembers(`/api/calendars/${shared.id}`, 3);
  const pot = (await ana.post('/api/pots', { name: 'Viaxe', visibility: 'public' })).json;
  await ana.addMembers(`/api/pots/${pot.id}`, 3);
  await ana.post('/api/pots', { name: 'Só eu', visibility: 'private' });
  const expense = await ana.post(`/api/pots/${pot.id}/expenses`, { title: 'Cea', day: '2026-12-10', amountCents: 1000, paidBy: 2, split: { mode: 'amounts', splits: [{ userId: 3, amountCents: 1000 }] } });
  assert.equal(expense.status, 201, JSON.stringify(expense.json));

  assert.equal((await ana.post('/api/me/delete', { username: 'bob' })).json.error.code, 'name_mismatch');
  const r = await ana.post('/api/me/delete', { username: 'Ana' });
  assert.equal(r.status, 204, JSON.stringify(r.json));
  assert.equal(ana.cookie, '');

  const [u] = await rows(t, 'SELECT username, email, is_admin, avatar_updated_at, deleted_at, disabled_at FROM users WHERE id = 2');
  assert.deepEqual(u, { username: 'Usuario eliminado 2', email: null, is_admin: 0, avatar_updated_at: null, deleted_at: '2026-12-15T12:00:00.000Z', disabled_at: '2026-12-15T12:00:00.000Z' });
  for (const table of ['sessions', 'passkeys', 'notifications', 'calendar_members', 'pot_members']) {
    assert.deepEqual(await rows(t, `SELECT 1 FROM ${table} WHERE user_id = 2`), [], table);
  }
  assert.deepEqual(await rows(t, "SELECT 1 FROM login_codes WHERE email = 'ana@example.com'"), []);
  assert.equal(t.files.store.has('avatars/2'), false);

  // Netflix: archivado, y lo adelantado por bob queda a su favor.
  const netflix = (await bob.get(`/api/products/${mine.id}`)).json;
  assert.equal(netflix.archived, true);
  assert.equal(netflix.owner.username, 'Usuario eliminado 2');
  assert.equal(netflix.shares[0].creditCents, 800);
  // Spotify: su parte termina y lo pagado se conserva.
  assert.deepEqual(await rows(t, `SELECT end_period FROM shares WHERE id = ${theirs.shares[0].id}`), [{ end_period: '2026-11' }]);
  assert.deepEqual(await rows(t, `SELECT DISTINCT paid_at IS NOT NULL AS paid FROM charges WHERE share_id = ${theirs.shares[0].id}`), [{ paid: 1 }]);
  t.clock.now = new Date('2027-02-20T12:00:00Z');
  await t.cron();
  assert.equal((await rows(t, "SELECT 1 FROM charges WHERE period > '2026-12'")).length, 0, 'no se factura más');
  const kinds = (await bob.get('/api/notifications')).json.notifications.map((n: any) => n.kind);
  assert.ok(kinds.includes('product_archived') && kinds.includes('share_removed'));

  assert.deepEqual(await rows(t, 'SELECT name FROM calendars'), [{ name: 'Peña' }]);
  assert.equal((await bob.get(`/api/calendars/${shared.id}`)).json.members[0].isAdmin, true, 'hereda la administración');
  assert.deepEqual(await rows(t, 'SELECT name FROM pots'), [{ name: 'Viaxe' }]);
  const after = (await bob.get(`/api/pots/${pot.id}`)).json;
  assert.equal(after.expenses.length, 1);
  assert.deepEqual(after.others.map((o: any) => o.username), ['Usuario eliminado 2']);

  // Invisible para el admin, y el email y el nombre quedan libres.
  assert.deepEqual((await root.get('/api/admin/users')).json.users.map((x: any) => x.username), ['bob', 'root']);
  assert.equal((await root.patch('/api/admin/users/2', { disabled: false })).status, 404);
  assert.equal((await ana.register('ana')).id, 4);
  t.close();
});

test('el único admin no puede eliminar su cuenta; con otro admin, sí', async () => {
  const { t, root } = await setup();
  assert.equal((await root.post('/api/me/delete', { username: 'root' })).json.error.code, 'last_admin');
  await root.patch('/api/admin/users/2', { isAdmin: true });
  assert.equal((await root.post('/api/me/delete', { username: 'root' })).status, 204);
  t.close();
});

test('restaurar: las credenciales actuales mandan y un eliminado sigue eliminado', async () => {
  const { t, root, ana } = await setup();
  await product(ana, 'Netflix', 3);
  const { id } = (await root.post('/api/admin/backups')).json;
  const raw = new Uint8Array(await (await root.raw('GET', `/api/admin/backups/${id}/download`)).arrayBuffer());
  const file = JSON.parse(await new Response(new Blob([raw]).stream().pipeThrough(new DecompressionStream('gzip'))).text());

  await t.db.prepare("UPDATE users SET email = 'novo@example.com' WHERE id = 1").run();
  await t.db.prepare("INSERT INTO passkeys (user_id, credential_id, public_key, alg, name, created_at) VALUES (1, 'c', x'01', -7, 'n', 'x')").run();
  assert.equal((await ana.post('/api/me/delete', { username: 'ana' })).status, 204);

  // Una copia de antes de 0013, con enlaces y sin emails.
  const old = structuredClone(file);
  old.migration = '0012';
  delete old.tables.passkeys;
  for (const u of old.tables.users) {
    delete u.handle; delete u.email; delete u.deleted_at;
    Object.assign(u, { access_key_lookup: `l${u.id}`, access_key_enc: 'AAAA' });
  }
  for (const f of [file, old]) {
    const r = await root.req('POST', '/api/admin/backups/restore-upload', await gzip(JSON.stringify(f)), { 'content-type': 'application/gzip' });
    assert.equal(r.status, 204, JSON.stringify(r.json));
    assert.deepEqual(await rows(t, 'SELECT username, email FROM users ORDER BY id'), [
      { username: 'root', email: 'novo@example.com' }, { username: 'Usuario eliminado 2', email: null }, { username: 'bob', email: 'bob@example.com' },
    ]);
    assert.deepEqual(await rows(t, 'SELECT user_id, credential_id FROM passkeys'), [{ user_id: 1, credential_id: 'c' }]);
    assert.equal((await rows(t, 'SELECT 1 FROM products WHERE archived_at IS NULL')).length, 0);
    assert.equal((await root.verifyEmail('novo@example.com')).status, 200);
  }
  t.close();
});

test('restaurar en una base nueva: la lista de KV vuelve a eliminar la cuenta', async () => {
  const { t, root, ana } = await setup();
  await product(ana, 'Netflix', 3);
  const { id } = (await root.post('/api/admin/backups')).json;
  assert.equal((await ana.post('/api/me/delete', { username: 'ana' })).status, 204);
  const listed = [...t.kv.store].filter(([k]) => k.startsWith('deleted:'));
  assert.deepEqual(listed.map(([k, v]) => [k, v.value.length, v.expirationTtl]), [['deleted:2:2026-12-15T12:00:00.000Z', 0, 30 * 24 * 3600]]);

  // Otra BD con el mismo KV: su usuario 2 no es ana y no está eliminado.
  const fresh = startTestApp('2026-12-20T12:00:00Z');
  fresh.env.BACKUPS = t.kv;
  const admin = fresh.client();
  await admin.register('novo');
  await fresh.client().register('outro');
  assert.equal((await admin.post(`/api/admin/backups/${id}/restore`)).status, 204);
  assert.deepEqual(await rows(fresh, 'SELECT username, email, deleted_at IS NOT NULL AS deleted FROM users ORDER BY id'), [
    { username: 'root', email: 'root@example.com', deleted: 0 }, { username: 'Usuario eliminado 2', email: null, deleted: 1 },
    { username: 'bob', email: 'bob@example.com', deleted: 0 },
  ]);
  assert.equal((await rows(fresh, 'SELECT 1 FROM products WHERE archived_at IS NULL')).length, 0);
  t.close();
  fresh.close();
});
