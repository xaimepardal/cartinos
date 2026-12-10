// Tests de regresión de la auditoría de seguridad (docs/auditoria-seguridad.md). Cada test reproduce el ataque de la
// prueba de concepto original y comprueba que ahora FALLA; P10, P12 y P13 comprueban lo que ya era correcto.
//   node --test apps/api/src/security.test.ts
import { before, test } from 'node:test';
import assert from 'node:assert/strict';
import { MAX_GROUP_MEMBERS, MAX_SHARES } from '@cartinos/shared';
import { fakeWebp, startTestApp, type TestEnv, type TestOptions } from './test-helpers.ts';
import { decryptAsUa, RFC8291 } from './test-push.ts';
import { base64url } from './crypto.ts';
import { generateVapidKeys, isAllowedPushEndpoint, MAX_PLAINTEXT, sendPush } from './webpush.ts';
import { gzip, MAX_JSON_CHARS } from './backup.ts';
import { clampText, isAppPath, MAX_NOTICE_BODY, MAX_NOTICE_TITLE, notificationsInsert } from './notify.ts';
import { MAX_NOTIFICATIONS_PER_USER } from './cron.ts';

let vapid: { publicKey: string; privateKey: string };
before(async () => {
  vapid = await generateVapidKeys();
});

const START = '2026-12-15T12:00:00Z';
const q = async (t: TestEnv, sql: string, ...p: unknown[]) => (await t.db.prepare(sql).bind(...p).all()).results as any[];
const FCM = 'https://fcm.googleapis.com/fcm/send/';
/** Suscripción con las claves del vector de RFC 8291 (válidas y con clave privada conocida para descifrar). */
const sub = (endpoint: string, keys: { p256dh: string; auth: string } = { p256dh: RFC8291.uaPublic, auth: RFC8291.auth }) => ({ endpoint, keys });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** App con push y un servicio push simulado que registra lo que recibe. */
function pushApp(opts: Partial<TestOptions> & { respond?: (req: Request) => Promise<Response> } = {}, start = START) {
  const sent: Request[] = [];
  const t = startTestApp(start, 1000, {
    vapid,
    ...opts,
    pushFetch: (req) => {
      sent.push(req);
      return opts.respond ? opts.respond(req) : Promise.resolve(new Response(null, { status: 201 }));
    },
  });
  return { t, sent };
}

/** Par de claves de navegador distinto del de RFC 8291. */
async function otherKeys(): Promise<{ p256dh: string; auth: string }> {
  const pair = (await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits'])) as { publicKey: CryptoKey };
  return {
    p256dh: base64url(new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey) as ArrayBuffer)),
    auth: base64url(crypto.getRandomValues(new Uint8Array(16))),
  };
}

// ---- H1 ----

test('H1: registro cerrado por defecto; solo el primero (admin) puede registrarse sin invitación', async () => {
  const t = startTestApp(START, 1000, { openRegistration: false });
  const anon = t.client();
  // Con la BD vacía el registro está abierto solo para el primero (será el admin); después, cerrado.
  assert.deepEqual((await anon.get('/api/settings/public')).json, { openRegistration: true, registrationLockedUntil: null });
  const first = await anon.post('/api/auth/register', { username: 'owner' });
  assert.equal(first.status, 201);
  assert.deepEqual((await anon.get('/api/settings/public')).json, { openRegistration: false, registrationLockedUntil: null });
  assert.equal((await anon.get('/api/me')).json.isAdmin, true);
  const stranger = await t.client().post('/api/auth/register', { username: 'stranger' });
  assert.equal(stranger.status, 403);
  assert.equal(stranger.json.error.code, 'registration_closed');
  t.close();
});

// ---- H2 ----

