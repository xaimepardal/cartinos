// Regla 27: PIN de registro, bloqueo global de 72 h tras 3 fallos seguidos y ajustes del admin.
import { afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import type { AdminSettings } from '@cartinos/shared';
import { startTestApp, TEST_PIN, type Client, type TestEnv } from './test-helpers.ts';

let env: TestEnv;
let admin: Client;

beforeEach(async () => {
  env = startTestApp('2026-12-15T12:00:00Z');
  admin = env.client();
  await admin.register('root');
});
afterEach(() => env.close());

const WRONG = '0000';
const reg = (username: string, pin?: string) => env.client().post('/api/auth/register', pin === undefined ? { username, pin: undefined } : { username, pin });
const settings = async (): Promise<AdminSettings> => (await admin.get('/api/admin/settings')).json;
const lockNotices = async (c: Client) => (await c.get('/api/notifications')).json.notifications.filter((n: { kind: string }) => n.kind === 'registration_locked');

test('PIN: sin PIN 403 pin_required y formato 400, sin contar; fallos con intentos restantes; acierto los pone a 0', async () => {
  const missing = await env.client().req('POST', '/api/auth/register', JSON.stringify({ username: 'ana' }));
  assert.deepEqual([missing.status, missing.json.error.code, missing.json.error.field], [403, 'pin_required', 'pin']);
  const bad = await reg('ana', '12a4');
  assert.deepEqual([bad.status, bad.json.error.code, bad.json.error.field], [400, 'invalid_pin_format', 'pin']);
  assert.equal((await settings()).failedPinAttempts, 0, 'no cuentan');

  const w1 = await reg('ana', WRONG);
  assert.deepEqual([w1.status, w1.json.error.code, w1.json.error.remainingAttempts], [403, 'invalid_pin', 2]);
  const w2 = await reg('ana', WRONG);
  assert.equal(w2.json.error.remainingAttempts, 1);
  assert.equal((await settings()).failedPinAttempts, 2);
  assert.equal((await env.db.prepare('SELECT count(*) AS n FROM users').first<{ n: number }>())!.n, 1, 'ningún alta con PIN incorrecto');

  const ok = await reg('ana', TEST_PIN);
  assert.equal(ok.status, 201);
  assert.match(ok.res.headers.get('set-cookie')!, /cartinos_session=/);
  assert.equal(ok.json.user.username, 'ana');
  assert.equal((await settings()).failedPinAttempts, 0, 'un acierto pone los fallos a 0');
  // Seguido de dos fallos más no se bloquea (los fallos tienen que ser seguidos).
  await reg('bea', WRONG);
  assert.equal((await reg('bea', WRONG)).json.error.remainingAttempts, 1);
});

test('PIN: 3 fallos bloquean 72 h (423 con lockedUntil), avisan a los admins activos una vez y caducan con el reloj', async () => {
  const second = env.client();
  const created = (await admin.post('/api/admin/users', { username: 'admin2', isAdmin: true })).json;
  await second.post('/api/auth/key', { key: new URL(created.accessLink).hash.replace('#k=', '') });
  const off = (await admin.post('/api/admin/users', { username: 'off', isAdmin: true })).json;
  await admin.patch(`/api/admin/users/${off.user.id}`, { disabled: true });

  await reg('ana', WRONG);
  await reg('ana', WRONG);
  const third = await reg('ana', WRONG);
  const until = '2026-12-18T12:00:00.000Z';
  assert.deepEqual([third.status, third.json.error.code, third.json.error.lockedUntil], [423, 'registration_locked', until]);
  // Ni con el PIN correcto mientras dure.
  const right = await reg('ana', TEST_PIN);
  assert.deepEqual([right.status, right.json.error.lockedUntil], [423, until]);
  assert.deepEqual((await env.client().get('/api/settings/public')).json, { openRegistration: true, registrationLockedUntil: until });
  assert.deepEqual(await settings(), { openRegistration: true, registrationPinSet: true, registrationLockedUntil: until, failedPinAttempts: 0 });

  for (const c of [admin, second]) {
    const notices = await lockNotices(c);
    assert.equal(notices.length, 1, 'un solo aviso por bloqueo');
    assert.deepEqual([notices[0].title, notices[0].url], ['Rexistro bloqueado durante 72 h', '/admin']);
  }
  const offRow = await env.db.prepare("SELECT count(*) AS n FROM notifications WHERE kind = 'registration_locked' AND user_id = ?").bind(off.user.id).first<{ n: number }>();
  assert.equal(offRow!.n, 0, 'los admins desactivados no');

  env.clock.now = new Date('2026-12-18T11:59:00Z');
  assert.equal((await reg('ana', TEST_PIN)).status, 423);
  env.clock.now = new Date('2026-12-18T12:00:00.001Z');
  assert.deepEqual((await env.client().get('/api/settings/public')).json.registrationLockedUntil, null);
  // Caducado: vuelve a haber 3 intentos.
  assert.equal((await reg('ana', WRONG)).json.error.remainingAttempts, 2);
  assert.equal((await reg('ana', TEST_PIN)).status, 201);
});

test('PIN: intentos simultáneos no dan un 4.º intento', async () => {
  // Desde 0 fallos, 6 intentos incorrectos a la vez: 2 fallos contados, el 3.º bloquea y el resto ya no cuenta.
  const many = await Promise.all(Array.from({ length: 6 }, (_, i) => reg(`user${i}`, WRONG)));
  assert.deepEqual(many.map((r) => r.status).sort(), [403, 403, 423, 423, 423, 423]);
  assert.equal((await lockNotices(admin)).length, 1);

  await admin.patch('/api/admin/settings', { unlockRegistration: true });
  // Con 2 fallos, un incorrecto y uno correcto a la vez: o el correcto es el 3.er intento (entra y el incorrecto cuenta
  // como 1.er fallo nuevo) o llega tras el 3.er fallo y no entra. Nunca entra tras el bloqueo.
  await reg('ana', WRONG);
  await reg('ana', WRONG);
  const [wrong, right] = await Promise.all([reg('ana', WRONG), reg('ana', TEST_PIN)]);
  const users = (await env.db.prepare("SELECT count(*) AS n FROM users WHERE username = 'ana'").first<{ n: number }>())!.n;
  if (right.status === 201) assert.deepEqual([wrong.status, wrong.json.error.remainingAttempts, users], [403, 2, 1]);
  else assert.deepEqual([wrong.status, right.status, users], [423, 423, 0]);
});

test('ajustes: PIN (solo HMAC), desbloquear, no abrir sin PIN; el primer usuario y /admin/users no piden PIN', async () => {
  const t = startTestApp('2026-12-15T12:00:00Z', 1000, { openRegistration: false });
  try {
    const root = t.client();
    // Primer usuario: sin PIN aunque el registro esté cerrado.
    const first = await root.req('POST', '/api/auth/register', JSON.stringify({ username: 'root' }));
    assert.equal(first.status, 201);
    assert.deepEqual((await root.get('/api/admin/settings')).json,
      { openRegistration: false, registrationPinSet: false, registrationLockedUntil: null, failedPinAttempts: 0 });
    const open = await root.patch('/api/admin/settings', { openRegistration: true });
    assert.deepEqual([open.status, open.json.error.code], [409, 'pin_required']);
    assert.equal((await root.patch('/api/admin/settings', { registrationPin: '12345' })).status, 400);
    assert.equal((await root.patch('/api/admin/settings', { unlockRegistration: false })).status, 400);
    const set = await root.patch('/api/admin/settings', { registrationPin: '1357', openRegistration: true });
    assert.deepEqual(set.json, { openRegistration: true, registrationPinSet: true, registrationLockedUntil: null, failedPinAttempts: 0 });
    const stored = await t.db.prepare("SELECT value FROM settings WHERE key = 'registration_pin'").first<{ value: string }>();
    assert.match(stored!.value, /^[0-9a-f]{64}$/, 'HMAC, nunca el PIN en claro');
    assert.ok(!stored!.value.includes('1357'));
    // Cerrado (aunque haya PIN): 403 registration_closed con cualquier PIN.
    await root.patch('/api/admin/settings', { openRegistration: false });
    assert.equal((await t.client().post('/api/auth/register', { username: 'ana', pin: '1357' })).json.error.code, 'registration_closed');
    await root.patch('/api/admin/settings', { openRegistration: true });
    assert.equal((await t.client().post('/api/auth/register', { username: 'ana', pin: '1357' })).status, 201);
    // El admin crea cuentas sin PIN.
    assert.equal((await root.post('/api/admin/users', { username: 'bea' })).status, 201);
    // Desbloquear antes de tiempo.
    for (let i = 0; i < 3; i++) await t.client().post('/api/auth/register', { username: 'eva', pin: '0000' });
    assert.notEqual((await root.get('/api/admin/settings')).json.registrationLockedUntil, null);
    const unlocked = await root.patch('/api/admin/settings', { unlockRegistration: true });
    assert.deepEqual([unlocked.json.registrationLockedUntil, unlocked.json.failedPinAttempts], [null, 0]);
    assert.equal((await t.client().post('/api/auth/register', { username: 'eva', pin: '1357' })).status, 201);
    // Sin sesión: 401.
    assert.equal((await t.client().patch('/api/admin/settings', { unlockRegistration: true })).status, 401);
  } finally {
    t.close();
  }
});
