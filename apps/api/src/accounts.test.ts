// Regla 27: cuentas con email y passkeys.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_LIMITS, TERMS_VERSION } from '@colegas/shared';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { base64url, fromBase64 } from './core/crypto.ts';
import { DAILY_MAILS, DAILY_MAILS_NEW, ipBucket, MAILS_PER_EMAIL_HOUR, MAILS_PER_IP_DAY } from './core/email-login.ts';
import { derToRaw } from './core/passkeys.ts';
import { BASE, codeOf, linkTokenOf, startTestApp, type Client, type TestEnv } from './test-helpers.ts';

const wrong = (code: string) => (code === '000000' ? '111111' : '000000');
const later = (t: TestEnv, ms: number) => (t.clock.now = new Date(t.clock.now.getTime() + ms));
const start = (c: Client, email: string, ip = 'x') => c.req('POST', '/api/auth/email/start', { email }, { 'cf-connecting-ip': ip });

test('registro con código, y después entrar con código o con enlace', async () => {
  const t = startTestApp();
  const c = t.client();
  const s = await start(c, ' Ana@Example.com ');
  assert.deepEqual(t.mails[0]!.to, ['ana@example.com']);
  const v = await c.post('/api/auth/email/verify', { challenge: s.json.challenge, code: codeOf(t.mails[0]!) });
  assert.equal(v.json.email, 'ana@example.com');
  assert.equal(v.res.headers.get('set-cookie'), null, 'sin cuenta aún no hay sesión');
  const r = await c.post('/api/auth/register', { username: 'Ana', ticket: v.json.ticket, terms: TERMS_VERSION });
  assert.equal(r.status, 201);
  assert.equal((await c.get('/api/me')).json.isAdmin, true);
  assert.deepEqual((await c.get('/api/me/account')).json, { email: 'ana@example.com', storage: { usedBytes: 0, limitBytes: DEFAULT_LIMITS.userStorageBytes } });
  assert.equal((await t.client().post('/api/auth/register', { username: 'otra', ticket: v.json.ticket, terms: TERMS_VERSION })).json.error.code, 'ticket_expired');

  assert.equal((await t.client().verifyEmail('ANA@example.com')).json.user.username, 'ana');

  await start(t.client(), 'ana@example.com');
  const token = linkTokenOf(t.mails.at(-1)!);
  const other = t.client();
  for (let i = 0; i < 2; i++) assert.equal((await other.post('/api/auth/email/check', { token })).json.user.username, 'ana', 'consultarlo no lo gasta');
  assert.equal((await other.get('/api/me')).status, 401);
  assert.equal((await other.post('/api/auth/email/verify', { token })).status, 200);
  assert.equal((await other.get('/api/me')).status, 200);
  assert.equal((await t.client().post('/api/auth/email/verify', { token })).json.error.code, 'link_expired', 'un solo uso');
  t.close();
});

test('código: 5 intentos, un solo uso, caduca a los 10 min y solo vale con su reto', async () => {
  const t = startTestApp();
  await t.client().signUp('ana', 'ana@example.com');
  const c = t.client();
  const verify = (challenge: string, code: string) => c.post('/api/auth/email/verify', { challenge, code });
  let { challenge } = (await start(c, 'ana@example.com')).json;
  let code = codeOf(t.mails.at(-1)!);
  for (let i = 0; i < 4; i++) assert.equal((await verify(challenge, wrong(code))).json.error.code, 'invalid_code');
  assert.equal((await verify(challenge, wrong(code))).json.error.code, 'code_expired');
  assert.equal((await verify(challenge, code)).json.error.code, 'code_expired', 'ni con el bueno');

  ({ challenge } = (await start(c, 'ana@example.com')).json);
  code = codeOf(t.mails.at(-1)!);
  const parallel = await Promise.all([t.client(), t.client()].map((x) => x.post('/api/auth/email/verify', { challenge, code })));
  assert.deepEqual(parallel.map((r) => r.status).sort(), [200, 401]);

  ({ challenge } = (await start(c, 'ana@example.com')).json);
  code = codeOf(t.mails.at(-1)!);
  assert.equal((await verify('otro-reto', code)).status, 401);
  assert.equal((await verify(challenge, '12a')).status, 400);
  later(t, 10 * 60_000);
  assert.equal((await verify(challenge, code)).json.error.code, 'code_expired');
  t.close();
});