test('H2: el alta de suscripción solo acepta https de servicios push conocidos (400 invalid_endpoint)', async () => {
  const t = startTestApp();
  const a = t.client();
  await a.register('alice');
  for (const ep of [
    'https://127.0.0.1/admin/reset', 'https://10.0.0.1/x', 'https://2130706433/x', 'https://0x7f.1/x', 'https://[::1]/x',
    'https://api.example-internal.corp/hook?token=1', 'https://cartinos.example.workers.dev/api/auth/logout',
    'http://fcm.googleapis.com/fcm/send/x', 'https://fcm.googleapis.com:8443/fcm/send/x', 'https://u:p@fcm.googleapis.com/fcm/send/x',
    'https://fcm.googleapis.com.evil.example/x', 'https://evil.example/fcm.googleapis.com', 'https://notify.windows.com.evil.example/x',
  ]) {
    const r = await a.post('/api/push/subscriptions', sub(ep));
    assert.equal(r.status, 400, ep);
    assert.equal(r.json.error.code, 'invalid_endpoint', ep);
  }
  for (const ep of [
    `${FCM}abc`, 'https://updates.push.services.mozilla.com/wpush/v2/abc', 'https://web.push.apple.com/abc',
    'https://wns2-par02p.notify.windows.com/w/?token=abc', 'https://fcm.googleapis.com:443/fcm/send/def',
  ]) assert.equal((await a.post('/api/push/subscriptions', sub(ep))).status, 204, ep);
  assert.equal(isAllowedPushEndpoint('https://foo.push.services.mozilla.com/x'), true);
  assert.equal(isAllowedPushEndpoint('https://foo.push.apple.com/x'), true);
  t.close();
});

test('H2: antes de cada envío se revisa el host (una fila antigua o restaurada no provoca fetch y se borra); sin seguir redirecciones', async () => {
  const { t, sent } = pushApp({ respond: async (req) => new Response(null, { status: req.url.includes('redirect') ? 301 : 201, headers: { location: 'https://evil.example/' } }) });
  const a = t.client(); const b = t.client();
  await a.register('alice'); await b.register('bob');
  await t.db.prepare("INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth, created_at) VALUES (1, 'https://127.0.0.1/x', ?, ?, 'x')")
    .bind(RFC8291.uaPublic, RFC8291.auth).run();
  assert.equal((await a.post('/api/push/subscriptions', sub(`${FCM}redirect`))).status, 204);
  await b.post('/api/products', { name: 'x', monthlyCostCents: 100, shares: [{ userId: 1, kind: 'fixed', value: 10 }] });
  await t.flush();
  assert.deepEqual(sent.map((r) => r.url), [`${FCM}redirect`], 'ningún fetch a 127.0.0.1');
  assert.equal(sent[0]!.redirect, 'manual');
  assert.ok(sent[0]!.signal, 'con tiempo máximo');
  assert.deepEqual((await q(t, 'SELECT endpoint FROM push_subscriptions')).map((r) => r.endpoint), [`${FCM}redirect`],
    'la fila no permitida se borra; la que respondió 3xx (failed) se conserva');
  t.close();
});

// ---- H3 ----

