import { afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { startTestApp, type Client, type TestEnv } from './test-helpers.ts';

let env: TestEnv;
let admin: Client, ana: Client;
let github: Response | (() => never);
let requests: Request[];

const release = (tag: string, body = 'Texto', published_at = '2026-12-01T00:00:00Z') =>
  ({ tag_name: tag, body, html_url: `https://github.com/x/${tag}`, published_at });
const publish = (...list: unknown[]) => { github = Response.json(list); };
const isNew = async (c: Client) => (await c.get('/api/me')).json.newRelease;
async function announce() {
  const { version } = (await admin.get('/api/admin/release')).json;
  return admin.post('/api/admin/release', { version });
}

beforeEach(async () => {
  requests = [];
  env = startTestApp('2026-12-15T12:00:00Z', 1000, {
    githubFetch: async (req) => {
      requests.push(req);
      return typeof github === 'function' ? github() : github.clone();
    },
  });
  [admin, ana] = [env.client(), env.client()];
  await admin.register('root');
  await ana.register('ana');
  env.clock.now = new Date('2026-12-15T13:00:00Z');
});
afterEach(() => env.close());

test('se anuncia la última publicada y cada usuario la ve una vez; quien llega después, no', async () => {
  publish(release('v1.0.0'), release('v1.1.0', '- a', '2026-12-10T00:00:00Z'));
  assert.equal(await isNew(ana), false);
  assert.equal((await ana.get('/api/release')).status, 404);

  const { json } = await admin.get('/api/admin/release');
  assert.deepEqual(json.release, { tag: 'v1.1.0', body: '- a' });
  assert.deepEqual([json.url, json.status], ['https://github.com/x/v1.1.0', 'new']);
  assert.equal(requests[0]!.headers.get('user-agent'), 'colegas-app');
  assert.equal(await isNew(ana), false, 'mirarla no la anuncia');

  assert.equal((await announce()).status, 204);
  assert.equal((await admin.get('/api/admin/release')).json.status, 'announced');
  assert.equal(await isNew(ana), true);
  assert.equal(await isNew(admin), true);
  assert.deepEqual((await ana.get('/api/release')).json, { tag: 'v1.1.0', body: '- a' });

  await ana.post('/api/me/release', { tag: 'v1.0.0' });
  assert.equal(await isNew(ana), true, 'solo cuenta la vigente');
  assert.equal((await ana.post('/api/me/release', { tag: 'v1.1.0' })).status, 204);
  assert.equal(await isNew(ana), false);
  assert.equal(await isNew(admin), true);

  env.clock.now = new Date('2026-12-15T14:00:00Z');
  const bob = env.client();
  await bob.register('bob');
  assert.equal(await isNew(bob), false);

  // Corregir el texto no la vuelve a mostrar a nadie.
  publish(release('v1.1.0', '- b'));
  assert.equal((await admin.get('/api/admin/release')).json.status, 'changed');
  await announce();
  assert.equal((await ana.get('/api/release')).json.body, '- b');
  assert.deepEqual([await isNew(ana), await isNew(bob), await isNew(admin)], [false, false, true]);

  env.clock.now = new Date('2026-12-15T15:00:00Z');
  publish(release('v1.2.0'));
  await announce();
  assert.deepEqual([await isNew(ana), await isNew(bob)], [true, true]);
});

test('con GITHUB_TOKEN se identifica; sin él, no', async () => {
  publish(release('v1.1.0'));
  await admin.get('/api/admin/release');
  env.env.GITHUB_TOKEN = 'abc\n';
  await admin.get('/api/admin/release');
  assert.deepEqual(requests.map((r) => r.headers.get('authorization')), [null, 'Bearer abc']);
});

test('solo se guarda lo que revisó el admin, y solo él puede', async () => {
  publish(release('v1.1.0', 'a'));
  const { version } = (await admin.get('/api/admin/release')).json;
  publish(release('v1.1.0', 'b'));
  const r = await admin.post('/api/admin/release', { version, body: 'outra cousa' });
  assert.deepEqual([r.status, r.json.error.code], [409, 'release_changed']);
  assert.equal((await ana.get('/api/admin/release')).status, 403);
  assert.equal((await ana.post('/api/admin/release', { version })).status, 403);
  assert.equal((await env.client().get('/api/release')).status, 401);
  assert.equal(await isNew(ana), false);
});

test('GitHub falla, no hay releases o el texto es enorme', async () => {
  const code = async () => {
    const r = await admin.get('/api/admin/release');
    return [r.status, r.json.error.code];
  };
  github = () => { throw new TypeError('fetch failed'); };
  assert.deepEqual(await code(), [502, 'github_failed']);
  github = new Response('{}', { status: 403 });
  assert.deepEqual(await code(), [502, 'github_failed']);
  github = new Response('{}', { status: 401 });
  assert.match((await admin.get('/api/admin/release')).json.error.message, /token/);
  publish();
  assert.deepEqual(await code(), [404, 'no_release']);
  publish(release('v1', 'x'.repeat(20_001)));
  assert.deepEqual(await code(), [422, 'release_too_long']);
});