test('límites de envío: por email, por IP y diario, con reserva para quien ya tiene cuenta', async () => {
  const t = startTestApp();
  const c = t.client();
  await c.signUp('ana', 'ana@example.com');
  for (let i = 1; i < MAILS_PER_EMAIL_HOUR; i++) assert.equal((await start(c, 'ana@example.com', `a${i}`)).status, 200);
  assert.equal((await start(c, 'ana@example.com', 'a9')).json.error.code, 'too_many_emails');
  for (let i = 0; i < MAILS_PER_IP_DAY; i++) assert.equal((await start(c, `ip${i}@example.com`, '2001:db8::1')).status, 200);
  assert.equal((await start(c, 'ip99@example.com', '2001:db8:0:0:ffff::2')).status, 429, 'misma /64');

  for (let i = t.mails.length; i < DAILY_MAILS_NEW; i++) assert.equal((await start(c, `n${i}@example.com`, `n${i}`)).status, 200);
  assert.equal((await start(c, 'novo@example.com', 'z')).status, 429);
  later(t, 3600_000 + 1);
  assert.equal((await start(c, 'ana@example.com', 'z')).status, 200, 'la reserva es para cuentas existentes');
  assert.ok(t.mails.length < DAILY_MAILS);

  later(t, 24 * 3600_000);
  await t.cron();
  assert.equal((await t.db.prepare('SELECT count(*) AS n FROM login_codes').first<{ n: number }>())!.n, 0);
  assert.equal((await start(c, 'novo@example.com', 'z')).status, 200);
  t.close();
});

test('ipBucket', () => {
  assert.equal(ipBucket('1.2.3.4'), '1.2.3.4');
  assert.equal(ipBucket('2001:DB8::1'), ipBucket('2001:0db8:0:0:9:9:9:9'));
  assert.notEqual(ipBucket('2001:db8:0:1::1'), ipBucket('2001:db8::1'));
});

test('sin Resend → 503; si Resend falla → 502 y el intento no cuenta', async () => {
  const t = startTestApp(undefined, 1000, { mailFetch: async () => new Response('', { status: 500 }) });
  const r = await start(t.client(), 'a@example.com');
  assert.equal(r.status, 502);
  assert.equal((await t.db.prepare('SELECT count(*) AS n FROM login_codes').first<{ n: number }>())!.n, 0);
  delete t.env.RESEND_API_KEY;
  assert.equal((await start(t.client(), 'a@example.com')).json.error.code, 'email_unavailable');
  assert.equal((await start(t.client(), 'non-e-email')).json.error.code, 'invalid_email');
  t.close();
});

test('registro: nombre o email repetidos → 409; el ticket sirve para reintentar y caduca', async () => {
  const t = startTestApp();
  await t.client().signUp('ana', 'ana@example.com');
  const c = t.client();
  const { ticket } = (await c.verifyEmail('bob@example.com')).json;
  const second = (await t.client().verifyEmail('bob@example.com')).json.ticket;
  assert.equal((await c.post('/api/auth/register', { username: 'ANA', ticket, terms: TERMS_VERSION })).json.error.code, 'username_taken');
  assert.equal((await c.post('/api/auth/register', { username: 'bob', ticket, terms: TERMS_VERSION })).status, 201);
  assert.equal((await c.get('/api/me')).json.isAdmin, false);
  assert.equal((await t.client().post('/api/auth/register', { username: 'bob2', ticket: second, terms: TERMS_VERSION })).json.error.code, 'email_taken');
  const old = (await t.client().verifyEmail('eva@example.com')).json.ticket;
  later(t, 30 * 60_000);
  assert.equal((await t.client().post('/api/auth/register', { username: 'eva', ticket: old, terms: TERMS_VERSION })).json.error.code, 'ticket_expired');
  assert.equal((await t.client().post('/api/auth/register', { username: 'eva', terms: TERMS_VERSION })).json.error.code, 'ticket_expired');
  t.close();
});