test('H3: límites de participantes y miembros; textos recortados; un error local de cifrado no borra la suscripción', async () => {
  const { t, sent } = pushApp();
  const a = t.client(); const v = t.client();
  await a.register('alice'); await v.register('victim');
  const tooMany = Array.from({ length: MAX_SHARES + 1 }, (_, i) => ({ userId: i + 100, kind: 'fixed', value: 1 }));
  assert.equal((await a.post('/api/products', { name: 'x', monthlyCostCents: 1000, shares: tooMany })).json.error.code, 'too_many_shares');
  const ids = Array.from({ length: MAX_GROUP_MEMBERS + 1 }, (_, i) => i + 100);
  assert.equal((await a.post('/api/groups', { name: 'g', memberIds: ids })).json.error.code, 'too_many_members');
  const g = await a.post('/api/groups', { name: 'g', memberIds: [2] });
  assert.equal((await a.put(`/api/groups/${g.json.id}/members`, { userIds: [1, ...ids] })).json.error.code, 'too_many_members');

  // Un aviso enorme (p. ej. de una copia antigua) se recorta al cifrar: llega y la suscripción sigue.
  assert.equal((await v.post('/api/push/subscriptions', sub(`${FCM}victim`))).status, 204);
  await t.db.prepare("INSERT INTO notifications (user_id, kind, title, body, url, created_at) VALUES (2, 'share_changed', ?, ?, '/', ?)")
    .bind('T'.repeat(5000), 'ñ'.repeat(5000), new Date(START).toISOString()).run();
  t.clock.now = new Date('2026-12-15T12:01:00Z');
  await t.cron();
  const req = sent.find((r) => r.url === `${FCM}victim`)!;
  const payload = JSON.parse(await decryptAsUa(new Uint8Array(await req.arrayBuffer()), RFC8291.uaPublic, RFC8291.uaPrivate, RFC8291.auth));
  assert.equal(Array.from(payload.title as string).length, MAX_NOTICE_TITLE);
  assert.equal(Array.from(payload.body as string).length, MAX_NOTICE_BODY);
  assert.ok((payload.body as string).endsWith('…'));
  assert.equal((await q(t, 'SELECT count(*) AS n FROM push_subscriptions WHERE user_id = 2'))[0].n, 1);

  // notificationsInsert recorta al guardar.
  const stmt = notificationsInsert({ db: t.db, now: () => new Date(START), pushPending: false }, 1,
    [{ userId: 2, kind: 'share_changed', title: 'x'.repeat(500), body: 'y'.repeat(500), url: '/' }]);
  await stmt!.run();
  const [row] = await q(t, 'SELECT title, body FROM notifications ORDER BY id DESC LIMIT 1');
  assert.deepEqual([row.title.length, row.body.length], [MAX_NOTICE_TITLE, MAX_NOTICE_BODY]);
  assert.equal(clampText('abc', 3), 'abc');
  assert.equal(clampText('😀😀😀😀', 3), '😀😀…', 'cuenta puntos de código, no unidades UTF-16');

  // sendPush: payload demasiado grande → failed (antes: gone, y se borraba la suscripción).
  const r = await sendPush(async () => new Response(null, { status: 201 }), { endpoint: `${FCM}x`, p256dh: RFC8291.uaPublic, auth: RFC8291.auth },
    'x'.repeat(MAX_PLAINTEXT + 1), 'vapid t=x, k=y');
  assert.equal(r, 'failed');
  // Un p256dh que no es un punto de la curva se rechaza en el alta (si no, fallaría en cada envío).
  const bad = new Uint8Array(65); bad[0] = 4; bad[1] = 1;
  assert.equal((await v.post('/api/push/subscriptions', sub(`${FCM}bad`, { p256dh: base64url(bad), auth: RFC8291.auth }))).json.error.field, 'keys.p256dh');
  t.close();
});

// ---- H4 ----

test('H4: un endpoint que no responde se corta por tiempo y el aviso se libera para reintentarlo', async () => {
  const { t, sent } = pushApp({
    pushTimeoutMs: 50,
    respond: (req) => new Promise((_, reject) => req.signal.addEventListener('abort', () => reject(req.signal.reason))),
  });
  const a = t.client(); const v = t.client();
  await a.register('alice'); await v.register('victim');
  await v.post('/api/push/subscriptions', sub(`${FCM}tarpit`));
  await a.post('/api/products', { name: 'x', monthlyCostCents: 100, shares: [{ userId: 2, kind: 'fixed', value: 10 }] });
  // En Node el temporizador de AbortSignal.timeout no mantiene vivo el bucle de eventos (en Workers sí): se sostiene aquí.
  const keepAlive = setInterval(() => {}, 10);
  await t.flush(); // antes: no terminaba nunca
  clearInterval(keepAlive);
  assert.equal(sent.length, 1);
  assert.deepEqual(await q(t, 'SELECT pushed_at FROM notifications'), [{ pushed_at: null }], 'retry: queda pendiente para el cron');
  t.close();
});

