import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { MAX_IMAGE_BYTES } from '@colegas/shared';
import { createApp } from './app.ts';
import { fakeWebp, startTestApp, TEST_PIN, type TestEnv } from './test-helpers.ts';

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

test('registro, cookie de sesión y canje de clave en otro dispositivo', async () => {
  const a = env.client();
  const r = await a.post('/api/auth/register', { username: 'Xaime' });
  assert.equal(r.status, 201);
  assert.equal(r.json.user.username, 'xaime');
  assert.equal(r.json.user.avatarVersion, null);
  assert.match(r.json.accessLink, /^http:\/\/localhost\/acceso#k=[A-Za-z0-9_-]{43}$/);
  const cookie = r.res.headers.get('set-cookie')!;
  assert.match(cookie, /^colegas_session=[^;]+; HttpOnly; SameSite=Lax; Path=\/; Max-Age=31536000$/);

  const me = await a.get('/api/me');
  assert.equal(me.status, 200);
  assert.deepEqual(me.json, { user: r.json.user, totals: { owesCents: 0, owedCents: 0 }, unreadNotifications: 0, isAdmin: true, hidden: false });

  const link = await a.get('/api/me/access-link');
  assert.equal(link.json.accessLink, r.json.accessLink);
  assert.equal(link.res.headers.get('cache-control'), 'no-store');

  const b = env.client();
  assert.equal((await b.get('/api/me')).status, 401);
  const key = new URL(r.json.accessLink).hash.slice(3);
  const login = await b.post('/api/auth/key', { key });
  assert.equal(login.status, 200);
  assert.deepEqual(login.json, { user: r.json.user });
  assert.equal((await b.get('/api/me')).status, 200);

  assert.equal((await env.client().post('/api/auth/key', { key: 'nope' })).status, 401);
});

test('username duplicado (sin distinguir mayúsculas) → 409; inválido → 400', async () => {
  await env.client().register('dupe');
  const r = await env.client().post('/api/auth/register', { username: 'DUPE' });
  assert.equal(r.status, 409);
  assert.equal(r.json.error.code, 'username_taken');
  const bad = await env.client().post('/api/auth/register', { username: 'a!' });
  assert.equal(bad.status, 400);
  assert.equal(bad.json.error.field, 'username');

  const c = env.client();
  await c.register('renamer');
  assert.equal((await c.patch('/api/me', { username: 'Dupe' })).status, 409);
  const ok = await c.patch('/api/me', { username: 'renamed' });
  assert.equal(ok.status, 200);
  assert.equal(ok.json.user.username, 'renamed');
});

test('rotar la clave invalida la anterior y cierra las demás sesiones', async () => {
  const a = env.client();
  const { key } = await a.register('rotator');
  const other = env.client();
  await other.post('/api/auth/key', { key });
  assert.equal((await other.get('/api/me')).status, 200);

  const rot = await a.post('/api/auth/key/rotate');
  assert.equal(rot.status, 200);
  const newKey = new URL(rot.json.accessLink).hash.slice(3);
  assert.notEqual(newKey, key);

  assert.equal((await a.get('/api/me')).status, 200, 'la sesión actual sigue');
  assert.equal((await other.get('/api/me')).status, 401, 'las demás se cierran');
  assert.equal((await env.client().post('/api/auth/key', { key })).status, 401);
  assert.equal((await env.client().post('/api/auth/key', { key: newKey })).status, 200);
  assert.equal((await a.get('/api/me/access-link')).json.accessLink, rot.json.accessLink);

  assert.equal((await a.post('/api/auth/logout')).status, 204);
  assert.equal((await a.get('/api/me')).status, 401);
});

test('CSRF: Content-Type obligatorio y Origin ajeno rechazado', async () => {
  const a = env.client();
  await a.register('csrf');
  const text = await a.req('POST', '/api/auth/key/rotate', 'x', { 'content-type': 'text/plain' });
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

test('rate limit en /auth/key: 10 por minuto e IP', async () => {
  const limited = startTestApp(undefined, 10);
  try {
    const c = limited.client();
    const statuses: number[] = [];
    for (let i = 0; i < 11; i++) statuses.push((await c.post('/api/auth/key', { key: 'x' })).status);
    assert.deepEqual(statuses, [...Array(10).fill(401), 429]);
    assert.equal((await c.post('/api/auth/register', { username: 'otro' })).status, 201, 'contador separado');
    limited.clock.now = new Date(limited.clock.now.getTime() + 61_000);
    assert.equal((await c.post('/api/auth/key', { key: 'x' })).status, 401);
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

test('Worker: https → cookie Secure y enlace con el origin de la petición; IP de CF-Connecting-IP', async () => {
  const t = startTestApp();
  try {
    const app = createApp({ now: () => t.clock.now, rateLimit: 1 });
    const register = (ip: string, username: string) =>
      app.fetch(
        new Request('https://colegas-app.example.workers.dev/api/auth/register', {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'cf-connecting-ip': ip, origin: 'https://colegas-app.example.workers.dev' },
          body: JSON.stringify({ username, pin: TEST_PIN }),
        }),
        t.env,
      );
    const r = await register('1.1.1.1', 'segura');
    assert.equal(r.status, 201);
    assert.match(r.headers.get('set-cookie')!, /; Secure$/);
    assert.match(((await r.json()) as { accessLink: string }).accessLink, /^https:\/\/colegas-app\.example\.workers\.dev\/acceso#k=/);
    assert.equal((await register('1.1.1.1', 'segura2')).status, 429);
    assert.equal((await register('2.2.2.2', 'segura3')).status, 201, 'otra IP, otro contador');
  } finally {
    t.close();
  }
});

test('cabeceras de seguridad en /api', async () => {
  const res = await createApp().fetch(new Request('http://localhost/api/health'), { DB: null as never, ASSETS: { fetch: async () => new Response() }, COLEGAS_SECRET: 'a'.repeat(64) });
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  assert.match(res.headers.get('content-security-policy')!, /frame-ancestors 'none'/);
});