test('cuenta anterior sin email: lo añade desde el perfil y entra con él', async () => {
  const t = startTestApp();
  const c = t.client();
  await c.register('ana');
  await t.db.prepare('UPDATE users SET email = NULL').run();
  assert.equal((await c.get('/api/me')).json.hasEmail, false);
  await t.client().signUp('bob', 'bob@example.com');
  const add = async (email: string) => {
    const s = await c.post('/api/me/email/start', { email });
    const mail = t.mails.at(-1)!;
    assert.doesNotMatch(mail.text, /acceso#t=/, 'solo código');
    const body = { challenge: s.json.challenge, code: codeOf(mail) };
    assert.equal((await t.client().post('/api/auth/email/verify', body)).status, 401, 'no sirve para entrar');
    return c.post('/api/me/email/verify', body);
  };
  assert.equal((await add('bob@example.com')).json.error.code, 'email_taken');
  assert.deepEqual((await add('ana@example.com')).json, { email: 'ana@example.com' });
  assert.equal((await t.client().verifyEmail('ana@example.com')).json.user.username, 'ana');
  t.close();
});

test('admin: invita por email, corrige el email (cierra sesiones y passkeys)', async () => {
  const t = startTestApp();
  const admin = t.client();
  await admin.signUp('root', 'root@example.com');
  const r = await admin.post('/api/admin/users', { username: 'bob', email: 'Bob@example.com' });
  assert.equal(r.json.invited, true);
  assert.equal(r.json.user.email, 'bob@example.com');
  assert.match(t.mails.at(-1)!.text, /bob/);
  const { id } = r.json.user;
  assert.equal((await admin.post('/api/admin/users', { username: 'bob3', email: 'bob@example.com' })).json.error.code, 'email_taken');

  const bob = t.client();
  await bob.verifyEmail('bob@example.com');
  assert.equal((await bob.get('/api/me')).status, 200);
  await admin.patch(`/api/admin/users/${id}`, { username: 'bobby' });
  assert.equal((await bob.get('/api/me')).status, 200);
  assert.equal((await admin.patch(`/api/admin/users/${id}`, { email: 'novo@example.com' })).json.user.email, 'novo@example.com');
  assert.equal((await bob.get('/api/me')).status, 401);
  assert.equal((await admin.patch(`/api/admin/users/${id}`, { email: null })).json.error.code, 'invalid_email');

  await admin.patch(`/api/admin/users/${id}`, { email: 'bob@example.com', disabled: true });
  assert.equal((await t.client().verifyEmail('bob@example.com')).json.error.code, 'account_disabled');
  t.close();
});

// ---- Passkeys ----

const sha = async (b: Uint8Array | string) =>
  new Uint8Array(await crypto.subtle.digest('SHA-256', typeof b === 'string' ? new TextEncoder().encode(b) : new Uint8Array(b)));

function rawToDer(raw: Uint8Array): Uint8Array {
  const int = (n: Uint8Array) => {
    let i = 0;
    while (i < n.length - 1 && n[i] === 0) i++;
    const v = n[i]! & 0x80 ? [0, ...n.slice(i)] : [...n.slice(i)];
    return [2, v.length, ...v];
  };
  const body = [...int(raw.slice(0, 32)), ...int(raw.slice(32))];
  return Uint8Array.from([0x30, body.length, ...body]);
}

type Over = { type?: string; origin?: string; rp?: string; flags?: number };

/** Autenticador en software. */
class Authenticator {
  id = crypto.getRandomValues(new Uint8Array(16));
  keys!: { publicKey: CryptoKey; privateKey: CryptoKey };
  static async create(): Promise<Authenticator> {
    const a = new Authenticator();
    a.keys = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']) as Authenticator['keys'];
    return a;
  }

  async #data(type: string, challenge: string, over: Over, flags: number, extra: number[] = []) {
    const clientData = new TextEncoder().encode(JSON.stringify({ type: over.type ?? type, challenge, origin: over.origin ?? BASE, crossOrigin: false }));
    const authData = Uint8Array.from([...await sha(over.rp ?? 'localhost'), over.flags ?? flags, 0, 0, 0, 0, ...extra]);
    return { clientData, authData };
  }

  async register(c: Client, over: Over = {}) {
    const { challenge } = (await c.post('/api/me/passkeys/options')).json;
    const { clientData, authData } = await this.#data('webauthn.create', challenge, over, 0x45, [...Array(16).fill(0), 0, this.id.length, ...this.id]);
    return c.post('/api/me/passkeys', {
      credentialId: base64url(this.id), alg: -7, name: 'Móbil', clientDataJSON: base64url(clientData), authenticatorData: base64url(authData),
      publicKey: base64url(new Uint8Array(await crypto.subtle.exportKey('spki', this.keys.publicKey))),
    });
  }

  async assertion(c: Client, over: Over = {}) {
    const { challenge } = (await c.post('/api/auth/passkey/options')).json;
    const { clientData, authData } = await this.#data('webauthn.get', challenge, over, 0x05);
    const signed = Uint8Array.from([...authData, ...await sha(clientData)]);
    const raw = new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, this.keys.privateKey, signed));
    return { credentialId: base64url(this.id), clientDataJSON: base64url(clientData), authenticatorData: base64url(authData), signature: base64url(rawToDer(raw)) };
  }
}

