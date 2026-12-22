import { afterEach, before, test } from 'node:test';
import assert from 'node:assert/strict';
import type { AppNotification, PushPayload } from '@colegas/shared';
import { startTestApp, type Client, type TestEnv } from './test-helpers.ts';
import { decryptAsUa, RFC8291 } from './test-push.ts';
import { generateVapidKeys } from './core/webpush.ts';

let vapid: { publicKey: string; privateKey: string };
let env: TestEnv;
let admin: Client, ana: Client, bob: Client, eva: Client;
let ids: { admin: number; ana: number; bob: number; eva: number };
let sent: Request[];

before(async () => {
  vapid = await generateVapidKeys();
});

async function setup() {
  sent = [];
  env = startTestApp('2026-12-15T12:00:00Z', 1000, { vapid, pushFetch: async (req) => (sent.push(req), new Response(null, { status: 201 })) });
  [admin, ana, bob, eva] = [env.client(), env.client(), env.client(), env.client()];
  ids = { admin: (await admin.register('root')).id, ana: (await ana.register('ana')).id, bob: (await bob.register('bob')).id, eva: (await eva.register('eva')).id };
}
afterEach(() => env.close());

const send = (c: Client, body: unknown) => c.post('/api/admin/messages', body);
const messages = async (c: Client): Promise<AppNotification[]> =>
  ((await c.get('/api/notifications')).json.notifications as AppNotification[]).filter((n) => n.kind === 'admin_message');

test('aviso a todos: activos salvo el admin que lo envía; texto plano y push', async () => {
  await setup();
  await admin.patch(`/api/admin/users/${ids.eva}`, { disabled: true });
  await ana.post('/api/push/subscriptions', { endpoint: 'https://fcm.googleapis.com/fcm/send/ana', keys: { p256dh: RFC8291.uaPublic, auth: RFC8291.auth } });

  const r = await send(admin, { userIds: 'all', title: ' Corte da VPN <b>mañá</b> ', body: 'De 9 a 10.\r\nPerdoade.' });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.deepEqual(r.json, { sent: 2 });
  await env.flush();
  for (const c of [ana, bob]) {
    const [m] = await messages(c);
    assert.deepEqual([m!.title, m!.body, m!.url], ['Corte da VPN <b>mañá</b>', 'De 9 a 10.\nPerdoade.', '/notificaciones']);
  }
  assert.deepEqual(await messages(admin), [], 'no al propio admin');
  const disabled = await env.db.prepare("SELECT count(*) AS n FROM notifications WHERE user_id = ? AND kind = 'admin_message'").bind(ids.eva).first<{ n: number }>();
  assert.equal(disabled!.n, 0, 'no a desactivados');

  assert.equal(sent.length, 1);
  const payload: PushPayload = JSON.parse(await decryptAsUa(new Uint8Array(await sent[0]!.arrayBuffer()), RFC8291.uaPublic, RFC8291.uaPrivate, RFC8291.auth));
  assert.equal(payload.title, 'Corte da VPN <b>mañá</b>');
  assert.equal(payload.url, '/notificaciones');
});

test('aviso a usuarios concretos: el admin puede elegirse; ids inexistentes y desactivados se omiten', async () => {
  await setup();
  await admin.patch(`/api/admin/users/${ids.eva}`, { disabled: true });
  const r = await send(admin, { userIds: [ids.ana, ids.admin, ids.eva, 999], title: 'Ola', body: 'Proba' });
  assert.deepEqual(r.json, { sent: 2 });
  assert.equal((await messages(ana)).length, 1);
  assert.equal((await messages(admin)).length, 1, 'elegido explícitamente');
  assert.deepEqual(await messages(bob), []);
  assert.deepEqual((await send(admin, { userIds: [ids.eva], title: 'x', body: 'y' })).json, { sent: 0 });
});

test('aviso del admin: permisos, límites y CSRF', async () => {
  await setup();
  const ok = { userIds: 'all', title: 't', body: 'b' };
  assert.equal((await send(ana, ok)).json.error.code, 'not_admin');
  assert.equal((await send(env.client(), ok)).status, 401);
  for (const [body, code] of [
    [{ ...ok, userIds: [] }, 'invalid_recipients'],
    [{ ...ok, userIds: 'todos' }, 'invalid_recipients'],
    [{ ...ok, title: 'x'.repeat(121) }, 'invalid_title'],
    [{ ...ok, body: '' }, 'invalid_body'],
    [{ ...ok, body: 'x'.repeat(401) }, 'invalid_body'],
  ] as const) {
    const r = await send(admin, body);
    assert.equal(r.status, 400, JSON.stringify(body));
    assert.equal(r.json.error.code, code);
  }
  assert.equal((await admin.req('POST', '/api/admin/messages', JSON.stringify(ok), { 'content-type': 'text/plain' })).status, 415);
  assert.equal((await admin.req('POST', '/api/admin/messages', ok, { origin: 'https://evil.example' })).status, 403);
  assert.deepEqual(await messages(ana), []);
  // Límites exactos.
  assert.deepEqual((await send(admin, { userIds: [ids.ana], title: 'ñ'.repeat(120), body: 'ñ'.repeat(400) })).json, { sent: 1 });
  const [m] = await messages(ana);
  assert.equal(Array.from(m!.title).length, 120);
  assert.equal(Array.from(m!.body).length, 400);
});