test('H4: las reclamaciones de más de 15 min se liberan; la copia diaria no depende de que el envío termine', async () => {
  // Servicio push que nunca responde ni atiende al abort: el cron se queda colgado en el envío.
  const { t, sent } = pushApp({ respond: (req) => (req.url.includes('tarpit') ? new Promise(() => {}) : Promise.resolve(new Response(null, { status: 201 }))) },
    '2026-12-16T02:00:00Z'); // 03:00 en Madrid
  const v = t.client(); const w = t.client();
  await v.register('victim'); await w.register('tarpit');
  await v.post('/api/push/subscriptions', sub(`${FCM}victim`));
  await w.post('/api/push/subscriptions', sub(`${FCM}tarpit`, await otherKeys()));
  const ins = "INSERT INTO notifications (user_id, kind, title, body, url, created_at, pushed_at) VALUES (?, 'share_changed', 't', 'b', '/', ?, ?)";
  await t.db.prepare(ins).bind(1, '2026-12-16T01:30:00.000Z', 'claim:2026-12-16T01:40:00.000Z:dead').run(); // 20 min: caducada
  await t.db.prepare(ins).bind(1, '2026-12-16T01:30:00.000Z', 'claim:2026-12-16T01:55:00.000Z:live').run(); // 5 min: en curso
  await t.db.prepare(ins).bind(2, '2026-12-16T01:59:00.000Z', null).run(); // al endpoint que no responde
  void t.cron(); // no se espera: se cuelga en el fetch al tarpit
  await sleep(200);
  assert.ok(sent.some((r) => r.url === `${FCM}victim`), 'la reclamación caducada se libera y se envía');
  assert.deepEqual((await q(t, "SELECT pushed_at FROM notifications WHERE pushed_at LIKE 'claim:%:live'")).length, 1, 'la reciente no se toca');
  const keys = [...t.kv.store.keys()];
  assert.equal(keys.length, 1, 'la copia automática de las 03:00 se ha hecho aunque el envío siga colgado');
  t.close();
});

// ---- H5 ----

test('H5: la sesión caduca a los 180 días sin uso y el cron purga las caducadas', async () => {
  const t = startTestApp(START);
  const a = t.client(); const b = t.client();
  await a.register('alice'); await b.register('bob');
  t.clock.now = new Date('2027-06-10T12:00:00Z'); // 177 días
  assert.equal((await a.get('/api/me')).status, 200, 'dentro del plazo (y se renueva last_seen_at)');
  t.clock.now = new Date('2027-12-01T12:00:00Z'); // 174 días después del último uso de alice, 351 de bob
  assert.equal((await a.get('/api/me')).status, 200);
  assert.equal((await b.get('/api/me')).status, 401, 'antes: 200 años después');
  await t.cron();
  assert.deepEqual((await q(t, 'SELECT user_id FROM sessions')).map((r) => r.user_id), [1], 'la de bob se ha purgado');
  t.close();
});

// ---- H6 ----

test('H6: desactivar borra las suscripciones push; un desactivado no recibe push aunque le queden filas', async () => {
  const { t, sent } = pushApp();
  const admin = t.client(); const ex = t.client();
  await admin.register('admin'); await ex.register('expareja');
  await ex.post('/api/push/subscriptions', sub(`${FCM}ex-device`));
  const p = await admin.post('/api/products', { name: 'Alquiler', monthlyCostCents: 90000, shares: [{ userId: 2, kind: 'fixed', value: 45000 }] });
  await t.flush();
  sent.length = 0;
  assert.equal((await admin.patch('/api/admin/users/2', { disabled: true })).status, 200);
  assert.equal((await q(t, 'SELECT count(*) AS n FROM push_subscriptions'))[0].n, 0);
  // Fila que quedara (p. ej. restaurada de una copia): tampoco se usa.
  await t.db.prepare("INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth, created_at) VALUES (2, ?, ?, ?, 'x')")
    .bind(`${FCM}ex-device`, RFC8291.uaPublic, RFC8291.auth).run();
  await admin.patch(`/api/products/${p.json.id}`, { name: 'Alquiler piso nuevo', monthlyCostCents: 120000, shares: [{ userId: 2, kind: 'fixed', value: 45000 }] });
  await t.flush();
  assert.deepEqual(sent, [], 'antes: se enviaba al dispositivo del desactivado');
  assert.equal((await q(t, 'SELECT count(*) AS n FROM notifications WHERE pushed_at IS NULL'))[0].n, 0, 'el aviso se da por entregado');
  t.close();
});

// ---- H7 ----