test('passkeys: alta, entrar, reto de un solo uso y borrado', async () => {
  const t = startTestApp();
  const c = t.client();
  await c.signUp('ana');
  const a = await Authenticator.create();
  const created = await a.register(c);
  assert.equal(created.status, 201, JSON.stringify(created.json));
  assert.equal((await a.register(c)).json.error.code, 'passkey_exists');
  assert.deepEqual((await c.post('/api/me/passkeys/options')).json.exclude, [base64url(a.id)]);

  // Varias firmas: el DER cambia de longitud según los ceros y el bit alto de r y s.
  for (let i = 0; i < 20; i++) {
    const d = t.client();
    const body = await a.assertion(d);
    const r = await d.post('/api/auth/passkey/login', body);
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal((await d.get('/api/me')).json.user.username, 'ana');
    if (i === 0) assert.equal((await t.client().post('/api/auth/passkey/login', body)).json.error.code, 'passkey_rejected', 'repetida');
  }
  const { passkeys } = (await c.get('/api/me/passkeys')).json;
  assert.equal(passkeys[0].name, 'Móbil');
  assert.ok(passkeys[0].lastUsedAt);

  const bob = t.client();
  await bob.signUp('bob');
  assert.equal((await bob.del(`/api/me/passkeys/${passkeys[0].id}`)).status, 404, 'solo las propias');
  assert.equal((await c.del(`/api/me/passkeys/${passkeys[0].id}`)).status, 204);
  assert.equal((await t.client().post('/api/auth/passkey/login', await a.assertion(t.client()))).json.error.code, 'unknown_passkey');
  t.close();
});

test('passkeys: se rechaza otro origen, dominio o tipo, sin verificación del usuario, firma ajena, reto caducado y cuenta desactivada', async () => {
  const t = startTestApp();
  const admin = t.client();
  await admin.signUp('root');
  const c = t.client();
  const { id } = (await c.signUp('ana')).json.user;
  const a = await Authenticator.create();
  const bad: Over[] = [{ origin: 'https://evil.example' }, { rp: 'evil.example' }, { type: 'webauthn.get' }, { flags: 0x41 }];
  for (const over of bad) assert.equal((await a.register(c, over)).json.error.code, 'invalid_passkey', JSON.stringify(over));
  assert.equal((await a.register(c)).status, 201);

  const login = async (body: unknown) => (await t.client().post('/api/auth/passkey/login', body)).json;
  for (const over of [...bad.slice(0, 2), { type: 'webauthn.create' }, { flags: 0x01 }]) {
    assert.equal((await login(await a.assertion(c, over))).error.code, 'passkey_rejected', JSON.stringify(over));
  }
  const other = await Authenticator.create();
  assert.equal((await login({ ...await other.assertion(c), credentialId: base64url(a.id) })).error.code, 'passkey_rejected');
  // El reto de alta de una cuenta no vale para entrar.
  const { challenge } = (await c.post('/api/me/passkeys/options')).json;
  const mixed = await a.assertion(c);
  const cd = JSON.parse(new TextDecoder().decode(fromBase64(mixed.clientDataJSON)!));
  assert.equal((await login({ ...mixed, clientDataJSON: base64url(new TextEncoder().encode(JSON.stringify({ ...cd, challenge }))) })).error.code, 'passkey_rejected');

  const stale = await a.assertion(c);
  later(t, 5 * 60_000);
  assert.equal((await login(stale)).error.code, 'passkey_rejected');
  await admin.patch(`/api/admin/users/${id}`, { disabled: true });
  assert.equal((await login(await a.assertion(c))).error.code, 'account_disabled');
  t.close();
});

test('derToRaw rechaza DER mal formado', () => {
  for (const b of [[], [0x30, 0], [0x30, 6, 2, 1, 1, 2, 9, 1], [0x30, 7, 2, 1, 1, 2, 1, 1, 0], [0x31, 6, 2, 1, 1, 2, 1, 1]]) assert.equal(derToRaw(Uint8Array.from(b)), null);
  assert.equal(derToRaw(Uint8Array.from([0x30, 6, 2, 1, 1, 2, 1, 2]))![63], 2);
});

test('la migración 0013 abre el registro y borra lo del PIN', () => {
  const sql = readFileSync(join(import.meta.dirname, '..', 'migrations', '0013_accounts.sql'), 'utf8');
  for (const k of ['open_registration', 'registration_pin', 'pin_failures', 'registration_locked_until']) assert.ok(sql.includes(`'${k}'`), k);
});
