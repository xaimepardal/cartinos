import { afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { AdminProductListResponse, AdminUser, AdminUserListResponse, GroupDetail, ProductDetail } from '@cartinos/shared';
import { fakeWebp, startTestApp, type Client, type TestEnv } from './test-helpers.ts';

let env: TestEnv;
let admin: Client, ana: Client, bob: Client;
let ids: { admin: number; ana: number; bob: number };

beforeEach(async () => {
  // Día 15: con billingDay 15 el primer cargo se genera al crear el producto.
  env = startTestApp('2026-12-15T12:00:00Z');
  [admin, ana, bob] = [env.client(), env.client(), env.client()];
  ids = {
    admin: (await admin.register('root')).id,
    ana: (await ana.register('ana')).id,
    bob: (await bob.register('bob')).id,
  };
});
afterEach(() => env.close());

const keyOf = (link: string) => new URL(link).hash.slice(3);

async function notices(c: Client): Promise<{ kind: string; title: string }[]> {
  return (await c.get('/api/notifications')).json.notifications;
}

async function anaProduct(): Promise<ProductDetail> {
  const r = await ana.post('/api/products', {
    name: 'Netflix', monthlyCostCents: 1200, billingDay: 15, groupId: null, shares: [{ userId: ids.bob, kind: 'fixed', value: 400 }],
  });
  assert.equal(r.status, 201, JSON.stringify(r.json));
  return r.json;
}

test('el primer usuario es admin y el segundo no; /admin/* exige admin', async () => {
  assert.equal((await admin.get('/api/me')).json.isAdmin, true);
  assert.equal((await ana.get('/api/me')).json.isAdmin, false);
  for (const [method, path] of [
    ['GET', '/api/admin/users'], ['POST', '/api/admin/users'], ['GET', `/api/admin/users/${ids.bob}/access-link`],
    ['POST', `/api/admin/users/${ids.bob}/rotate-key`], ['PATCH', `/api/admin/users/${ids.bob}`], ['DELETE', `/api/admin/users/${ids.bob}/avatar`],
    ['GET', '/api/admin/products'], ['GET', '/api/admin/groups'], ['GET', '/api/admin/settings'], ['PATCH', '/api/admin/settings'],
    ['GET', '/api/admin/backups'], ['POST', '/api/admin/backups'],
  ] as const) {
    const r = await ana.req(method, path, method === 'GET' || method === 'DELETE' ? undefined : {});
    assert.equal(r.status, 403, `${method} ${path}`);
    assert.equal(r.json.error.code, 'not_admin');
  }
  assert.equal((await env.client().get('/api/admin/users')).status, 401);
});

test('registro cerrado: 403 registration_closed; el admin sigue creando cuentas', async () => {
  const anon = env.client();
  const closed = { openRegistration: false, registrationPinSet: true, registrationLockedUntil: null, failedPinAttempts: 0 };
  assert.deepEqual((await anon.get('/api/settings/public')).json, { openRegistration: true, registrationLockedUntil: null });
  assert.deepEqual((await admin.patch('/api/admin/settings', { openRegistration: false })).json, closed);
  assert.deepEqual((await anon.get('/api/settings/public')).json, { openRegistration: false, registrationLockedUntil: null });
  assert.deepEqual((await admin.get('/api/admin/settings')).json, closed);
  const r = await anon.post('/api/auth/register', { username: 'nuevo' });
  assert.equal(r.status, 403);
  assert.equal(r.json.error.code, 'registration_closed');
  // Cerrado no permite colarse en una cuenta existente.
  assert.equal((await anon.post('/api/auth/register', { username: 'ana' })).status, 403);
  assert.equal((await anon.get('/api/me')).status, 401);

  const created = await admin.post('/api/admin/users', { username: 'Nuevo', isAdmin: true });
  assert.equal(created.status, 201);
  assert.equal(created.json.user.username, 'nuevo');
  assert.equal(created.json.user.isAdmin, true);
  assert.equal(created.json.user.disabled, false);
  assert.equal((await admin.post('/api/admin/users', { username: 'ANA' })).json.error.code, 'username_taken');
  assert.equal((await admin.post('/api/admin/users', { username: 'x' })).json.error.code, 'invalid_username');
  const login = await anon.post('/api/auth/key', { key: keyOf(created.json.accessLink) });
  assert.equal(login.status, 200);
  assert.equal((await anon.get('/api/me')).json.isAdmin, true);
  const link = await admin.get(`/api/admin/users/${created.json.user.id}/access-link`);
  assert.equal(link.json.accessLink, created.json.accessLink);
  assert.equal(link.res.headers.get('cache-control'), 'no-store');
});

test('desactivar: clave 403, sesión vieja 401, fuera del buscador y de nuevas shares/grupos; sus shares se mantienen', async () => {
  const p = await anaProduct();
  const bobKey = keyOf((await bob.get('/api/me/access-link')).json.accessLink);
  const r = await admin.patch(`/api/admin/users/${ids.bob}`, { disabled: true });
  assert.equal(r.status, 200);
  assert.equal(r.json.user.disabled, true);
  assert.equal((await bob.get('/api/me')).status, 401);
  assert.equal((await env.db.prepare('SELECT count(*) AS n FROM sessions WHERE user_id = ?').bind(ids.bob).first<{ n: number }>())!.n, 0);
  const login = await env.client().post('/api/auth/key', { key: bobKey });
  assert.equal(login.status, 403);
  assert.equal(login.json.error.code, 'account_disabled');
  assert.deepEqual((await ana.get('/api/users?q=b')).json.users, []);
  const listed: AdminUserListResponse = (await admin.get('/api/admin/users?q=bo')).json;
  assert.deepEqual(listed.users.map((u) => [u.username, u.disabled]), [['bob', true]]);

  // Sigue en el producto de Ana (y su deuda), puede seguir en él al editarlo, pero no entra en uno nuevo.
  const edit = await ana.patch(`/api/products/${p.id}`, {
    name: 'Netflix', monthlyCostCents: 1500, billingDay: 15, groupId: null, shares: [{ userId: ids.bob, kind: 'fixed', value: 400 }],
  });
  assert.equal(edit.status, 200, JSON.stringify(edit.json));
  assert.equal(edit.json.shares[0].unpaidCents, 400);
  const add = await ana.post('/api/products', {
    name: 'HBO', monthlyCostCents: 900, billingDay: 15, groupId: null, shares: [{ userId: ids.bob, kind: 'fixed', value: 300 }],
  });
  assert.equal(add.status, 400);
  assert.equal(add.json.error.code, 'user_disabled');
  assert.equal((await ana.post('/api/groups', { name: 'Casa', memberIds: [ids.bob] })).json.error.code, 'user_disabled');

  // Reactivar.
  assert.equal((await admin.patch(`/api/admin/users/${ids.bob}`, { disabled: false })).json.user.disabled, false);
  assert.equal((await env.client().post('/api/auth/key', { key: bobKey })).status, 200);
});

test('last_admin y self', async () => {
  let r = await admin.patch(`/api/admin/users/${ids.admin}`, { isAdmin: false });
  assert.equal(r.status, 409);
  assert.equal(r.json.error.code, 'last_admin');
  assert.equal((await admin.patch(`/api/admin/users/${ids.admin}`, { disabled: true })).json.error.code, 'last_admin');

  r = await admin.patch(`/api/admin/users/${ids.ana}`, { isAdmin: true, username: 'Ana2' });
  assert.equal(r.status, 200);
  assert.equal(r.json.user.isAdmin, true);
  assert.equal(r.json.user.username, 'ana2');
  assert.equal((await ana.get('/api/me')).json.isAdmin, true);
  assert.equal((await admin.patch(`/api/admin/users/${ids.admin}`, { isAdmin: false })).json.error.code, 'self');
  assert.equal((await admin.patch(`/api/admin/users/${ids.admin}`, { disabled: true })).json.error.code, 'self');
  assert.equal((await admin.patch(`/api/admin/users/${ids.ana}`, { username: 'root' })).json.error.code, 'username_taken');
  assert.equal((await admin.patch(`/api/admin/users/${ids.ana}`, { disabled: 'si' })).json.error.code, 'invalid_value');
  assert.equal((await admin.patch('/api/admin/users/999', { isAdmin: true })).status, 404);

  // Otro admin sí puede quitarle el rol; después ana es la única y no puede quitárselo.
  r = await ana.patch(`/api/admin/users/${ids.admin}`, { isAdmin: false });
  assert.equal(r.status, 200);
  assert.equal((await admin.get('/api/admin/users')).status, 403);
  assert.equal((await ana.patch(`/api/admin/users/${ids.ana}`, { isAdmin: false })).json.error.code, 'last_admin');
});

test('rotate-key de otro usuario invalida su clave y sus sesiones; la propia conserva la sesión actual', async () => {
  const oldKey = keyOf((await bob.get('/api/me/access-link')).json.accessLink);
  const r = await admin.post(`/api/admin/users/${ids.bob}/rotate-key`);
  assert.equal(r.status, 200);
  assert.equal(r.json.user.id, ids.bob);
  assert.equal((await bob.get('/api/me')).status, 401);
  assert.equal((await env.client().post('/api/auth/key', { key: oldKey })).status, 401);
  const fresh = env.client();
  assert.equal((await fresh.post('/api/auth/key', { key: keyOf(r.json.accessLink) })).status, 200);

  const other = env.client();
  await other.post('/api/auth/key', { key: keyOf((await admin.get('/api/me/access-link')).json.accessLink) });
  const self = await admin.post(`/api/admin/users/${ids.admin}/rotate-key`);
  assert.equal((await admin.get('/api/me')).status, 200, 'conserva la sesión actual');
  assert.equal((await other.get('/api/me')).status, 401);
  assert.equal((await admin.get('/api/me/access-link')).json.accessLink, self.json.accessLink);
});

test('bypass: el admin edita un producto ajeno y marca pagos; avisan al propietario y al deudor', async () => {
  const p = await anaProduct();
  assert.equal((await admin.get('/api/products')).json.products.length, 0, 'la home del admin no cambia');
  const view: ProductDetail = (await admin.get(`/api/products/${p.id}`)).json;
  assert.equal(view.isOwner, true);
  assert.equal(view.owner.id, ids.ana);
  assert.equal(view.myDebtCents, null);
  assert.equal(view.ownerPartCents, 800);
  assert.deepEqual(view.shares.map((s) => [s.user.id, s.unpaidCents]), [[ids.bob, 400]]);

  const body = (shares: { userId: number; kind: string; value: number }[], groupId: number | null = null) =>
    ({ name: 'Netflix 4K', monthlyCostCents: 1800, priceFrom: '2026-12', billingDay: 15, groupId, shares });
  // Reglas del propietario intactas: Ana no puede tener share en su producto.
  assert.equal((await admin.patch(`/api/products/${p.id}`, body([{ userId: ids.ana, kind: 'fixed', value: 100 }]))).status, 400);
  // groupId: grupo del que el propietario (no el admin) es miembro.
  const g = (await admin.post('/api/groups', { name: 'Admins', memberIds: [ids.bob] })).json as GroupDetail;
  assert.equal((await admin.patch(`/api/products/${p.id}`, body([{ userId: ids.bob, kind: 'fixed', value: 600 }], g.id))).json.error.code, 'invalid_group');

  const edited = await admin.patch(`/api/products/${p.id}`, body([{ userId: ids.bob, kind: 'fixed', value: 600 }]));
  assert.equal(edited.status, 200, JSON.stringify(edited.json));
  assert.equal(edited.json.isOwner, true);
  assert.equal(edited.json.monthlyCostCents, 1800);
  assert.equal((await ana.get(`/api/products/${p.id}`)).json.name, 'Netflix 4K');

  const chargeId = edited.json.shares[0].unpaid[0].id;
  // Los avisos de pagos salen agrupados desde el cron, 5 min después (regla 16).
  const later = async (iso: string) => {
    env.clock.now = new Date(iso);
    await env.cron();
  };
  const pay = await admin.post(`/api/charges/${chargeId}/pay`);
  assert.equal(pay.status, 200);
  assert.ok(pay.json.charge.paidAt);
  assert.deepEqual([pay.json.charge.paidBy.username, pay.json.charge.canUnpay], ['root', true]);
  await later('2026-12-15T12:06:00Z');
  assert.equal((await bob.post(`/api/charges/${chargeId}/unpay`)).status, 403, 'el deudor no desmarca lo que marcó el admin');
  assert.equal((await admin.post(`/api/charges/${chargeId}/unpay`)).status, 200);
  await later('2026-12-15T12:12:00Z');
  env.clock.now = new Date('2027-01-20T12:00:00Z');
  assert.deepEqual((await admin.post(`/api/shares/${edited.json.shares[0].id}/pay-all`)).json, { paid: 2 });
  await later('2027-01-20T12:06:00Z');

  const anaNotices = await notices(ana);
  assert.ok(anaNotices.some((n) => n.kind === 'share_changed'), 'el propietario sabe que el admin cambió su producto');
  const pays = (ns: { kind: string; title: string }[]) => ns.filter((n) => n.kind.startsWith('payment_')).map((n) => [n.kind, n.title]);
  assert.deepEqual(pays(anaNotices), [
    ['payment_marked', 'root marcou 2 pagamentos'],
    ['payment_unmarked', 'root desmarcou o pagamento de bob en Netflix 4K'],
    ['payment_marked', 'root marcou o pagamento de bob en Netflix 4K'],
  ]);
  const bobNotices = await notices(bob);
  assert.ok(bobNotices.some((n) => n.kind === 'share_changed'));
  assert.deepEqual(pays(bobNotices), [
    ['payment_marked', 'root confirmou 2 pagamentos'],
    ['payment_unmarked', 'root desmarcou un pagamento de Netflix 4K'],
    ['payment_marked', 'root confirmou o teu pagamento de Netflix 4K'],
  ]);
  assert.deepEqual(await notices(admin), [], 'nunca se notifica al actor');

  // Imagen y archivado.
  assert.equal((await admin.put(`/api/products/${p.id}/image`, fakeWebp())).json.isOwner, true);
  assert.equal((await admin.get(`/api/products/${p.id}/image`)).status, 200);
  assert.equal((await admin.del(`/api/products/${p.id}/image`)).status, 200);
  assert.equal((await admin.del(`/api/products/${p.id}`)).status, 204);
  assert.ok((await notices(ana)).some((n) => n.kind === 'product_archived'));
  // Un no admin ajeno sigue recibiendo 404.
  const outsider = env.client();
  await outsider.register('tercero');
  assert.equal((await outsider.get(`/api/products/${p.id}`)).status, 404);
});

test('bypass en grupos: ver, renombrar, cambiar miembros y borrar un grupo ajeno', async () => {
  const g: GroupDetail = (await ana.post('/api/groups', { name: 'Piso', memberIds: [ids.bob] })).json;
  await ana.post('/api/products', {
    name: 'Luz', monthlyCostCents: 6000, billingDay: 15, groupId: g.id, shares: [{ userId: ids.bob, kind: 'percent', value: 5000 }],
  });
  const view: GroupDetail = (await admin.get(`/api/groups/${g.id}`)).json;
  assert.equal(view.isAdmin, true);
  assert.equal(view.admin.id, ids.ana);
  assert.deepEqual(view.products.map((p) => [p.name, p.isOwner, p.owedBy.length]), [['Luz', true, 1]]);
  assert.equal((await admin.patch(`/api/groups/${g.id}`, { name: 'Casa' })).json.name, 'Casa');
  const put = await admin.put(`/api/groups/${g.id}/members`, { userIds: [] });
  assert.equal(put.status, 200);
  assert.deepEqual((put.json as GroupDetail).members.map((m) => m.username), ['ana'], 'el administrador del grupo se mantiene');
  assert.ok((await notices(bob)).some((n) => n.kind === 'group_removed' && n.title.startsWith('root')));
  assert.equal((await admin.del(`/api/groups/${g.id}`)).status, 204);
  assert.ok((await notices(ana)).some((n) => n.kind === 'group_removed'));
});

test('listados de admin: usuarios con contadores, todos los productos y grupos; quitar foto', async () => {
  const p = await anaProduct();
  await ana.post('/api/products', { name: 'Viejo', monthlyCostCents: 500, billingDay: 15, groupId: null, shares: [] });
  const old = (await ana.get('/api/products')).json.products.find((x: { name: string }) => x.name === 'Viejo');
  await ana.del(`/api/products/${old.id}`);
  await ana.post('/api/groups', { name: 'Piso', memberIds: [ids.bob] });
  await bob.put('/api/me/avatar', fakeWebp());

  const users: AdminUser[] = (await admin.get('/api/admin/users')).json.users;
  assert.deepEqual(users.map((u) => u.username), ['ana', 'bob', 'root']);
  const a = users.find((u) => u.username === 'ana')!;
  assert.deepEqual([a.ownedProducts, a.participations, a.totals, a.isAdmin], [1, 0, { owesCents: 0, owedCents: 400 }, false]);
  const b = users.find((u) => u.username === 'bob')!;
  assert.deepEqual([b.ownedProducts, b.participations, b.totals.owesCents], [0, 1, 400]);
  assert.equal(b.lastSeenAt, '2026-12-15T12:00:00.000Z');
  assert.ok(b.avatarVersion);

  const products: AdminProductListResponse = (await admin.get('/api/admin/products')).json;
  assert.deepEqual(products.products.map((x) => [x.name, x.archived, x.participants, x.debtCents, x.isOwner]),
    [['Netflix', false, 1, 400, true], ['Viejo', true, 0, 0, true]]);
  assert.equal(products.products[0]!.id, p.id);
  const groups = (await admin.get('/api/admin/groups')).json.groups;
  assert.deepEqual(groups.map((g: { name: string; memberCount: number; productCount: number; admin: { id: number } }) =>
    [g.name, g.memberCount, g.productCount, g.admin.id]), [['Piso', 2, 0, ids.ana]]);

  const r = await admin.del(`/api/admin/users/${ids.bob}/avatar`);
  assert.equal(r.status, 200);
  assert.equal(r.json.user.avatarVersion, null);
  assert.equal((await bob.get(`/api/users/${ids.bob}/avatar`)).status, 404);
});

test('migración 0003 sobre una BD con usuarios: el de menor id pasa a ser admin', () => {
  const dir = join(import.meta.dirname, '..', 'migrations');
  const files = readdirSync(dir).filter((f) => f.endsWith('.sql')).sort();
  const db = new DatabaseSync(':memory:');
  for (const f of files.filter((f) => f < '0003')) db.exec(readFileSync(join(dir, f), 'utf8'));
  const insert = db.prepare("INSERT INTO users (id, username, access_key_lookup, access_key_enc, created_at) VALUES (?, ?, ?, x'00', 'now')");
  insert.run(7, 'segundo', 'b');
  insert.run(3, 'primero', 'a');
  db.exec(readFileSync(join(dir, '0003_admin.sql'), 'utf8'));
  assert.deepEqual(db.prepare('SELECT id, is_admin, disabled_at FROM users ORDER BY id').all().map((r) => ({ ...r })),
    [{ id: 3, is_admin: 1, disabled_at: null }, { id: 7, is_admin: 0, disabled_at: null }]);
  assert.deepEqual({ ...db.prepare('SELECT value FROM settings WHERE key = ?').get('open_registration') }, { value: '1' });
  db.close();
});