test('H7: url de aviso solo rutas internas: la copia con "/\\evil" se rechaza y notificationsInsert no acepta otra cosa', async () => {
  const t = startTestApp();
  const admin = t.client();
  await admin.register('admin');
  const created = await admin.post('/api/admin/backups');
  const raw = new Uint8Array(await (await admin.raw('GET', `/api/admin/backups/${created.json.id}/download`)).arrayBuffer());
  const file = JSON.parse(await new Response(new Blob([raw]).stream().pipeThrough(new DecompressionStream('gzip'))).text());
  for (const url of ['/\\evil.example/phish', '//evil.example', 'https://evil.example', 'javascript:alert(1)', '/a b', '/#//evil', '/a#b#c']) {
    const bad = { ...file, tables: { ...file.tables, notifications: [{ id: 9, user_id: 1, kind: 'billing_due', title: 't', body: 'b', url, created_at: 'x', read_at: null, pushed_at: null }] } };
    const r = await admin.req('POST', '/api/admin/backups/restore-upload', await gzip(JSON.stringify(bad)), { 'content-type': 'application/gzip' });
    assert.equal(r.status, 400, url);
    assert.equal(r.json.error.code, 'invalid_backup', url);
  }
  assert.equal((await admin.get('/api/me')).status, 200, 'no se ha restaurado nada');
  for (const ok of ['/', '/product?id=1', '/group?id=2', '/groups', '/perfil#vpn']) assert.ok(isAppPath(ok), ok);
  assert.throws(() => notificationsInsert({ db: t.db, now: () => new Date(), pushPending: false }, 1,
    [{ userId: 2, kind: 'share_changed', title: 't', body: 'b', url: '/\\evil.example' }]));
  t.close();
});

// ---- H8 ----

test('H8: una copia que descomprime a más de MAX_JSON_CHARS se corta (413) sin llegar a parsearla', async () => {
  const t = startTestApp();
  const admin = t.client();
  await admin.register('admin');
  const big = JSON.stringify({ format: 'cartinos-backup', pad: 'x'.repeat(MAX_JSON_CHARS + 1) });
  const data = await gzip(big);
  assert.ok(data.length < 100_000, 'comprime muchísimo');
  const r = await admin.req('POST', '/api/admin/backups/restore-upload', data, { 'content-type': 'application/gzip' });
  assert.equal(r.status, 413);
  assert.ok(MAX_JSON_CHARS <= 8 * 1024 * 1024);
  t.close();
});

// ---- H9 ----

test('H9: canjear un enlace cierra la sesión anterior de la cookie; /auth/key/check no abre sesión', async () => {
  const t = startTestApp();
  const victim = t.client();
  await victim.register('victim');
  const attacker = t.client();
  const { key } = await attacker.register('attacker');
  const check = await victim.post('/api/auth/key/check', { key });
  assert.equal(check.json.user.username, 'attacker');
  assert.equal(check.res.headers.get('set-cookie'), null);
  assert.equal((await victim.get('/api/me')).json.user.username, 'victim', 'check no cambia de cuenta');
  assert.equal((await victim.post('/api/auth/key/check', { key: 'x' })).status, 401);
  assert.equal((await victim.post('/api/auth/key', { key })).status, 200);
  assert.deepEqual((await q(t, 'SELECT user_id FROM sessions ORDER BY user_id')).map((r) => r.user_id), [2, 2], 'ya no queda la sesión de la víctima');
  t.close();
});

// ---- H10 ----

test('H10: alternar pagar/desmarcar no retiene la cola más de 30 min', async () => {
  const t = startTestApp('2026-12-01T12:00:00Z');
  const owner = t.client(); const debtor = t.client();
  await owner.register('owner'); await debtor.register('debtor');
  const p = await owner.post('/api/products', { name: 'n', monthlyCostCents: 1000, billingDay: 1, shares: [{ userId: 2, kind: 'fixed', value: 500 }] });
  const chargeId = (await debtor.get(`/api/products/${p.json.id}`)).json.shares[0].unpaid[0].id;
  for (let m = 0; m <= 40; m += 4) {
    t.clock.now = new Date(Date.parse('2026-12-01T12:00:00Z') + m * 60_000);
    await debtor.post(`/api/charges/${chargeId}/pay`);
    await debtor.post(`/api/charges/${chargeId}/unpay`);
    await t.cron();
  }
  const n = (await q(t, 'SELECT count(*) AS n FROM payment_events'))[0].n;
  assert.ok(n <= 4, `quedan ${n} (antes: 22 y creciendo)`);
  t.close();
});

