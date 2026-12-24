import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { TERMS_VERSION, MAX_IMAGE_BYTES } from '@colegas/shared';
import { createApp } from './app.ts';
import { codeOf, fakeWebp, startTestApp, type TestEnv } from './test-helpers.ts';

let env: TestEnv;
before(() => {
  env = startTestApp();
});
after(() => env.close());

test('health', async () => {
  const r = await env.client().get('/api/health');
  assert.equal(r.status, 200);
  assert.deepEqual(r.json, { ok: true });
});

test('registro y sesión en otro dispositivo', async () => {
  const a = env.client();
  const r = await a.signUp('Xaime', 'xaime@example.com');
  assert.equal(r.status, 201);
  assert.equal(r.json.user.username, 'xaime');
  assert.equal(r.json.user.avatarVersion, null);
  const cookie = r.res.headers.get('set-cookie')!;
  assert.match(cookie, /^colegas_session=[^;]+; HttpOnly; SameSite=Lax; Path=\/; Max-Age=34560000$/);

  const me = await a.get('/api/me');
  assert.equal(me.status, 200);
  assert.deepEqual(me.json, { user: r.json.user, totals: { owesCents: 0, owedCents: 0 }, unreadNotifications: 0, isAdmin: true, hasEmail: true, termsAccepted: true, hidden: false, locale: null, usage: true, newRelease: false });

  const b = env.client();
  assert.equal((await b.get('/api/me')).status, 401);
  assert.deepEqual((await b.verifyEmail('xaime@example.com')).json, { user: r.json.user });
  assert.equal((await b.get('/api/me')).status, 200);
});

test('username duplicado (sin distinguir mayúsculas) → 409; inválido → 400', async () => {
  await env.client().register('dupe');
  const r = await env.client().signUp('DUPE');
  assert.equal(r.status, 409);
  assert.equal(r.json.error.code, 'username_taken');
  const bad = await env.client().post('/api/auth/register', { username: 'a!', terms: TERMS_VERSION });
  assert.equal(bad.status, 400);
  assert.equal(bad.json.error.field, 'username');

  const c = env.client();
  await c.register('renamer');
  assert.equal((await c.patch('/api/me', { username: 'Dupe' })).status, 409);
  const ok = await c.patch('/api/me', { username: 'renamed' });
  assert.equal(ok.status, 200);
  assert.equal(ok.json.user.username, 'renamed');
});

test('la sesión se renueva con el uso, y se cierra aquí o en los demás dispositivos', async () => {
  const t = startTestApp();
  const [a, b, c] = [t.client(), t.client(), t.client()];
  const { email } = await a.register('ana');
  await b.verifyEmail(email);
  await c.verifyEmail(email);
  const token = a.cookie;
  assert.equal((await a.get('/api/me')).res.headers.get('set-cookie'), null);
  // Años de uso, siempre con menos de 400 días entre visitas.
  for (let i = 0; i < 5; i++) {
    t.clock.now = new Date(t.clock.now.getTime() + 390 * 86_400_000);
    await t.cron();
    for (const x of [a, b, c]) {
      const r = await x.get('/api/me');
      assert.equal(r.status, 200);
      assert.match(r.res.headers.get('set-cookie')!, /Max-Age=34560000/);
    }
  }
  assert.equal(a.cookie, token, 'mismo token');

  assert.equal((await a.post('/api/auth/logout-others')).status, 204);
  assert.deepEqual(await Promise.all([a, b, c].map(async (x) => (await x.get('/api/me')).status)), [200, 401, 401]);
  t.clock.now = new Date(t.clock.now.getTime() + 2 * 86_400_000);
  assert.equal((await a.post('/api/auth/logout')).status, 204);
  assert.equal(a.cookie, '', 'cerrar gana a renovar');
  a.cookie = token;
  assert.equal((await a.get('/api/me')).status, 401);
  assert.equal((await a.post('/api/auth/logout-others')).status, 401);
  t.close();
});

test('CSRF: Content-Type obligatorio y Origin ajeno rechazado', async () => {
  const a = env.client();
  await a.register('csrf');
  const text = await a.req('POST', '/api/auth/logout-others', 'x', { 'content-type': 'text/plain' });
  assert.equal(text.status, 415);
  const evil = await a.req('PATCH', '/api/me', { username: 'csrf2' }, { origin: 'https://evil.example' });
  assert.equal(evil.status, 403);
  const good = await a.req('PATCH', '/api/me', { username: 'csrf2' }, { origin: 'http://localhost' });
  assert.equal(good.status, 200);
});

