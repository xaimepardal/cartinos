// Regla 40: correo a los administradores.
import { afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { startTestApp, type Client, type TestEnv, type TestMail } from './test-helpers.ts';

let env: TestEnv;
let root: Client, ana: Client, bob: Client;
let failMail: boolean;
let mails: TestMail[];
const BOB = 3;

const later = (minutes: number) => { env.clock.now = new Date(env.clock.now.getTime() + minutes * 60_000); };
/** Correos a administradores que salen en este pase del cron. */
async function cron(): Promise<TestMail[]> {
  const before = mails.length;
  await env.cron();
  return mails.slice(before);
}

beforeEach(async () => {
  failMail = false;
  mails = [];
  env = startTestApp('2026-12-15T12:01:00Z', 1000, {
    mailFetch: async (req) => {
      if (failMail) return new Response('', { status: 500 });
      const mail = await req.json() as TestMail;
      mails.push(mail);
      env.mails.push(mail);
      return Response.json({ id: 'x' });
    },
  });
  env.env.APP_ORIGIN = 'https://colegas.example';
  [root, ana, bob] = [env.client(), env.client(), env.client()];
  for (const [c, name] of [[root, 'root'], [ana, 'ana'], [bob, 'bob']] as const) await c.register(name);
  await root.patch('/api/me', { locale: 'es' });
  assert.deepEqual(await cron(), [], 'lo anterior al primer pase no cuenta');
  later(5);
});
afterEach(() => env.close());

async function reportBob() {
  const pot = (await ana.post('/api/pots', { name: 'Viaxe', visibility: 'public' })).json;
  await ana.addMembers(`/api/pots/${pot.id}`, BOB);
  assert.equal((await ana.post('/api/reports', { type: 'user', id: BOB, reason: 'hate', details: 'segredo' })).status, 201);
}

test('agrupa denuncias, bajas y altas, en el idioma del admin y sin datos personales', async () => {
  await reportBob();
  await env.client().register('carla');
  const dani = env.client();
  await dani.register('dani');
  assert.equal((await dani.post('/api/me/delete', { username: 'dani' })).status, 204);
  const [mail, ...rest] = await cron();
  assert.equal(rest.length, 0);
  assert.deepEqual(mail!.to, ['root@example.com']);
  assert.equal(mail!.subject, 'Colegas · Denuncias nuevas: 1 · Cuentas eliminadas: 1 · Registros nuevos: 2');
  assert.match(mail!.text, /https:\/\/colegas\.example\/admin#denuncias/);
  assert.doesNotMatch(mail!.text + mail!.html, /ana|bob|carla|dani|segredo/);
  later(24 * 60);
  assert.deepEqual(await cron(), [], 'sin novedades no se envía nada');
});

test('las cuentas que crea un admin no cuentan', async () => {
  await root.post('/api/admin/users', { username: 'carla', email: 'carla@example.com' });
  assert.deepEqual(await cron(), []);
});

test('como mucho uno cada 3 h por administrador; lo de en medio va en el siguiente', async () => {
  await env.client().register('carla');
  assert.equal((await cron()).length, 1);
  await root.patch('/api/admin/users/2', { isAdmin: true });
  later(5);
  await env.client().register('dani');
  later(200);
  assert.deepEqual(await cron(), [], 'con dos administradores, 6 h');
  await env.client().register('eva');
  later(200);
  const sent = await cron();
  assert.deepEqual(sent.map((m) => m.to[0]).sort(), ['ana@example.com', 'root@example.com']);
  assert.match(sent[0]!.subject, /: 2$/);
});

test('dos crons a la vez no lo envían dos veces', async () => {
  await env.client().register('carla');
  const before = mails.length;
  await Promise.all([env.cron(), env.cron()]);
  assert.equal(mails.length - before, 1);
});

test('si el envío falla, se reintenta a las 3 h con todo', async () => {
  await env.client().register('carla');
  failMail = true;
  await assert.rejects(env.cron());
  failMail = false;
  later(5);
  assert.deepEqual(await cron(), []);
  later(180);
  assert.match((await cron())[0]!.subject, /: 1$/);
});

test('sin APP_ORIGIN no se envía', async () => {
  delete env.env.APP_ORIGIN;
  await env.client().register('carla');
  assert.deepEqual(await cron(), []);
});
