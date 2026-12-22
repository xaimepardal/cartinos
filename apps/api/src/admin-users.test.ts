import { afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import type { AdminUserDetail } from '@colegas/shared';
import type { MeetupsAdminDetail } from '@colegas/shared/meetups';
import type { PotsAdminDetail } from '@colegas/shared/pots';
import type { AdminChargeListResponse, ProductDetail, SubsAdminDetail, SubsAdminUser } from '@colegas/shared/subs';
import { startTestApp, type Client, type TestEnv } from './test-helpers.ts';

let env: TestEnv;
let admin: Client, ana: Client, bob: Client;
let ids: { admin: number; ana: number; bob: number };

beforeEach(async () => {
  env = startTestApp('2026-12-15T12:00:00Z');
  [admin, ana, bob] = [env.client(), env.client(), env.client()];
  ids = { admin: (await admin.register('root')).id, ana: (await ana.register('ana')).id, bob: (await bob.register('bob')).id };
});
afterEach(() => env.close());

type Detail = AdminUserDetail & SubsAdminDetail & PotsAdminDetail & MeetupsAdminDetail & { user: SubsAdminUser };
const detail = async (id: number): Promise<Detail> => {
  const r = await admin.get(`/api/admin/users/${id}`);
  assert.equal(r.status, 200, JSON.stringify(r.json));
  return r.json;
};
const charges = async (id: number, query = ''): Promise<AdminChargeListResponse> => (await admin.get(`/api/admin/users/${id}/charges${query}`)).json;

async function netflix(): Promise<ProductDetail> {
  return (await ana.saveProduct('POST', '/api/products', {
    name: 'Netflix', monthlyCostCents: 1200, billingDay: 15, shares: [{ userId: ids.bob, kind: 'fixed', value: 400 }],
  })).json;
}

test('solo para admins', async () => {
  const base = `/api/admin/users/${ids.bob}`;
  for (const path of ['', '/charges', '/notifications']) assert.equal((await bob.get(base + path)).status, 403, path);
  for (const path of ['/sessions', '/sessions/1', '/passkeys/1', '/push/1', '/notifications/1']) assert.equal((await bob.del(base + path)).status, 403, path);
  assert.equal((await admin.get('/api/admin/users/999')).status, 404);
  assert.equal((await admin.get('/api/admin/users/999/charges')).status, 404);
});

test('la ficha reúne lo de ese usuario, también lo privado', async () => {
  await netflix();
  const pot = (await ana.post('/api/pots', { name: 'Viaxe', visibility: 'private' })).json;
  await ana.addMembers(`/api/pots/${pot.id}`, ids.bob);
  await ana.post(`/api/pots/${pot.id}/expenses`, { title: 'Cea', day: '2026-12-14', amountCents: 1000, paidBy: ids.ana, split: { mode: 'equal', userIds: [ids.ana, ids.bob] } });
  const cal = (await ana.post('/api/calendars', { name: 'Nadal' })).json;
  await ana.post(`/api/calendars/${cal.id}/members`, { username: 'bob' });

  const d = await detail(ids.bob);
  assert.deepEqual([d.user.username, d.user.email, d.user.hidden, d.user.totals.owesCents], ['bob', 'bob@example.com', false, 400]);
  assert.deepEqual(d.summary.items.map((i) => [i.product.name, i.role, i.owedCents]), [['Netflix', 'participant', 400]]);
  assert.deepEqual(d.pots.map((p) => [p.name, p.isAdmin, p.balanceCents]), [['Viaxe', false, -500]]);
  assert.deepEqual(d.calendars, [], 'aún no aceptó');
  assert.deepEqual(d.invitations.map((i) => [i.type, i.name, i.from.username, i.to.username]), [['calendar', 'Nadal', 'ana', 'bob']]);
  assert.deepEqual((await detail(ids.ana)).invitations.map((i) => i.to.username), ['bob'], 'también las que envió');
  assert.equal(JSON.stringify(d).includes('token'), false);

  assert.equal((await admin.del(`/api/invitations/${d.invitations[0]!.id}`)).status, 204);
  assert.deepEqual((await detail(ids.bob)).invitations, []);
});

test('cargos: pendientes primero, filtro, páginas y corrección con las rutas de cargos', async () => {
  const p = await netflix();
  await ana.post(`/api/shares/${p.shares[0]!.id}/charges`, { from: '2024-01', to: '2026-11', amountCents: 400 });
  await ana.post(`/api/shares/${p.shares[0]!.id}/advance`, { months: 20 });
  const first = await charges(ids.bob);
  assert.deepEqual([first.charges.length, first.hasMore], [50, true]);
  assert.deepEqual([first.charges[0]!.period, first.charges[0]!.paidAt, first.charges[0]!.owner.username], ['2026-12', null, 'ana']);
  assert.notEqual(first.charges[36]!.paidAt, null);
  assert.deepEqual([(await charges(ids.bob, '?offset=50')).charges.length, (await charges(ids.bob, '?offset=50')).hasMore], [6, false]);
  assert.equal((await charges(ids.bob, '?pending=1')).charges.length, 36);
  assert.equal((await admin.get(`/api/admin/users/${ids.bob}/charges?offset=-1`)).status, 400);
  assert.deepEqual((await charges(ids.ana)).charges, [], 'solo los que debe él');

  const [a, b] = first.charges;
  assert.equal((await admin.patch(`/api/charges/${a!.id}`, { amountCents: 250 })).status, 200);
  assert.equal((await admin.post(`/api/charges/${b!.id}/pay`)).status, 200);
  assert.equal((await charges(ids.bob, '?pending=1')).charges[0]!.amountCents, 250);
  assert.equal((await detail(ids.bob)).user.totals.owesCents, 250 + 34 * 400);
});

test('sesiones, passkeys, dispositivos y avisos: se ven y se quitan solo los de ese usuario', async () => {
  await env.client().verifyEmail('bob@example.com');
  const now = env.clock.now.toISOString();
  await env.db.prepare("INSERT INTO passkeys (user_id, credential_id, public_key, alg, name, created_at) VALUES (?, 'c', x'00', -7, 'Móbil', ?)").bind(ids.bob, now).run();
  await env.db.prepare("INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth, created_at) VALUES (?, 'https://fcm.googleapis.com/fcm/send/segredo', 'p', 'a', ?)").bind(ids.bob, now).run();
  await admin.post('/api/admin/messages', { userIds: [ids.bob], title: 'Ola', body: 'Proba' });
  const d = await detail(ids.bob);
  assert.deepEqual([d.sessions.length, d.sessions.some((s) => s.current)], [2, false]);
  assert.deepEqual([d.passkeys[0]!.name, d.pushDevices[0]!.service], ['Móbil', 'fcm.googleapis.com']);
  const notice = (await admin.get(`/api/admin/users/${ids.bob}/notifications`)).json.notifications[0];
  assert.equal(notice.title, 'Ola');

  for (const [kind, item] of [['sessions', d.sessions[0]!.id], ['passkeys', d.passkeys[0]!.id], ['push', d.pushDevices[0]!.id], ['notifications', notice.id]]) {
    assert.equal((await admin.del(`/api/admin/users/${ids.ana}/${kind}/${item}`)).status, 404, `${kind} de otro`);
    assert.equal((await admin.del(`/api/admin/users/${ids.bob}/${kind}/${item}`)).status, 204, `${kind}`);
  }
  const after = await detail(ids.bob);
  assert.deepEqual([after.sessions.length, after.passkeys.length, after.pushDevices.length], [1, 0, 0]);
  assert.equal((await admin.del(`/api/admin/users/${ids.bob}/sessions`)).status, 204);
  assert.equal((await bob.get('/api/me')).status, 401);

  // Las propias: no cierra la actual.
  assert.equal((await admin.del(`/api/admin/users/${ids.admin}/sessions`)).status, 204);
  assert.deepEqual((await detail(ids.admin)).sessions.map((s) => s.current), [true]);
});

test('correo de bienvenida: al email actual y en el idioma del destinatario', async () => {
  const path = `/api/admin/users/${ids.bob}/welcome`;
  assert.equal((await ana.post(path)).status, 403);
  assert.equal((await admin.post('/api/admin/users/999/welcome')).status, 404);

  await bob.patch('/api/me', { locale: 'en' });
  await admin.patch(`/api/admin/users/${ids.bob}`, { email: 'novo@example.com' });
  assert.equal((await admin.post(path)).status, 204);
  const mail = env.mails.at(-1)!;
  assert.deepEqual(mail.to, ['novo@example.com']);
  assert.match(mail.html, /<html lang="en"/);

  const sent = env.mails.length;
  await env.db.prepare('UPDATE users SET email = NULL WHERE id = ?').bind(ids.ana).run();
  assert.equal((await admin.post(`/api/admin/users/${ids.ana}/welcome`)).json.error.code, 'no_email');
  await admin.patch(`/api/admin/users/${ids.bob}`, { disabled: true });
  assert.equal((await admin.post(path)).json.error.code, 'user_disabled');
  assert.equal(env.mails.length, sent);
});

test('hidden se cambia desde la ficha', async () => {
  assert.equal((await admin.patch(`/api/admin/users/${ids.bob}`, { hidden: true })).json.user.hidden, true);
  assert.equal((await bob.get('/api/me')).json.hidden, true);
  assert.equal((await admin.patch(`/api/admin/users/${ids.bob}`, { username: 'bobby' })).json.user.hidden, true, 'lo que no se manda no cambia');
  assert.equal((await admin.patch(`/api/admin/users/${ids.bob}`, { hidden: 'si' })).status, 400);
});