test('H10: el cron purga avisos (leídos de más de 180 días y los que pasen de 500 por usuario)', async () => {
  const t = startTestApp(START);
  await t.client().register('alice'); await t.client().register('bob');
  await t.db.prepare(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ?)
    INSERT INTO notifications (user_id, kind, title, body, url, created_at) SELECT 1, 'share_changed', 't' || i, 'b', '/', ? FROM n`)
    .bind(MAX_NOTIFICATIONS_PER_USER + 10, '2026-12-10T00:00:00.000Z').run();
  const old = "INSERT INTO notifications (user_id, kind, title, body, url, created_at, read_at, pushed_at) VALUES (2, 'share_changed', ?, 'b', '/', '2026-01-01T00:00:00.000Z', ?, 'x')";
  await t.db.prepare(old).bind('leído', '2026-01-02T00:00:00.000Z').run();
  await t.db.prepare(old).bind('sin leer', null).run();
  await t.cron();
  const [a] = await q(t, 'SELECT count(*) AS n, min(title) AS first FROM notifications WHERE user_id = 1');
  assert.equal(a.n, MAX_NOTIFICATIONS_PER_USER);
  assert.deepEqual((await q(t, 'SELECT title FROM notifications WHERE user_id = 2')).map((r) => r.title), ['sin leer']);
  assert.equal((await q(t, "SELECT count(*) AS n FROM notifications WHERE user_id = 1 AND title IN ('t1', 't10')"))[0].n, 0, 'se borran las más antiguas');
  t.close();
});

// ---- H11 ----

test('H11: el endpoint de otro solo se reasigna si coinciden p256dh y auth (mismo navegador); si no, 409', async () => {
  const t = startTestApp();
  const a = t.client(); const b = t.client();
  await a.register('alice'); await b.register('bob');
  const ep = `${FCM}alice-device`;
  assert.equal((await a.post('/api/push/subscriptions', sub(ep))).status, 204);
  const stolen = await b.post('/api/push/subscriptions', sub(ep, await otherKeys()));
  assert.equal(stolen.status, 409);
  assert.equal(stolen.json.error.code, 'subscription_conflict');
  assert.deepEqual(await q(t, 'SELECT user_id FROM push_subscriptions'), [{ user_id: 1 }]);
  assert.equal((await b.post('/api/push/subscriptions', sub(ep))).status, 204, 'mismo navegador, otra cuenta');
  assert.deepEqual(await q(t, 'SELECT user_id FROM push_subscriptions'), [{ user_id: 2 }]);
  assert.equal((await a.post('/api/push/subscriptions', sub(ep, await otherKeys()))).status, 409, 'alice ya no es la dueña');
  t.close();
});

// ---- I1, I7 ----

test('I1/P12: CSRF: Sec-Fetch-Site cross-site → 403; sin Origin se acepta; Origin ajeno o "null" 403; tipos simples 415', async () => {
  const t = startTestApp();
  const a = t.client();
  await a.register('alice');
  const st = async (body: unknown, headers: Record<string, string>, path = '/api/notifications/read') => (await a.req('POST', path, body, headers)).status;
  assert.equal(await st({}, {}), 204);
  assert.equal(await st({}, { 'sec-fetch-site': 'same-origin' }), 204);
  assert.equal(await st({}, { 'sec-fetch-site': 'cross-site' }), 403);
  assert.equal(await st({}, { origin: 'https://evil.example' }), 403);
  assert.equal(await st({}, { origin: 'null' }), 403);
  assert.equal(await st('x', { 'content-type': 'text/plain' }), 415);
  assert.equal(await st('a=b', { 'content-type': 'application/x-www-form-urlencoded' }, '/api/auth/logout'), 415);
  assert.equal((await a.req('GET', '/api/me', undefined, { 'sec-fetch-site': 'cross-site' })).status, 200, 'solo mutaciones');
  t.close();
});

test('I7: avatares visibles para usuarios con sesión, salvo los de desactivados (404)', async () => {
  const t = startTestApp();
  const admin = t.client(); const bob = t.client();
  await admin.register('admin'); await bob.register('bob');
  assert.equal((await bob.put('/api/me/avatar', fakeWebp())).status, 200);
  assert.equal((await admin.raw('GET', '/api/users/2/avatar')).status, 200);
  await admin.patch('/api/admin/users/2', { disabled: true });
  assert.equal((await admin.raw('GET', '/api/users/2/avatar')).status, 404);
  t.close();
});

// ---- Ya correcto antes de la auditoría ----

test('P10: una imagen políglota (WebP con HTML) se sirve como image/webp con nosniff y CSP default-src none', async () => {
  const t = startTestApp();
  const a = t.client();
  await a.register('alice');
  const img = fakeWebp(200);
  img.set(new TextEncoder().encode('<script>alert(1)</script>'), 20);
  assert.equal((await a.put('/api/me/avatar', img)).status, 200);
  const r = await a.raw('GET', '/api/users/1/avatar');
  assert.equal(r.headers.get('content-type'), 'image/webp');
  assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
  assert.match(r.headers.get('content-security-policy')!, /default-src 'none'/);
  t.close();
});

test('P13: barrido IDOR: un tercero recibe 404 en todo; el participante 403 donde corresponde', async () => {
  const t = startTestApp('2026-12-01T12:00:00Z');
  const A = t.client(); const B = t.client(); const C = t.client();
  await A.register('owner'); await B.register('debtor'); await C.register('stranger');
  const g = await A.post('/api/groups', { name: 'g', memberIds: [2] });
  const p = await A.post('/api/products', { name: 'n', monthlyCostCents: 1000, billingDay: 1, groupId: g.json.id, shares: [{ userId: 2, kind: 'fixed', value: 500 }] });
  const pid = p.json.id;
  const share = (await A.get(`/api/products/${pid}`)).json.shares[0];
  const cid = share.unpaid[0].id;
  await A.post(`/api/charges/${cid}/pay`);
  const res: Record<string, number> = {};
  const hit = async (who: string, c: typeof A, m: string, path: string, body?: unknown) => { res[`${who} ${m} ${path}`] = (await c.req(m, path, body)).status; };
  for (const [m, path, body] of [
    ['GET', `/api/products/${pid}`], ['PATCH', `/api/products/${pid}`, { name: 'x', monthlyCostCents: 1000 }], ['DELETE', `/api/products/${pid}`],
    ['GET', `/api/products/${pid}/image`], ['DELETE', `/api/products/${pid}/image`],
    ['POST', `/api/charges/${cid}/pay`], ['POST', `/api/charges/${cid}/unpay`], ['POST', `/api/shares/${share.id}/pay-all`],
    ['GET', `/api/groups/${g.json.id}`], ['PATCH', `/api/groups/${g.json.id}`, { name: 'x' }], ['PUT', `/api/groups/${g.json.id}/members`, { userIds: [3] }],
    ['POST', `/api/groups/${g.json.id}/leave`], ['DELETE', `/api/groups/${g.json.id}`],
    ['GET', '/api/admin/users'], ['POST', '/api/admin/backups'], ['GET', '/api/admin/backups/1/download'],
  ] as [string, string, unknown?][]) await hit('C', C, m, path, body);
  await hit('B', B, 'PATCH', `/api/products/${pid}`, { name: 'x', monthlyCostCents: 1000 });
  await hit('B', B, 'POST', `/api/charges/${cid}/unpay`);
  await hit('B', B, 'PATCH', `/api/groups/${g.json.id}`, { name: 'x' });
  await hit('B', B, 'GET', '/api/admin/users');
  for (const [k, v] of Object.entries(res)) {
    if (k.startsWith('C ')) assert.equal(v, k.includes('/admin/') ? 403 : 404, k);
    else assert.equal(v, 403, k);
  }
  t.close();
});