test('avatar: subida WebP, ETag, 304, límite de tamaño y borrado', async () => {
  const a = env.client();
  const { id } = await a.register('avatarista');
  assert.equal((await a.get(`/api/users/${id}/avatar`)).status, 404);
  assert.equal((await a.put('/api/me/avatar', new Uint8Array(20))).status, 400);
  assert.equal((await a.put('/api/me/avatar', fakeWebp(MAX_IMAGE_BYTES + 1))).status, 413);
  assert.equal((await a.req('PUT', '/api/me/avatar', fakeWebp(), { 'content-type': 'image/png' })).status, 415);

  const up = await a.put('/api/me/avatar', fakeWebp());
  assert.equal(up.status, 200);
  const version = up.json.user.avatarVersion;
  assert.ok(version);
  const img = await a.get(`/api/users/${id}/avatar?v=${version}`);
  assert.equal(img.status, 200);
  assert.equal(img.res.headers.get('content-type'), 'image/webp');
  assert.equal(img.res.headers.get('etag'), `"${version}"`);
  assert.equal(img.res.headers.get('cache-control'), 'private, max-age=0, must-revalidate');
  const cached = await a.req('GET', `/api/users/${id}/avatar`, undefined, { 'if-none-match': `"${version}"` });
  assert.equal(cached.status, 304);

  const up2 = await a.put('/api/me/avatar', fakeWebp(80));
  assert.notEqual(up2.json.user.avatarVersion, version, 'la versión cambia aunque el reloj no avance');

  const del = await a.del('/api/me/avatar');
  assert.equal(del.json.user.avatarVersion, null);
  assert.equal((await a.get(`/api/users/${id}/avatar`)).status, 404);
});

test('búsqueda de usuarios por nombre exacto, excluye al actual', async () => {
  const a = env.client();
  await a.register('search_me');
  await env.client().register('search_you');
  await env.client().register('searchxyou');
  assert.deepEqual((await a.get('/api/users?q=search_')).json.users, []);
  assert.deepEqual((await a.get('/api/users?q=search_me')).json.users, []);
  const r = await a.get('/api/users?q=SEARCH_YOU');
  assert.deepEqual(r.json.users.map((u: { username: string }) => u.username), ['search_you']);
  assert.equal((await a.get('/api/users?q=')).json.users.length, 0);
});

test('rate limit en /auth/email/verify: 10 por minuto e IP', async () => {
  const limited = startTestApp(undefined, 10);
  try {
    const c = limited.client();
    const statuses: number[] = [];
    for (let i = 0; i < 11; i++) statuses.push((await c.post('/api/auth/email/verify', { token: 'x' })).status);
    assert.deepEqual(statuses, [...Array(10).fill(401), 429]);
    assert.equal((await c.signUp('otro')).status, 201, 'contador separado');
    limited.clock.now = new Date(limited.clock.now.getTime() + 61_000);
    assert.equal((await c.post('/api/auth/email/verify', { token: 'x' })).status, 401);
  } finally {
    limited.close();
  }
});

test('Worker: fuera de /api delega en ASSETS; /api desconocida → 404 JSON', async () => {
  const c = env.client();
  const page = await c.get('/perfil');
  assert.equal(page.json, 'asset /perfil');
  const missing = await c.get('/api/nada');
  assert.equal(missing.status, 404);
  assert.equal(missing.json.error.code, 'not_found');
});

test('Worker: COLEGAS_SECRET ausente o de longitud incorrecta → 500 genérico', async () => {
  for (const secret of [undefined, 'abcd']) {
    const broken = startTestApp();
    broken.env.COLEGAS_SECRET = secret;
    const r = await broken.client().get('/api/health');
    assert.equal(r.status, 500);
    assert.equal(r.json.error.code, 'misconfigured');
    // El detalle (qué falta) va al log, no a la respuesta.
    assert.equal(r.json.error.message, 'Erro de configuración do servidor.');
    broken.close();
  }
});

test('Worker: https → cookie Secure; IP de CF-Connecting-IP', async () => {
  const t = startTestApp();
  try {
    await t.client().register('segura');
    const { json } = await t.client().post('/api/auth/email/start', { email: 'segura@example.com' });
    const body = JSON.stringify({ challenge: json.challenge, code: codeOf(t.mails.at(-1)!) });
    const app = createApp({ now: () => t.clock.now, rateLimit: 1 });
    const origin = 'https://colegas-app.example.workers.dev';
    const login = (ip: string) =>
      app.fetch(new Request(`${origin}/api/auth/email/verify`, {
        method: 'POST', headers: { 'content-type': 'application/json', 'cf-connecting-ip': ip, origin }, body,
      }), t.env);
    const r = await login('1.1.1.1');
    assert.equal(r.status, 200);
    assert.match(r.headers.get('set-cookie')!, /; Secure$/);
    assert.equal((await login('1.1.1.1')).status, 429);
    assert.equal((await login('2.2.2.2')).status, 401, 'otra IP, otro contador');
  } finally {
    t.close();
  }
});

test('cabeceras de seguridad en /api', async () => {
  const res = await createApp().fetch(new Request('http://localhost/api/health'), { DB: null as never, ASSETS: { fetch: async () => new Response() }, COLEGAS_SECRET: 'a'.repeat(64) });
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  assert.match(res.headers.get('content-security-policy')!, /frame-ancestors 'none'/);
});
